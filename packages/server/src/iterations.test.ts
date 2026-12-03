import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { type IterationOptions, type IterationResult, Iterations } from './iterations.js';
import { appendLine, readLines, Store } from './store.js';
import { cleanup, git, iterationRepo } from './test-support.js';

const opened: Iterations[] = [];
const data = (root: string) => join(root, 'design', '.studio');
const journal = (root: string) => join(data(root), 'iterations.jsonl');

function open(root: string, options?: IterationOptions) {
  const store = new Store(data(root));
  const iterations = new Iterations(root, store, options);
  opened.push(iterations);
  return { iterations, store };
}

function value<T>(result: IterationResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function write(root: string, path: string, text: string) {
  writeFileSync(join(root, path), text);
}

async function reviewed(root: string, iterations: Iterations): Promise<number> {
  const id = value(await iterations.plan({ request: 'Make the change', annotations: [3, 5] }));
  write(root, 'design/keep.txt', 'reviewed\n');
  value(await iterations.ready(id, 'Change the design'));
  return id;
}

afterEach(async () => {
  for (const iterations of opened.splice(0)) await iterations.close();
  await cleanup();
});

test('accepts only design, preserves outside staging, and ignores duplicate and wrong decisions', async () => {
  const root = iterationRepo();
  const baseline = git(root, 'rev-parse', 'HEAD');
  let stagedDesignAtAccept: string | undefined;
  const { iterations, store } = open(root, {
    onChange: () => {
      if (iterations.list()[0]?.outcome === 'accepted') {
        stagedDesignAtAccept ??= git(root, 'diff', '--cached', '--name-only', '--', 'design/');
      }
    },
  });
  const id = await reviewed(root, iterations);
  write(root, 'outside.txt', 'outside staged\n');
  git(root, 'add', 'outside.txt');
  expect(value(await iterations.accept(id + 1))).toEqual({ applied: false });
  const first = iterations.accept(id);
  expect(value(await iterations.accept(id))).toEqual({ applied: false });
  expect(value(await first)).toEqual({ applied: true });
  expect(value(await iterations.refuse(id))).toEqual({ applied: false });
  const head = git(root, 'rev-parse', 'refs/heads/iteration-test');
  expect(head).not.toBe(baseline);
  expect(git(root, 'show', '-s', '--format=%s', head)).toBe('design: Change the design');
  expect(git(root, 'diff', '--name-only', baseline, head)).toBe('design/keep.txt');
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('outside.txt');
  expect(stagedDesignAtAccept).toBe('');
  expect(git(root, 'diff', '--name-only', '--', 'design/')).toBe('');
  expect(iterations.list()).toMatchObject([{ id, outcome: 'accepted', commit: head }]);
  expect(store.events).toMatchObject([
    { iteration: id, payload: { outcome: 'accepted', commit: head } },
  ]);
});

test('settle waits for a Git task and returns at its deadline without aborting it', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = await reviewed(root, iterations);
  let completed = false;
  const accepting = iterations.accept(id).then((result) => {
    completed = true;
    return result;
  });
  await Promise.resolve(); // Let Accept start before shutdown closes the queue.
  const queued = iterations.refuse(id);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const deadline = iterations.settle(5);
    vi.advanceTimersByTime(5);
    await deadline;
    expect(completed).toBe(false);
  } finally {
    vi.useRealTimers();
  }
  await iterations.settle(3000);
  expect(completed).toBe(true);
  expect(value(await accepting)).toEqual({ applied: true });
  expect(await queued).toMatchObject({ error: { code: 'closed' } });
});

test('processes activity, ready and owner decisions in the order they arrive', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = value(await iterations.plan({ request: 'Change the design' }));
  write(root, 'design/keep.txt', 'reviewed\n');

  const results = await Promise.all([
    iterations.activity(id, { worker: 'page', file: 'design/keep.txt', state: 'passed' }),
    iterations.ready(id, 'Change the design'),
    iterations.accept(id),
    iterations.accept(id),
    iterations.plan({ request: 'Next change' }),
  ]);
  expect(results).toEqual([
    { ok: true, value: undefined },
    { ok: true, value: undefined },
    { ok: true, value: { applied: true } },
    { ok: true, value: { applied: false } },
    { ok: true, value: id + 1 },
  ]);
  expect(iterations.list()).toMatchObject([
    { id, outcome: 'accepted', activity: [{ state: 'passed' }] },
    { id: id + 1, outcome: 'planned' },
  ]);
});

