import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { commitFiles, listDesignCommits, undoAvailability, undoCommit } from './history-git.js';
import * as iterationGit from './iteration-git.js';
import { cleanup, git, iterationRepo } from './test-support.js';

const idle = { iterationOpen: false };
const dirty = {
  enabled: false,
  reason: 'Commit or remove the changes outside design/ first.',
};
const notOffered = {
  ok: false,
  error: { code: 'not-undoable', message: 'Undo is not offered on this commit.' },
};

function value<T>(result: iterationGit.GitResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function commit(root: string, subject: string, files: Record<string, string>): string {
  for (const [file, content] of Object.entries(files)) writeFileSync(join(root, file), content);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', subject);
  return git(root, 'rev-parse', 'HEAD');
}

function checkout(root: string) {
  return {
    head: git(root, 'rev-parse', 'HEAD'),
    tree: git(root, 'write-tree'),
    status: git(root, 'status', '--porcelain'),
    content: readFileSync(join(root, 'design/keep.txt'), 'utf8'),
    revertHead: existsSync(join(root, git(root, 'rev-parse', '--git-path', 'REVERT_HEAD'))),
    sequencer: existsSync(join(root, git(root, 'rev-parse', '--git-path', 'sequencer'))),
  };
}

function hook(root: string, path: string, body: string): void {
  writeFileSync(join(root, path), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanup();
});

test('lists design changes and reverts newest first, with parent hashes and committer dates', async () => {
  const root = iterationRepo();
  const first = commit(root, 'design: first', { 'design/keep.txt': 'first' });
  const unrelated = commit(root, 'notes on design: history', { 'design/other.txt': 'other' });
  const outside = commit(root, 'design: outside only', { 'outside.txt': 'outside' });
  const second = commit(root, 'design: second', { 'design/keep.txt': 'second' });
  git(root, 'revert', '--no-edit', second);
  const revert = git(root, 'rev-parse', 'HEAD');
  expect(value(await listDesignCommits(root))).toEqual([
    {
      commit: revert,
      parents: [second],
      subject: 'Revert "design: second"',
      date: git(root, 'show', '-s', '--format=%cI', revert),
      kind: 'revert',
    },
    {
      commit: second,
      parents: [outside],
      subject: 'design: second',
      date: git(root, 'show', '-s', '--format=%cI', second),
      kind: 'design',
    },
    {
      commit: first,
      parents: [git(root, 'rev-parse', `${first}^`)],
      subject: 'design: first',
      date: git(root, 'show', '-s', '--format=%cI', first),
      kind: 'design',
    },
  ]);
  expect(await undoAvailability(root, revert, idle)).toEqual(notOffered);
  expect(await undoAvailability(root, unrelated, idle)).toEqual(notOffered);
  expect(await undoAvailability(root, outside, idle)).toEqual(notOffered);

  git(root, 'switch', '-q', '--detach', second);
  expect(value(await listDesignCommits(root)).map((entry) => entry.commit)).toEqual([
    second,
    first,
  ]);
  expect(await undoAvailability(root, revert, idle)).toEqual(notOffered);
});

test('lists a merge only when default design path history includes it', async () => {
  const root = iterationRepo();
  git(root, 'switch', '-qc', 'side');
  const side = commit(root, 'design: side', { 'design/side.txt': 'side' });
  git(root, 'switch', '-q', 'iteration-test');
  const main = commit(root, 'design: main', { 'design/main.txt': 'main' });
  git(root, 'merge', '-q', '--no-ff', 'side', '-m', 'design: merge');
  const merge = git(root, 'rev-parse', 'HEAD');

  git(root, 'switch', '-qc', 'outside');
  commit(root, 'outside', { 'outside.txt': 'outside only' });
  git(root, 'switch', '-q', 'iteration-test');
  git(root, 'merge', '-q', '--no-ff', 'outside', '-m', 'design: outside merge');

  const history = value(await listDesignCommits(root));
  expect(history).toHaveLength(3);
  expect(history[0]).toMatchObject({ commit: merge, parents: [main, side], kind: 'design' });
  expect(history.slice(1).map((entry) => entry.commit)).toEqual(
    expect.arrayContaining([main, side]),
  );
  expect(await undoAvailability(root, merge, { iterationOpen: true })).toEqual(notOffered);
});

test('lists nothing on an unborn branch', async () => {
  const root = iterationRepo(true);
  expect(value(await listDesignCommits(root))).toEqual([]);
});

test('reads full path names and both sides of a rename across design/', async () => {
  const root = iterationRepo();
  const renamed = 'design/new\nname.txt';
  git(root, 'mv', 'outside.txt', renamed);
  const target = commit(root, 'design: move outside file', {});
  expect(value(await commitFiles(root, target))).toEqual([renamed, 'outside.txt']);
  expect(value(await undoAvailability(root, target, idle))).toEqual({
    enabled: false,
    reason: 'This commit changes files outside design/.',
  });
});

test('checks disabled reasons in order and enables Undo when clean', async () => {
  const root = iterationRepo();
  const design = commit(root, 'design: clean change', { 'design/keep.txt': 'design' });
  const mixed = commit(root, 'design: mixed change', {
    'design/keep.txt': 'mixed',
    'outside.txt': 'mixed',
  });
  expect(value(await undoAvailability(root, design, idle))).toEqual({ enabled: true });

  writeFileSync(join(root, 'untracked.txt'), 'untracked');
  expect(value(await undoAvailability(root, mixed, { iterationOpen: true }))).toEqual({
    enabled: false,
    reason: 'Undo is unavailable while an iteration runs.',
  });
  expect(value(await undoAvailability(root, mixed, idle))).toEqual({
    enabled: false,
    reason: 'This commit changes files outside design/.',
  });
  expect(value(await undoAvailability(root, design, idle))).toEqual(dirty);
});

test.each(['REVERT_HEAD', 'CHERRY_PICK_HEAD', 'sequencer'])(
  'disables Undo when %s remains in the git directory',
  async (marker) => {
    const root = iterationRepo();
    const target = commit(root, 'design: change', { 'design/keep.txt': 'changed' });
    const path = join(root, git(root, 'rev-parse', '--git-path', marker));
    if (marker === 'sequencer') mkdirSync(path);
    else writeFileSync(path, `${target}\n`);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(value(await undoAvailability(root, target, idle))).toEqual(dirty);
  },
);

test.each(['design/section/item.json', 'design/section'])(
  'disables Undo when a deleted path collides with ignored file %s',
  async (collision) => {
    const root = iterationRepo();
    const file = 'design/section/item.json';
    mkdirSync(join(root, 'design/section'));
    commit(root, 'add a design file', { [file]: 'original\n' });
    git(root, 'rm', '--', file);
    const target = commit(root, 'design: delete a file', {});
    writeFileSync(join(root, '.git/info/exclude'), `${collision}\n`);
    if (collision === file) mkdirSync(join(root, 'design/section'), { recursive: true });
    const bytes = Buffer.from([0, 0xff, 10]);
    writeFileSync(join(root, collision), bytes);
    const before = checkout(root);
    expect(before.status).toBe('');
    const reason = 'Remove the ignored files under design/ that this commit touches first.';

    expect(value(await undoAvailability(root, target, idle))).toEqual({ enabled: false, reason });
    expect(await undoCommit(root, target, idle)).toEqual({
      ok: false,
      error: { code: 'undo-unavailable', message: reason },
    });
    expect(readFileSync(join(root, collision))).toEqual(bytes);
    expect(checkout(root)).toEqual(before);
  },
);

test('undoes a design change with one Git-authored revert and runs the configured hook', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: adjust layout', { 'design/keep.txt': 'layout' });
  const head = commit(root, 'outside later', { 'outside.txt': 'outside later' });
  mkdirSync(join(root, '.git/custom-hooks'));
  git(root, 'config', 'core.hooksPath', '.git/custom-hooks');
  hook(root, '.git/custom-hooks/post-commit', 'echo called > .git/hook-marker');

  const undone = value(await undoCommit(root, target, idle)).commit;
  expect(undone).toBe(git(root, 'rev-parse', 'HEAD'));
  expect(git(root, 'show', '-s', '--format=%P', undone)).toBe(head);
  expect(git(root, 'show', '-s', '--format=%s', undone)).toBe('Revert "design: adjust layout"');
  expect(value(await commitFiles(root, undone))).toEqual(['design/keep.txt']);
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('baseline\n');
  expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('outside later');
  expect(git(root, 'status', '--porcelain')).toBe('');
  expect(readFileSync(join(root, '.git/hook-marker'), 'utf8')).toBe('called\n');
});

