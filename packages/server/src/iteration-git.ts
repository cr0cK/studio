import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

export interface GitError {
  code:
    | 'git'
    | 'changed-since-review'
    | 'log'
    | 'not-undoable'
    | 'undo-unavailable'
    | 'undo-conflict'
    | 'undo-empty'
    | 'undo-unsafe';
  message: string;
  files?: string[];
  abortError?: string;
}

export type GitResult<T> = { ok: true; value: T } | { ok: false; error: GitError };

export interface GitHead {
  head: string | null;
  branch: string | null;
}

export interface DesignTree {
  tree: string;
  snapshot: string | null;
  previous: string | null;
}

export interface AcceptIntent extends GitHead {
  commit: string;
}

export interface GitOptions {
  signal?: AbortSignal;
  undoTimeoutMs?: number;
  undoKillWaitMs?: number;
}

export const changedSinceReview: GitError = {
  code: 'changed-since-review',
  message: 'design/ changed since review',
};
export const unsafeUndo: GitError = {
  code: 'undo-unsafe',
  message: 'Undo failed and the checkout is not as it was; run git status.',
};

// The server's private files stay out of the index even while someone is editing .gitignore.
const paths = ['design/', ':(exclude)design/.studio'];
export const resetDesignCommand = 'git reset -q -- design/';

export class GitFailure extends Error {
  constructor(
    readonly error: GitError,
    readonly exit?: number,
  ) {
    super(error.message);
  }
}

export async function result<T>(operation: () => Promise<T>): Promise<GitResult<T>> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof GitFailure
          ? error.error
          : { code: 'git', message: error instanceof Error ? error.message : String(error) },
    };
  }
}

const exec = promisify(execFile);

async function waitForKilledGroup(pid: number, signal: AbortSignal): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return;
      throw error;
    }
    // Close waits for inherited pipes, but a hook can redirect them. Orphaned zombies
    // may still occupy the group until their new parent reaps them.
    const { stdout } = await exec('ps', ['-ax', '-o', 'pgid=', '-o', 'stat='], {
      signal,
      killSignal: 'SIGKILL',
    });
    const live = stdout
      .trim()
      .split('\n')
      .some((line) => {
        const [group, state] = line.trim().split(/\s+/);
        return group === String(pid) && !state?.startsWith('Z');
      });
    if (!live) return;
    await delay(10, undefined, { signal });
  }
}

function undoGit(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  options: GitOptions & { maxBuffer?: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const {
      signal,
      undoTimeoutMs = 60_000,
      undoKillWaitMs = 5000,
      maxBuffer = 16 * 1024 * 1024,
    } = options;
    const command = `git ${args[0]}`;
    if (signal?.aborted) {
      reject(new GitFailure({ code: 'git', message: `${command} was aborted` }));
      return;
    }
    const group = process.platform !== 'win32';
    const child = spawn('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: root,
      env,
      detached: group,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stopped: string | undefined;
    let killDeadline: AbortSignal | undefined;
    let spawnError: Error | undefined;
    const clean = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      killDeadline?.removeEventListener('abort', failGroup);
    };
    const failGroup = () => {
      clean();
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(
        new GitFailure({
          ...unsafeUndo,
          message: `${unsafeUndo.message} A process of the revert did not exit.`,
        }),
      );
    };
    const stop = (message: string) => {
      if (stopped) return;
      stopped = message;
      if (child.pid === undefined) return;
      // Start the deadline before waiting for close. A stuck process can hold a pipe open.
      killDeadline = AbortSignal.timeout(undoKillWaitMs);
      killDeadline.addEventListener('abort', failGroup, { once: true });
      try {
        if (group) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
          spawnError = error instanceof Error ? error : new Error(String(error));
        }
      }
    };
    const timer = setTimeout(() => stop(`${command} timed out`), undoTimeoutMs);
    const abort = () => stop(`${command} was aborted`);
    signal?.addEventListener('abort', abort, { once: true });
    const collect = (stream: typeof child.stdout) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBuffer) stop(`${command} exceeded its output limit`);
        else chunks.push(chunk);
      });
      return () => Buffer.concat(chunks).toString('utf8');
    };
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (exit) => {
      if (killDeadline?.aborted) return;
      const groupClosed =
        killDeadline && group && child.pid !== undefined
          ? waitForKilledGroup(child.pid, killDeadline)
          : Promise.resolve();
      groupClosed.then(
        () => {
          clean();
          if (exit === 0 && !stopped && !spawnError) {
            resolve(stdout());
            return;
          }
          const output = stdout().trim();
          // A single-commit revert reports an empty inverse via commit's C-locale status.
          const empty =
            exit === 1 &&
            !stopped &&
            !spawnError &&
            /(?:^|\n)nothing to commit(?:, working tree clean| \(use -u to show untracked files\))?$/.test(
              output,
            );
          const detail =
            stopped ?? (stderr().trim() || output || spawnError?.message || `${command} failed`);
          reject(
            new GitFailure(
              { code: empty ? 'undo-empty' : 'git', message: detail.replace(/\s*\r?\n\s*/g, ' ') },
              exit ?? undefined,
            ),
          );
        },
        () => {
          if (!killDeadline?.aborted) failGroup();
        },
      );
    });
  });
}