test('processes Abandon after activity when the session has ended', async () => {
  const root = iterationRepo();
  const { iterations } = open(root, { sessionEnded: () => true });
  const id = value(await iterations.plan({ request: 'Change the design' }));
  write(root, 'design/keep.txt', 'draft\n');

  const [activity, abandon] = await Promise.all([iterations.activity(id), iterations.abandon(id)]);
  value(activity);
  expect(value(abandon)).toEqual({ applied: true });
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('baseline\n');
});

test('refuses new, changed, and deleted files and leaves ignored files alone', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = value(await iterations.plan({ request: 'Change design' }));
  write(root, 'design/keep.txt', 'changed\n');
  write(root, 'design/new.txt', 'new\n');
  write(root, 'design/staged.txt', 'staged\n');
  rmSync(join(root, 'design/studio.json'));
  git(root, 'add', 'design/staged.txt', 'design/studio.json');
  mkdirSync(join(root, 'design/ignored'));
  write(root, 'design/ignored/cache', 'cache');
  value(await iterations.ready(id, 'done'));
  expect(value(await iterations.refuse(id))).toEqual({ applied: true });
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('baseline\n');
  expect(readFileSync(join(root, 'design/ignored/cache'), 'utf8')).toBe('cache');
  expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');
  expect(iterations.list()).toMatchObject([{ outcome: 'refused' }]);
});

test('leaves a write during accepting out of the verified commit', async () => {
  const root = iterationRepo();
  const { iterations } = open(root, {
    onChange: () => {
      if (iterations.current?.outcome === 'accepting') write(root, 'design/keep.txt', 'later\n');
    },
  });
  const id = await reviewed(root, iterations);
  value(await iterations.accept(id));
  expect(git(root, 'show', 'HEAD:design/keep.txt')).toBe('reviewed');
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('later\n');
  expect(git(root, 'diff', '--name-only', '--', 'design/')).toBe('design/keep.txt');
  expect(await iterations.plan({ request: 'next' })).toMatchObject({ error: { code: 'dirty' } });
});

test('returns to ready on ref lock failure and can accept again', async () => {
  const root = iterationRepo();
  const lock = join(root, '.git/refs/heads/iteration-test.lock');
  const baseline = git(root, 'rev-parse', 'HEAD');
  let block = true;
  const { iterations } = open(root, {
    onChange: () => {
      if (block && iterations.current?.outcome === 'accepting') writeFileSync(lock, '');
    },
  });
  const id = await reviewed(root, iterations);
  expect(await iterations.accept(id)).toMatchObject({ error: { code: 'git' } });
  expect(iterations.current?.outcome).toBe('ready');
  expect(iterations.error?.message).toContain('update-ref');
  expect(git(root, 'rev-parse', 'HEAD')).toBe(baseline);
  rmSync(lock);
  block = false;
  value(await iterations.accept(id));
  expect(iterations.list()[0]?.outcome).toBe('accepted');
});

test('warns when the index cannot reset after a successful Accept', async () => {
  const root = iterationRepo();
  const lock = join(root, '.git/index.lock');
  const { iterations } = open(root, {
    onChange: () => {
      if (iterations.current?.outcome === 'accepting') writeFileSync(lock, '');
    },
  });
  value(await iterations.accept(await reviewed(root, iterations)));
  expect(iterations.list()[0]?.outcome).toBe('accepted');
  expect(iterations.warning).toContain('git reset -q -- design/');
  expect(git(root, 'show', 'HEAD:design/keep.txt')).toBe('reviewed');
  await iterations.close();
  const { iterations: reopened } = open(root);
  expect(reopened.warning).toBe(iterations.warning);
});

