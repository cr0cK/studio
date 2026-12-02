import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '@studio/critic';
import { afterAll, afterEach, beforeAll, expect } from 'vitest';

const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));
const WEB = join(WORKSPACE, 'apps/web');
const FIXTURE = new URL('../../core/fixtures/notes/design', import.meta.url);
export const WEB_DIST = join(WEB, 'dist');
export const OVERVIEW = 'design/pages/home/overview.json';
export const FRAME = 'iframe[sandbox]';

type Browser = Awaited<ReturnType<typeof openBrowser>>;
export type Page = Parameters<Parameters<Browser['withPage']>[0]>[0];

export async function screenshot(page: Page, name: string, fallback = 'mcp-p1-shots') {
  const dir = process.env.STUDIO_SHOTS ?? join(tmpdir(), fallback);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name), fullPage: true });
}

function newestSource(path: string): number {
  return Math.max(
    statSync(path).mtimeMs,
    ...readdirSync(path, { withFileTypes: true }).map((entry) => {
      const file = join(path, entry.name);
      return entry.isDirectory() ? newestSource(file) : statSync(file).mtimeMs;
    }),
  );
}

export function browserSuite() {
  let browser: Browser | undefined;
  const repos: string[] = [];
  const studios: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    const built = join(WEB_DIST, 'index.html');
    if (
      !existsSync(built) ||
      statSync(built).mtimeMs <
        Math.max(newestSource(join(WEB, 'src')), statSync(join(WEB, 'index.html')).mtimeMs)
    ) {
      execFileSync('pnpm', ['--filter', '@studio/web', 'build'], { cwd: WORKSPACE, stdio: 'pipe' });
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

  afterAll(async () => browser?.close());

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