export function git(
  root: string,
  args: string[],
  options: GitOptions & { undo?: true; maxBuffer?: number; encoding?: BufferEncoding },
  index?: string,
): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'])
    delete env[key];
  if (index !== undefined) env.GIT_INDEX_FILE = index;
  if (options.undo) {
    env.GIT_EDITOR = 'true';
    env.GIT_TERMINAL_PROMPT = '0';
    return undoGit(root, args, env, options);
  }
  return new Promise((resolve, reject) => {
    let output: string;
    let failure: GitFailure | undefined;
    const child = execFile(
      'git',
      ['-c', `core.hooksPath=${devNull}`, '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: root,
        encoding: options.encoding ?? 'utf8',
        env,
        timeout: 30_000,
        ...(options.maxBuffer !== undefined && { maxBuffer: options.maxBuffer }),
        killSignal: 'SIGKILL',
        ...(options.signal && { signal: options.signal }),
      },
      (error, stdout, stderr) => {
        if (!error) {
          output = stdout;
          return;
        }
        const detail = stderr.trim() || error.message;
        failure = new GitFailure(
          {
            code: 'git',
            message: `git ${args[0]}: ${detail}`,
          },
          typeof error.code === 'number' ? error.code : undefined,
        );
      },
    );
    // Abort and spawn errors can call back before the child closes its streams.
    child.once('close', () => {
      if (failure) reject(failure);
      else resolve(output);
    });
    child.stdin?.end();
  });
}

export async function readHead(root: string, options: GitOptions): Promise<GitHead> {
  let ref: string | null;
  try {
    ref = (await git(root, ['symbolic-ref', '-q', 'HEAD'], options)).trim();
  } catch (error) {
    if (!(error instanceof GitFailure) || error.exit !== 1) throw error;
    ref = null;
  }
  if (ref !== null && !ref.startsWith('refs/heads/')) {
    throw new GitFailure({ code: 'git', message: `HEAD points outside refs/heads/: ${ref}` });
  }
  const branch = ref?.slice('refs/heads/'.length) ?? null;
  try {
    const head = (
      await git(root, ['rev-parse', '--verify', '--quiet', `${ref ?? 'HEAD'}^{commit}`], options)
    ).trim();
    return { head, branch };
  } catch (error) {
    if (ref === null || !(error instanceof GitFailure) || error.exit !== 1) throw error;
    // Only a missing ref is unborn. A malformed ref or one pointing at a non-commit is an error.
    try {
      await git(root, ['show-ref', '--exists', ref], options);
    } catch (missing) {
      if (missing instanceof GitFailure && missing.exit === 2) return { head: null, branch };
      throw missing;
    }
    throw error;
  }
}

export const gitHead = (root: string, options: GitOptions = {}): Promise<GitResult<GitHead>> =>
  result(() => readHead(root, options));

/** Materialize a design tree without touching the checkout or its index. */
export async function extractDesign(
  root: string,
  source: { commit: string | null } | { snapshot: string | null },
  destination: string,
  options: GitOptions,
): Promise<string | null> {
  const tree = 'commit' in source ? await entry(root, source.commit, options) : source.snapshot;
  if (tree === null) return null;
  const index = join(destination, 'index');
  await git(root, ['read-tree', tree], options, index);
  await git(
    root,
    ['checkout-index', '--all', `--prefix=${join(destination, 'design')}/`],
    options,
    index,
  );
  return tree;
}

