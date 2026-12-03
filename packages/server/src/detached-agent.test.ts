import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { DETACHED_PROMPT, DetachedAgent } from './index.js';
import * as iterationGit from './iteration-git.js';
import { readSession, studioDirOf } from './session.js';
import { readLines, Store } from './store.js';
import type { RunningStudio, StartOptions } from './studio.js';
import {
  agent,
  cleanup,
  git,
  http,
  iterationRepo,
  owner,
  postJson,
  sse,
  start,
} from './test-support.js';

const command = fileURLToPath(new URL('../fixtures/fake-claude.mjs', import.meta.url));
const LOG_LIMIT = 5 * 1024 * 1024;
const args = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--mcp-config',
  'design/.studio/mcp.json',
  '--strict-mcp-config',
  '--settings',
  'design/.studio/settings.json',
  '--permission-mode',
  'dontAsk',
  '--tools',
  'Read,Glob,Grep,Edit,Write,Bash,Agent,Skill',
];

interface FixtureRecord {
  pid: number;
  type: string;
  args?: string[];
  id?: number;
  kind?: string;
}

function fixture(root = iterationRepo()) {
  const dir = studioDirOf(root);
  const path = join(root, 'claude-control.json');
  const log = join(dir, 'fake-claude.jsonl');
  return {
    root,
    dir,
    start: (killGraceMs = 100, idle: Pick<StartOptions, 'idleStopMs' | 'onIdle'> = {}) =>
      start(root, {
        mode: 'detached',
        detached: {
          command,
          env: { ...process.env, FAKE_CLAUDE_CONTROL: path, FAKE_CLAUDE_LOG: log },
          killGraceMs,
        },
        ...idle,
      }),
    control(settings: Record<string, unknown>) {
      writeFileSync(`${path}.tmp`, JSON.stringify(settings));
      renameSync(`${path}.tmp`, path);
    },
    records: (type?: string): FixtureRecord[] =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as FixtureRecord)
            .filter((record) => type === undefined || record.type === type)
        : [],
  };
}

async function status(studio: RunningStudio, headers: Record<string, string> = agent(studio)) {
  const res = await http(studio.port, { path: '/api/status', headers });
  expect(res.status).toBe(200);
  return JSON.parse(res.body);
}

function groupOf(studio: RunningStudio): number {
  const pgid = studio.agent?.pgid;
  if (pgid === undefined) throw new Error('expected a detached process group');
  return pgid;
}

