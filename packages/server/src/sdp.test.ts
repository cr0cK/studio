import { mkdirSync, readFileSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '@studio/core';
import { afterEach, expect, test, vi } from 'vitest';
import type { Snapshot } from './bridge.js';
import { readJournalSummary, readSdpState, writeSdpState } from './sdp.js';
import { studioDirOf } from './session.js';
import type { StudioEvent } from './store.js';
import type { RunningStudio } from './studio.js';
import {
  agent,
  cleanup,
  http,
  iterationRepo,
  owner,
  postJson,
  type Reply,
  sse,
  start,
} from './test-support.js';

afterEach(cleanup);

const orders = { feature: 'orders', spec: 'docs/ORD.md', code: 'ORD' };
const customers = { feature: 'customers', spec: 'docs/CUS.md', code: 'CUS' };
const returns = { feature: 'returns', spec: 'docs/RET.md', code: 'RET' };
const plan = { level: 'page', targets: ['order-list'], reason: 'Design the order list' };
const activated = { active: true, queuedBehind: null };
const blank = { active: null, queued: null };

async function json<T = unknown>(request: Promise<Reply>): Promise<T> {
  const reply = await request;
  expect(reply.status, reply.body).toBe(200);
  return JSON.parse(reply.body) as T;
}

function api(studio: RunningStudio) {
  const worker = <T = unknown>(tool: string, body: unknown = {}) =>
    json<T>(postJson(studio.port, `/agent/${tool}`, agent(studio), body));
  const page = (route: string, body: unknown) =>
    json(postJson(studio.port, `/api/${route}`, owner(studio), body));
  return {
    worker,
    page,
    plan: async () => (await worker<{ iteration: number }>('plan', plan)).iteration,
    open: (body: typeof orders) => json(postJson(studio.port, '/sdp/open', agent(studio), body)),
    status: (feature = 'orders') =>
      json<Awaited<ReturnType<RunningStudio['bridge']['sdpStatus']>>>(
        http(studio.port, { path: `/sdp/status?feature=${feature}`, headers: agent(studio) }),
      ),
    state: () => json<Snapshot>(http(studio.port, { path: '/api/state', headers: owner(studio) })),
  };
}

const openEvents = (studio: RunningStudio) =>
  studio.bridge.store.events.filter((event) => event.kind === 'open');

test('activates a feature, delivers its event and treats concurrent opens of it as a no-op', async () => {
  const root = iterationRepo();
  const studio = await start(root);
  const { open, state, status } = api(studio);
  const stream = await sse(studio.port, '/agent/stream', agent(studio));
  expect(await Promise.all([open(orders), open(orders)])).toEqual([activated, activated]);
  const event = await stream.wait(
    (message) => message.event === 'event' && (message.data as StudioEvent).kind === 'open',
  );
  expect(event.data).toMatchObject({ kind: 'open', payload: orders });
  const file = join(studioDirOf(root), 'state.json');
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ active: 'orders', queued: null });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await api(studio).worker('ack', { id: (event.data as StudioEvent).id });
  expect(await open({ ...orders, spec: 'different.md' })).toEqual(activated);
  expect(openEvents(studio)).toEqual([event.data]);
  expect(await state()).toMatchObject({ feature: 'orders' });
  expect(await status()).toMatchObject({ active: 'orders', queued: null, awaiting: null });
});

