import {
  closeSync,
  existsSync,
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
import { basename, dirname, join, sep } from 'node:path';

/** The file system side of `studio export` (HOF §1): destination, lock, leftovers, atomic publish. */

/** An export refused before it wrote anything, or one that cannot go on. */
export class ExportRefused extends Error {}

const isInside = (path: string, parent: string): boolean =>
  path === parent || path.startsWith(parent.endsWith(sep) ? parent : parent + sep);

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

/** `path`, with `realpath` applied to its nearest existing ancestor. */
export function resolveDestination(path: string): string {
  let existing = path;
  const rest: string[] = [];
  while (lstatOrUndefined(existing) === undefined) {
    const parent = dirname(existing);
    if (parent === existing) break;
    rest.unshift(basename(existing));
    existing = parent;
  }
  let real: string;
  try {
    real = realpathSync(existing);
  } catch {
    throw new ExportRefused(`cannot resolve ${existing}`);
  }
  return join(real, ...rest);
}

/** Refuses a destination that holds `design/`, is inside it, or is not a directory (HOF §1). */
export function checkDestination(dest: string, designDir: string): void {
  const design = realpathSync(designDir);
  const exportRoot = join(design, '.export');
  if (isInside(design, dest)) throw new ExportRefused(`${dest} contains design/`);
  if (isInside(dest, design) && !(isInside(dest, exportRoot) && dest !== exportRoot)) {
    throw new ExportRefused(`${dest} is inside design/; only a directory under design/.export/ is`);
  }
  const stat = lstatOrUndefined(dest);
  if (stat && !stat.isDirectory()) throw new ExportRefused(`${dest} exists and is not a directory`);
}

/** Every entry under a directory, as paths relative to it; a link or other special file counts. */
function entriesUnder(dir: string): { path: string; regular: boolean }[] {
  const out: { path: string; regular: boolean }[] = [];
  const walk = (current: string, prefix: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(current, entry.name), rel);
      else out.push({ path: rel, regular: entry.isFile() });
    }
  };
  walk(dir, '');
  return out;
}

/** The feature a directory's `bundle.json` names, when it is a bundle. */
function bundleFeature(dir: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8')) as {
      format?: unknown;
      feature?: unknown;
    };
    return parsed.format === 1 && typeof parsed.feature === 'string' ? parsed.feature : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The destination must be missing, empty, or a previous bundle of this feature that holds no file
 * the export would not write (HOF §1).
 */
export function checkDestinationContent(dest: string, feature: string, writes: Set<string>): void {
  if (lstatOrUndefined(dest) === undefined) return;
  const entries = entriesUnder(dest);
  if (entries.length === 0) return;
  if (bundleFeature(dest) !== feature) {
    throw new ExportRefused(`${dest} is not empty and is not a bundle of ${feature}`);
  }
  const foreign = entries.find((e) => !e.regular || !writes.has(e.path));
  if (foreign) {
    throw new ExportRefused(`${dest} holds ${foreign.path}, which the export would not write`);
  }
}

// ---- the lock ---------------------------------------------------------------------------------

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const STALE_EMPTY_MS = 10_000;

