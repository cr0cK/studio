import { link, readFile, readlink, realpath, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/**
 * Whether `pid` is a live studio: alive, and on Linux running studio's entry script (given as a
 * real path) with the command `up`.
 */
export async function isStudioProcess(pid: number, entry: string): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (process.platform !== 'linux') return true;
  let cmdline: string;
  try {
    cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  const args = cmdline.split('\0');
  const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => '/');
  for (let i = 0; i < args.length - 1; i++) {
    const real = await realpath(resolve(cwd, args[i] as string)).catch(() => undefined);
    if (real === entry && args[i + 1] === 'up') return true;
  }
  return false;
}

export interface LockHandle {
  /** Whether the lock file still names this studio. */
  holds(): Promise<boolean>;
  /** Removes the lock when it is still this studio's. */
  release(): Promise<void>;
}

export type LockResult =
  | { ok: true; lock: LockHandle }
  | { ok: false; reason: 'running'; pid: number }
  /** Another studio won the race to take over a stale lock, or the takeover guard stayed taken. */
  | { ok: false; reason: 'raced' | 'busy' };

export interface LockOptions {
  /** This studio's pid; the process's own by default. */
  pid?: number;
  /** Whether a pid is a live studio; `isStudioProcess` of `entry` by default. */
  isStudio?: (pid: number) => Promise<boolean>;
  entry?: string;
  /** Whether a process exists, for the takeover guard; `kill(pid, 0)` by default. */
  isAlive?: (pid: number) => boolean;
  /** How long to wait for another studio's takeover to end. */
  guardWaitMs?: number;
  /** Test seam: runs between the steps of a takeover. */
  hooks?: { afterRead?: () => Promise<void>; afterUnlink?: () => Promise<void> };
}

const parsePid = (text: string): number | undefined => {
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const isError = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isError(error, 'EPERM');
  }
};

/**
 * Takes `<dir>/lock` for one studio per checkout (LIV §1). A file is created whole under a private
 * name and published with `link`, which fails when the target exists: no step overwrites another
 * studio's lock, and no reader sees one half written. A stale lock is removed only under
 * `lock.guard`, taken the same way, by the one studio that holds it: it reads the lock again there,
 * removes it only when it is still the stale one, and creates its own. Nothing else removes a lock,
 * so a live studio's lock is never moved, and a studio that loses the race by one step is refused.
 */
export async function acquireLock(dir: string, options: LockOptions = {}): Promise<LockResult> {
  const pid = options.pid ?? process.pid;
  const isStudio =
    options.isStudio ?? ((other: number) => isStudioProcess(other, options.entry ?? ''));
  const path = join(dir, 'lock');
  const guard = join(dir, 'lock.guard');
  const own = join(dir, `lock.tmp-${pid}`);
  const ownGuard = join(dir, `lock.guard-tmp-${pid}`);
  // Created new (`wx`): a link planted at the name is removed, never written through.
  for (const file of [own, ownGuard]) {
    await unlink(file).catch(() => undefined);
    await writeFile(file, `${pid}\n`, { flag: 'wx' });
  }

  /** Takes the guard, waiting for a live holder; false when it stays taken. */
  const takeGuard = async (): Promise<boolean> => {
    const deadline = Date.now() + (options.guardWaitMs ?? 3000);
    for (;;) {
      try {
        await link(ownGuard, guard);
        return true;
      } catch (error) {
        if (!isError(error, 'EEXIST')) throw error;
      }
      const holder = parsePid((await readText(guard)) ?? '');
      // The holder crashed inside its takeover, which takes microseconds: its guard is stale.
      if (holder === undefined || holder === pid || !(options.isAlive ?? alive)(holder)) {
        await unlink(guard).catch(() => undefined);
        continue;
      }
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await link(own, path);
        return { ok: true, lock: handle(path, pid) };
      } catch (error) {
        if (!isError(error, 'EEXIST')) throw error;
      }
      const text = await readText(path);
      if (text === undefined) continue; // gone since: create it
      const holder = parsePid(text);
      if (holder !== undefined && holder !== pid && (await isStudio(holder))) {
        return { ok: false, reason: 'running', pid: holder };
      }
      await options.hooks?.afterRead?.();
      if (!(await takeGuard())) return { ok: false, reason: 'busy' };
      try {
        // Under the guard nobody else removes a lock: what is there is what was read, or newer.
        if ((await readText(path)) !== text) continue;
        await unlink(path);
        await options.hooks?.afterUnlink?.();
        try {
          await link(own, path);
          return { ok: true, lock: handle(path, pid) };
        } catch (error) {
          if (!isError(error, 'EEXIST')) throw error;
          return { ok: false, reason: 'raced' }; // a starter that found no lock was faster
        }
      } finally {
        if (parsePid((await readText(guard)) ?? '') === pid)
          await unlink(guard).catch(() => undefined);
      }
    }
    return { ok: false, reason: 'raced' };
  } finally {
    await unlink(own).catch(() => undefined);
    await unlink(ownGuard).catch(() => undefined);
  }
}

function handle(path: string, pid: number): LockHandle {
  const holds = async () => {
    const text = await readText(path).catch(() => undefined);
    return text !== undefined && parsePid(text) === pid;
  };
  return {
    holds,
    async release() {
      if (await holds()) await unlink(path).catch(() => undefined);
    },
  };
}
