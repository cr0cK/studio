import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { type BrowserSession, openBrowser, POOL_SIZE, RECYCLE_AFTER } from './browser.js';

let session: BrowserSession;
beforeEach(async () => {
  session = await openBrowser();
}, 60_000);
afterEach(async () => {
  await session?.close();
  await session?.close();
});

test('recycles a page after RECYCLE_AFTER sequential uses', async () => {
  const first = await session.withPage(async (page) => page);
  for (let use = 1; use < RECYCLE_AFTER; use++) {
    await session.withPage(async (page) => {
      expect(page).toBe(first);
      expect(page.isClosed()).toBe(false);
    });
  }
  const replacement = await session.withPage(async (page) => page);
  expect(replacement).not.toBe(first);
  expect(first.isClosed()).toBe(true);
});

test('keeps the recycling threshold at 16: lower costs about 13 % of the render time', () => {
  expect(RECYCLE_AFTER).toBe(16);
});

test('replaces a recycling page for a queued caller within the four-page cap', async () => {
  const first = await session.withPage(async (page) => page);
  for (let use = 1; use < RECYCLE_AFTER - 1; use++) {
    await session.withPage(async () => {});
  }
  const context = first.context();
  let peak = context.pages().length;
  context.on('page', () => {
    peak = Math.max(peak, context.pages().length);
  });

  let releaseFirst = () => {};
  const allActive = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let releaseOthers = () => {};
  const replacementAcquired = new Promise<void>((resolve) => {
    releaseOthers = resolve;
  });
  const activePages = new Set<Page>();
  const active = Array.from({ length: POOL_SIZE }, () =>
    session.withPage(async (page) => {
      activePages.add(page);
      if (activePages.size === POOL_SIZE) releaseFirst();
      await (page === first ? allActive : replacementAcquired);
    }),
  );
  const queued = session.withPage(async (page) => {
    releaseOthers();
    expect(activePages.size).toBe(POOL_SIZE);
    expect(first.isClosed()).toBe(true);
    expect(activePages.has(page)).toBe(false);
    expect(page.context()).toBe(context);
    expect(context.pages()).toHaveLength(POOL_SIZE);
  });
  await Promise.all([...active, queued]);
  expect(peak).toBe(POOL_SIZE);
});

function childrenOf(pid: string): string[] {
  const { stdout, stderr, status, error } = spawnSync('pgrep', ['-P', pid], { encoding: 'utf8' });
  if (error) throw error;
  if (status === 1) return [];
  if (status !== 0) throw new Error(`pgrep -P ${pid} failed (${status}): ${stderr}`);
  return stdout.trim().split('\n');
}

test.skipIf(process.platform !== 'linux' || !existsSync('/proc/self/cgroup'))(
  'keeps Chromium descendants out of the systemd Chromium app scope',
  async () => {
    await session.withPage(async (page) => {
      await page.setContent('<p>Chromium cgroup check</p>');
      const pending = childrenOf(String(process.pid));
      const checked: string[] = [];
      for (const pid of pending) {
        pending.push(...childrenOf(pid));
        try {
          const command = readFileSync(`/proc/${pid}/comm`, 'utf8');
          if (!/^chrom(?:e|ium)/.test(command)) continue;
          const cgroup = readFileSync(`/proc/${pid}/cgroup`, 'utf8');
          expect(cgroup, `Chromium PID ${pid}`).not.toContain('app-org.chromium');
          checked.push(pid);
        } catch (error) {
          // A child can exit while the process tree is being walked.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      expect(checked.length).toBeGreaterThan(0);
    });
  },
);