test('retries a partially completed Refuse after reopening without comparing the snapshot', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = value(await iterations.plan({ request: 'Change design' }));
  write(root, 'design/keep.txt', 'reviewed\n');
  const blocked = join(root, 'design/blocked');
  mkdirSync(blocked);
  writeFileSync(join(blocked, 'new.txt'), 'new');
  value(await iterations.ready(id, 'again'));
  git(root, 'config', 'clean.requireForce', 'invalid');
  expect(await iterations.refuse(id)).toMatchObject({ error: { code: 'git' } });
  expect(iterations.current?.outcome).toBe('refusing');
  expect(iterations.error?.message).toContain('git clean');
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('baseline\n');
  git(root, 'config', '--unset', 'clean.requireForce');
  await iterations.close();
  const { iterations: reopened, store } = open(root);
  await reopened.resumed;
  expect(reopened.current?.outcome).toBe('refusing');
  expect(reopened.error?.message).toContain('git clean');
  git(root, 'switch', '-qc', 'another');
  expect(await reopened.retry(id)).toMatchObject({ error: { code: 'changed-since-review' } });
  expect(existsSync(blocked)).toBe(true);
  git(root, 'switch', '-q', 'iteration-test');
  expect(value(await reopened.retry(id))).toEqual({ applied: true });
  expect(existsSync(blocked)).toBe(false);
  expect(store.events.filter((event) => event.payload.outcome === 'refused')).toHaveLength(1);
});

test('records retry comments and abandons a failed iteration by restoring it', async () => {
  const root = iterationRepo();
  const { iterations, store } = open(root);
  const id = value(await iterations.plan({ request: 'Initial request' }));
  value(await iterations.activity(id));
  expect(iterations.current?.outcome).toBe('working');
  value(await iterations.failed(id, 'blocked'));
  expect(value(await iterations.retry(id, 'Try again'))).toEqual({ applied: true });
  expect(iterations.current).toMatchObject({
    outcome: 'working',
    request: 'Initial request\n\nTry again',
  });
  expect(store.events).toMatchObject([
    { kind: 'iteration', iteration: id, payload: { outcome: 'retry', text: 'Try again' } },
  ]);
  write(root, 'design/keep.txt', 'half done');
  value(await iterations.failed(id, 'still blocked'));
  expect(value(await iterations.abandon(id))).toEqual({ applied: true });
  expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');
  expect(iterations.list()[0]?.outcome).toBe('abandoned');
});

test('allows Abandon after session end and leaves design untouched when the branch or design HEAD moved', async () => {
  const root = iterationRepo();
  let ended = false;
  const { iterations } = open(root, { sessionEnded: () => ended });
  const first = value(await iterations.plan({ request: 'First' }));
  write(root, 'design/keep.txt', 'draft');
  value(await iterations.designChanged());
  expect(iterations.current?.outcome).toBe('working');
  expect(value(await iterations.abandon(first))).toEqual({ applied: false });
  ended = true;
  expect(value(await iterations.abandon(first))).toEqual({ applied: true });
  expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');

  ended = false;
  const second = await reviewed(root, iterations);
  git(root, 'switch', '-qc', 'another');
  expect(value(await iterations.abandon(second))).toEqual({ applied: true });
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('reviewed\n');

  git(root, 'restore', '--', 'design/');
  const third = await reviewed(root, iterations);
  git(root, 'add', 'design/');
  git(root, 'commit', '-qm', 'external design commit');
  const external = git(root, 'rev-parse', 'HEAD');
  write(root, 'design/keep.txt', 'later work');
  expect(value(await iterations.abandon(third))).toEqual({ applied: true });
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('later work');
  expect(git(root, 'rev-parse', 'HEAD')).toBe(external);
});