test.each([false, true])(
  'reopening the active feature after restart is a no-op (restored ready: %s)',
  async (ready) => {
    const root = iterationRepo();
    const first = await start(root);
    await api(first).open(orders);
    const pending = openEvents(first)[0];
    if (!pending) throw new Error('Expected an open event');
    await first.close();

    const second = await start(root);
    const secondApi = api(second);
    expect(await secondApi.open(orders)).toEqual(activated);
    expect(openEvents(second)).toEqual([pending]);
    await secondApi.worker('ack', { id: pending.id });
    if (ready) {
      const iteration = await secondApi.plan();
      await secondApi.worker('ready', { iteration, summary: 'Order list' });
    }
    await second.close();

    const third = await start(root);
    const dir = studioDirOf(root);
    writeSdpState(dir, { active: 'orders', queued: customers });
    const thirdApi = api(third);
    const before = await thirdApi.status();
    expect(before.iteration?.state ?? null).toBe(ready ? 'ready' : null);
    expect(
      await Promise.all([thirdApi.open(orders), thirdApi.open({ ...orders, spec: 'other.md' })]),
    ).toEqual([activated, activated]);
    expect(openEvents(third)).toEqual([pending]);
    expect(readSdpState(dir)).toEqual({ active: 'orders', queued: customers });
    expect(await thirdApi.status()).toEqual(before);
  },
);

test('replaces a queued switch and delivers it once after the owner accepts the active iteration', async () => {
  const root = iterationRepo();
  const studio = await start(root);
  const { open, page, plan, state, status, worker } = api(studio);
  const stream = await sse(studio.port, '/agent/stream', agent(studio));
  await open(orders);
  const iteration = await plan();
  await worker('ready', { iteration, summary: 'Order list' });
  expect(await open(customers)).toEqual({ active: false, queuedBehind: iteration });
  expect(readSdpState(studioDirOf(root))).toEqual({ active: 'orders', queued: customers });
  expect(await open(returns)).toEqual({ active: false, queuedBehind: iteration });
  expect(await open(orders)).toEqual(activated);
  expect(await status('returns')).toMatchObject({
    active: 'orders',
    queued: 'returns',
    iteration: { id: iteration, state: 'ready', feature: 'orders' },
    awaiting: 'owner',
    last: null,
  });
  const ready = await state();
  expect(ready.chat.map((item) => item.text)).toEqual([
    `The switch to feature customers is queued behind iteration ${iteration}.`,
    `The switch to feature returns is queued behind iteration ${iteration}.`,
  ]);
  expect(openEvents(studio).map((event) => event.payload)).toEqual([orders]);
  const decision = { iteration, snapshot: ready.iteration?.snapshot };
  expect(await page('iteration/accept', decision)).toEqual({ applied: true });
  expect(await page('iteration/accept', decision)).toEqual({ applied: false });
  const released = await stream.wait(
    ({ event, data }) => event === 'event' && (data as StudioEvent).payload.feature === 'returns',
  );
  expect(released.data).toMatchObject({ kind: 'open', payload: returns });
  expect(studio.bridge.store.events.map((event) => event.kind)).toEqual([
    'open',
    'iteration',
    'open',
  ]);
  expect(readSdpState(studioDirOf(root))).toEqual({ active: 'returns', queued: null });
  expect(await status()).toMatchObject({
    iteration: null,
    active: 'returns',
    queued: null,
    last: { id: iteration, outcome: 'accepted' },
  });
  expect((await status('returns')).last).toBeNull();
});

test('a queued switch waits for a new studio when the agent ended before Accept', async () => {
  const root = iterationRepo();
  const studio = await start(root);
  const { open, page, plan, state, worker } = api(studio);
  await open(orders);
  const iteration = await plan();
  await open(customers);
  await worker('ready', { iteration, summary: 'Order list' });
  studio.agentEnded();
  expect(
    await page('iteration/accept', { iteration, snapshot: (await state()).iteration?.snapshot }),
  ).toEqual({ applied: true });
  expect(openEvents(studio).map((event) => event.payload)).toEqual([orders]);
  expect(readSdpState(studioDirOf(root))).toEqual({ active: 'orders', queued: customers });
  await studio.close();

  const restarted = await start(root);
  const stream = await sse(restarted.port, '/agent/stream', agent(restarted));
  expect(
    await stream.wait(
      ({ event, data }) =>
        event === 'event' && (data as StudioEvent).payload.feature === 'customers',
    ),
  ).toMatchObject({ data: { kind: 'open', payload: customers } });
  expect(await api(restarted).state()).toMatchObject({ feature: 'customers' });
  expect(openEvents(restarted).map((event) => event.payload)).toEqual([orders, customers]);
  expect(readSdpState(studioDirOf(root))).toEqual({ active: 'customers', queued: null });
});

