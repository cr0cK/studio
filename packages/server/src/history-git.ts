import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  GitFailure,
  type GitHead,
  type GitOptions,
  type GitResult,
  git,
  readHead,
  result,
  unsafeUndo,
} from './iteration-git.js';

export interface DesignCommit {
  commit: string;
  parents: string[];
  subject: string;
  /** ISO 8601 committer date. */
  date: string;
  kind: 'design' | 'revert';
}

type UndoState = { iterationOpen: boolean };
type UndoUnavailable = { enabled: false; reason: string };
type UndoAvailability = { enabled: true } | UndoUnavailable;

const dirtyReason = 'Commit or remove the changes outside design/ first.';
export async function designCommitsAt(
  root: string,
  head: string | null,
  options: GitOptions,
): Promise<DesignCommit[]> {
  if (head === null) return [];
  const output = await git(
    root,
    ['log', '-z', '--format=%H%x00%P%x00%s%x00%cI', head, '--', 'design/'],
    { ...options, maxBuffer: Infinity },
  );
  const fields = output.split('\0');
  const commits: DesignCommit[] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [commit, parents, subject, date] = fields.slice(i, i + 4) as [
      string,
      string,
      string,
      string,
    ];
    const kind = subject.startsWith('design:')
      ? 'design'
      : subject.startsWith('Revert "design:')
        ? 'revert'
        : undefined;
    if (kind)
      commits.push({ commit, parents: parents ? parents.split(' ') : [], subject, date, kind });
  }
  return commits;
}

export function listDesignCommits(
  root: string,
  options: GitOptions = {},
): Promise<GitResult<DesignCommit[]>> {
  return result(async () => designCommitsAt(root, (await readHead(root, options)).head, options));
}

async function changedFiles(root: string, commit: string, options: GitOptions): Promise<string[]> {
  const output = await git(
    root,
    ['show', '--name-only', '--no-renames', '--format=', '-z', '--end-of-options', commit, '--'],
    options,
  );
  return output.split('\0').filter(Boolean);
}

export function commitFiles(
  root: string,
  commit: string,
  options: GitOptions = {},
): Promise<GitResult<string[]>> {
  return result(() => changedFiles(root, commit, options));
}

async function hasGitPath(root: string, marker: string, options: GitOptions): Promise<boolean> {
  const path = await git(root, ['rev-parse', '--git-path', marker], options);
  try {
    await lstat(resolve(root, path.replace(/\n$/, '')));
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

async function checkoutClean(root: string, options: GitOptions): Promise<boolean> {
  const [status, revertHead, cherryPickHead, sequencer] = await Promise.all([
    git(
      root,
      ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'],
      options,
    ),
    hasGitPath(root, 'REVERT_HEAD', options),
    hasGitPath(root, 'CHERRY_PICK_HEAD', options),
    hasGitPath(root, 'sequencer', options),
  ]);
  return status === '' && !revertHead && !cherryPickHead && !sequencer;
}

async function hasIgnoredCollision(
  root: string,
  paths: string[],
  options: GitOptions,
): Promise<boolean> {
  const prefixes = new Set<string>();
  for (const path of paths) {
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      prefixes.add(path.slice(0, slash));
    }
  }
  const blockingPrefixes = await Promise.all(
    [...prefixes].map(async (prefix) => {
      try {
        return (await lstat(resolve(root, prefix))).isDirectory() ? [] : [prefix];
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        )
          return [];
        throw error;
      }
    }),
  );
  // Directory prefixes as pathspecs would also match unrelated ignored files inside them.
  const ignored = await git(
    root,
    [
      '--literal-pathspecs',
      'ls-files',
      '-z',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--',
      ...paths,
      ...blockingPrefixes.flat(),
    ],
    options,
  );
  return ignored !== '';
}

async function assessUndo(
  root: string,
  target: DesignCommit | undefined,
  state: UndoState,
  options: GitOptions,
): Promise<{ enabled: true; paths: string[] } | UndoUnavailable> {
  if (target?.kind !== 'design' || target.parents.length > 1) {
    throw new GitFailure({ code: 'not-undoable', message: 'Undo is not offered on this commit.' });
  }

  if (state.iterationOpen) {
    return { enabled: false, reason: 'Undo is unavailable while an iteration runs.' };
  }
  const paths = await changedFiles(root, target.commit, options);
  if (paths.some((path) => !path.startsWith('design/'))) {
    return { enabled: false, reason: 'This commit changes files outside design/.' };
  }
  if (!(await checkoutClean(root, options))) return { enabled: false, reason: dirtyReason };
  if (await hasIgnoredCollision(root, paths, options)) {
    return {
      enabled: false,
      reason: 'Remove the ignored files under design/ that this commit touches first.',
    };
  }
  return { enabled: true, paths };
}

export function undoAvailability(
  root: string,
  commit: string | DesignCommit,
  state: UndoState,
  options: GitOptions = {},
): Promise<GitResult<UndoAvailability>> {
  return result(async () => {
    // History detail has already resolved its target against the current listing.
    const target =
      typeof commit === 'string'
        ? (await designCommitsAt(root, (await readHead(root, options)).head, options)).find(
            (entry) => entry.commit === commit,
          )
        : commit;
    const availability = await assessUndo(root, target, state, options);
    return availability.enabled ? { enabled: true } : availability;
  });
}

