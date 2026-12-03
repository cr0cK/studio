import { type ChildProcess, spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { acquireLock, isStudioProcess } from './lock.js';

const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function studioDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-lock-'));
  dirs.push(dir);
  return dir;
}

const DEAD = 2 ** 22 + 12345; // above any pid_max in practice: no such process
// Every test pid is a studio that started, but the dead one.
const isStudio = async (pid: number) => pid !== DEAD;
const lockText = (dir: string) => readFileSync(join(dir, 'lock'), 'utf8').trim();

describe('the lock of a checkout (LIV §1)', () => {
  test('is created holding the pid, and removed on release', async () => {
    const dir = studioDir();
    const result = await acquireLock(dir, { pid: 101, isStudio });
    expect(result.ok).toBe(true);
    expect(lockText(dir)).toBe('101');
    if (result.ok) {
      expect(await result.lock.holds()).toBe(true);
      await result.lock.release();
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test('a live studio keeps it: the second studio is refused with the first one pid', async () => {
    const dir = studioDir();
    await acquireLock(dir, { pid: 101, isStudio });
    expect(await acquireLock(dir, { pid: 102, isStudio })).toEqual({
      ok: false,
      reason: 'running',
      pid: 101,
    });
    expect(lockText(dir)).toBe('101');
    expect(readdirSync(dir)).toEqual(['lock']);
  });

  test('a stale lock is taken over, and nothing is left behind', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
    const result = await acquireLock(dir, { pid: 103, isStudio });
    expect(result.ok).toBe(true);
    expect(lockText(dir)).toBe('103');
    expect(readdirSync(dir)).toEqual(['lock']);
  });

  test('a lock that holds no pid is stale', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), 'garbage');
    expect((await acquireLock(dir, { pid: 104, isStudio })).ok).toBe(true);
  });

  test('a stale lock naming a live process that is not studio is taken over', async () => {
    const dir = studioDir();
    const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
    children.push(sleeper);
    const pid = sleeper.pid as number;
    writeFileSync(join(dir, 'lock'), `${pid}\n`);
    expect(await isStudioProcess(pid, '/nowhere/studio/bin.js')).toBe(false);
    const result = await acquireLock(dir, { pid: 105, entry: '/nowhere/studio/bin.js' });
    expect(result.ok).toBe(true);
    expect(lockText(dir)).toBe('105');
  });

  test('a live process running the entry script as `up` is a studio; as another command, not', async () => {
    const dir = studioDir();
    const entry = join(realpathSync(dir), 'bin.js');
    writeFileSync(entry, 'setTimeout(() => {}, 30000);');
    const up = spawn(process.execPath, [entry, 'up'], { stdio: 'ignore' });
    children.push(up);
    const mcp = spawn(process.execPath, [entry, 'mcp'], { stdio: 'ignore' });
    children.push(mcp);
    await expect
      .poll(() => isStudioProcess(up.pid as number, entry), {
        interval: 25,
        timeout: 5000,
        message: 'Expected the up child to be recognized as a studio process within 5 seconds',
      })
      .toBe(true);
    expect(await isStudioProcess(mcp.pid as number, entry)).toBe(false);
    expect(await isStudioProcess(DEAD, entry)).toBe(false);
  });

  test('concurrent starters over a stale lock: exactly one studio wins, every time', async () => {
    for (let round = 0; round < 40; round++) {
      const dir = studioDir();
      writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
      const pids = [201, 202, 203, 204, 205, 206];
      const results = await Promise.all(
        pids.map((pid) => acquireLock(dir, { pid, isStudio, isAlive: () => true })),
      );
      const winners = results.flatMap((r, i) => (r.ok ? [pids[i]] : []));
      expect(winners).toHaveLength(1);
      expect(lockText(dir)).toBe(String(winners[0]));
      expect(readdirSync(dir)).toEqual(['lock']);
    }
  });

  test('concurrent starters over no lock: exactly one wins', async () => {
    for (let round = 0; round < 20; round++) {
      const dir = studioDir();
      const pids = [301, 302, 303, 304];
      const results = await Promise.all(
        pids.map((pid) => acquireLock(dir, { pid, isStudio, isAlive: () => true })),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
    }
  });

  test('a starter that read the stale lock too late finds a live one, and leaves it alone', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
    let a: Awaited<ReturnType<typeof acquireLock>> | undefined;
    // B read the stale lock; before B enters the takeover, A takes it over.
    const b = await acquireLock(dir, {
      pid: 402,
      isStudio,
      isAlive: () => true,
      hooks: {
        afterRead: async () => {
          a = await acquireLock(dir, { pid: 401, isStudio, isAlive: () => true });
        },
      },
    });
    expect(a?.ok).toBe(true);
    expect(b).toEqual({ ok: false, reason: 'running', pid: 401 });
    expect(lockText(dir)).toBe('401');
    expect(readdirSync(dir)).toEqual(['lock']);
  });

  test('a starter that finds no lock in the moment of a takeover wins, and the taker is refused', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
    let c: Awaited<ReturnType<typeof acquireLock>> | undefined;
    const b = await acquireLock(dir, {
      pid: 502,
      isStudio,
      isAlive: () => true,
      hooks: {
        afterUnlink: async () => {
          c = await acquireLock(dir, { pid: 503, isStudio, isAlive: () => true });
        },
      },
    });
    expect(b).toEqual({ ok: false, reason: 'raced' });
    expect(c?.ok).toBe(true);
    expect(lockText(dir)).toBe('503');
    expect(readdirSync(dir)).toEqual(['lock']);
  });

  test('a takeover guard held by a live studio is waited for, then refused as busy', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
    writeFileSync(join(dir, 'lock.guard'), '777\n');
    const result = await acquireLock(dir, {
      pid: 701,
      isStudio,
      isAlive: () => true,
      guardWaitMs: 100,
    });
    expect(result).toEqual({ ok: false, reason: 'busy' });
    expect(lockText(dir)).toBe(String(DEAD));
  });

  test('a guard left by a studio that died is removed', async () => {
    const dir = studioDir();
    writeFileSync(join(dir, 'lock'), `${DEAD}\n`);
    writeFileSync(join(dir, 'lock.guard'), `${DEAD}\n`);
    const result = await acquireLock(dir, { pid: 702, isStudio, isAlive: (p) => p !== DEAD });
    expect(result.ok).toBe(true);
    expect(readdirSync(dir)).toEqual(['lock']);
  });

  test('release leaves another studio lock alone', async () => {
    const dir = studioDir();
    const result = await acquireLock(dir, { pid: 601, isStudio });
    writeFileSync(join(dir, 'lock'), '602\n');
    if (result.ok) await result.lock.release();
    expect(lockText(dir)).toBe('602');
    mkdirSync(join(dir, 'x'));
  });
});
