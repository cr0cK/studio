import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KitWorker } from '@studio/critic';
import { afterEach, expect, test, vi } from 'vitest';
import type { Snapshot } from './bridge.js';
import { History } from './history.js';
import * as historyGit from './history-git.js';
import * as iterationGit from './iteration-git.js';
import type { IterationRecord } from './iterations.js';
import type { RunningStudio } from './studio.js';
import {
  agent,
  cleanup,
  git,
  http,
  owner,
  postJson,
  type Reply,
  repo,
  sse,
  start,
} from './test-support.js';

const OVERVIEW = 'design/pages/home/overview.json';
const TOKENS = 'design/tokens/color.light.json';
const HISTORY = 'design/.studio/history';
const UNDO = '/api/history/undo';
const CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

function demo() {
  const root = repo();
  cpSync(new URL('../../core/fixtures/notes/design', import.meta.url), join(root, 'design'), {
    recursive: true,
  });
  writeFileSync(join(root, 'design/.gitignore'), '.studio/\n');
  return root;
}

function head(root: string) {
  return git(root, 'rev-parse', 'HEAD');
}

function commit(root: string, subject: string) {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', subject);
  return head(root);
}

function change(root: string, path: string, from: string, to: string) {
  const file = join(root, path);
  const original = readFileSync(file, 'utf8');
  expect(original).toContain(from);
  writeFileSync(file, original.replace(from, to));
}

async function open(root: string, agentEnabled = false) {
  const studio = await start(root, {
    agent: agentEnabled,
    mode: 'inbox',
    checkRunner: async () => [],
  });
  const get = (path: string) => http(studio.port, { path, headers: owner(studio) });
  const detail = (commit: string) =>
    get(`/api/history/commit?commit=${encodeURIComponent(commit)}`);
  const draw = (commit: string, side: 'before' | 'after', state = 'OVERVIEW') =>
    get(
      `/draw/history/${commit}/${side}/${encodeURIComponent(`state:${state}`)}?viewport=375&theme=dark`,
    );
  const undo = (commit: string) => postJson(studio.port, UNDO, owner(studio), { commit });
  return { studio, get, detail, draw, undo };
}

async function json(pending: Promise<Reply>, status = 200) {
  const reply = await pending;
  expect(reply.status, reply.body.slice(0, 400)).toBe(status);
  return JSON.parse(reply.body);
}

async function drawing(pending: Promise<Reply>, status = 200) {
  const reply = await pending;
  expect(reply.status, reply.body.slice(0, 400)).toBe(status);
  expect(reply.headers['content-security-policy']).toBe(CSP);
  expect(reply.headers['x-frame-options']).toBe('SAMEORIGIN');
  return reply.body;
}

function plan(studio: RunningStudio) {
  return json(
    postJson(studio.port, '/agent/plan', agent(studio), {
      level: 'page',
      targets: ['overview'],
      reason: 'Edit overview',
    }),
  );
}

