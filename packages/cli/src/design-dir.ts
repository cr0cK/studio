import { execFileSync } from 'node:child_process';
import {
  closeSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IGNORED_DIRS, isScanned } from '@studio/core';

const TEXT = /\.(json|md|tsx?|css|svg)$/;
const SKIPPED_DIRS = new Set(['.studio', '.render', '.export', 'extract', 'node_modules']);

function isRealDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The top of the git work tree holding `dir`, or undefined outside one. */
function workTreeTop(dir: string): string | undefined {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/, ''); // git ends the path with one newline; the path itself may end in a space
    return top === '' ? undefined : top;
  } catch {
    return undefined;
  }
}

/**
 * The directory holding `design/`: the given one or its nearest parent in the same git work tree,
 * never one of an enclosing repository.
 */
export function findDesignRoot(cwd: string): string | undefined {
  let dir = resolve(cwd);
  const top = workTreeTop(dir);
  for (;;) {
    // `lstat`: a link named design is never followed, so a write never leaves the project.
    if (isRealDirectory(join(dir, 'design'))) return dir;
    if (top !== undefined && realpathSync(dir) === realpathSync(top)) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function inGitRepository(dir: string): boolean {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // Inside `.git` the command succeeds and prints `false`.
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Every file of `design/` as a map of `design/…` paths to contents. Files that are not text (the
 * fonts) are listed with an empty content: the checks only need to know they exist.
 */
export function readDesignFiles(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) || dir !== join(root, 'design')) walk(full);
      } else if (entry.isFile()) {
        const path = relative(root, full).split(sep).join('/');
        files[path] = TEXT.test(entry.name) ? readFileSync(full, 'utf8') : '';
      }
    }
  };
  walk(join(root, 'design'));
  return files;
}

/**
 * Writes a file by renaming a temporary file over it: a symbolic link at the target is replaced,
 * never followed, so the file it points to stays untouched.
 */
export function writeFileReplacing(path: string, content: string | Uint8Array): void {
  writeFilesReplacing([[path, content]]);
}

/**
 * Writes several files like `writeFileReplacing`, all staged before the first is put in place: a
 * name that cannot be staged fails the whole write before any file is replaced.
 */
export function writeFilesReplacing(files: [path: string, content: string | Uint8Array][]): void {
  const staged: { temp: string; path: string }[] = [];
  try {
    for (const [path, content] of files) staged.push({ temp: stageFile(path, content), path });
    for (const { temp, path } of staged) renameSync(temp, path);
  } catch (error) {
    for (const { temp } of staged) rmSync(temp, { force: true });
    throw error;
  }
}

/** Writes the content to a new temporary file next to `path`, and returns its name. */
function stageFile(path: string, content: string | Uint8Array): string {
  const temp = `${path}.${process.pid}.tmp`;
  let mode: number | undefined;
  try {
    const stat = lstatSync(path);
    // Only a regular file lends its mode; a link gets the default.
    if (stat.isFile()) mode = stat.mode & 0o777;
  } catch {
    // a new file keeps the default mode
  }
  // `wx` throws before creating anything when the name is taken, so a colliding file is never removed.
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content);
      fchmodSync(fd, mode ?? 0o666 & ~process.umask());
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  return temp;
}

/** The seed catalog: `packages/core/seed/`, next to `src/` and `dist/` of this package. */
const SEED_DIR = fileURLToPath(new URL('../../core/seed', import.meta.url));

/** The seed catalog as a map of paths relative to `design/` to contents. */
export function readSeedFiles(dir: string = SEED_DIR): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files[relative(dir, full).split(sep).join('/')] = readFileSync(full, 'utf8');
      }
    }
  };
  walk(dir);
  return files;
}

/** The font files of `design/fonts/` as base64, by path under it (the renderer inlines them). */
export function readFonts(root: string): Record<string, string> {
  const fonts: Record<string, string> = {};
  const base = join(root, 'design', 'fonts');
  const walk = (dir: string) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        fonts[relative(base, full).split(sep).join('/')] = readFileSync(full).toString('base64');
      }
    }
  };
  walk(base);
  return fonts;
}