async function requireSameHead(
  root: string,
  expected: GitHead,
  options: GitOptions,
): Promise<void> {
  const current = await readHead(root, options);
  if (current.branch !== expected.branch || current.head !== expected.head) {
    throw new GitFailure(unsafeUndo);
  }
}

async function restorablePaths(root: string, paths: string[]): Promise<string[]> {
  const list = async (args: string[]) =>
    (await git(root, ['--literal-pathspecs', ...args, '-z', '--', ...paths], {}))
      .split('\0')
      .filter(Boolean);
  const diff = ['diff', '--name-only', '--no-renames', '--no-ext-diff'];
  const [staged, unstaged, untracked, entries] = await Promise.all([
    list([...diff, '--cached', '--diff-filter=ACDMT']),
    list(diff),
    list(['ls-files', '--others']),
    list(['ls-files', '--with-tree=HEAD']),
  ]);
  const stagedPaths = new Set(staged);
  const worktreeChanges = new Set([...unstaged, ...untracked]);
  // Only a staged inverse with no working-tree edit can be residue of the failed revert.
  const candidates = paths.filter((path) => stagedPaths.has(path) && !worktreeChanges.has(path));
  // Even a literal pathspec can match descendants if a former file is now a directory.
  const candidatePaths = new Set(candidates);
  const protectedPaths = [...entries, ...worktreeChanges].filter(
    (path) => !candidatePaths.has(path),
  );
  return candidates.filter((path) => !protectedPaths.some((entry) => entry.startsWith(`${path}/`)));
}

async function recoverUndo(
  root: string,
  head: GitHead,
  paths: string[],
  failure: unknown,
): Promise<never> {
  // Recovery must finish even when the caller canceled the revert.
  const empty = failure instanceof GitFailure && failure.error.code === 'undo-empty';
  const unmerged = await result(() =>
    git(root, ['diff', '--name-only', '--diff-filter=U', '-z'], {}),
  );
  const abort = await result(() => git(root, ['revert', '--abort'], {}));
  const diagnostic = abort.ok
    ? {}
    : { abortError: abort.error.message.replace(/\s*\r?\n\s*/g, ' ') };
  const restored = await result(async () => {
    let clean = await checkoutClean(root, {});
    // An empty revert has no staged inverse to restore.
    if (!clean && !empty && paths.length > 0) {
      // A refusing commit hook can leave the inverse staged without any revert state to abort.
      const files = await restorablePaths(root, paths);
      if (files.length > 0) {
        await requireSameHead(root, head, {});
        await result(() =>
          git(
            root,
            [
              '--literal-pathspecs',
              'restore',
              '--source=HEAD',
              '--staged',
              '--worktree',
              '--',
              ...files,
            ],
            {},
          ),
        );
      }
      clean = await checkoutClean(root, {});
    }
    await requireSameHead(root, head, {});
    return clean;
  });
  if (!restored.ok || !restored.value) throw new GitFailure({ ...unsafeUndo, ...diagnostic });

  const files = unmerged.ok ? unmerged.value.split('\0').filter(Boolean) : [];
  if (files.length > 0) {
    throw new GitFailure({
      code: 'undo-conflict',
      message: 'Undo conflicts with later changes. Nothing was changed.',
      files,
      ...diagnostic,
    });
  }
  if (empty) {
    throw new GitFailure({
      code: 'undo-empty',
      message: 'This commit is already undone. Nothing was changed.',
    });
  }
  throw new GitFailure({
    code: 'git',
    message: failure instanceof Error ? failure.message : String(failure),
    ...diagnostic,
  });
}

export function undoCommit(
  root: string,
  commit: string,
  state: UndoState,
  options: GitOptions = {},
): Promise<GitResult<{ commit: string }>> {
  return result(async () => {
    const head = await readHead(root, options);
    const commits = await designCommitsAt(root, head.head, options);
    const target = commits.find((entry) => entry.commit === commit);
    const availability = await assessUndo(root, target, state, options);
    if (!availability.enabled) {
      throw new GitFailure({ code: 'undo-unavailable', message: availability.reason });
    }
    await requireSameHead(root, head, options);
    try {
      await git(root, ['revert', '--no-edit', commit], { ...options, undo: true });
    } catch (failure) {
      if (failure instanceof GitFailure && failure.error.code === 'undo-unsafe') throw failure;
      return recoverUndo(root, head, availability.paths, failure);
    }

    const reverted = await result(async () => {
      const current = await readHead(root, {});
      if (current.head === null || current.branch !== head.branch) throw new GitFailure(unsafeUndo);
      const parents = await git(root, ['show', '-s', '--format=%P', current.head, '--'], {});
      if (parents.trim() !== head.head) throw new GitFailure(unsafeUndo);
      return current.head;
    });
    if (!reverted.ok) throw new GitFailure(unsafeUndo);
    return { commit: reverted.value };
  });
}
