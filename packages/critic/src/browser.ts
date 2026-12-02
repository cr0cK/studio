import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

/** Chromium cannot be started: the CLI exits 2 (FND §4.3). */
export class BrowserUnavailable extends Error {}

export const INSTALL_HINT = 'run: pnpm --filter @studio/critic exec playwright install chromium';

/** At most this many pages are open at a time (FND §4.3). */
export const POOL_SIZE = 4;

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
  options: { deviceScaleFactor?: number } = {},
): Promise<BrowserSession> {
  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  } catch (error) {
    throw new BrowserUnavailable(
      `cannot start Chromium (${(error as Error).message.split('\n')[0]}); ${INSTALL_HINT}`,
    );
  }
  let context: BrowserContext | undefined;
  const idle: Page[] = [];
  const waiting: ((page: Page) => void)[] = [];
  let created = 0;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    await browser.close().catch(() => undefined);
  };
  const stop = (code: number) => () => {
    void close().finally(() => process.exit(code));
  };
  const onSigint = stop(130);
  const onSigterm = stop(143);
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  const acquire = async (): Promise<Page> => {
    const free = idle.pop();
    if (free) return free;
    if (created < POOL_SIZE) {
      created++;
      try {
        context ??= await browser.newContext({
          deviceScaleFactor: options.deviceScaleFactor ?? 1,
          reducedMotion: 'reduce',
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