export interface Changes {
  /** Files that exist now and differ from `HEAD` (added, modified, renamed to, untracked). */
  present: string[];
  /** Files `HEAD` has and the work tree no longer does (deleted, renamed from). */
  removed: string[];
}

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * The files under `design/` whose work-tree content differs from `HEAD`, the untracked ones
 * included; undefined when there is no `HEAD`. The index is not consulted: a change staged and then
 * undone in the work tree is not a change.
 */
export function changedFiles(root: string): Changes | undefined {
  try {
    git(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  } catch {
    return undefined;
  }
  const present = new Set<string>();
  const removed = new Set<string>();
  const diff = git(root, [
    'diff',
    '--name-status',
    '-z',
    '-M',
    '--relative',
    'HEAD',
    '--',
    'design',
  ]).split('\0');
  for (let i = 0; i < diff.length; i++) {
    const status = diff[i] as string;
    if (status === '') continue;
    const path = diff[++i] as string;
    if (status.startsWith('R') || status.startsWith('C')) {
      const to = diff[++i] as string;
      present.add(to);
      if (status.startsWith('R')) removed.add(path);
    } else if (status.startsWith('D')) removed.add(path);
    else present.add(path);
  }
  const untracked = git(root, ['ls-files', '-o', '--exclude-standard', '-z', '--', 'design']).split(
    '\0',
  );
  for (const path of untracked) if (path !== '') present.add(path);
  // A file deleted and then recreated is present, not removed.
  for (const path of present) removed.delete(path);
  return { present: [...present].sort(), removed: [...removed].sort() };
}

/** The files of `design/` as `HEAD` holds them, in the shape of `readDesignFiles`. */
export function readHeadFiles(root: string): Record<string, string> {
  const prefix = git(root, ['rev-parse', '--show-prefix']).replace(/\n$/, '');
  const names = git(root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'design'])
    .split('\0')
    .filter(Boolean);
  const files: Record<string, string> = {};
  for (const name of names) {
    // `ls-tree` names are relative to `root`, the directory that holds `design/`.
    const path = name;
    if (!path.startsWith('design/')) throw new Error(`unexpected path ${JSON.stringify(name)}`);
    files[path] = TEXT.test(path) ? git(root, ['show', `HEAD:${prefix}${path}`]) : '';
  }
  return files;
}

/** The commit `rev` names, as a full hash, or undefined when it names none. */
export function resolveCommit(root: string, rev: string): string | undefined {
  try {
    const out = execFileSync(
      'git',
      ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    return out === '' ? undefined : out;
  } catch {
    return undefined;
  }
}

/**
 * The path a tree entry takes under `dest`: refused when a segment is empty, `.`, `..` or `.git`,
 * when it holds a backslash, or when it would land outside `dest`.
 */
export function safeEntryPath(dest: string, path: string): string {
  const bad =
    path.includes('\\') ||
    path.split('/').some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === '.git');
  const full = resolve(dest, path);
  if (bad || path.startsWith('/') || !full.startsWith(resolve(dest) + sep)) {
    throw new Error(`the tree holds an unsafe path: ${JSON.stringify(path)}`);
  }
  return full;
}

/** The files of `design/` at a commit, written under `dest` (no git needed to read them after). */
export function extractDesignAt(root: string, commit: string, dest: string): number {
  const entries = execFileSync('git', ['ls-tree', '-r', '-z', commit, '--', 'design'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 1 << 28,
  })
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  let count = 0;
  for (const entry of entries) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(entry);
    // A file only: a link or a submodule of `design/` is not read.
    if (m?.[2] !== 'blob' || m[1] === '120000') continue;
    const name = m[4] as string;
    // `ls-tree` names are relative to `root`, the directory that holds `design/`.
    const path = name;
    if (!path.startsWith('design/')) throw new Error(`unexpected path ${JSON.stringify(name)}`);
    const content = execFileSync('git', ['cat-file', 'blob', m[3] as string], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 1 << 28,
    });
    const full = safeEntryPath(dest, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    count++;
  }
  return count;
}