test('merges accepted iterations with design history and lists terminal iterations with pins and timing', async () => {
  const root = demo();
  const bare = commit(root, 'design: baseline');
  writeFileSync(join(root, 'design/note.txt'), 'Accepted change');
  const accepted = commit(root, 'design: update');
  git(root, 'revert', '--no-edit', accepted);
  const revert = head(root);
  const date = git(root, 'show', '-s', '--format=%cI', revert);
  const bareDate = git(root, 'show', '-s', '--format=%cI', bare);
  const refusedDate = new Date(Date.parse(bareDate) - 1000).toISOString();
  const timestamp = (seconds: number) => new Date(Date.parse(date) + seconds * 1000).toISOString();
  const pin = {
    id: 1,
    page: 'overview',
    state: 'OVERVIEW',
    node: 'action',
    type: 'component',
    component: 'Button',
    variant: { size: 'small' },
    width: 375,
    theme: 'dark',
    revision: { head: bare, dirty: false },
    comment: 'Align the action',
  };
  const record = (id: number, patch: Partial<IterationRecord>): IterationRecord => ({
    id,
    request: 'Request',
    annotations: [pin.id],
    branch: null,
    baseline: bare,
    feature: null,
    started: timestamp(-10),
    ready: timestamp(-5),
    summary: null,
    snapshot: null,
    outcome: 'refused',
    ended: refusedDate,
    ...patch,
  });
  const records = [
    record(1, { request: 'Adjust alignment' }),
    record(2, {
      outcome: 'accepted',
      summary: 'Updated model',
      commit: accepted,
      ended: timestamp(5),
    }),
    record(3, { outcome: 'accepted', ended: timestamp(6) }),
    record(4, { outcome: 'abandoned', ready: null, ended: timestamp(6) }),
    record(5, { outcome: 'planned', ready: null, ended: null }),
  ];
  mkdirSync(join(root, 'design/.studio'));
  writeFileSync(join(root, 'design/.studio/annotations.jsonl'), `${JSON.stringify(pin)}\n`);
  writeFileSync(
    join(root, 'design/.studio/iterations.jsonl'),
    `${records.map((item) => JSON.stringify(item)).join('\n')}\n`,
  );
  const { get } = await open(root);
  const snapshot = (await json(get('/api/state'))) as Snapshot;
  expect(snapshot.annotations[0]?.iteration).toBe(1);
  expect(await json(get('/api/history'))).toEqual({
    entries: [
      {
        id: 'iteration:4',
        summary: 'Request',
        date: timestamp(6),
        outcome: 'abandoned',
        seconds: null,
        commit: null,
        kind: null,
        iteration: 4,
        pins: [],
      },
      {
        id: 'iteration:3',
        summary: 'Request',
        date: timestamp(6),
        outcome: 'accepted',
        seconds: 5,
        commit: null,
        kind: null,
        iteration: 3,
        pins: [],
      },
      {
        id: 'iteration:2',
        summary: 'Updated model',
        date: timestamp(5),
        outcome: 'accepted',
        seconds: 5,
        commit: accepted,
        kind: 'design',
        iteration: 2,
        pins: [],
      },
      {
        id: `commit:${revert}`,
        summary: 'Revert "design: update"',
        date,
        outcome: null,
        seconds: null,
        commit: revert,
        kind: 'revert',
        iteration: null,
        pins: [],
      },
      {
        id: `commit:${bare}`,
        summary: 'design: baseline',
        date: bareDate,
        outcome: null,
        seconds: null,
        commit: bare,
        kind: 'design',
        iteration: null,
        pins: [],
      },
      {
        id: 'iteration:1',
        summary: 'Adjust alignment',
        date: refusedDate,
        outcome: 'refused',
        seconds: 5,
        commit: null,
        kind: null,
        iteration: 1,
        pins: [
          {
            id: 1,
            component: 'Button',
            variant: { size: 'small' },
            type: 'component',
            node: 'action',
            comment: 'Align the action',
          },
        ],
      },
    ],
  });
});