test('restores the checkout after a native hook refuses', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed' });
  hook(root, '.git/hooks/prepare-commit-msg', 'echo called > .git/hook-marker\nexit 1');
  const before = checkout(root);
  expect(before).toMatchObject({ status: '', revertHead: false, sequencer: false });

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'git', message: expect.stringContaining('prepare-commit-msg') },
  });
  expect(readFileSync(join(root, '.git/hook-marker'), 'utf8')).toBe('called\n');
  expect(checkout(root)).toEqual(before);
});

test('preserves a working-tree edit on top of a failed revert’s staged change', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed\n' });
  hook(root, '.git/hooks/prepare-commit-msg', 'echo added by hook >> design/keep.txt\nexit 1');
  const before = checkout(root);

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: {
      code: 'undo-unsafe',
      message: 'Undo failed and the checkout is not as it was; run git status.',
    },
  });
  expect(checkout(root)).toMatchObject({
    head: before.head,
    status: 'MM design/keep.txt',
    content: 'baseline\nadded by hook\n',
  });
});

test('preserves a working-tree edit made just before Git starts the revert', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed\n' });
  const before = checkout(root);
  const run = iterationGit.git;
  const edit = 'a concurrent edit\n';
  vi.spyOn(iterationGit, 'git').mockImplementation((cwd, args, options, index) => {
    if (args[0] === 'revert' && args[1] === '--no-edit') {
      writeFileSync(join(root, 'design/keep.txt'), edit);
    }
    return run(cwd, args, options, index);
  });

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'undo-unsafe' },
  });
  expect(checkout(root)).toEqual({ ...before, status: 'M design/keep.txt', content: edit });
});

