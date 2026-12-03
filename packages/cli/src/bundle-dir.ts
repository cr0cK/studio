import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  linkSync,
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
export class ExportRefused extends Error {
  constructor(
    message: string,
    readonly kind: 'destination' | 'busy' = 'destination',
  ) {
    super(message);
  }
}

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
  // A link is not a bundle: it is never renamed into place nor deleted as one.
  if (!lstatOrUndefined(dir)?.isDirectory()) return undefined;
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
  const temp = join(dirname(lock), `.studio-lock-${randomUUID()}`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    // Publish the filled file exclusively so a paused writer never leaves an empty lock.
    try {
      linkSync(temp, lock);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

const pidOf = (text: string): number | undefined => {
  const n = Number.parseInt(text.trim(), 10);
  return Number.isInteger(n) && n > 0 && String(n) === text.trim() ? n : undefined;
};

/**
 * Creates `<dir>.lock` exclusively, holding this pid. A lock that names a live process, or an
 * empty one younger than 10 s, refuses. A stale one is removed by one taker at a time, under
 * `<lock>.takeover` (created exclusively): the taker reads the lock again, removes it only when it
 * still is the stale one, and creates its own; a lock that changed hands is never touched.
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
  const staleness = (): { stale: boolean; pid: number | undefined } | undefined => {
    try {
      const text = readFileSync(lock, 'utf8');
      const age = Date.now() - statSync(lock).mtimeMs;
      const pid = pidOf(text);
      return {
        pid,
        stale: pid !== undefined ? !alive(pid) : text.trim() === '' && age > STALE_EMPTY_MS,
      };
    } catch {
      return undefined;
    }
  };
  const seen = staleness();
  if (seen === undefined) {
    // The holder released it between our two calls: one more try.
    if (tryCreate(lock)) return release;
    throw new ExportRefused(`${lock} is held by another export`, 'busy');
  }
  if (!seen.stale)
    throw new ExportRefused(`${lock} is held by another export (pid ${seen.pid ?? '?'})`, 'busy');

  const takeover = `${lock}.takeover`;
  if (!tryCreate(takeover)) {
    // Another taker is at work, or died in the few lines below; that file is never removed here,
    // since removing it blindly could take another taker's.
    throw new ExportRefused(
      `${lock} is being taken over by another export; run it again (if it stays, remove ${takeover})`,
      'busy',
    );
  }
  try {
    const again = staleness();
    if (again?.stale && again.pid === seen.pid) rmSync(lock, { force: true });
    if (!tryCreate(lock))
      throw new ExportRefused(`${lock} changed hands while it was taken over`, 'busy');
  } finally {
    rmSync(takeover, { force: true });
  }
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
    // With the lock held, this process's own pid is a reused one: its leftovers are dead runs'.
    if ((alive(pid) && pid !== process.pid) || bundleFeature(path) !== feature) continue;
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
export function publishBundle(
  dir: string,
  feature: string,
  files: BundleFiles,
  hooks: PublishHooks = {},
): void {
  const tmp = `${dir}.tmp-${process.pid}`;
  const old = `${dir}.old-${process.pid}`;
  // `<dir>.tmp-<pid>` and `<dir>.old-<pid>` of this pid can only be a pid reused by an earlier run:
  // they go when they are a bundle of this feature, and stop the export when they are not.
  for (const leftover of [tmp, old]) {
    if (lstatOrUndefined(leftover) === undefined) continue;
    if (bundleFeature(leftover) !== feature) {
      throw new ExportRefused(`${leftover} exists and is not a bundle of ${feature}; remove it`);
    }
    rmSync(leftover, { recursive: true, force: true });
  }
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