test('invalidates a changed review by watcher or decision, then accepts after another ready', async () => {
  const root = iterationRepo();
  const { iterations, store } = open(root);
  const id = await reviewed(root, iterations);
  write(root, 'design/keep.txt', 'after ready\n');
  expect(await iterations.designChanged()).toMatchObject({
    error: { code: 'changed-since-review' },
  });
  expect(iterations.current?.outcome).toBe('working');
  expect(value(await iterations.accept(id))).toEqual({ applied: false });
  value(await iterations.ready(id, 'second review'));
  write(root, 'design/keep.txt', 'after second ready\n');
  expect(await iterations.accept(id)).toMatchObject({ error: { code: 'changed-since-review' } });
  expect(iterations.current?.outcome).toBe('working');
  expect(store.events).toHaveLength(2);
  expect(store.events[0]).toMatchObject({
    iteration: id,
    payload: { message: 'design/ changed since review' },
  });
  value(await iterations.ready(id, 'third review'));
  value(await iterations.accept(id));
  expect(git(root, 'show', 'HEAD:design/keep.txt')).toBe('after second ready');
});

test('accepts a commit outside design made during the iteration', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = await reviewed(root, iterations);
  write(root, 'outside.txt', 'external change\n');
  git(root, 'commit', '-qm', 'external', '--', 'outside.txt');
  const external = git(root, 'rev-parse', 'HEAD');
  value(await iterations.accept(id));
  expect(git(root, 'rev-parse', 'HEAD^')).toBe(external);
  expect(git(root, 'show', 'HEAD:outside.txt')).toBe('external change');
});

test('keeps private iteration logs out of a snapshot when design ignore rules are removed', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = value(await iterations.plan({ request: 'Remove ignore rules' }));
  rmSync(join(root, 'design/.gitignore'));
  value(await iterations.ready(id, 'Remove ignore rules'));
  value(await iterations.accept(id));
  expect(git(root, 'diff', '--name-only', 'HEAD^', 'HEAD')).toBe('design/.gitignore');
  expect(existsSync(join(data(root), 'iterations.jsonl'))).toBe(true);
});

test('reports busy and dirty, supports Commit and Discard, and accepts an unchanged review', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  write(root, 'design/keep.txt', 'commit me');
  expect(await iterations.plan({ request: 'blocked' })).toMatchObject({ error: { code: 'dirty' } });
  expect(value(await iterations.commitBaseline()).commit).toBe(git(root, 'rev-parse', 'HEAD'));
  expect(git(root, 'show', '-s', '--format=%s')).toBe('design: baseline');
  write(root, 'design/keep.txt', 'discard me');
  value(await iterations.discard());
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('commit me');
  const head = git(root, 'rev-parse', 'HEAD');
  const id = value(await iterations.plan({ request: 'unchanged' }));
  expect(await iterations.plan({ request: 'busy' })).toMatchObject({ error: { code: 'busy' } });
  expect(await iterations.commitBaseline()).toMatchObject({ error: { code: 'busy' } });
  value(await iterations.ready(id, 'unchanged'));
  value(await iterations.accept(id));
  expect(iterations.list()[0]?.commit).toBeUndefined();
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
});

test('persists exact record fields, restores an open review, and loads the terminal outcome', async () => {
  const root = iterationRepo();
  const clock = new Date('2026-12-02T10:00:00Z');
  const { iterations } = open(root, { now: () => clock });
  const id = await reviewed(root, iterations);
  const ready = iterations.current;
  await iterations.close();
  const { iterations: reopened } = open(root);
  value(await reopened.resumed);
  expect(reopened.current).toEqual(ready);
  value(await reopened.accept(id));
  await reopened.close();

  const { iterations: again, store } = open(root);
  value(await again.resumed);
  expect(again.current).toBeNull();
  const records = readFileSync(join(data(root), 'iterations.jsonl'), 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(records.map((record) => record.outcome)).toEqual([
    'planned',
    'ready',
    'accepting',
    'accepted',
  ]);
  expect(records.at(-1)).toEqual({
    id,
    request: 'Make the change',
    annotations: [3, 5],
    branch: 'iteration-test',
    baseline: git(root, 'rev-parse', 'HEAD^'),
    feature: null,
    started: clock.toISOString(),
    ready: clock.toISOString(),
    summary: 'Change the design',
    snapshot: git(root, 'rev-parse', 'HEAD:design'),
    outcome: 'accepted',
    ended: expect.any(String),
    commit: git(root, 'rev-parse', 'HEAD'),
  });
  expect(again.list()).toEqual([records.at(-1)]);
  expect(store.events.map((event) => event.id)).toEqual([1]);
});

test.each([
  ['{"active":"orders","queued":"customers"}', 'orders'],
  ['{"active":""}', null],
  ['{"active":3}', null],
  ['null', null],
  ['{', null],
])('captures the active feature at plan from %s', async (state, feature) => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const file = 'design/.studio/state.json';
  write(root, file, state);
  const id = value(await iterations.plan({ request: 'Change the design' }));
  write(root, file, '{"active":"another"}');
  value(await iterations.activity(id));
  expect(readLines(journal(root))).toMatchObject([
    { id, feature, outcome: 'planned' },
    { id, feature, outcome: 'working' },
  ]);
});