test('kills a timed-out revert’s hook before it can write again', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed\n' });
  hook(
    root,
    '.git/hooks/prepare-commit-msg',
    'exec >/dev/null 2>&1\necho started > .git/hook-started\nsleep 2\necho late > .git/hook-marker',
  );
  const start = performance.now();
  const undone = await undoCommit(root, target, idle, { undoTimeoutMs: 500 });
  expect(performance.now() - start).toBeLessThan(1800);
  expect(readFileSync(join(root, '.git/hook-started'), 'utf8')).toBe('started\n');
  expect(undone.ok).toBe(false);
  if (!undone.ok && undone.error.code === 'git') {
    expect(undone.error.message).toBe('git revert timed out');
  } else {
    expect(undone).toMatchObject({ error: { code: 'undo-unsafe' } });
  }
  expect(git(root, 'rev-parse', 'HEAD')).toBe(target);
  await delay(2100);
  expect(existsSync(join(root, '.git/hook-marker'))).toBe(false);
});

test('gives up on a stuck revert process and leaves the checkout for inspection', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed\n' });
  hook(root, '.git/hooks/prepare-commit-msg', 'echo started > .git/hook-started\nexec sleep 10');
  const commands = vi.spyOn(iterationGit, 'git');
  const kill = process.kill.bind(process);
  let stuckGroup: number | undefined;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid < 0 && signal === 'SIGKILL') {
      // Simulate a process that keeps Git's pipes open after SIGKILL.
      stuckGroup = pid;
      return true;
    }
    return kill(pid, signal);
  });
  try {
    const start = performance.now();
    expect(
      await undoCommit(root, target, idle, { undoTimeoutMs: 500, undoKillWaitMs: 100 }),
    ).toEqual({
      ok: false,
      error: {
        code: 'undo-unsafe',
        message:
          'Undo failed and the checkout is not as it was; run git status. A process of the revert did not exit.',
      },
    });
    expect(performance.now() - start).toBeLessThan(2000);
    expect(stuckGroup).toBeDefined();
    expect(readFileSync(join(root, '.git/hook-started'), 'utf8')).toBe('started\n');
    expect(commands.mock.calls.at(-1)?.[1]).toEqual(['revert', '--no-edit', target]);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(target);
    expect(git(root, 'show', ':design/keep.txt')).toBe('baseline');
  } finally {
    if (stuckGroup !== undefined) kill(stuckGroup, 'SIGKILL');
  }
});

