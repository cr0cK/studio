import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

/** Chromium cannot be started: the CLI exits 2 (FND §4.3). */
export class BrowserUnavailable extends Error {}

export const INSTALL_HINT = 'run: pnpm --filter @studio/critic exec playwright install chromium';

/** At most this many pages are open at a time (FND §4.3). */
export const POOL_SIZE = 4;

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
  launching = chromium.launch({
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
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
  let context: BrowserContext | undefined;
  const idle: Page[] = [];
  const waiting: ((page: Page) => void)[] = [];
  let created = 0;

  const acquire = async (): Promise<Page> => {
    const free = idle.pop();
    if (free) return free;
    if (created < POOL_SIZE) {
      created++;
      try {
        context ??= await browser.newContext({
          deviceScaleFactor: options.deviceScaleFactor ?? 1,
          reducedMotion: 'reduce',
          ...(options.locale !== undefined ? { locale: options.locale } : {}),
        });
        return await context.newPage();
      } catch (error) {
        created--;
        throw error;
      }
    }
    return new Promise((resolve) => waiting.push(resolve));
  };
  const release = (page: Page) => {
    const next = waiting.shift();
    if (next) next(page);
    else idle.push(page);
  };

  return {
    async withPage(fn) {
      if (closed) throw new Error('the browser is closed');
      const page = await acquire();
      try {
        return await fn(page);
      } finally {
        release(page);
      }
    },
    close,
  };
}