test.for(['symlink', 'FIFO', 'directory'])(
  'plans with no active feature when state.json is a %s',
  async (kind, { skip }) => {
    const root = iterationRepo();
    const { iterations } = open(root);
    const state = join(data(root), 'state.json');
    if (kind === 'symlink') {
      const target = join(data(root), 'actual-state.json');
      writeFileSync(target, '{"active":"orders"}');
      symlinkSync(target, state);
    } else if (kind === 'FIFO') {
      try {
        execFileSync('mkfifo', [state], { stdio: 'ignore' });
      } catch {
        skip('mkfifo could not create the FIFO');
        return;
      }
    } else {
      mkdirSync(state);
    }

    const id = value(await iterations.plan({ request: 'Change the design' }));
    expect(iterations.current).toMatchObject({ id, feature: null });
  },
);

test.each(['planned', 'working', undefined, 'unknown'])(
  'restores %s as interrupted and allows Abandon',
  async (state) => {
    const root = iterationRepo();
    const { iterations } = open(root);
    const id = value(await iterations.plan({ request: 'Change the design' }));
    write(root, 'design/keep.txt', 'draft');
    if (state === 'working') value(await iterations.activity(id));
    await iterations.close();
    if (state === undefined || state === 'unknown') {
      const { feature: _feature, ...record } = iterations.current ?? {};
      write(
        root,
        'design/.studio/iterations.jsonl',
        `${JSON.stringify({ ...record, outcome: state, extra: true })}\n`,
      );
    }

    const { iterations: reopened, store } = open(root);
    value(await reopened.resumed);
    const recovered = { id, outcome: 'failed', summary: 'interrupted', feature: null };
    expect(reopened.current).toMatchObject(recovered);
    expect(reopened.restored).toBe(true);
    expect(readLines(journal(root)).at(-1)).toMatchObject(recovered);
    expect(store.events).toEqual([]);
    expect(value(await reopened.abandon(id))).toEqual({ applied: true });
    expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');
  },
);

test('preserves a failed iteration and lets a restored iteration retry', async () => {
  const root = iterationRepo();
  const { iterations } = open(root);
  const id = value(await iterations.plan({ request: 'Change the design' }));
  value(await iterations.failed(id, 'Check failed'));
  const failed = iterations.current;
  await iterations.close();

  const { iterations: reopened } = open(root);
  value(await reopened.resumed);
  expect(reopened.current).toEqual(failed);
  expect(value(await reopened.retry(id))).toEqual({ applied: true });
  value(await reopened.resume());
  expect(reopened.current?.outcome).toBe('working');
});

test.each(['accept', 'refuse'] as const)(
  'checks the snapshot on restored review %s',
  async (action) => {
    const root = iterationRepo();
    const { iterations } = open(root);
    const id = await reviewed(root, iterations);
    const ready = iterations.current;
    const head = git(root, 'rev-parse', 'HEAD');
    await iterations.close();

    const { iterations: reopened } = open(root);
    value(await reopened.resumed);
    expect(reopened.current).toEqual(ready);
    write(root, 'design/keep.txt', 'changed after review');
    expect(await reopened[action](id, ready?.snapshot)).toMatchObject({
      error: { code: 'changed-since-review' },
    });
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('changed after review');
  },
);