function expectGroupGone(pgid: number) {
  expect(() => process.kill(-pgid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
}

afterEach(cleanup);

test('idle waits through working and fires once after ready and a new idle period', async () => {
  const fake = fixture();
  const onIdle = vi.fn();
  // The window must outlast the setup below, which a loaded runner can stretch past 300 ms.
  const idleStopMs = 2000;
  const studio = await fake.start(100, { idleStopMs, onIdle });
  await expect.poll(() => studio.agent?.pgid, { timeout: idleStopMs }).toBeGreaterThan(1);
  const pgid = groupOf(studio);
  const planned = await postJson(studio.port, '/agent/plan', agent(studio), {
    level: 'page',
    targets: ['notes'],
    reason: 'Draw notes',
  });
  expect(planned.status).toBe(200);
  const { iteration } = JSON.parse(planned.body);
  expect(
    (
      await postJson(studio.port, '/agent/activity', agent(studio), {
        iteration,
        worker: 'notes',
        file: 'design/keep.txt',
        state: 'running',
      })
    ).status,
  ).toBe(200);
  expect((await studio.bridge.snapshot()).iteration?.state).toBe('working');
  await delay(idleStopMs + 500);
  expect(onIdle).not.toHaveBeenCalled();
  expect(
    (
      await postJson(studio.port, '/agent/ready', agent(studio), {
        iteration,
        summary: 'Notes ready',
      })
    ).status,
  ).toBe(200);
  expect(onIdle).not.toHaveBeenCalled();
  await expect.poll(() => onIdle.mock.calls.length, { timeout: idleStopMs * 5 }).toBe(1);
  await delay(idleStopMs + 500);
  expect(onIdle).toHaveBeenCalledTimes(1);
  await studio.close();
  expectGroupGone(pgid);
});

test.each(['owner chat', 'art director tool'])('idle clock resets on %s', async (activity) => {
  const fake = fixture();
  // Hold back hello and event replies so only the request under test resets the clock.
  fake.control({ holdHello: true });
  const onIdle = vi.fn();
  const idleStopMs = 1500;
  const studio = await fake.start(100, { idleStopMs, onIdle });
  const deadline = Date.now() + idleStopMs * 2;
  do {
    const received =
      activity === 'owner chat'
        ? await postJson(studio.port, '/api/chat', owner(studio), { text: 'Draw notes' })
        : await postJson(studio.port, '/agent/reply', agent(studio), { text: 'Drawing notes' });
    expect(received.status).toBe(200);
    await delay(100);
  } while (Date.now() < deadline);
  expect(onIdle).not.toHaveBeenCalled();
  await expect.poll(() => onIdle.mock.calls.length, { timeout: 5000 }).toBe(1);
  const pgid = groupOf(studio);
  await studio.close();
  expectGroupGone(pgid);
});

test('polling and rejected owner requests do not reset the idle clock', async () => {
  const fake = fixture();
  fake.control({ holdHello: true });
  const onIdle = vi.fn();
  const studio = await fake.start(100, { idleStopMs: 300, onIdle });
  await expect.poll(() => studio.agent?.pgid).toBeGreaterThan(1);
  const pgid = groupOf(studio);
  for (let n = 0; n < 6; n++) {
    expect((await http(studio.port, { path: '/agent/next', headers: agent(studio) })).status).toBe(
      204,
    );
    expect((await postJson(studio.port, '/api/chat', owner(studio), { text: '' })).status).toBe(
      400,
    );
    await delay(65);
  }
  expect(onIdle).toHaveBeenCalledTimes(1);
  await studio.close();
  expectGroupGone(pgid);
});

test('exchanges chat and an ask over stream-json, then accepts the design made from the answer', async () => {
  const fake = fixture();
  const studio = await fake.start();
  const text = 'Draw a "page"\nwith two states';
  const chat = await postJson(studio.port, '/api/chat', owner(studio), { text });
  expect(chat.status).toBe(200);
  const { id } = JSON.parse(chat.body);
  await expect.poll(() => studio.bridge.store.isAcked(id)).toBe(true);
  expect((await studio.bridge.snapshot()).chat).toContainEqual(
    expect.objectContaining({ kind: 'reply', text: `Received message ${id}` }),
  );
  expect(fake.records('event')).toMatchObject([{ id, kind: 'message', payload: { text } }]);

  const asking = await postJson(studio.port, '/api/chat', owner(studio), { text: 'ask' });
  expect(asking.status).toBe(200);
  const { id: request } = JSON.parse(asking.body);
  await expect.poll(() => studio.bridge.store.isAcked(request)).toBe(true);
  const ask = (await studio.bridge.snapshot()).chat.find((item) => item.kind === 'ask');
  expect(ask).toMatchObject({ text: 'Choose a direction', options: ['A', 'B'] });
  const answered = await postJson(studio.port, '/api/answer', owner(studio), {
    ask: ask?.n,
    answer: 'B',
  });
  expect(answered.status).toBe(200);
  expect(JSON.parse(answered.body)).toEqual({ accepted: true });
  const answer = studio.bridge.store.events.at(-1)?.id ?? -1;
  await expect.poll(() => studio.bridge.store.isAcked(answer)).toBe(true);

  const state = await http(studio.port, { path: '/api/state', headers: owner(studio) });
  expect(state.status).toBe(200);
  const { iteration: review } = JSON.parse(state.body);
  expect(review).toMatchObject({ state: 'ready', summary: 'Draw direction B' });
  writeFileSync(join(fake.root, 'outside.txt'), 'staged outside design\n');
  git(fake.root, 'add', 'outside.txt');
  const accepted = await postJson(studio.port, '/api/iteration/accept', owner(studio), {
    iteration: review.id,
    snapshot: review.snapshot,
  });
  expect(accepted.status).toBe(200);
  expect(JSON.parse(accepted.body)).toEqual({ applied: true });
  const commit = git(fake.root, 'rev-parse', 'HEAD');
  expect(git(fake.root, 'show', '--format=%s', '--name-only', 'HEAD')).toBe(
    'design: Draw direction B\n\ndesign/keep.txt',
  );
  expect(git(fake.root, 'show', 'HEAD:design/keep.txt')).toBe('Direction B');
  expect(git(fake.root, 'diff', '--cached', '--name-only')).toBe('outside.txt');
  expect(readLines(join(fake.dir, 'iterations.jsonl')).at(-1)).toMatchObject({
    id: review.id,
    outcome: 'accepted',
    commit,
  });
  const result = answer + 1;
  await expect.poll(() => studio.bridge.store.isAcked(result)).toBe(true);
  expect(fake.records('event')).toMatchObject([
    { id, kind: 'message' },
    { id: request, kind: 'message' },
    { id: answer, kind: 'answer', payload: { answer: 'B', ask: ask?.n } },
    { id: result, kind: 'iteration', payload: { outcome: 'accepted', commit } },
  ]);
  expect(readLines(join(fake.dir, 'events.jsonl'))).toMatchObject([
    { id, kind: 'message', payload: { text } },
    { id: request, kind: 'message', payload: { text: 'ask' } },
    { id: answer, kind: 'answer', payload: { answer: 'B', ask: ask?.n } },
    {
      id: result,
      kind: 'iteration',
      iteration: review.id,
      payload: { outcome: 'accepted', commit },
    },
  ]);
});

test('status transitions at hello, uses existing authentication and leaves SSE without events', async () => {
  const fake = fixture();
  fake.control({ holdHello: true });
  const studio = await fake.start();
  expect((await http(studio.port, { path: '/api/status' })).status).toBe(401);
  const { id } = studio.bridge.chat({ text: 'Before hello' });
  const stream = await sse(studio.port, '/agent/stream', agent(studio));
  try {
    await stream.wait(({ event }) => event === 'mode');
    expect(await status(studio, { cookie: owner(studio).cookie })).toEqual({
      mode: 'detached',
      agent: 'waiting',
      hello: false,
    });
    const { id: live } = studio.bridge.chat({ text: 'After connecting to SSE' });
    expect((await http(studio.port, { path: '/agent/next', headers: agent(studio) })).status).toBe(
      204,
    );
    fake.control({});
    await expect.poll(() => studio.bridge.store.isAcked(live)).toBe(true);
    expect(await status(studio)).toEqual({ mode: 'detached', agent: 'connected', hello: true });
    expect(fake.records('hello')).toMatchObject([{ mode: 'detached', pending: [id, live] }]);
    expect(fake.records('prompt')).toMatchObject([{ text: DETACHED_PROMPT }]);
    expect(stream.messages).toEqual([{ event: 'mode', data: { mode: 'detached' } }]);
    expect(studio.bridge.store.events.map((event) => event.kind)).toEqual(['message', 'message']);
  } finally {
    stream.close();
    await stream.closed;
  }
});

test('resumes once, replays unacknowledged events in order, and reports ended after the second exit', async () => {
  const fake = fixture();
  const studio = await fake.start();
  const { id: acked } = studio.bridge.chat({ text: 'Ack this' });
  await expect.poll(() => studio.bridge.store.isAcked(acked)).toBe(true);
  const first = groupOf(studio);
  const sessionId = `studio-test-${first}`;
  expect(studio.agent?.sessionId).toBe(sessionId);
  fake.control({ holdEvent: acked + 1 });
  const { id: pending } = studio.bridge.chat({ text: 'Leave unacknowledged' });
  const { id: queued } = studio.bridge.chat({ text: 'Leave queued' });
  await expect.poll(() => fake.records('event').map(({ id }) => id)).toEqual([acked, pending]);
  process.kill(first, 'SIGKILL');
  await expect
    .poll(() => fake.records('start'))
    .toMatchObject([{ pid: first, args }, { args: [...args, '--resume', sessionId] }]);
  const second = groupOf(studio);
  expect(second).not.toBe(first);
  expectGroupGone(first);
  expect(readSession(fake.dir)).toMatchObject({ agentPgid: second, sessionId });
  fake.control({});
  await expect.poll(() => studio.bridge.store.isAcked(queued)).toBe(true);
  expect(studio.bridge.store.isAcked(pending)).toBe(true);
  expect(
    fake
      .records('event')
      .filter(({ pid }) => pid === second)
      .map(({ id }) => id),
  ).toEqual([pending, queued]);
  expect(fake.records('hello')).toHaveLength(1);
  expect(fake.records('prompt')).toHaveLength(1);
  expect(await status(studio)).toEqual({ mode: 'detached', agent: 'connected', hello: true });

  process.kill(second, 'SIGKILL');
  await expect.poll(() => studio.bridge.agentState()).toBe('ended');
  expect((await studio.bridge.snapshot()).agent).toEqual({ mode: 'detached', state: 'ended' });
  expect(await status(studio)).toEqual({ mode: 'detached', agent: 'ended', hello: true });
  expect(fake.records('start')).toHaveLength(2);
  const ended = readSession(fake.dir);
  expect(ended).toMatchObject({ mode: 'detached', pgid: process.pid, sessionId });
  expect(ended).not.toHaveProperty('agentPgid');
  expectGroupGone(second);
});

test('resends the startup prompt before pending events when resuming without hello', async () => {
  const fake = fixture();
  fake.control({ exitBeforeHello: true });
  const store = new Store(fake.dir);
  const { id: first } = store.addEvent('message', { text: 'First request' });
  const { id: second } = store.addEvent('message', { text: 'Second request' });
  const studio = await fake.start();
  await expect.poll(() => studio.bridge.store.isAcked(second)).toBe(true);
  const starts = fake.records('start');
  expect(starts).toMatchObject([
    { args },
    { args: [...args, '--resume', `studio-test-${starts[0]?.pid}`] },
  ]);
  expect(fake.records().filter(({ pid }) => pid === groupOf(studio))).toMatchObject([
    { type: 'start' },
    { type: 'prompt', text: DETACHED_PROMPT },
    { type: 'hello' },
    { type: 'event', id: first },
    { type: 'event', id: second },
  ]);
});

test('uses the same single retry budget for a startup exit without a session id', async () => {
  const fake = fixture();
  fake.control({ exitOnStartup: true });
  const studio = await fake.start();
  await expect.poll(() => studio.bridge.agentState()).toBe('ended');
  const starts = fake.records('start');
  expect(starts.map((entry) => entry.args)).toEqual([args, args]);
  expect(studio.agent?.sessionId).toBeNull();
  for (const { pid } of starts) expectGroupGone(pid);
});

test('counts a missing executable as an exit and closes cleanly', async () => {
  const root = iterationRepo();
  const studio = await start(root, {
    mode: 'detached',
    detached: { command: join(root, 'missing-claude') },
  });
  await expect.poll(() => studio.bridge.agentState()).toBe('ended');
  const log = readFileSync(join(studioDirOf(root), 'agent.log'), 'utf8');
  expect(log.match(/ENOENT/g)).toHaveLength(2);
  await studio.close();
  expect(readSession(studioDirOf(root))).toBeUndefined();
});

test('stopping an unstarted agent is idempotent and prevents a later launch', async () => {
  const fake = fixture();
  const detached = new DetachedAgent(fake.root, new Store(fake.dir), { command });
  const stop = detached.stop();
  expect(detached.stop()).toBe(stop);
  await stop;
  detached.start();
  expect(detached.pid).toBeUndefined();
  expect(existsSync(join(fake.dir, 'agent.log'))).toBe(false);
});

test.each([false, true])(
  'close removes the process group and session files (ignore SIGTERM: %s)',
  async (ignoreSigterm) => {
    const fake = fixture();
    fake.control({ ignoreSigterm });
    const studio = await fake.start(250);
    await expect.poll(() => studio.bridge.agentState()).toBe('connected');
    const pgid = groupOf(studio);
    const close = studio.close();
    expect(studio.close()).toBe(close);
    await close;
    if (ignoreSigterm) expect(fake.records('sigterm')).toHaveLength(1);
    expectGroupGone(pgid);
    expect(fake.records('start')).toHaveLength(1);
    expect(existsSync(join(fake.dir, 'lock'))).toBe(false);
    expect(existsSync(join(fake.dir, 'session.json'))).toBe(false);
  },
);

test('records the session and group ids privately and drains both output pipes', async () => {
  const fake = fixture();
  fake.control({ oversizedStdout: true });
  const studio = await fake.start();
  await expect.poll(() => studio.bridge.agentState()).toBe('connected');
  const pgid = groupOf(studio);
  const sessionId = `studio-test-${pgid}`;
  expect(studio.agent?.pid).toBe(pgid);
  // Hello arrives over HTTP independently of the buffered stream-json output.
  await expect.poll(() => studio.agent?.sessionId).toBe(sessionId);
  expect(readSession(fake.dir)).toEqual({
    port: studio.port,
    token: studio.token,
    pid: process.pid,
    mode: 'detached',
    pgid: process.pid,
    agentPgid: pgid,
    sessionId,
  });
  expect(statSync(join(fake.dir, 'session.json')).mode & 0o777).toBe(0o600);
  const log = join(fake.dir, 'agent.log');
  expect(statSync(log).mode & 0o777).toBe(0o600);
  expect(statSync(log).size).toBeLessThan(LOG_LIMIT);
  expect(statSync(`${log}.1`).size).toBeGreaterThanOrEqual(LOG_LIMIT);
  expect(statSync(`${log}.1`).mode & 0o777).toBe(0o600);
  const output = readFileSync(`${log}.1`, 'utf8') + readFileSync(log, 'utf8');
  expect(output).toContain('{"session_id":"oversized-line-tail"}\n');
  expect(output).toContain(`{"type":"system","subtype":"init","session_id":"${sessionId}"}\n`);
  expect(output).toContain('fake Claude stderr\n');
});

test('keeps draining after a failed archive rename and retries after the agent ends', async () => {
  const fake = fixture();
  const log = join(fake.dir, 'agent.log');
  const archive = `${log}.1`;
  mkdirSync(archive, { recursive: true });
  writeFileSync(`${archive}.tmp`, 'interrupted copy', { mode: 0o600 });
  writeFileSync(log, Buffer.alloc(LOG_LIMIT, 'x'), { mode: 0o600 });

  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const studio = await fake.start();
    try {
      await expect.poll(() => studio.bridge.agentState()).toBe('connected');
      await expect.poll(() => readFileSync(log).includes('fake Claude stderr\n')).toBe(true);
      expect(statSync(log).size).toBeGreaterThan(LOG_LIMIT);
      expect(statSync(archive).isDirectory()).toBe(true);
      const first = groupOf(studio);
      process.kill(first, 'SIGKILL');
      await expect.poll(() => studio.agent?.pgid ?? first).not.toBe(first);
      process.kill(groupOf(studio), 'SIGKILL');
      await expect.poll(() => studio.bridge.agentState()).toBe('ended');

      rmdirSync(archive);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(statSync(log).size).toBeLessThan(LOG_LIMIT);
      expect(readFileSync(archive).includes('fake Claude stderr\n')).toBe(true);
      expect(existsSync(`${archive}.tmp`)).toBe(false);
    } finally {
      await studio.close();
    }
  } finally {
    vi.useRealTimers();
  }
});

test('rejects a second decision during shutdown and lets the running Accept finish', async () => {
  const fake = fixture();
  const studio = await fake.start();
  const { iteration } = await studio.bridge.plan({
    level: 'page',
    targets: ['home'],
    reason: 'Edit',
  });
  writeFileSync(join(fake.root, 'design/keep.txt'), 'reviewed\n');
  await studio.bridge.ready({ iteration, summary: 'Edit the design' });
  const snapshot = studio.bridge.reviewIteration()?.snapshot;
  let release = () => {};
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const acceptDesign = iterationGit.acceptDesign;
  const held = vi.spyOn(iterationGit, 'acceptDesign').mockImplementation(async (...args) => {
    await paused;
    return acceptDesign(...args);
  });
  const accepting = studio.bridge.decide('accept', { iteration, snapshot });
  try {
    await expect.poll(() => held.mock.calls.length).toBe(1);
    void studio.close();
    const second = await fetch(`http://127.0.0.1:${studio.port}/api/iteration/refuse`, {
      method: 'POST',
      headers: owner(studio),
      body: JSON.stringify({ iteration, snapshot }),
      signal: AbortSignal.timeout(2000),
    });
    expect(second.status).toBe(503);
    expect(await second.json()).toEqual({
      error: { code: 'closed', message: 'iterations are closed' },
    });
  } finally {
    release();
    held.mockRestore();
    await studio.close();
  }
  expect(await accepting).toEqual({ applied: true });
  expect(git(fake.root, 'show', '-s', '--format=%s', 'HEAD')).toBe('design: Edit the design');
  expect(git(fake.root, 'diff', '--cached', '--name-only')).toBe('');
  expect(readLines(join(fake.dir, 'iterations.jsonl')).at(-1)).toMatchObject({
    outcome: 'accepted',
  });
});

test('the fake Claude exposes the plugin-list output used by CLI preflight', () => {
  const env = { ...process.env };
  delete env.FAKE_CLAUDE_PLUGINS;
  const plugins = (overrides: NodeJS.ProcessEnv) =>
    JSON.parse(
      execFileSync(command, ['plugin', 'list', '--json'], {
        encoding: 'utf8',
        env: { ...env, ...overrides },
      }),
    );
  expect(plugins({})).toEqual([{ id: 'studio@studio', enabled: true }]);
  expect(plugins({ FAKE_CLAUDE_PLUGINS: '[]' })).toEqual([]);
});