/**
 * The files under `design/` that git ignores, outside the export and render outputs: a bundle built
 * from them is not what a commit holds. `undefined` when git cannot say.
 */
export function ignoredFiles(root: string): string[] | undefined {
  try {
    return git(root, [
      'ls-files',
      '-o',
      '-i',
      '--exclude-standard',
      '-z',
      '--',
      'design',
      ':(exclude)design/.export',
      ':(exclude)design/.render',
    ])
      .split('\0')
      .filter(Boolean);
  } catch {
    return undefined;
  }
}

export interface Sources {
  /** Source files by display path, `/`-separated. */
  files: Record<string, string>;
  /** Files named or found that could not be read. */
  unread: { file: string; reason: string }[];
}

/**
 * The Dart and CSS files under the given paths, taken from `cwd` (FND §6.1), by path relative to
 * `base`, the directory holding `design/`, so a location does not depend on where the command runs;
 * a path outside `base` is shown whole. Symbolic links met while walking are not
 * followed, the directories the scanner ignores and `.git` are not entered, and `skipDir` (the
 * design model itself) is not read back. Throws when a path does not exist.
 */
export function readSources(
  inputs: string[],
  cwd: string,
  base: string,
  skipDir?: string,
): Sources {
  const files: Record<string, string> = {};
  const unread: Sources['unread'] = [];
  const ignored = new Set([...IGNORED_DIRS, '.git']);
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const skipped = skipDir === undefined ? undefined : real(skipDir);
  const posix = (path: string) => path.split(sep).join('/');
  for (const input of inputs) {
    const root = resolve(cwd, input);
    // The input itself may be a link: the user named it.
    let stat: import('node:fs').Stats;
    try {
      stat = statSync(root);
    } catch {
      throw new Error(`no such path: ${input}`);
    }
    const inside = !relative(resolve(base), root).startsWith('..');
    // Outside the repository a path is shown whole: two inputs cannot share a name.
    const display = (full: string) => {
      if (!inside) return posix(full);
      const rel = posix(relative(resolve(base), full));
      return rel === '' ? basename(full) : rel;
    };
    // Compared as real paths: a link or an alias of design/ is design/.
    const realRoot = real(root);
    if (
      skipped !== undefined &&
      (realRoot === skipped || realRoot.startsWith(`${skipped}${sep}`))
    ) {
      unread.push({
        file: display(root),
        reason: 'inside design/, which is the model, not a source',
      });
      continue;
    }
    const read = (full: string) => {
      try {
        files[display(full)] = readFileSync(full, 'utf8');
      } catch (error) {
        unread.push({ file: display(full), reason: `cannot read: ${(error as Error).message}` });
      }
    };
    if (stat.isFile()) {
      if (!isScanned(basename(realRoot), false)) {
        const generated = /\.(g|freezed)\.dart$/.test(realRoot);
        unread.push({
          file: display(root),
          reason: generated ? 'a generated file' : 'not a Dart or CSS file',
        });
      } else read(root);
      continue;
    }
    // The directories the scanner ignores are ignored when named too; what lies above one is not
    // judged. The name is the real one: a link called `src` to `build` is `build`.
    if (ignored.has(basename(realRoot))) {
      unread.push({ file: display(root), reason: 'an ignored directory' });
      continue;
    }
    const walk = (dir: string) => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        unread.push({ file: display(dir), reason: `cannot read: ${(error as Error).message}` });
        return;
      }
      for (const entry of entries.sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!ignored.has(entry.name) && real(full) !== skipped) walk(full);
        } else if (entry.isFile() && isScanned(entry.name, false)) read(full);
      }
    };
    walk(root);
  }
  return { files, unread };
}