test('lists states across pages and renders additions, removals and a root commit', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const colors = join(root, TOKENS);
  const tokens = JSON.parse(readFileSync(colors, 'utf8'));
  const background = tokens.color.background.$value;
  background.components = [0.9922, 0.9922, 0.9922];
  background.hex = '#fdfdfd';
  writeFileSync(colors, JSON.stringify(tokens));
  const token = commit(root, 'design: update a token');
  const file = join(root, OVERVIEW);
  const original = readFileSync(file, 'utf8');
  const page = JSON.parse(original);
  const state = page.states.find(({ id }: { id: string }) => id === 'OVERVIEW-ERROR');
  page.states = page.states.filter(({ id }: { id: string }) => id !== state.id);
  writeFileSync(file, JSON.stringify(page));
  const removed = commit(root, 'design: remove a state');
  writeFileSync(file, original);
  const added = commit(root, 'design: add a state');
  const { detail, draw } = await open(root);
  const changed = await json(detail(token));
  expect(changed).toMatchObject({
    parent: first,
    commit: token,
    subject: 'design: update a token',
    date: git(root, 'show', '-s', '--format=%cI', token),
    undo: { offered: true, enabled: true },
    more: 0,
    viewports: { before: {}, after: {} },
  });
  expect(changed.states).toEqual(
    expect.arrayContaining(
      ['OVERVIEW', 'NOTES-LIST', 'SETTINGS'].map((id) =>
        expect.objectContaining({ id, status: 'changed' }),
      ),
    ),
  );
  expect((await json(detail(removed))).states).toContainEqual({
    id: state.id,
    label: state.label,
    status: 'removed',
  });
  expect(await drawing(draw(removed, 'after', state.id))).toContain('No later version');
  expect(await drawing(draw(removed, 'before', state.id))).toContain(
    `data-studio-state="${state.id}"`,
  );
  expect((await json(detail(added))).states).toContainEqual({
    id: state.id,
    label: state.label,
    status: 'added',
  });
  expect(await drawing(draw(added, 'before', state.id))).toContain('No earlier version');
  expect(await drawing(draw(added, 'after', state.id))).toContain(
    `data-studio-state="${state.id}"`,
  );
  const initial = await json(detail(first));
  expect(initial.parent).toBeNull();
  expect(initial.states).toHaveLength(21);
  for (const { id, status } of initial.states) {
    expect(status).toBe('added');
    expect(await drawing(draw(first, 'before', id))).toContain('No earlier version');
  }
});

test('caps the dependency comparison at 24 states and reports the remainder', async () => {
  const root = demo();
  const file = join(root, OVERVIEW);
  const page = JSON.parse(readFileSync(file, 'utf8'));
  for (let i = 0; i < 10; i++) {
    page.states.push({ ...page.states[0], id: `OVERVIEW-EXTRA-${i}`, label: `Extra ${i}` });
  }
  writeFileSync(file, JSON.stringify(page));
  const first = commit(root, 'design: many states');
  const { detail } = await open(root);
  const result = await json(detail(first));
  expect(result.states).toHaveLength(24);
  expect(new Set(result.states.map(({ id }: { id: string }) => id)).size).toBe(24);
  expect(result.more).toBe(7);
});

test('draws model errors and worker failures as documents', async () => {
  const root = demo();
  commit(root, 'design: baseline');
  writeFileSync(join(root, OVERVIEW), '{invalid');
  const invalid = commit(root, 'design: invalid page');
  const { draw } = await open(root);
  expect(await drawing(draw(invalid, 'after'), 409)).toContain(`Could not draw: ${OVERVIEW}`);
  const render = vi
    .spyOn(KitWorker.prototype, 'render')
    .mockRejectedValueOnce(new Error('a render exceeded 10000 ms'));
  expect(await drawing(draw(invalid, 'before'), 500)).toContain(
    'Could not draw: a render exceeded 10000 ms',
  );
  expect(await drawing(draw(invalid, 'before'))).toContain('data-studio-state="OVERVIEW"');
  expect(render).toHaveBeenCalledTimes(2);
});

test.each(['rejects', 'succeeds'] as const)(
  'drops the previous commit draw when it %s after the owner selects another commit',
  async (outcome) => {
    const root = demo();
    const first = commit(root, 'design: baseline');
    change(root, OVERVIEW, 'Storage used', 'Space used');
    const second = commit(root, 'design: rename storage label');
    const history = new History(root);
    const url = new URL('http://localhost/?viewport=375&theme=dark');
    const draw = (commit: string, signal: AbortSignal) =>
      history.draw(commit, 'after', 'state:OVERVIEW', url, signal);
    let start = () => {};
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let resume = () => {};
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const previous = new AbortController();
    const render = KitWorker.prototype.render;
    vi.spyOn(KitWorker.prototype, 'render').mockImplementationOnce(async function (
      this: KitWorker,
      job,
    ) {
      start();
      await paused;
      if (outcome === 'rejects') previous.signal.throwIfAborted();
      return render.call(this, job);
    });

    const pending = draw(first, previous.signal);
    try {
      await started;
      previous.abort();
      const current = await draw(second, new AbortController().signal);
      expect(current).toMatchObject({ status: 200, html: expect.stringContaining('Space used') });
      resume();
      await expect(pending).resolves.toBeUndefined();
    } finally {
      resume();
      await pending;
      await history.close();
    }
  },
);