function tryCreate(lock: string): boolean {
  try {
    const fd = openSync(lock, 'wx', 0o600);
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

const pidOf = (text: string): number | undefined => {
  const n = Number.parseInt(text.trim(), 10);
  return Number.isInteger(n) && n > 0 && String(n) === text.trim() ? n : undefined;
};

/**
 * Creates `<dir>.lock` exclusively, holding this pid. A lock that names a live process, or an
 * empty one younger than 10 s, refuses; a stale one is renamed to `.stale-<pid>`, deleted when it
 * still names the stale pid (renamed back, and refused, otherwise) and created again.
 */
export function acquireLock(lock: string): () => void {
  const release = () => {
    try {
      if (pidOf(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock, { force: true });
    } catch {
      // already gone
    }
  };
  if (tryCreate(lock)) return release;
  let text: string;
  let age: number;
  try {
    text = readFileSync(lock, 'utf8');
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    // The holder released it between our two calls: one more try.
    if (tryCreate(lock)) return release;
    throw new ExportRefused(`${lock} is held by another export`);
  }
  const pid = pidOf(text);
  const stale = pid !== undefined ? !alive(pid) : text.trim() === '' && age > STALE_EMPTY_MS;
  if (!stale) throw new ExportRefused(`${lock} is held by another export (pid ${pid ?? '?'})`);
  const moved = `${lock}.stale-${process.pid}`;
  renameSync(lock, moved);
  let still = false;
  try {
    still = pidOf(readFileSync(moved, 'utf8')) === pid;
  } catch {
    still = false;
  }
  if (!still) {
    try {
      renameSync(moved, lock);
    } catch {
      // a new lock was created meanwhile: it stays
    }
    throw new ExportRefused(`${lock} changed hands while it was taken over`);
  }
  rmSync(moved, { force: true });
  if (!tryCreate(lock)) throw new ExportRefused(`${lock} was taken by another export`);
  return release;
}

// ---- leftovers --------------------------------------------------------------------------------

interface Leftover {
  path: string;
  kind: 'tmp' | 'old';
  mtime: number;
}

/** The `<dir>.tmp-<pid>` and `<dir>.old-<pid>` of a dead run that hold a bundle of this feature. */
function leftoversOf(dir: string, feature: string): Leftover[] {
  const parent = dirname(dir);
  const name = basename(dir);
  const out: Leftover[] = [];
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return out;
  }
  for (const entry of names) {
    const m = new RegExp(
      `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(tmp|old)-(\\d+)$`,
    ).exec(entry);
    if (!m) continue;
    const pid = Number(m[2]);
    const path = join(parent, entry);
    if (alive(pid) || bundleFeature(path) !== feature) continue;
    out.push({ path, kind: m[1] as 'tmp' | 'old', mtime: statSync(path).mtimeMs });
  }
  return out;
}

/** With the lock held: a bundle left at `<dir>.old-<pid>` by an interrupted run comes back. */
export function restoreInterrupted(dir: string, feature: string): void {
  if (lstatOrUndefined(dir) !== undefined) return;
  const old = leftoversOf(dir, feature)
    .filter((l) => l.kind === 'old')
    .sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : 1))[0];
  if (old) renameSync(old.path, dir);
}

/** With the lock held and `<dir>` in place: the leftovers of dead runs are removed. */
export function removeLeftovers(dir: string, feature: string): void {
  if (lstatOrUndefined(dir) === undefined) return;
  for (const l of leftoversOf(dir, feature)) rmSync(l.path, { recursive: true, force: true });
}

// ---- publishing -------------------------------------------------------------------------------

export interface BundleFiles {
  text: Record<string, string>;
  /** Base64, by bundle path. */
  binary: Record<string, string>;
}

/** The paths of a bundle, `bundle.json` first, the rest in order. */
export function bundlePaths(files: BundleFiles): string[] {
  const all = [...Object.keys(files.text), ...Object.keys(files.binary)].sort();
  return ['bundle.json', ...all.filter((p) => p !== 'bundle.json')];
}

function writeBundle(dir: string, files: BundleFiles): void {
  mkdirSync(dir, { recursive: true });
  for (const path of bundlePaths(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    const text = files.text[path];
    writeFileSync(
      full,
      text !== undefined ? text : Buffer.from(files.binary[path] as string, 'base64'),
    );
  }
}

export interface PublishHooks {
  /** Runs after the previous bundle was renamed away and before the new one is renamed in. */
  betweenRenames?: () => void;
}

/**
 * Builds the bundle in `<dir>.tmp-<pid>`, then renames the previous one to `<dir>.old-<pid>` and
 * the new one to `<dir>`; a failure before the second rename puts the previous one back.
 */
export function publishBundle(dir: string, files: BundleFiles, hooks: PublishHooks = {}): void {
  const tmp = `${dir}.tmp-${process.pid}`;
  const old = `${dir}.old-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  rmSync(old, { recursive: true, force: true });
  try {
    writeBundle(tmp, files);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
  const hadPrevious = existsSync(dir);
  try {
    if (hadPrevious) renameSync(dir, old);
    try {
      hooks.betweenRenames?.();
      renameSync(tmp, dir);
    } catch (error) {
      if (hadPrevious) renameSync(old, dir);
      throw error;
    }
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }
  if (hadPrevious) rmSync(old, { recursive: true, force: true });
}