test('recovers a queued switch journaled before a state write failure without adding another event', async () => {
  const root = iterationRepo();
  const studio = await start(root, { agent: false });
  const dir = studioDirOf(root);
  writeSdpState(dir, { active: 'orders', queued: customers });
  await studio.close();
  const temp = join(dir, `state.json.${process.pid}.tmp`);
  mkdirSync(temp);
  const blocked = await start(root);
  const first = openEvents(blocked);
  expect(first).toMatchObject([{ kind: 'open', payload: customers }]);
  expect(readSdpState(dir)).toEqual({ active: 'orders', queued: customers });
  const interrupted = await postJson(blocked.port, '/sdp/open', agent(blocked), returns);
  expect(interrupted.status).toBe(500);
  expect(openEvents(blocked)).toEqual(first);
  await blocked.close();

  rmdirSync(temp);
  const recovered = await start(root);
  expect(await api(recovered).status()).toMatchObject({ active: 'customers', queued: null });
  expect(openEvents(recovered)).toEqual(first);
});

test('replaces an older queued switch on an idle open', async () => {
  const root = iterationRepo();
  const studio = await start(root);
  const dir = studioDirOf(root);
  writeSdpState(dir, { active: 'orders', queued: returns });
  const { open } = api(studio);
  expect(await open(customers)).toEqual(activated);
  expect(readSdpState(dir)).toEqual({ active: 'customers', queued: null });
  expect(openEvents(studio).map((event) => event.payload)).toEqual([customers]);
});