test('checks current branch membership before extracting commits, including cached commits', async () => {
  const root = demo();
  const parent = commit(root, 'initial design');
  git(root, 'switch', '-qc', 'other');
  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  const other = commit(root, 'design: on other branch');
  git(root, 'switch', '-qc', 'current', parent);
  change(root, OVERVIEW, 'Storage used', 'Used space');
  const listed = commit(root, 'design: on current branch');
  const { detail, draw, get } = await open(root);
  const extract = vi.spyOn(iterationGit, 'extractDesign');
  for (const id of [other, parent, 'not-a-hash']) {
    expect(await json(detail(id), 404)).toMatchObject({ error: { code: 'unknown-commit' } });
    expect(await drawing(draw(id, 'after'), 404)).toContain('Unknown design commit');
    expect(
      await json(get(`/api/design-font?commit=${id}&side=after&path=f.woff2`), 404),
    ).toMatchObject({ error: { code: 'unknown-commit' } });
  }
  expect(extract).not.toHaveBeenCalled();
  expect((await json(detail(listed))).parent).toBe(parent);
  expect(await drawing(draw(listed, 'before'))).toContain('Storage used');
  expect(extract.mock.calls.map(([, source]) => source)).toEqual(
    expect.arrayContaining([{ commit: parent }, { commit: listed }]),
  );
  extract.mockClear();
  git(root, 'switch', '-q', 'other');
  expect(await drawing(draw(listed, 'after'), 404)).toContain('Unknown design commit');
  expect(extract).not.toHaveBeenCalled();
});

test('shares the design log across draws and refreshes it when HEAD changes', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const { detail, draw, get } = await open(root);
  const commands = vi.spyOn(iterationGit, 'git');
  const logs = () => commands.mock.calls.filter(([, args]) => args[0] === 'log');

  await Promise.all(Array.from({ length: 4 }, () => drawing(draw(first, 'after'))));
  await json(detail(first));
  expect((await get(`/api/design-font?commit=${first}&side=after&path=f.woff2`)).status).toBe(404);
  expect(
    (await json(get('/api/history'))).entries.map(({ commit }: { commit: string }) => commit),
  ).toEqual([first]);
  expect(logs()).toHaveLength(1);

  git(root, 'switch', '-qc', 'same-tip');
  await json(get('/api/history'));
  expect(logs()).toHaveLength(2);

  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  const second = commit(root, 'design: update overview');
  const { entries } = await json(get('/api/history'));
  expect(entries.map(({ commit }: { commit: string }) => commit)).toEqual([second, first]);
  expect(logs()).toHaveLength(3);

  git(root, 'reset', '-q', first);
  await drawing(draw(second, 'after'), 404);
  expect(logs()).toHaveLength(4);
});

test('discards a listing if HEAD moves while it loads and retries failed logs', async () => {
  const root = demo();
  commit(root, 'design: baseline');
  const { get } = await open(root);
  let resume = () => {};
  const pause = new Promise<void>((done) => {
    resume = done;
  });
  const run = iterationGit.git;
  let firstLog = true;
  const commands = vi.spyOn(iterationGit, 'git').mockImplementation(async (...args) => {
    if (args[1][0] === 'log' && firstLog) {
      firstLog = false;
      await pause;
    }
    return run(...args);
  });
  const pending = get('/api/history');
  try {
    await expect.poll(() => firstLog).toBe(false);
    change(root, OVERVIEW, 'Storage used', 'Space remaining');
    const second = commit(root, 'design: update overview');
    resume();
    expect((await json(pending)).entries[0].commit).toBe(second);

    git(root, 'switch', '-qc', 'retry-log');
    let failed = false;
    commands.mockImplementation(async (...args) => {
      if (args[1][0] === 'log' && !failed) {
        failed = true;
        throw new Error('injected git log failure');
      }
      return run(...args);
    });
    expect(await json(get('/api/history'), 500)).toMatchObject({
      error: { code: 'git', message: 'injected git log failure' },
    });
    expect((await json(get('/api/history'))).entries[0].commit).toBe(second);
  } finally {
    resume();
    await pending.catch(() => undefined);
  }
});