test('allows more than one MiB of revert hook output', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed\n' });
  hook(root, '.git/hooks/prepare-commit-msg', 'head -c 2097152 /dev/zero');

  const reverted = value(await undoCommit(root, target, idle)).commit;
  expect(checkout(root)).toMatchObject({
    head: reverted,
    status: '',
    content: 'baseline\n',
  });
  expect(git(root, 'rev-parse', 'HEAD^')).toBe(target);
});

test('removes a re-created file from the index and working tree after a hook refuses', async () => {
  const root = iterationRepo();
  const file = 'design/deleted[1].txt';
  commit(root, 'add a design file', { [file]: 'original\n' });
  git(root, '--literal-pathspecs', 'rm', '--', file);
  const target = commit(root, 'design: delete a file', {});
  hook(
    root,
    '.git/hooks/prepare-commit-msg',
    `test -f '${file}' || exit 2
git --literal-pathspecs ls-files --error-unmatch -- '${file}' > /dev/null || exit 2
echo re-created > .git/hook-marker
exit 1`,
  );
  const before = checkout(root);
  expect(before).toMatchObject({ status: '', revertHead: false, sequencer: false });

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'git', message: expect.stringContaining('prepare-commit-msg') },
  });
  expect(readFileSync(join(root, '.git/hook-marker'), 'utf8')).toBe('re-created\n');
  expect(checkout(root)).toEqual(before);
  expect(git(root, '--literal-pathspecs', 'ls-files', '--', file)).toBe('');
  expect(existsSync(join(root, file))).toBe(false);
});

test('restores a literal path and leaves unrelated hook changes for inspection', async () => {
  const root = iterationRepo();
  const file = 'design/layout[1].txt';
  const unrelated = 'design/layout1.txt';
  const target = commit(root, 'design: add a layout', { [file]: 'layout' });
  commit(root, 'add another file', { [unrelated]: 'original' });
  hook(root, '.git/hooks/prepare-commit-msg', `echo modified > '${unrelated}'\nexit 1`);
  const before = checkout(root);

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'undo-unsafe' },
  });
  expect(checkout(root)).toEqual({ ...before, status: 'M design/layout1.txt' });
  expect(readFileSync(join(root, file), 'utf8')).toBe('layout');
  expect(readFileSync(join(root, unrelated), 'utf8')).toBe('modified\n');
});

test('preserves unrelated descendants of a former file path', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: add a layout', {
    'design/layout': 'layout',
    'design/keep.txt': 'changed',
  });
  git(root, 'rm', '--', 'design/layout');
  mkdirSync(join(root, 'design/layout'));
  const child = 'design/layout/child.txt';
  commit(root, 'move layout to a directory', { [child]: 'original' });
  hook(root, '.git/hooks/prepare-commit-msg', `echo modified > '${child}'\nexit 1`);
  const before = checkout(root);

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'undo-unsafe' },
  });
  expect(checkout(root)).toEqual({ ...before, status: 'M design/layout/child.txt' });
  expect(readFileSync(join(root, child), 'utf8')).toBe('modified\n');
});