test('requires a bearer for SDP, enforces methods and leaves the idle clock alone', async () => {
  const studio = await start(iterationRepo());
  const { port, bridge } = studio;
  const statusPath = '/sdp/status?feature=orders';
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  try {
    expect(bridge.isIdle(1000)).toBe(true);
    expect((await http(port, { path: statusPath, headers: owner(studio) })).status).toBe(401);
    expect((await postJson(port, '/sdp/open', owner(studio), orders)).status).toBe(401);
    expect((await http(port, { path: '/sdp/open', headers: agent(studio) })).headers.allow).toBe(
      'POST',
    );
    expect((await postJson(port, statusPath, agent(studio), {})).headers.allow).toBe('GET');
    expect(await api(studio).open(orders)).toEqual(activated);
    expect(await api(studio).status()).toMatchObject({ active: 'orders' });
    expect(bridge.isIdle(1000)).toBe(true);
    await api(studio).worker('hello');
    expect(bridge.isIdle(1000)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

test('rejects open without an agent before checking its fields', async () => {
  const studio = await start(iterationRepo(), { agent: false });
  const reply = await postJson(studio.port, '/sdp/open', agent(studio), {});
  expect(reply.status).toBe(409);
  expect(JSON.parse(reply.body)).toMatchObject({ error: { code: 'no-agent' } });
  expect(await api(studio).status()).toEqual({
    agent: 'none',
    starting: false,
    iteration: null,
    awaiting: null,
    active: null,
    queued: null,
    last: null,
    findings: null,
  });
});

test('validates feature, code and spec without changing state', async () => {
  const studio = await start(iterationRepo());
  for (const body of [
    { ...orders, feature: 'bad--feature' },
    { ...orders, code: 'a0' },
    { ...orders, code: 'A' },
    { ...orders, spec: '' },
    { ...orders, spec: 'docs/ORD.md\nother' },
    { ...orders, spec: 'x'.repeat(4097) },
    { ...orders, extra: true },
  ]) {
    const reply = await postJson(studio.port, '/sdp/open', agent(studio), body);
    expect(reply.status).toBe(400);
    expect(JSON.parse(reply.body)).toMatchObject({ error: { code: 'invalid-argument' } });
  }
  for (const path of ['/sdp/status', '/sdp/status?feature=..']) {
    expect((await http(studio.port, { path, headers: agent(studio) })).status).toBe(400);
  }
  expect(await api(studio).status('unknown-feature')).toMatchObject({ active: null, queued: null });
  expect(openEvents(studio)).toEqual([]);
});

test('reports pending events, open iteration states and owner precedence in status', async () => {
  const studio = await start(iterationRepo());
  const { open, status, worker, plan } = api(studio);
  const ackOpen = async () => {
    const event = openEvents(studio).at(-1);
    if (!event) throw new Error('Expected an open event');
    await worker('ack', { id: event.id });
  };
  expect((await status()).awaiting).toBeNull();
  await open(orders);
  expect((await status()).awaiting).toBe('agent');
  await ackOpen();
  expect((await status()).awaiting).toBeNull();
  const iteration = await plan();
  expect(await status()).toMatchObject({
    awaiting: 'agent',
    iteration: { id: iteration, state: 'planned', feature: 'orders' },
  });
  await worker('activity', {
    iteration,
    worker: 'page',
    file: 'design/keep.txt',
    state: 'running',
  });
  expect(await status()).toMatchObject({
    awaiting: 'agent',
    iteration: { id: iteration, state: 'working', feature: 'orders' },
  });
  await worker('failed', { iteration, message: 'A check failed' });
  expect(await status()).toMatchObject({
    awaiting: 'owner',
    iteration: { id: iteration, state: 'failed', feature: 'orders' },
  });
});

test('an unanswered ask takes precedence over a pending event with no open iteration', async () => {
  const { open, page, status, worker } = api(await start(iterationRepo()));
  await open(orders);
  const { id } = await worker<{ id: number }>('ask', {
    question: 'Which scope?',
    options: ['List', 'All'],
  });
  expect(await status()).toMatchObject({ iteration: null, awaiting: 'owner' });
  await page('answer', { ask: id, answer: 'List' });
  expect(await status()).toMatchObject({ iteration: null, awaiting: 'agent' });
});

test.each(['commit', 'discard'])('a dirty plan waits for the owner until %s', async (action) => {
  const root = iterationRepo();
  const studio = await start(root);
  const { page, status } = api(studio);
  const file = join(root, 'design/keep.txt');
  writeFileSync(file, 'changed baseline\n');
  expect((await status()).awaiting).toBeNull();
  const rejected = await postJson(studio.port, '/agent/plan', agent(studio), plan);
  expect(rejected.status).toBe(409);
  expect(JSON.parse(rejected.body)).toMatchObject({ error: { code: 'dirty' } });
  expect(await status()).toMatchObject({ iteration: null, awaiting: 'owner' });
  writeFileSync(file, 'baseline\n');
  expect((await status()).awaiting).toBeNull();
  writeFileSync(file, 'changed baseline\n');
  await page(`iteration/${action}`, { iteration: null });
  writeFileSync(file, 'new changes\n');
  expect(await status()).toMatchObject({ iteration: null, awaiting: null });
});

test('maps waiting, connected, failing ping delivery and ended to SDP agent states', async () => {
  const studio = await start(iterationRepo(), { pingDelayMs: 0, pingTimeoutMs: 150 });
  const { open, status, worker } = api(studio);
  expect(await status()).toMatchObject({ agent: 'none', starting: true });
  const stream = await sse(studio.port, '/agent/stream', agent(studio));
  expect(await status()).toMatchObject({ agent: 'running', starting: false });
  await worker('hello');
  await stream.wait(
    ({ event, data }) => event === 'event' && (data as StudioEvent).kind === 'ping',
  );
  await expect.poll(() => status()).toMatchObject({ agent: 'deaf', awaiting: null });
  await open(orders);
  expect((await status()).awaiting).toBe('agent');
  studio.agentEnded();
  expect(await status()).toMatchObject({ agent: 'ended', starting: false, awaiting: null });
});

test('counts findings once by feature directory or page id, using the existing findings snapshot', async () => {
  const root = iterationRepo();
  const dir = join(root, 'design/pages/orders');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'order-list.json'), '{"id":"order-list"}\n');
  const base = { check: 'test', message: 'Injected finding' };
  const findings: Finding[] = [
    { ...base, severity: 'error', file: 'design/pages/orders/order-list.json', page: 'order-list' },
    { ...base, severity: 'warning', file: 'design/kit/index.json', page: 'order-list' },
    { ...base, severity: 'warning', file: 'design/pages/orders/invalid.json' },
    { ...base, severity: 'error', file: 'design/pages/orders-history/history.json' },
    { ...base, severity: 'error', file: 'design/kit/index.json', page: 'another-page' },
  ];
  const { status } = api(await start(root, { checkRunner: async () => findings }));
  await expect
    .poll(() => status())
    .toMatchObject({
      findings: { errors: 1, warnings: 2, snapshot: expect.any(String), outdated: false },
    });
  expect(await status('orders-history')).toMatchObject({ findings: { errors: 1, warnings: 0 } });
  expect(await status('x'.repeat(256))).toMatchObject({ findings: { errors: 0, warnings: 0 } });
});

test('reads the latest journal records without repairing a truncated tail', () => {
  const root = iterationRepo();
  const dir = studioDirOf(root);
  expect(readJournalSummary(root, 'orders')).toEqual({ open: null, last: null });
  mkdirSync(dir);
  const path = join(dir, 'iterations.jsonl');
  const records = [
    { id: 1, outcome: 'ready', feature: 'orders' },
    { id: 1, outcome: 'accepted', feature: 'orders' },
    { id: 2, outcome: 'refused', feature: 'customers' },
    { id: 3, outcome: 'working', feature: 'orders' },
    { id: 4, outcome: 'unrecognized' },
    { id: 5, feature: 'returns' },
  ]
    .map((record) => JSON.stringify(record))
    .join('\n');
  writeFileSync(path, records);
  expect(readJournalSummary(root)).toEqual({
    open: { id: 5, state: 'planned', feature: 'returns' },
    last: null,
  });
  writeFileSync(
    path,
    `${records}\n{"id":5,"outcome":"abandoned","feature":"returns"}\n{"truncated"`,
  );
  const contents = readFileSync(path, 'utf8');
  expect(readJournalSummary(root, 'orders')).toEqual({
    open: { id: 4, state: 'planned', feature: null },
    last: { id: 1, outcome: 'accepted' },
  });
  expect(readJournalSummary(root, 'customers').last).toEqual({ id: 2, outcome: 'refused' });
  expect(readJournalSummary(root, 'returns').last).toEqual({ id: 5, outcome: 'abandoned' });
  expect(readFileSync(path, 'utf8')).toBe(contents);
});

test('tolerates missing and invalid state and replaces a symlink without writing through it', () => {
  const dir = studioDirOf(iterationRepo());
  mkdirSync(dir);
  const file = join(dir, 'state.json');
  expect(readSdpState(dir)).toEqual(blank);
  writeFileSync(file, '{');
  expect(readSdpState(dir)).toEqual(blank);
  writeFileSync(file, '{"active":"orders"}');
  expect(readSdpState(dir)).toEqual({ active: 'orders', queued: null });
  const target = join(dir, 'outside.json');
  writeFileSync(target, '{"active":"orders","queued":null}');
  const linked = join(dir, 'linked');
  mkdirSync(linked);
  symlinkSync(target, join(linked, 'state.json'));
  expect(readSdpState(linked)).toEqual(blank);
  writeSdpState(linked, { active: 'customers', queued: null });
  expect(readSdpState(linked)).toEqual({ active: 'customers', queued: null });
  expect(readFileSync(target, 'utf8')).toBe('{"active":"orders","queued":null}');
});
