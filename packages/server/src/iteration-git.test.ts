import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  acceptDesign,
  commitDesignPaths,
  designTree,
  type GitResult,
  gitHead,
  refuseDesign,
} from './iteration-git.js';
import { cleanup, git, iterationRepo } from './test-support.js';

function value<T>(result: GitResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

afterEach(cleanup);

test('snapshots only working design and ignores staged outside changes and ignored files', async () => {
  const root = iterationRepo();
  const head = value(await gitHead(root));
  writeFileSync(join(root, 'outside.txt'), 'outside staged');
  git(root, 'add', 'outside.txt');
  writeFileSync(join(root, 'design/keep.txt'), 'review this');
  mkdirSync(join(root, 'design/ignored'));
  writeFileSync(join(root, 'design/ignored/cache'), 'ignored');
  const tree = value(await designTree(root, head.head));
  expect(tree.previous).toBe(git(root, 'rev-parse', 'HEAD:design'));
  expect(git(root, 'show', `${tree.tree}:outside.txt`)).toBe('outside baseline');
  expect(git(root, 'ls-tree', '-r', '--name-only', tree.tree)).toBe(
    'design/.gitignore\ndesign/keep.txt\ndesign/studio.json\noutside.txt',
  );
  expect(git(root, 'show', `${tree.tree}:design/keep.txt`)).toBe('review this');
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('outside.txt');
});

test('does not run hooks and bounds the commit message to one line', async () => {
  const root = iterationRepo();
  const head = value(await gitHead(root));
  const hook = join(root, '.git/hooks/reference-transaction');
  const called = join(root, 'hook-called');
  writeFileSync(hook, '#!/bin/sh\ntouch hook-called\nexit 1\n', { mode: 0o700 });
  writeFileSync(join(root, 'design/keep.txt'), 'new');
  const tree = value(await designTree(root, head.head));
  const commit = value(
    await acceptDesign(root, head, tree, tree.snapshot, `First\n${'x'.repeat(90)}`),
  ).commit;
  expect(commit).toBe(git(root, 'rev-parse', 'HEAD'));
  const message = git(root, 'show', '-s', '--format=%B');
  expect(message).toMatch(/^design: First x+$/);
  expect(message).toHaveLength(72);
  expect(existsSync(called)).toBe(false);
});

test.each(['design/local.txt', 'design/keep.txt'])(
  'does not commit an unchanged tree when staging %s',
  async (path) => {
    const root = iterationRepo();
    const head = git(root, 'rev-parse', 'HEAD');
    writeFileSync(join(root, '.git/info/exclude'), '/design/local.txt\n');
    writeFileSync(join(root, 'design/local.txt'), 'ignored\n');

    const committed = await commitDesignPaths(root, [path], 'unchanged');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(value(committed)).toEqual({});
  },
);

test('refuses unborn design without touching ignored files or outside staging', async () => {
  const root = iterationRepo(true);
  git(root, 'add', 'design/', 'outside.txt');
  mkdirSync(join(root, 'design/ignored'));
  writeFileSync(join(root, 'design/ignored/cache'), 'ignored');
  const head = value(await gitHead(root));
  value(await refuseDesign(root, null, head));
  expect(existsSync(join(root, 'design/keep.txt'))).toBe(false);
  expect(readFileSync(join(root, 'design/ignored/cache'), 'utf8')).toBe('ignored');
  expect(git(root, 'ls-files')).toBe('outside.txt');
});

test('retains the paths ignored before restoring changed ignore rules', async () => {
  const root = iterationRepo();
  const head = value(await gitHead(root));
  writeFileSync(join(root, 'design/.gitignore'), '.studio/\nlocal-cache\n');
  writeFileSync(join(root, 'design/local-cache'), 'keep this');
  value(await refuseDesign(root, head.head, head));
  expect(git(root, 'diff', '--name-only')).toBe('');
  expect(readFileSync(join(root, 'design/local-cache'), 'utf8')).toBe('keep this');
});

test('fails safely if a baseline file would overwrite an ignored directory', async () => {
  const root = iterationRepo();
  const head = value(await gitHead(root));
  rmSync(join(root, 'design/keep.txt'));
  mkdirSync(join(root, 'design/keep.txt'));
  writeFileSync(join(root, 'design/keep.txt/cache'), 'keep this');
  writeFileSync(join(root, 'design/.gitignore'), 'keep.txt/\n');
  git(root, 'rm', '--cached', 'design/keep.txt');
  expect(await refuseDesign(root, head.head, head)).toMatchObject({
    error: { code: 'git', message: expect.stringContaining('ignored path') },
  });
  expect(readFileSync(join(root, 'design/keep.txt/cache'), 'utf8')).toBe('keep this');
});

test('returns a typed failure when a Git subprocess is aborted', async () => {
  const root = iterationRepo();
  expect(await gitHead(root, { signal: AbortSignal.abort() })).toMatchObject({
    error: { code: 'git' },
  });
});

test('reports an incomplete clean when Git skips a nested repository', async () => {
  const root = iterationRepo();
  const head = value(await gitHead(root));
  const nested = join(root, 'design/nested');
  mkdirSync(nested);
  git(nested, 'init', '-q');
  expect(await refuseDesign(root, head.head, head)).toMatchObject({
    error: { code: 'git', message: expect.stringContaining('skipped repository design/nested') },
  });
  expect(existsSync(join(nested, '.git'))).toBe(true);
});