async function acceptIntent(root: string) {
  const { iterations } = open(root);
  const id = await reviewed(root, iterations);
  const ready = iterations.current;
  await iterations.close();
  const head = git(root, 'rev-parse', 'HEAD');
  const branch = git(root, 'branch', '--show-current');
  git(root, 'add', 'design/keep.txt');
  const commit = git(
    root,
    'commit-tree',
    git(root, 'write-tree'),
    '-p',
    head,
    '-m',
    'design: reviewed',
  );
  git(root, 'reset', '-q', '--', 'design/');
  appendLine(journal(root), `${JSON.stringify({ ...ready, outcome: 'accepting' })}\n`);
  const operation = { type: 'accept', id, revision: 3, intent: { branch, head, commit } };
  appendLine(join(data(root), 'iteration-operations.jsonl'), `${JSON.stringify(operation)}\n`);
  return { id, head, branch, commit };
}

test.each(['tip', 'ancestor'])(
  'resets the design index for an accepted commit at the %s',
  async (position) => {
    const root = iterationRepo();
    const { id, head, branch, commit } = await acceptIntent(root);
    git(root, 'update-ref', `refs/heads/${branch}`, commit, head);
    if (position === 'ancestor') {
      write(root, 'outside.txt', 'new outside commit');
      git(root, 'commit', '-qm', 'outside change', '--', 'outside.txt');
    }
    write(root, 'outside.txt', 'staged outside change');
    git(root, 'add', 'outside.txt');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('design/keep.txt\noutside.txt');
    const tip = git(root, 'rev-parse', 'HEAD');
    let stagedAtAccept: string | undefined;
    const { iterations, store } = open(root, {
      onChange: () => {
        if (iterations.list()[0]?.outcome === 'accepted') {
          stagedAtAccept ??= git(root, 'diff', '--cached', '--name-only');
        }
      },
    });
    value(await iterations.resumed);
    expect(iterations.current).toBeNull();
    expect(iterations.warning).toBeUndefined();
    expect(stagedAtAccept).toBe('outside.txt');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(tip);
    expect(readLines(journal(root)).at(-1)).toMatchObject({ id, outcome: 'accepted', commit });
    expect(store.events).toMatchObject([
      { iteration: id, payload: { outcome: 'accepted', commit } },
    ]);
  },
);

test('restores a recorded but unreachable Accept as ready', async () => {
  const root = iterationRepo();
  const { id, head } = await acceptIntent(root);
  const { iterations } = open(root);
  await iterations.resumed;
  expect(iterations.current).toMatchObject({ id, outcome: 'ready' });
  expect(iterations.restored).toBe(true);
  expect(iterations.error?.message).toContain('interrupted');
  expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
  expect(value(await iterations.accept(id))).toEqual({ applied: true });
});

test('recovers an Accept whose ref moved while the terminal record could not be written', async () => {
  const root = iterationRepo();
  const file = join(data(root), 'iterations.jsonl');
  const backup = `${file}.backup`;
  const { iterations } = open(root, {
    onChange: () => {
      if (iterations.current?.outcome !== 'accepting' || existsSync(backup)) return;
      renameSync(file, backup);
      mkdirSync(file);
    },
  });
  const id = await reviewed(root, iterations);
  expect(await iterations.accept(id)).toMatchObject({ error: { code: 'log' } });
  const commit = git(root, 'rev-parse', 'HEAD');
  expect(git(root, 'show', 'HEAD:design/keep.txt')).toBe('reviewed');
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  await iterations.close();
  rmSync(file, { recursive: true });
  renameSync(backup, file);
  write(root, 'design/keep.txt', 'later staged change');
  git(root, 'add', 'design/keep.txt');

  const { iterations: reopened, store } = open(root);
  value(await reopened.resumed);
  expect(reopened.list()[0]).toMatchObject({ outcome: 'accepted', commit });
  expect(reopened.warning).toBeUndefined();
  expect(git(root, 'show', ':design/keep.txt')).toBe('later staged change');
  expect(store.events).toMatchObject([{ iteration: id, payload: { outcome: 'accepted', commit } }]);
  expect(value(await reopened.accept(id))).toEqual({ applied: false });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(commit);
});