test('detects a branch switch by post-commit', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed' });
  git(root, 'branch', 'other');
  hook(root, '.git/hooks/post-commit', 'git symbolic-ref HEAD refs/heads/other');

  expect(await undoCommit(root, target, idle)).toMatchObject({
    ok: false,
    error: { code: 'undo-unsafe' },
  });
  expect(git(root, 'symbolic-ref', 'HEAD')).toBe('refs/heads/other');
  expect(git(root, 'rev-parse', 'HEAD')).toBe(target);
  expect(git(root, 'rev-parse', 'iteration-test^')).toBe(target);
});

test('aborts a conflict and restores HEAD, the index and the working tree', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: earlier change', { 'design/keep.txt': 'earlier\n' });
  commit(root, 'design: later change', { 'design/keep.txt': 'later\n' });
  const before = checkout(root);
  expect(before).toMatchObject({ status: '', revertHead: false, sequencer: false });

  expect(await undoCommit(root, target, idle)).toEqual({
    ok: false,
    error: {
      code: 'undo-conflict',
      message: 'Undo conflicts with later changes. Nothing was changed.',
      files: ['design/keep.txt'],
    },
  });
  expect(checkout(root)).toEqual(before);
});

test('lets Git revert a design-only root commit and requires a clean checkout either way', async () => {
  const root = iterationRepo(true);
  git(root, 'add', 'design/');
  git(root, 'commit', '-qm', 'design: root');
  git(root, 'add', 'outside.txt');
  git(root, 'commit', '-qm', 'add outside file');
  const target = git(root, 'rev-parse', 'HEAD^');
  expect(value(await listDesignCommits(root))[0]?.parents).toEqual([]);
  expect(value(await undoAvailability(root, target, idle))).toEqual({ enabled: true });
  const before = checkout(root);
  expect(before).toMatchObject({ status: '', revertHead: false, sequencer: false });
  const files = value(await commitFiles(root, target));
  const original = files.map((file) => readFileSync(join(root, file), 'utf8'));

  const undone = await undoCommit(root, target, idle);
  if (undone.ok) {
    expect(undone.value.commit).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(git(root, 'show', '-s', '--format=%P', undone.value.commit)).toBe(before.head);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(value(await commitFiles(root, undone.value.commit))).toEqual(files);
    for (const file of files) expect(existsSync(join(root, file))).toBe(false);
    expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('outside baseline\n');
  } else {
    expect(undone.error.code).toBe('git');
    expect(checkout(root)).toEqual(before);
    expect(files.map((file) => readFileSync(join(root, file), 'utf8'))).toEqual(original);
  }
});

test.each(['normal', 'no'])(
  'refuses an empty revert with status.showUntrackedFiles=%s',
  async (showUntracked) => {
    const root = iterationRepo();
    const target = commit(root, 'design: change', { 'design/keep.txt': 'changed' });
    git(root, 'revert', '--no-edit', target);
    git(root, 'config', 'status.showUntrackedFiles', showUntracked);
    const before = checkout(root);
    expect(before).toMatchObject({ status: '', revertHead: false, sequencer: false });

    // Trace emits stderr even when Git prints its empty-commit status on stdout.
    vi.stubEnv('GIT_TRACE', '1');
    const undone = await undoCommit(root, target, idle).finally(() => vi.unstubAllEnvs());
    expect(undone).toEqual({
      ok: false,
      error: { code: 'undo-empty', message: 'This commit is already undone. Nothing was changed.' },
    });
    expect(checkout(root)).toEqual(before);
  },
);

test('refuses Undo when an outside file is staged', async () => {
  const root = iterationRepo();
  const target = commit(root, 'design: change', { 'design/keep.txt': 'changed' });
  writeFileSync(join(root, 'outside.txt'), 'staged');
  git(root, 'add', 'outside.txt');
  const before = checkout(root);
  expect(before.status).toBe('M  outside.txt');

  expect(value(await undoAvailability(root, target, idle))).toEqual(dirty);
  expect(await undoCommit(root, target, idle)).toEqual({
    ok: false,
    error: { code: 'undo-unavailable', message: dirty.reason },
  });
  expect(checkout(root)).toEqual(before);
  expect(readFileSync(join(root, 'outside.txt'), 'utf8')).toBe('staged');
});