async function entry(
  root: string,
  tree: string | null,
  options: GitOptions,
): Promise<string | null> {
  if (tree === null) return null;
  const line = await git(root, ['ls-tree', '-z', tree, '--', 'design'], options);
  if (line === '') return null;
  const match = /^040000 tree ([a-f0-9]+)\tdesign\0$/.exec(line);
  if (!match?.[1]) throw new GitFailure({ code: 'git', message: 'design is not a Git tree' });
  return match[1];
}

export function matchesBaseline(
  root: string,
  baseline: GitHead,
  current: GitHead,
  options: GitOptions = {},
): Promise<GitResult<boolean>> {
  return result(async () => {
    if (baseline.branch !== current.branch) return false;
    if (baseline.head === current.head) return true;
    if (baseline.head === null || current.head === null) {
      // The design tree of an unborn branch is empty.
      return (await entry(root, baseline.head ?? current.head, options)) === null;
    }
    try {
      await git(
        root,
        ['diff', '--quiet', '--no-ext-diff', baseline.head, current.head, '--', 'design/'],
        options,
      );
      return true;
    } catch (error) {
      if (error instanceof GitFailure && error.exit === 1) return false;
      throw error;
    }
  });
}

export function designChanges(
  root: string,
  options: GitOptions & { includeStudio?: boolean } = {},
): Promise<GitResult<string[]>> {
  return result(async () => {
    const status = await git(
      root,
      [
        '--no-optional-locks',
        'status',
        '--porcelain',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--',
        ...(options.includeStudio ? ['design/'] : paths),
      ],
      options,
    );
    return status
      .split('\0')
      .filter(Boolean)
      .map((entry) => entry.slice(3));
  });
}

export async function designDirty(
  root: string,
  options: GitOptions = {},
): Promise<GitResult<boolean>> {
  const changes = await designChanges(root, options);
  return changes.ok ? { ok: true, value: changes.value.length > 0 } : changes;
}

/** Freeze the whole commit tree and extract the design entry from that same tree. */
export function designTree(
  root: string,
  head: string | null,
  options: GitOptions = {},
): Promise<GitResult<DesignTree>> {
  return result(async () => {
    const tree = await stageTree(root, head, paths, options);
    return {
      tree,
      snapshot: await entry(root, tree, options),
      previous: await entry(root, head, options),
    };
  });
}

async function writeTreeWithIndex(
  root: string,
  head: string | null,
  options: GitOptions,
  stage: (index: string, dir: string) => Promise<void>,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'studio-index-'));
  const index = join(dir, 'index');
  try {
    await git(root, ['read-tree', head ?? '--empty'], options, index);
    await stage(index, dir);
    return (await git(root, ['write-tree'], options, index)).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function stageTree(
  root: string,
  head: string | null,
  paths: string[],
  options: GitOptions,
): Promise<string> {
  return writeTreeWithIndex(root, head, options, async (index, dir) => {
    // Listing eligible paths first also lets Git stage deletions and skip ignored files.
    const files = await git(
      root,
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths],
      options,
      index,
    );
    if (files !== '') {
      const pathspec = join(dir, 'paths');
      await writeFile(pathspec, files);
      await git(
        root,
        [
          '--literal-pathspecs',
          'add',
          '-A',
          `--pathspec-from-file=${pathspec}`,
          '--pathspec-file-nul',
        ],
        options,
        index,
      );
    }
  });
}

function commitMessage(summary: string): string {
  const line = summary.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' ').trim();
  return [...`design: ${line}`].slice(0, 72).join('').trimEnd();
}

async function stillAt(root: string, expected: GitHead, options: GitOptions): Promise<void> {
  const current = await readHead(root, options);
  if (current.branch !== expected.branch || current.head !== expected.head) {
    throw new GitFailure({ code: 'git', message: 'HEAD moved while applying the decision' });
  }
}

/** Update only the recorded ref. The frozen tree never rereads the working tree. */
export function acceptDesign(
  root: string,
  head: GitHead,
  tree: DesignTree,
  reviewed: string | null,
  summary: string,
  options: GitOptions & { beforeUpdate?: (intent: AcceptIntent) => GitResult<void> } = {},
): Promise<GitResult<{ commit?: string }>> {
  return result(async () => {
    if (tree.snapshot !== reviewed) throw new GitFailure(changedSinceReview);
    await stillAt(root, head, options);
    if (tree.snapshot === tree.previous) return {};
    const commit = await commitTree(root, head, tree.tree, summary, options);
    return { commit };
  });
}

