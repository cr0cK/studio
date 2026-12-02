/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from '@studio/critic';
import { type RunningStudio, startStudio } from '@studio/server';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { addDemoFonts } from './test-support.js';

const WORKSPACE = fileURLToPath(new URL('../../../', import.meta.url));
const WEB = join(WORKSPACE, 'apps/web');
const FIXTURE = new URL('../../core/fixtures/notes/design', import.meta.url);
const OVERVIEW = 'design/pages/home/overview.json';
const FRAME = 'iframe[sandbox]';

type Browser = Awaited<ReturnType<typeof openBrowser>>;
type Page = Parameters<Parameters<Browser['withPage']>[0]>[0];
let browser: Browser;
const repos: string[] = [];
const studios: RunningStudio[] = [];
const firstPort = 29000 + Math.floor(Math.random() * 100) * 10;
let nextPort = firstPort;

function newestSource(path: string): number {
  return Math.max(
    statSync(path).mtimeMs,
    ...readdirSync(path, { withFileTypes: true }).map((entry) => {
      const file = join(path, entry.name);
      return entry.isDirectory() ? newestSource(file) : statSync(file).mtimeMs;
    }),
  );
}

beforeAll(async () => {
  const built = join(WEB, 'dist/index.html');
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
  if (browser) {
    await browser.withPage(async (page) => {
      await page.unrouteAll({ behavior: 'wait' });
      await page.goto('about:blank');
    });
  }
  for (const studio of studios.splice(0)) await studio.close();
  for (const root of repos.splice(0)) rmSync(root, { force: true, recursive: true });
});

afterAll(async () => browser?.close());

function demo(): string {
  const root = mkdtempSync(join(tmpdir(), 'studio-canvas-browser-'));
  repos.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  cpSync(FIXTURE, join(root, 'design'), { recursive: true });
  return root;
}

function edit(path: string, before: string, after: string) {
  const input = readFileSync(path, 'utf8');
  expect(input).toContain(before);
  writeFileSync(path, input.replace(before, after));
}

async function setup(root: string) {
  const first = nextPort;
  nextPort += 10;
  const studio = await startStudio({
    root,
    agent: false,
    mode: 'channel',
    entry: '/nowhere/studio/bin.js',
    webDir: join(WEB, 'dist'),
    ports: { first, last: first + 9 },
  });
  studios.push(studio);
  return studio;
}

function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

function frame(page: Page) {
  return page.frameLocator(FRAME);
}

async function state(page: Page, id: string, viewport: string, theme = 'light') {
  await frame(page).locator(`.studio-screen[data-studio-state="${id}"]`).waitFor();
  expect(await page.locator(FRAME).getAttribute('src')).toBe(
    `/draw/state/${id}?viewport=${viewport}&theme=${theme}`,
  );
}

async function chooseOverview(page: Page) {
  await button(page, 'OVERVIEW Overview').click();
  await state(page, 'OVERVIEW', '1280');
}

