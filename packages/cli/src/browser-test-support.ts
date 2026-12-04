import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '@studio/critic';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';

const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURE = new URL('../../core/fixtures/notes/design', import.meta.url);
// Build into a per-worker temp directory so browser tests never race `pnpm build` or each other.
export const WEB_DIST = mkdtempSync(join(tmpdir(), 'studio-web-dist-'));
export const OVERVIEW = 'design/pages/home/overview.json';
export const FRAME = 'iframe[sandbox]';

process.once('exit', () => {
  rmSync(WEB_DIST, { recursive: true, force: true });
});

type Browser = Awaited<ReturnType<typeof openBrowser>>;
export type Page = Parameters<Parameters<Browser['withPage']>[0]>[0];

export async function screenshot(page: Page, name: string, fallback = 'mcp-p1-shots') {
  const dir = process.env.STUDIO_SHOTS ?? join(tmpdir(), fallback);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name), fullPage: true });
}

export function browserSuite() {
  let browser: Browser | undefined;
  const repos: string[] = [];
  const studios: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    if (!existsSync(join(WEB_DIST, 'index.html'))) {
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@studio/web',
          'exec',
          'vite',
          'build',
          '--outDir',
          WEB_DIST,
          '--emptyOutDir',
          '--bypass-lock',
        ],
        { cwd: WORKSPACE, stdio: 'pipe' },
      );
    }
    browser = await openBrowser();
  }, 60_000);

  afterEach(async () => {
    const pageClosed = await Promise.allSettled([
      browser?.withPage(async (page) => {
        await page.unrouteAll({ behavior: 'wait' });
        await page.goto('about:blank');
      }),
    ]);
    const studiosClosed = await Promise.allSettled(studios.splice(0).map((close) => close()));
    for (const root of repos.splice(0)) rmSync(root, { force: true, recursive: true });
    const failures = [...pageClosed, ...studiosClosed].flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, 'failed to clean up browser test');
  });

  afterAll(async () => {
    await browser?.close();
    rmSync(WEB_DIST, { recursive: true, force: true });
  });

  function demo(): string {
    const root = mkdtempSync(join(tmpdir(), 'studio-canvas-browser-'));
    repos.push(root);
    execFileSync('git', ['init', '-q'], { cwd: root });
    cpSync(FIXTURE, join(root, 'design'), { recursive: true });
    return root;
  }

  return {
    demo,
    track: (close: () => Promise<void>) => studios.push(close),
    withPage: <T>(fn: (page: Page) => Promise<T>) => {
      if (!browser) throw new Error('the browser did not start');
      return browser.withPage(fn);
    },
  };
}

export function edit(path: string, before: string, after: string) {
  const input = readFileSync(path, 'utf8');
  expect(input).toContain(before);
  writeFileSync(path, input.replace(before, after));
}

export function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

export function frame(page: Page) {
  return page.frameLocator(FRAME);
}

export async function state(page: Page, id: string, viewport: string, theme = 'light') {
  await frame(page).locator(`.studio-screen[data-studio-state="${id}"]`).waitFor();
  expect(await page.locator(FRAME).getAttribute('src')).toBe(
    `/draw/state/${id}?viewport=${viewport}&theme=${theme}`,
  );
}

export async function chooseOverview(page: Page) {
  await button(page, 'OVERVIEW Overview').click();
  await state(page, 'OVERVIEW', '1280');
}