async function commitTree(
  root: string,
  head: GitHead,
  tree: string,
  summary: string,
  options: GitOptions & { beforeUpdate?: (intent: AcceptIntent) => GitResult<void> },
): Promise<string> {
  const commit = (
    await git(
      root,
      [
        'commit-tree',
        tree,
        ...(head.head === null ? [] : ['-p', head.head]),
        '-m',
        commitMessage(summary),
      ],
      options,
    )
  ).trim();
  const saved = options.beforeUpdate?.({ ...head, commit });
  if (saved && !saved.ok) throw new GitFailure(saved.error);
  await stillAt(root, head, options);
  await git(
    root,
    [
      'update-ref',
      ...(head.branch === null ? ['--no-deref', 'HEAD'] : [`refs/heads/${head.branch}`]),
      commit,
      head.head ?? '',
    ],
    options,
  );
  return commit;
}

/** Commit just these paths on an existing HEAD, leaving unrelated index entries intact. */
export function commitDesignPaths(
  root: string,
  paths: string[],
  summary: string,
  options: GitOptions = {},
): Promise<GitResult<{ commit?: string }>> {
  return result(async () => {
    if (paths.length === 0) return {};
    const head = await readHead(root, options);
    if (head.head === null) throw new GitFailure({ code: 'git', message: 'HEAD has no commit' });
    const tree = await stageTree(
      root,
      head.head,
      paths.map((path) => `:(literal)${path}`),
      options,
    );
    const previous = (await git(root, ['rev-parse', `${head.head}^{tree}`], options)).trim();
    if (tree === previous) return {};
    const commit = await commitTree(root, head, tree, summary, options);
    await stillAt(root, { ...head, head: commit }, options);
    await git(root, ['--literal-pathspecs', 'reset', '-q', '--', ...paths], options);
    return { commit };
  });
}

/** Resolve the checkout's own Git directory, including for a linked worktree. */
export async function gitDirectory(root: string, options: GitOptions = {}): Promise<string> {
  return (await git(root, ['rev-parse', '--absolute-git-dir'], options)).replace(/\n$/, '');
}

/** Commit an edit to the parent tree's file, leaving the checkout's index untouched. */
export function commitDesignFile(
  root: string,
  path: string,
  summary: string,
  update: (contents: Buffer) => Buffer,
  options: GitOptions = {},
): Promise<GitResult<{ commit?: string }>> {
  return result(async () => {
    const head = await readHead(root, options);
    if (head.head === null) throw new GitFailure({ code: 'git', message: 'HEAD has no commit' });
    const entry = await git(
      root,
      [
        '--literal-pathspecs',
        'ls-tree',
        '--format=%(objectmode) %(objectname)',
        head.head,
        '--',
        path,
      ],
      options,
    );
    const [, mode = '100644', blob] = /^(100(?:644|755)) ([0-9a-f]+)\n$/.exec(entry) ?? [];
    // A one-byte encoding lets the Git wrapper return the blob without UTF-8 conversion.
    const contents = blob
      ? Buffer.from(
          await git(root, ['cat-file', 'blob', blob], { ...options, encoding: 'latin1' }),
          'latin1',
        )
      : Buffer.alloc(0);
    const updated = update(contents);
    if (updated.equals(contents)) return {};

    const tree = await writeTreeWithIndex(root, head.head, options, async (index, dir) => {
      const file = join(dir, 'blob');
      await writeFile(file, updated);
      const oid = (
        await git(root, ['hash-object', '-w', '--no-filters', '--', file], options)
      ).trim();
      await git(
        root,
        ['update-index', '--add', '--cacheinfo', `${mode},${oid},${path}`],
        options,
        index,
      );
    });
    return { commit: await commitTree(root, head, tree, summary, options) };
  });
}