test('the real canvas shows each tab, size, theme, sheet and inline overlay; links select the target', async () => {
  const root = demo();
  edit(
    join(root, 'design/studio.json'),
    '"viewports": {}',
    '"viewports": {"wide":{"width":1450,"height":920}}',
  );
  edit(join(root, OVERVIEW), '"id": "OVERVIEW",', '"id": "OVERVIEW", "viewports": ["wide"],');
  edit(
    join(root, 'design/kit/Button.json'),
    '"interactive": true,',
    '"examples": [{"label":"Add a note","variant":{"kind":"primary"},"state":"default","props":{"label":"New note"}}], "interactive": true,',
  );
  addDemoFonts(join(root, 'design'));
  const studio = await setup(root);
  await browser.withPage(async (page) => {
    await page.route('**/draw/state/OVERVIEW?*', async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        '</body>',
        '<script id="sandbox-proof">document.body.dataset.executed = "yes"</script></body>',
      );
      await route.fulfill({ response, body: html });
    });
    await page.goto(studio.url);
    await chooseOverview(page);
    expect(await button(page, 'Pages').getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator(FRAME).getAttribute('sandbox')).toBe('allow-same-origin');
    await frame(page).locator('#sandbox-proof').waitFor({ state: 'attached' });
    expect(await frame(page).locator('body').getAttribute('data-executed')).toBeNull();
    expect(
      await frame(page)
        .locator('html')
        .evaluate(async (html) => {
          await html.ownerDocument.fonts.ready;
          return [...html.ownerDocument.fonts].some((font) => font.status === 'loaded');
        }),
    ).toBe(true);

    await button(page, 'Compact').click();
    await state(page, 'OVERVIEW', '375');
    expect(await page.locator(FRAME).evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(447);
    await frame(page).locator('.studio-device').waitFor();

    await button(page, 'Medium').click();
    await state(page, 'OVERVIEW', '768');
    expect(await frame(page).locator('.studio-device').count()).toBe(0);
    await button(page, 'Expanded').click();
    await state(page, 'OVERVIEW', '1280');

    await button(page, 'All').click();
    expect(await page.locator('.drawing-label').allTextContents()).toEqual([
      'Compact',
      'Medium',
      'Expanded',
    ]);
    await expect.poll(() => page.locator(FRAME).count()).toBe(3);
    await expect
      .poll(() =>
        page
          .locator(FRAME)
          .first()
          .evaluate((el) => el.getBoundingClientRect().width),
      )
      .toBeLessThan(447);

    await page.getByLabel('Extra viewport').selectOption('wide');
    await state(page, 'OVERVIEW', 'wide');
    expect(await page.locator(FRAME).evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(1450);
    await button(page, 'Medium').click();
    await button(page, 'Dark').click();
    await state(page, 'OVERVIEW', '768', 'dark');
    expect(await frame(page).locator('html').getAttribute('data-studio-theme')).toBe('dark');
    await button(page, 'Light').click();
    await state(page, 'OVERVIEW', '768');
    expect(await frame(page).locator('html').getAttribute('data-studio-theme')).toBe('light');

    const nav = frame(page).locator('a[data-studio-to="NOTES-LIST"]').first();
    expect(await nav.getAttribute('href')).toBe('/draw/state/NOTES-LIST');
    await nav.click();
    await state(page, 'NOTES-LIST', '768');
    await frame(page).locator('a[data-studio-to="NOTES-SORT"]').first().press('Enter');
    await state(page, 'NOTES-SORT', '768');
    expect(await page.locator('.tree-item[aria-current="true"]').textContent()).toMatch(
      /^NOTES-SORT/,
    );

    await button(page, 'Kit').click();
    await button(page, 'Button').click();
    await frame(page).getByRole('heading', { name: 'Add a note', exact: true }).waitFor();
    await frame(page).getByRole('button', { name: 'New note', exact: true }).waitFor();
    await button(page, 'Dialog').click();
    const dialog = frame(page).locator('[data-studio-component="Dialog"]');
    await dialog.waitFor();
    expect(await dialog.evaluate((el) => getComputedStyle(el).position)).toBe('relative');
    expect(await frame(page).locator('[data-studio-layer="modal"]').count()).toBe(0);

    await button(page, 'Note').click();
    for (const view of ['ref', 'row', 'card', 'header']) {
      await frame(page).getByRole('heading', { name: view, exact: true }).waitFor();
    }
    await frame(page)
      .getByText('Groceries-Groceries-Groceries-Groceries-Groceries')
      .first()
      .waitFor();
    await button(page, 'Layout').click();
    await button(page, 'App layout').click();
    await frame(page).locator('a[data-studio-to="NOTES-LIST"]').first().waitFor();
    expect(await page.locator(FRAME).getAttribute('src')).toBe(
      '/draw/layout?viewport=768&theme=light',
    );
    expect(await page.getByText('No art director session').count()).toBe(1);
  });
});

async function timing(
  page: Page,
  change: () => void,
  expected: string,
  present = true,
): Promise<number> {
  const start = performance.now();
  change();
  await page.waitForFunction(
    ({ expected, present }) => {
      const doc = document.querySelector('iframe')?.contentDocument;
      return doc?.body?.textContent?.includes(expected) === present;
    },
    { expected, present },
    { timeout: 1000 },
  );
  const elapsed = performance.now() - start;
  expect(elapsed, `live draw for "${expected}"`).toBeLessThanOrEqual(1000);
  return Math.round(elapsed);
}

