import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { type Browser, chromium, type Page } from 'playwright';
import { beforeAll, expect, type TestContext, test, vi } from 'vitest';
import { type BrowserSession, openBrowser, POOL_SIZE, RECYCLE_AFTER } from './browser.js';
import { isolateTempDir } from './test-temp.js';

beforeAll(isolateTempDir);

async function openTestBrowser({ onTestFinished }: TestContext): Promise<BrowserSession> {
  const session = await openBrowser();
  onTestFinished(async () => {
    await session.close();
    await session.close();
  });
  return session;
}

test('recycles a page after RECYCLE_AFTER sequential uses', async (testContext) => {
  const session = await openTestBrowser(testContext);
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

test('the recycling threshold is 16 (see its comment before changing it)', () => {
  expect(RECYCLE_AFTER).toBe(16);
});

test('replaces a recycling page for a queued caller within the four-page cap', async (testContext) => {
  const session = await openTestBrowser(testContext);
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

class FakePage extends EventEmitter {
  #closed = false;

  isClosed() {
    return this.#closed;
  }

  async close() {
    // Playwright reports the close event asynchronously after the crash event.
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.#closed = true;
    this.emit('close');
  }
}

function fakeBrowser({ onTestFinished }: TestContext) {
  const context = { newPage: vi.fn(async () => new FakePage()) };
  let connected = true;
  const browser = Object.assign(new EventEmitter(), {
    newContext: vi.fn(async () => context),
    isConnected: () => connected,
    async close() {
      connected = false;
      // A transport disconnect can arrive without page-close events.
      browser.emit('disconnected');
    },
  });
  const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browser as unknown as Browser);
  onTestFinished(() => {
    launch.mockRestore();
  });
  return { context, newContext: browser.newContext };
}

function holdPages({ onTestFinished }: TestContext, session: BrowserSession, count: number) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(release);

  let allAcquired = () => {};
  const acquired = new Promise<void>((resolve) => {
    allAcquired = resolve;
  });
  let remaining = count;
  const done = Promise.allSettled(
    Array.from({ length: count }, () =>
      session.withPage(() => {
        if (--remaining === 0) allAcquired();
        return held;
      }),
    ),
  );
  return { acquired, done, release };
}

test('rejects a queued caller when close() disconnects the browser', {
  timeout: 3_000,
}, async (t) => {
  const { context } = fakeBrowser(t);
  const session = await openTestBrowser(t);
  const active = holdPages(t, session, POOL_SIZE);
  await active.acquired;

  const render = vi.fn(async () => {});
  const queued = session.withPage(render);
  const rejected = expect(queued).rejects.toThrow('the browser is closed');
  await session.close();
  await rejected;
  expect(render).not.toHaveBeenCalled();
  expect(context.newPage).toHaveBeenCalledTimes(POOL_SIZE);

  active.release();
  await active.done;
});

test('replaces a page that crashes mid-render for a queued caller', {
  timeout: 3_000,
}, async (t) => {
  const { context } = fakeBrowser(t);
  const crashedPage = new FakePage();
  context.newPage.mockResolvedValueOnce(crashedPage);
  const session = await openTestBrowser(t);
  const crash = new Error('render interrupted by page crash');

  const render = session.withPage(async (page) => {
    expect(page).toBe(crashedPage);
    crashedPage.emit('crash');
    throw crash;
  });
  const active = holdPages(t, session, POOL_SIZE - 1);
  const queued = session.withPage(async (page) => page);
  await expect(render).rejects.toBe(crash);
  await expect(queued).resolves.not.toBe(crashedPage);
  expect(crashedPage.isClosed()).toBe(true);
  expect(context.newPage).toHaveBeenCalledTimes(POOL_SIZE + 1);

  active.release();
  await active.done;
});

test('retries a rejected newContext with all four slots available', {
  timeout: 3_000,
}, async (t) => {
  const { context, newContext } = fakeBrowser(t);
  const failure = new Error('context creation failed');
  newContext.mockRejectedValueOnce(failure);
  const session = await openTestBrowser(t);

  const render = vi.fn(async () => {});
  await expect(session.withPage(render)).rejects.toBe(failure);
  expect(render).not.toHaveBeenCalled();

  const retry = holdPages(t, session, POOL_SIZE);
  await retry.acquired;
  expect(newContext).toHaveBeenCalledTimes(2);
  expect(context.newPage).toHaveBeenCalledTimes(POOL_SIZE);

  retry.release();
  await retry.done;
});

function childrenOf(pid: string): string[] {
  const { stdout, stderr, status, error } = spawnSync('pgrep', ['-P', pid], { encoding: 'utf8' });
  if (error) throw error;
  if (status === 1) return [];
  if (status !== 0) throw new Error(`pgrep -P ${pid} failed (${status}): ${stderr}`);
  return stdout.trim().split('\n');
}

test('keeps Chromium descendants out of the systemd Chromium app scope', async (testContext) => {
  if (process.platform !== 'linux' || !existsSync('/proc/self/cgroup')) {
    testContext.skip('Linux cgroup information is unavailable');
  }
  const userSystemd = spawnSync(
    'busctl',
    [
      '--user',
      '--quiet',
      '--timeout=2s',
      'call',
      'org.freedesktop.systemd1',
      '/org/freedesktop/systemd1',
      'org.freedesktop.DBus.Peer',
      'Ping',
    ],
    { stdio: 'ignore', timeout: 3_000 },
  );
  if (userSystemd.status !== 0) testContext.skip('No reachable systemd user session over D-Bus');

  const session = await openTestBrowser(testContext);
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
});
