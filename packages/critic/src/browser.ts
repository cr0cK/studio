import type { Browser, BrowserContext, Page } from 'playwright';

/** Chromium cannot be started: the CLI exits 2 (FND §4.3). */
export class BrowserUnavailable extends Error {}

export const INSTALL_HINT = 'run: pnpm --filter @studio/critic exec playwright install chromium';

/** At most this many pages are open at a time (FND §4.3). */
export const POOL_SIZE = 4;

/**
 * Recycle a page after this many renders to release renderer memory. Measured (evals/herdr-nav/
 * report.md): 8 costs about 13 % of `checks.test.ts`, 32 lets a full check reach 2.7 GiB, and never
 * recycling reaches 6.9 GiB; 16 sits at 1.8 GiB and `checks.test.ts` within 4 % of main.
 */
export const RECYCLE_AFTER = 16;

interface PooledPage {
  page: Page;
  uses: number;
  crashed: boolean;
}

/** A signal waits this long for a Chromium that is still starting, then exits anyway. */
const LAUNCH_GRACE_MS = 10_000;

export interface BrowserSession {
  /** Runs `fn` with a free page of the pool; at most four run at a time. */
  withPage<T>(fn: (page: Page) => Promise<T>): Promise<T>;
  /** Closes Chromium; safe to call twice. */
  close(): Promise<void>;
}

/**
 * Opens one headless Chromium with a pool of pages (FND §4.3). It is closed by `close()`, and also
 * on SIGINT and SIGTERM, before the process exits; if the process dies any other way Chromium,
 * which is driven over a pipe, ends with it.
 */
export async function openBrowser(
  options: { deviceScaleFactor?: number; locale?: string } = {},
): Promise<BrowserSession> {
  let closed = false;
  // The handlers are installed before Chromium starts (below): its process exists well before `launch`
  // resolves, and a SIGINT in that window must still close it and exit 130, not kill us unhandled.
  let launching: Promise<Browser> | undefined;
  /** Memoized: a second signal, or `close()` during a signal, waits for the same cleanup. */
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      closed = true;
      // A launch that never settles must not hold Ctrl-C: Chromium is on a pipe, so it ends with us.
      const started = await Promise.race([
        (launching ?? Promise.resolve(undefined)).catch(() => undefined),
        new Promise<undefined>((resolve) => {
          (setTimeout(resolve, LAUNCH_GRACE_MS) as unknown as NodeJS.Timeout).unref();
        }),
      ]);
      await started?.close().catch(() => undefined);
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    })();
    return closing;
  };
  const stop = (code: number) => () => {
    void close().finally(() => process.exit(code));
  };
  const onSigint = stop(130);
  const onSigterm = stop(143);
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  // Load Playwright only for commands that actually open Chromium.
  launching = import('playwright').then(({ chromium }) =>
    chromium.launch({
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      // Keep Chromium in the caller's cgroup by disabling its systemd user bus connection.
      env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: '/dev/null' },
    }),
  );
  // A launch that fails is reported below; a close that races it must not leave it unhandled.
  launching.catch(() => undefined);
  let browser: Browser;
  try {
    browser = await launching;
  } catch (error) {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    throw new BrowserUnavailable(
      `cannot start Chromium (${(error as Error).message.split('\n')[0]}); ${INSTALL_HINT}`,
    );
  }
  let context: Promise<BrowserContext> | undefined;
  const idle: PooledPage[] = [];
  const waiting: (() => void)[] = [];
  let openOrOpening = 0;

  browser.once('disconnected', () => {
    for (const wake of waiting.splice(0)) wake();
  });

  const acquire = async (): Promise<PooledPage> => {
    while (!closed && browser.isConnected()) {
      const free = idle.pop();
      if (free) return free;
      if (openOrOpening === POOL_SIZE) {
        await new Promise<void>((resolve) => waiting.push(resolve));
        continue;
      }

      openOrOpening++;
      try {
        context ??= browser
          .newContext({
            deviceScaleFactor: options.deviceScaleFactor ?? 1,
            reducedMotion: 'reduce',
            ...(options.locale !== undefined ? { locale: options.locale } : {}),
          })
          .catch((error: unknown) => {
            context = undefined;
            throw error;
          });
        const page = await (await context).newPage();
        if (page.isClosed()) throw new Error('the page closed during acquisition');
        const pooled = { page, uses: 0, crashed: false };
        const removeFromIdle = () => {
          const index = idle.indexOf(pooled);
          if (index !== -1) idle.splice(index, 1);
        };
        page.once('close', () => {
          removeFromIdle();
          openOrOpening--;
          waiting.shift()?.();
        });
        page.once('crash', () => {
          // A crashed page is still open. Keep its slot reserved until Playwright closes it.
          pooled.crashed = true;
          removeFromIdle();
          void page.close().catch(() => undefined);
        });
        return pooled;
      } catch (error) {
        openOrOpening--;
        waiting.shift()?.();
        throw error;
      }
    }
    throw new Error('the browser is closed');
  };

  return {
    async withPage(fn) {
      const pooled = await acquire();
      const { page } = pooled;
      try {
        return await fn(page);
      } finally {
        pooled.uses++;
        if (pooled.uses >= RECYCLE_AFTER && !pooled.crashed && !page.isClosed()) {
          await page.close().catch(() => undefined);
        }
        // If recycling failed and the page is still usable, offer it again and retry on release.
        if (!pooled.crashed && !page.isClosed()) {
          idle.push(pooled);
          waiting.shift()?.();
        }
      }
    },
    close,
  };
}