test('serves historical fonts for the requested side and enforces authentication and methods', async () => {
  const root = demo();
  const name = 'nested/Test Font.woff2';
  const font = join(root, 'design/fonts', name);
  mkdirSync(join(root, 'design/fonts/nested'), { recursive: true });
  writeFileSync(font, 'before font');
  const typeTokens = join(root, 'design/tokens/type.json');
  const typography = JSON.parse(readFileSync(typeTokens, 'utf8'));
  typography.type.family.sans.$extensions = { studio: { fontFiles: { 400: name } } };
  writeFileSync(typeTokens, JSON.stringify(typography));
  const first = commit(root, 'design: baseline');
  writeFileSync(font, 'after font');
  const second = commit(root, 'design: font update');
  const { studio, draw, get } = await open(root);
  const query = (commit: string, side: string, path = name) =>
    `/api/design-font?${new URLSearchParams({ commit, side, path })}`;
  for (const [side, body] of [
    ['before', 'before font'],
    ['after', 'after font'],
  ] as const) {
    const reply = await get(query(second, side));
    expect(reply).toMatchObject({ status: 200, body, headers: { 'content-type': 'font/woff2' } });
    expect(await drawing(draw(second, side))).toContain(query(second, side));
  }
  expect((await get(query(first, 'before'))).status).toBe(404);
  expect((await get(query(second, 'elsewhere'))).status).toBe(400);
  expect((await get(query(second, 'before', '../Test Font.woff2'))).status).toBe(400);

  for (const path of [
    '/api/history',
    `/api/history/commit?commit=${first}`,
    `/draw/history/${first}/after/state%3AOVERVIEW`,
    query(first, 'after'),
  ]) {
    expect((await http(studio.port, { path })).status).toBe(401);
    expect((await http(studio.port, { path, headers: agent(studio) })).status).toBe(200);
  }
  expect(await get(UNDO)).toMatchObject({ status: 405, headers: { allow: 'POST' } });
  const { origin: _origin, ...cookie } = owner(studio);
  expect((await postJson(studio.port, UNDO, cookie, { commit: first })).status).toBe(403);
  expect((await postJson(studio.port, UNDO, agent(studio), { commit: first })).status).toBe(401);
  for (const body of [
    { commit: first, extra: true },
    { commit: `${first}\n` },
    { commit: null },
    { commit: 'a'.repeat(64) },
  ]) {
    expect(await json(postJson(studio.port, UNDO, owner(studio), body), 400)).toMatchObject({
      error: { code: 'invalid-argument' },
    });
  }
});

test('rejects invalid history font parameters and unlisted commits', async () => {
  const root = demo();
  const listed = commit(root, 'design: baseline');
  writeFileSync(join(root, 'design/note.txt'), 'ordinary update');
  const unlisted = commit(root, 'ordinary update');
  const { get } = await open(root);
  const font = (overrides: Record<string, string>) =>
    get(
      `/api/design-font?${new URLSearchParams({
        commit: listed,
        side: 'after',
        path: 'nested/font.woff2',
        ...overrides,
      })}`,
    );

  for (const parameters of [
    { iteration: '1' },
    { side: 'during' },
    ...[
      'nested//font.woff2',
      'nested/./font.woff2',
      'nested/../font.woff2',
      'nested\\font.woff2',
      'nested/\u0001font.woff2',
    ].map((path) => ({ path })),
  ]) {
    expect(await json(font(parameters), 400)).toMatchObject({
      error: { code: 'invalid-argument' },
    });
  }
  expect(await json(font({ commit: unlisted }), 404)).toMatchObject({
    error: { code: 'unknown-commit' },
  });
});