test('reopens an interrupted Accept before the ref update as ready', async () => {
  const root = iterationRepo();
  const baseline = git(root, 'rev-parse', 'HEAD');
  const { iterations } = open(root, {
    onChange: () => {
      if (iterations.current?.outcome === 'accepting') void iterations.close();
    },
  });
  const id = await reviewed(root, iterations);
  expect(await iterations.accept(id)).toMatchObject({ error: { code: 'git' } });
  expect(git(root, 'rev-parse', 'HEAD')).toBe(baseline);
  const { iterations: reopened } = open(root);
  await reopened.resumed;
  expect(reopened.current).toMatchObject({ id, outcome: 'ready' });
  expect(reopened.error?.message).toContain('interrupted');
  expect(value(await reopened.accept(id))).toEqual({ applied: true });
});

test('replays a durable result once through the Store after its event log becomes writable', async () => {
  const root = iterationRepo();
  const { iterations, store } = open(root);
  const id = await reviewed(root, iterations);
  store.addEvent('ping', {});
  const eventsFile = join(data(root), 'events.jsonl');
  const backup = `${eventsFile}.backup`;
  renameSync(eventsFile, backup);
  mkdirSync(eventsFile);
  expect(await iterations.accept(id)).toMatchObject({ error: { code: 'log' } });
  expect(iterations.list()[0]?.outcome).toBe('accepted');
  await iterations.close();
  rmSync(eventsFile, { recursive: true });
  renameSync(backup, eventsFile);

  const { iterations: reopened, store: recoveredStore } = open(root);
  value(await reopened.resumed);
  expect(recoveredStore.events).toMatchObject([
    { id: 1, kind: 'ping' },
    { id: 2, kind: 'iteration', iteration: id, payload: { outcome: 'accepted' } },
  ]);
  value(await reopened.resume());
  expect(recoveredStore.events).toHaveLength(2);
});

test('a checkpoint decision returns a ready iteration to working', async () => {
  const root = iterationRepo();
  const { iterations, store } = open(root);
  const id = await reviewed(root, iterations);
  expect(value(await iterations.reviseCheckpoint(id + 1))).toEqual({ applied: false });
  expect(value(await iterations.reviseCheckpoint(id))).toEqual({ applied: true });
  expect(iterations.current).toMatchObject({ outcome: 'working', ready: null, snapshot: null });
  expect(store.events).toEqual([]);
});

test('creates the first commit on an unborn branch and accepts on a detached HEAD', async () => {
  const unborn = iterationRepo(true);
  rmSync(join(unborn, 'design'), { recursive: true });
  mkdirSync(join(unborn, 'design'));
  const { iterations } = open(unborn);
  expect(await iterations.discard()).toMatchObject({ error: { code: 'no-head' } });
  const id = await reviewed(unborn, iterations);
  expect(iterations.current).toMatchObject({ baseline: null, branch: 'iteration-test' });
  value(await iterations.accept(id));
  expect(git(unborn, 'rev-list', '--count', 'HEAD')).toBe('1');
  expect(git(unborn, 'ls-tree', '-r', '--name-only', 'HEAD')).toBe('design/keep.txt');

  const detached = iterationRepo();
  git(detached, 'switch', '-q', '--detach');
  const baseline = git(detached, 'rev-parse', 'HEAD');
  const { iterations: engine } = open(detached);
  const next = await reviewed(detached, engine);
  expect(engine.current).toMatchObject({ baseline, branch: null });
  value(await engine.accept(next));
  expect(git(detached, 'rev-parse', 'refs/heads/iteration-test')).toBe(baseline);
  expect(git(detached, 'rev-parse', 'HEAD^')).toBe(baseline);
});