test('writes, atomic saves and deletes redraw within 1000 ms, preserving the document and scroll', async () => {
  const root = demo();
  const file = join(root, OVERVIEW);
  const input = JSON.parse(readFileSync(file, 'utf8'));
  const text = (value: string) => ({ type: 'Text', props: { text: value } });
  input.tree.sections.push({
    type: 'Section',
    props: { title: 'Reload test' },
    children: [
      text('Live canvas original text'),
      ...Array.from({ length: 100 }, (_, i) => text(`Scrollable row ${i + 1}`)),
    ],
  });
  const original = JSON.stringify(input);
  writeFileSync(file, original);
  const studio = await setup(root);

  await browser.withPage(async (page) => {
    await page.goto(studio.url);
    await chooseOverview(page);
    await frame(page)
      .getByText('Groceries', { exact: true })
      .first()
      .waitFor({ state: 'attached' });
    const doc = frame(page).locator('html');
    await doc.evaluate((el) => {
      el.dataset.kept = 'true';
      el.ownerDocument.defaultView?.scrollTo(0, 360);
    });
    const scroll = () => doc.evaluate((el) => el.ownerDocument.defaultView?.scrollY);
    await expect.poll(scroll).toBe(360);
    const unchanged = async () => {
      expect(await doc.getAttribute('data-kept')).toBe('true');
      expect(await scroll()).toBe(360);
      expect(await button(page, 'OVERVIEW Overview').getAttribute('aria-current')).toBe('true');
    };

    const write = await timing(
      page,
      () => writeFileSync(file, original.replace('Live canvas original text', 'Direct write text')),
      'Direct write text',
    );
    await unchanged();
    const atomic = await timing(
      page,
      () => {
        writeFileSync(
          `${file}.tmp`,
          original.replace('Live canvas original text', 'Atomic save text'),
        );
        renameSync(`${file}.tmp`, file);
      },
      'Atomic save text',
    );
    await unchanged();
    const deleted = await timing(
      page,
      () => rmSync(join(root, 'design/data/note.json')),
      'Groceries',
      false,
    );
    await unchanged();
    console.info(
      `Canvas reload measured ${write} ms (write), ${atomic} ms (atomic save), ${deleted} ms (delete)`,
    );

    // A marker on the body would be removed by any in-place redraw.
    await frame(page)
      .locator('body')
      .evaluate((body) => {
        const marker = body.ownerDocument.createElement('span');
        marker.id = 'unchanged-marker';
        body.append(marker);
      });
    const settings = join(root, 'design/pages/settings/settings.json');
    edit(settings, '"title": "Settings"', '"title": "Preferences"');
    await page.getByText('Preferences', { exact: true }).waitFor();
    // The tree updates before a draw request finishes. Give a mistaken redraw time to replace the marker.
    await page.waitForTimeout(500);
    expect(await frame(page).locator('#unchanged-marker').count()).toBe(1);

    // Reject a draw refresh while allowing the stream and model requests to complete.
    await page.route('**/draw/state/OVERVIEW?*', (route) =>
      route.fulfill({ status: 500, body: 'draw failed' }),
    );
    const failed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/draw/state/OVERVIEW' && response.status() === 500,
    );
    writeFileSync(file, original.replace('Live canvas original text', 'Failed refresh text'));
    await failed;
    expect(await frame(page).getByText('Atomic save text', { exact: true }).count()).toBe(1);
    expect(await frame(page).getByText('Failed refresh text', { exact: true }).count()).toBe(0);
    await page.unroute('**/draw/state/OVERVIEW?*');

    writeFileSync(file, '{invalid');
    await page.getByText('design/ has errors', { exact: true }).waitFor();
    expect(await frame(page).getByText('Atomic save text', { exact: true }).count()).toBe(1);
    await unchanged();
    writeFileSync(file, original);
    await page.getByText('design/ has errors', { exact: true }).waitFor({ state: 'hidden' });
    await frame(page)
      .getByText('Live canvas original text', { exact: true })
      .waitFor({ state: 'attached' });
    await unchanged();

    rmSync(file);
    await button(page, 'OVERVIEW Overview').waitFor({ state: 'hidden' });
    expect(await page.locator('.tree-item[aria-current="true"]').count()).toBe(1);
  });
});

test('the error banner stands alone at an invalid start and an empty model falls back to its layout', async () => {
  const root = demo();
  const file = join(root, 'design/studio.json');
  const studioJson = readFileSync(file, 'utf8');
  writeFileSync(file, '{invalid');
  const studio = await setup(root);
  await browser.withPage(async (page) => {
    await page.goto(studio.url);
    await page.getByText('design/ has errors', { exact: true }).waitFor();
    expect(await page.locator('.design-errors').textContent()).toContain('design/studio.json');
    expect(await page.locator(FRAME).count()).toBe(0);

    rmSync(join(root, 'design/pages'), { recursive: true });
    writeFileSync(file, studioJson);
    await page.getByText('No page yet', { exact: true }).waitFor();
    await frame(page).locator('main').waitFor();
    expect(await page.locator(FRAME).getAttribute('src')).toBe(
      '/draw/layout?viewport=1280&theme=light',
    );

    rmSync(join(root, 'design/layout'), { recursive: true });
    writeFileSync(file, studioJson.replace('"pages"', '"ia"'));
    await page.getByText('Nothing to draw yet', { exact: true }).waitFor();
    expect(await page.locator(FRAME).count()).toBe(0);
    expect(await page.getByText('design/ has errors', { exact: true }).count()).toBe(0);
  });
});