test('undo creates one revert, publishes its HEAD, and offers no undo on the revert', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  const target = commit(root, 'design: change overview');
  const { studio, undo, get, detail } = await open(root);
  const feed = await sse(studio.port, '/api/stream', owner(studio));
  const hasHead =
    (revision: string) =>
    ({ event, data }: { event: string; data: unknown }) =>
      event === 'snapshot' && (data as Snapshot).revision?.head === revision;
  try {
    await feed.wait(hasHead(target));
    const events = [...studio.bridge.store.events];
    const { commit: revert } = await json(undo(target));
    expect(revert).toBe(head(root));
    expect(git(root, 'rev-list', '--count', `${target}..HEAD`)).toBe('1');
    expect(git(root, 'rev-parse', 'HEAD^')).toBe(target);
    expect(git(root, 'diff', '--name-only', first, 'HEAD')).toBe('');
    await feed.wait(hasHead(revert));
    expect(studio.bridge.store.events).toEqual(events);
    expect((await json(get('/api/history'))).entries[0]).toMatchObject({
      commit: revert,
      kind: 'revert',
      iteration: null,
    });
    expect((await json(detail(revert))).undo).toEqual({ offered: false });
    expect(await json(undo(revert), 409)).toMatchObject({ error: { code: 'not-undoable' } });
  } finally {
    feed.close();
  }
});

test('disables undo during an open iteration', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const { studio, undo, detail } = await open(root, true);
  await plan(studio);
  const reason = 'Undo is unavailable while an iteration runs.';
  expect((await json(detail(first))).undo).toEqual({ offered: true, enabled: false, reason });
  expect(await json(undo(first), 409)).toEqual({
    error: {
      code: 'undo-unavailable',
      message: reason,
    },
  });
  expect(head(root)).toBe(first);
});

test('a conflicting undo leaves HEAD, index, status and design bytes alone', async () => {
  const root = demo();
  commit(root, 'design: baseline');
  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  const target = commit(root, 'design: edit overview');
  change(root, OVERVIEW, 'Space remaining', 'Used space');
  commit(root, 'design: edit the same text');
  const { undo } = await open(root);
  const checkout = () => ({
    head: head(root),
    index: git(root, 'write-tree'),
    status: git(root, 'status', '--porcelain'),
    file: readFileSync(join(root, OVERVIEW)),
  });
  const before = checkout();
  expect(await json(undo(target), 409)).toEqual({
    error: {
      code: 'undo-conflict',
      message: 'Undo conflicts with later changes. Nothing was changed.',
      files: [OVERVIEW],
    },
  });
  expect(checkout()).toEqual(before);
});

test('a second Undo returns 409 and leaves the checkout unchanged', async () => {
  const root = demo();
  commit(root, 'design: baseline');
  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  const target = commit(root, 'design: edit overview');
  const { undo, detail } = await open(root);
  const { commit: revert } = await json(undo(target));
  expect((await json(detail(target))).undo).toEqual({ offered: true, enabled: true });

  const checkout = () => ({
    head: head(root),
    index: git(root, 'write-tree'),
    status: git(root, 'status', '--porcelain'),
    file: readFileSync(join(root, OVERVIEW)),
    revertHead: existsSync(join(root, '.git/REVERT_HEAD')),
    sequencer: existsSync(join(root, '.git/sequencer')),
  });
  const before = checkout();
  expect(before).toMatchObject({ head: revert, status: '', revertHead: false, sequencer: false });

  expect(await json(undo(target), 409)).toEqual({
    error: {
      code: 'undo-empty',
      message: 'This commit is already undone. Nothing was changed.',
    },
  });
  expect(checkout()).toEqual(before);
});

