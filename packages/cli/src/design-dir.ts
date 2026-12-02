import { execFileSync } from 'node:child_process';
import {
  closeSync,
  fchmodSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEXT = /\.(json|md|tsx?|css|svg)$/;
const SKIPPED_DIRS = new Set(['.render', '.export', 'extract', 'node_modules']);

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
export function writeFileReplacing(path: string, content: string): void {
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
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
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