/** A reset failure after the ref moved is a warning, with the command for manual recovery. */
export function resetDesignIndex(
  root: string,
  expected: GitHead,
  options: GitOptions = {},
): Promise<GitResult<void>> {
  return result(async () => {
    try {
      await stillAt(root, expected, options);
      await git(root, ['reset', '-q', '--', ...paths], options);
    } catch (error) {
      throw new GitFailure({
        code: 'git',
        message: `${String(error)}. Run \`${resetDesignCommand}\` to update the index.`,
      });
    }
  });
}

/** Find the branch tip containing the accepted commit, even if HEAD was switched after the update. */
export function acceptedIntent(
  root: string,
  intent: AcceptIntent,
  options: GitOptions = {},
): Promise<GitResult<GitHead | null>> {
  return result(async () => {
    if (intent.branch === null) {
      const current = await readHead(root, options);
      return current.branch === null && current.head === intent.commit ? current : null;
    }
    const ref = `refs/heads/${intent.branch}`;
    try {
      await git(root, ['show-ref', '--exists', ref], options);
    } catch (error) {
      if (error instanceof GitFailure && error.exit === 2) return null;
      throw error;
    }
    const head = (await git(root, ['rev-parse', '--verify', `${ref}^{commit}`], options)).trim();
    try {
      await git(root, ['merge-base', '--is-ancestor', intent.commit, head], options);
      return { branch: intent.branch, head };
    } catch (error) {
      if (error instanceof GitFailure && error.exit === 1) return null;
      throw error;
    }
  });
}

function cleanPattern(path: string): string {
  return `/${path.replace(/[\\*?[\] ]/g, '\\$&')}`;
}

/** Restore only design/. For an unborn baseline clear its staged entries, then clean untracked files. */
export function refuseDesign(
  root: string,
  baseline: string | null,
  expected: GitHead,
  options: GitOptions & {
    protectedPaths?: string[];
    beforeRestore?: (protectedPaths: string[]) => GitResult<void>;
  } = {},
): Promise<GitResult<void>> {
  return result(async () => {
    const listed = (output: string) => output.split('\0').filter(Boolean);
    const ignored = listed(
      await git(
        root,
        [
          'ls-files',
          '-z',
          '--others',
          '--ignored',
          '--exclude-standard',
          '--directory',
          '--',
          ...paths,
        ],
        options,
      ),
    );
    const preserve = [...new Set([...(options.protectedPaths ?? []), ...ignored])];
    let restore: string[] | undefined;
    if (baseline === null) {
      restore = ['rm', '-rf', '--cached', '--ignore-unmatch', '--', ...paths];
    } else {
      const staged = listed(await git(root, ['ls-files', '-z', '--', ...paths], options));
      const tracked = listed(
        await git(root, ['ls-tree', '-r', '-z', '--name-only', baseline, '--', 'design/'], options),
      );
      const restoredFiles = [...staged, ...tracked];
      for (const path of preserve) {
        const name = path.replace(/\/$/, '');
        if (
          restoredFiles.some(
            (file) => file === name || name.startsWith(`${file}/`) || file.startsWith(`${name}/`),
          )
        ) {
          throw new GitFailure({
            code: 'git',
            message: `Restoring design/ would overwrite ignored path ${JSON.stringify(name)}`,
          });
        }
      }
      if (staged.length > 0 || tracked.length > 0) {
        restore = ['restore', `--source=${baseline}`, '--staged', '--worktree', '--', ...paths];
      }
    }
    const saved = options.beforeRestore?.(preserve);
    if (saved && !saved.ok) throw new GitFailure(saved.error);
    if (restore) {
      await stillAt(root, expected, options);
      await git(root, restore, options);
    }
    await stillAt(root, expected, options);
    const clean = [
      'clean',
      '-fd',
      '-e',
      '/design/.studio/',
      ...preserve.flatMap((path) => ['-e', cleanPattern(path)]),
      '--',
      'design/',
    ];
    await git(root, clean, options);
    // A single force flag can silently skip nested repositories. Without --directory, ls-files
    // lists those entries with a trailing slash. Leave the repository and keep Refuse retryable.
    const remaining = listed(
      await git(
        root,
        ['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths],
        options,
      ),
    );
    const skipped = remaining.find(
      (path) =>
        path.endsWith('/') &&
        !preserve.some((ignored) => ignored.endsWith('/') && path.startsWith(ignored)),
    );
    if (skipped)
      throw new GitFailure({ code: 'git', message: `git clean skipped repository ${skipped}` });
  });
}