test('undo waits for an in-flight accept to write its commit and reset the index', async () => {
  const root = demo();
  commit(root, 'design: baseline');
  writeFileSync(join(root, 'design/note.txt'), 'Temporary note');
  const target = commit(root, 'design: add note');
  const { studio, get, undo } = await open(root, true);
  const { iteration } = await plan(studio);
  change(root, OVERVIEW, 'Storage used', 'Space remaining');
  await json(
    postJson(studio.port, '/agent/ready', agent(studio), { iteration, summary: 'New text' }),
  );
  const { snapshot } = (await json(get('/api/state'))).iteration;

  let resume = () => {};
  const pause = new Promise<void>((done) => {
    resume = done;
  });
  const acceptDesign = iterationGit.acceptDesign;
  const held = vi.spyOn(iterationGit, 'acceptDesign').mockImplementationOnce(async (...args) => {
    await pause;
    return acceptDesign(...args);
  });
  const revert = vi.spyOn(historyGit, 'undoCommit');
  const request = vi.spyOn(studio.bridge, 'undoDesignCommit');
  const pendingAccept = postJson(studio.port, '/api/iteration/accept', owner(studio), {
    iteration,
    snapshot,
  });
  let pendingUndo: Promise<Reply> | undefined;
  try {
    await expect.poll(() => held.mock.calls.length).toBe(1);
    pendingUndo = undo(target);
    await expect.poll(() => request.mock.calls.length).toBe(1);
    expect(revert).not.toHaveBeenCalled();
    expect(head(root)).toBe(target);
    resume();
    expect(await json(pendingAccept)).toEqual({ applied: true });
    const undone = await json(pendingUndo);
    expect(head(root)).toBe(undone.commit);
    expect(git(root, 'show', '-s', '--format=%s', 'HEAD^')).toBe('design: New text');
    expect(git(root, 'status', '--porcelain')).toBe('');
  } finally {
    resume();
    await Promise.allSettled([pendingAccept, pendingUndo]);
  }
});

test('shares extraction across requests, removes stale and partial directories, and cleans up on close', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const dir = join(root, HISTORY);
  const cached = join(dir, first);
  mkdirSync(join(dir, 'stale'), { recursive: true });
  const { studio, draw } = await open(root);
  expect(existsSync(dir)).toBe(false);

  const extract = vi
    .spyOn(iterationGit, 'extractDesign')
    .mockImplementationOnce(async (_, __, dest) => {
      writeFileSync(join(dest, 'partial'), 'partial');
      throw new Error('injected extraction failure');
    });
  expect(await drawing(draw(first, 'after'), 500)).toContain(
    'Could not draw: injected extraction failure',
  );
  expect(existsSync(cached)).toBe(false);

  mkdirSync(cached);
  writeFileSync(join(cached, 'stale'), 'incomplete extraction');
  const draws = [draw(first, 'after'), draw(first, 'after')];
  for (const reply of await Promise.all(draws)) expect(reply.status, reply.body).toBe(200);
  expect(extract).toHaveBeenCalledTimes(2);
  expect(existsSync(join(cached, '.complete'))).toBe(true);
  expect(existsSync(join(cached, 'stale'))).toBe(false);
  await drawing(draw(first, 'after'));
  expect(extract).toHaveBeenCalledTimes(2);
  await studio.close();
  expect(existsSync(dir)).toBe(false);
});

test('closing during extraction removes the partial design before any history render starts', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const dir = join(root, HISTORY);
  const { studio, draw } = await open(root);
  const extract = vi.spyOn(iterationGit, 'extractDesign').mockImplementationOnce(
    (_root, _source, dest, { signal }) =>
      new Promise((_resolve, reject) => {
        writeFileSync(join(dest, 'partial'), 'partial');
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const render = vi.spyOn(KitWorker.prototype, 'render');
  const pending = draw(first, 'after').catch(() => undefined);
  await expect.poll(() => extract.mock.calls.length).toBe(1);
  expect(existsSync(join(dir, first, 'partial'))).toBe(true);
  await studio.close();
  await pending;
  expect(render).not.toHaveBeenCalled();
  expect(existsSync(dir)).toBe(false);
});

test('evicts the least recently used idle design and preserves an active render', async () => {
  const root = demo();
  const commits = [commit(root, 'design: baseline')];
  for (let i = 1; i < 5; i++) {
    writeFileSync(join(root, 'design/note.txt'), String(i));
    commits.push(commit(root, `design: note ${i}`));
  }
  const { get, draw } = await open(root);
  const close = vi.spyOn(KitWorker.prototype, 'close');
  const [active, recent, oldestIdle, fourth, next] = commits as [
    string,
    string,
    string,
    string,
    string,
  ];
  const touch = async (sha: string) => {
    expect((await get(`/api/design-font?commit=${sha}&side=after&path=missing.woff2`)).status).toBe(
      404,
    );
  };
  let resume = () => {};
  const pause = new Promise<void>((done) => {
    resume = done;
  });
  const renderWorker = KitWorker.prototype.render;
  const render = vi.spyOn(KitWorker.prototype, 'render').mockImplementationOnce(async function (
    this: KitWorker,
    job,
  ) {
    const result = await renderWorker.call(this, job);
    await pause;
    return result;
  });
  const pending = draw(active, 'after');
  try {
    await expect.poll(() => render.mock.calls.length).toBe(1);
    await touch(recent);
    await drawing(draw(oldestIdle, 'after'));
    await touch(fourth);
    await touch(recent); // Refresh recency so eviction order differs from insertion order.
    await touch(next);

    expect(close.mock.contexts).toEqual([render.mock.contexts[1]]);
    expect(readdirSync(join(root, HISTORY)).sort()).toEqual([active, recent, fourth, next].sort());
    resume();
    await drawing(pending);
  } finally {
    resume();
    await pending.catch(() => undefined);
  }
});

test('evicts a rejected extraction without reporting it again at shutdown', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const later = [];
  for (let i = 1; i <= 4; i++) {
    writeFileSync(join(root, 'design/note.txt'), String(i));
    later.push(commit(root, `design: note ${i}`));
  }
  const history = new History(root);
  // biome-ignore lint/complexity/useLiteralKeys: Access the private cache to retain the failed slot for eviction.
  const cache = history['cache'];
  vi.spyOn(cache, 'delete').mockReturnValueOnce(false);
  const failure = new Error('injected extraction failure');
  vi.spyOn(iterationGit, 'extractDesign').mockRejectedValueOnce(failure);
  const font = (sha: string) => history.font(sha, 'after', 'missing.woff2');
  const dir = join(root, HISTORY);
  try {
    await expect(font(first)).rejects.toBe(failure);
    expect(cache.get(first)?.users).toBe(0);
    mkdirSync(join(dir, first), { recursive: true });

    for (const sha of later) await font(sha);
    expect(cache.has(first)).toBe(false);
    expect(existsSync(join(dir, first))).toBe(false);
    await expect(history.close()).resolves.toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  } finally {
    await history.close().catch(() => undefined);
  }
});

test('evicts a design whose worker close throws and reports the error at shutdown', async () => {
  const root = demo();
  const first = commit(root, 'design: baseline');
  const later = [];
  for (let i = 1; i <= 4; i++) {
    writeFileSync(join(root, 'design/note.txt'), String(i));
    later.push(commit(root, `design: note ${i}`));
  }
  const newest = later.pop() ?? '';
  const history = new History(root);
  const failure = new Error('worker close failed');
  const closeWorker = KitWorker.prototype.close;
  const close = vi.spyOn(KitWorker.prototype, 'close').mockImplementationOnce(function (
    this: KitWorker,
  ) {
    closeWorker.call(this);
    throw failure;
  });
  const draw = () =>
    history.draw(
      first,
      'after',
      'state:OVERVIEW',
      new URL('http://localhost/?viewport=375&theme=dark'),
      new AbortController().signal,
    );
  const font = (sha: string) => history.font(sha, 'after', 'missing.woff2');
  const dir = join(root, HISTORY);
  try {
    expect(await draw()).toMatchObject({ status: 200 });
    for (const sha of later) await font(sha);

    await expect(Promise.all([font(newest), font(newest)])).resolves.toEqual([
      undefined,
      undefined,
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, first))).toBe(false);
    expect(await draw()).toMatchObject({ status: 200 });
    expect(existsSync(join(dir, first, '.complete'))).toBe(true);

    await expect(history.close()).rejects.toBe(failure);
    expect(existsSync(dir)).toBe(false);
  } finally {
    await history.close().catch(() => undefined);
  }
});
