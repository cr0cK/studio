/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureGitignore, type RunningStudio, type StudioEvent } from '@studio/server';
import { PNG } from 'pngjs';
import { expect, test } from 'vitest';
import { BIN, ports } from './bridge-support.js';
import {
  browserSuite,
  chooseOverview,
  edit,
  OVERVIEW,
  type Page,
  WEB_DIST,
} from './browser-test-support.js';
import { runUp } from './up.js';

const browser = browserSuite();
const PLAN = { level: 'page', targets: ['overview'], reason: 'Improve the overview' };
const QUERY = 'Notes navigation';
type ReferenceInput = {
  title: string;
  app: string;
  platform?: string;
  imageUrl: string;
  sourceUrl: string;
};
const ITEM = {
  title: 'Notebook overview',
  app: 'Field Notes',
  platform: 'iOS',
  imageUrl: 'https://images.example.test/notebook.png',
  sourceUrl: 'https://mobbin.example.test/screens/notebook',
};
const FAILED_ITEM = {
  title: 'Shared notes',
  app: 'Margin',
  imageUrl: 'https://images.example.test/missing.png',
  sourceUrl: 'https://mobbin.example.test/screens/shared-notes',
};
const IMAGE = 'design/.studio/references/s1/i1.png';
const SELECTION = {
  set: 's1',
  item: 'i1',
  title: ITEM.title,
  app: ITEM.app,
  platform: ITEM.platform,
  sourceUrl: ITEM.sourceUrl,
  image: IMAGE,
};
const MISSING = {
  error: { code: 'unknown-reference', message: 'This reference no longer exists' },
};
const IMAGE_WIDTH = 240;

function png(color: readonly number[]) {
  const image = new PNG({ width: IMAGE_WIDTH, height: 300 });
  image.data.fill(Buffer.from(color));
  return PNG.sync.write(image);
}

const images = new Map([
  [ITEM.imageUrl, png([82, 124, 109, 255])],
  ['https://images.example.test/folders.png', png([109, 132, 179, 255])],
  ['https://images.example.test/search.png', png([180, 122, 102, 255])],
]);

function committedDemo() {
  const root = browser.demo();
  ensureGitignore(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('config', 'user.name', 'Studio Test');
  git('config', 'user.email', 'studio@example.invalid');
  git('add', 'design');
  git('commit', '-qm', 'design: demo baseline');
  return root;
}

function artDirector({ port, token }: RunningStudio) {
  async function send(path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}/agent/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(6000),
    });
    return {
      status: response.status,
      data: response.status === 204 ? undefined : await response.json(),
    };
  }
  async function call<T = unknown>(path: string, body: unknown = {}): Promise<T> {
    const { status, data } = await send(path, body);
    expect(status, JSON.stringify(data)).toBe(200);
    return data as T;
  }
  async function next(kind: StudioEvent['kind']) {
    const { status, data } = await send('next?wait=5');
    expect(status, `waiting for ${kind}`).toBe(200);
    const event = data as StudioEvent;
    expect(event.kind).toBe(kind);
    await call('ack', { id: event.id });
    return event.payload;
  }
  return {
    call,
    next,
    async expectNoEvent() {
      expect(await send('next?wait=1')).toEqual({ status: 204, data: undefined });
    },
    async plan() {
      return (await call<{ iteration: number }>('plan', PLAN)).iteration;
    },
    async references(
      query = QUERY,
      items: readonly ReferenceInput[] = [ITEM],
      set = 's1',
      failed = 0,
    ) {
      expect(await call('references', { query, items })).toEqual({ set });
      expect(await next('references-ready')).toEqual({ set, ok: items.length - failed, failed });
    },
  };
}

async function start(root: string) {
  const stop = new AbortController();
  let end = () => {};
  const done = new Promise<number>((resolve) => {
    end = () => resolve(0);
  });
  let ready!: (studio: RunningStudio) => void;
  const listening = new Promise<RunningStudio>((resolve) => {
    ready = resolve;
  });
  const errors: string[] = [];
  const up = runUp(['--inbox'], {
    cwd: root,
    stdout: () => {},
    stderr: (message) => errors.push(message),
    up: {
      pluginList: async () => '[{"id":"studio@studio","enabled":true}]',
      launch: () => ({ done, stop: end }),
      claudeConfig: { home: root, configDir: root },
      entry: BIN,
      webDir: WEB_DIST,
      ports: ports(),
      ready,
      stop: stop.signal,
      referenceDownload: async (url) => {
        const bytes = images.get(url);
        return bytes ? { ok: true, bytes, type: 'image/png' } : { ok: false, error: 'http 404' };
      },
    },
  });
  browser.track(async () => {
    stop.abort();
    expect(await up, errors.join('')).toBe(0);
  });
  const studio = await Promise.race([
    listening,
    up.then((code) => {
      throw new Error(`studio up exited with ${code}: ${errors.join('')}`);
    }),
  ]);
  const agent = artDirector(studio);
  await agent.call('hello');
  return { url: studio.url, agent };
}

function localUrl(url: URL, origin: string) {
  return url.origin === origin || ['data:', 'blob:', 'about:'].includes(url.protocol);
}

function withPage(url: string, fn: (page: Page) => Promise<void>) {
  return browser.withPage(async (page) => {
    page.setDefaultTimeout(8000);
    const context = page.context();
    const origin = new URL(url).origin;
    await context.route(
      (target) => !localUrl(target, origin),
      (route) => route.abort(),
    );
    try {
      await fn(page);
    } finally {
      await context.unrouteAll({ behavior: 'wait' });
    }
  });
}

const references = (page: Page) => page.getByRole('tabpanel', { name: 'References' });
const chat = (page: Page) => page.getByRole('tabpanel', { name: 'Chat' });
const iterationCard = (page: Page) => page.getByRole('region', { name: 'Open iteration' });
const referenceSet = (page: Page, query: string) =>
  references(page).getByRole('region', { name: `“${query}”`, exact: true });

async function showReferences(page: Page) {
  await page.getByRole('tab', { name: 'References', exact: true }).click();
  await references(page).waitFor();
}

async function openItem(page: Page) {
  await referenceSet(page, QUERY)
    .getByRole('button', { name: `${ITEM.title}, ${ITEM.app}`, exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: ITEM.title });
  await dialog.waitFor();
  return dialog;
}

function startButton(dialog: ReturnType<Page['getByRole']>) {
  return dialog.getByRole('button', { name: 'Start from this one', exact: true });
}

async function chooseItem(dialog: ReturnType<Page['getByRole']>) {
  await startButton(dialog).click();
  await dialog.waitFor({ state: 'hidden' });
}

async function expectImage(image: ReturnType<Page['locator']>) {
  await image.waitFor();
  await expect
    .poll(() => image.evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth))
    .toBe(IMAGE_WIDTH);
}

async function screenshot(page: Page, name: string) {
  const dir = process.env.STUDIO_SHOTS ?? join(tmpdir(), 'mcp-p1-shots');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, name), fullPage: true });
}

test('references-ready adds a set of three thumbnails and newer sets appear first', async () => {
  const { url, agent } = await start(committedDemo());
  const items = [
    ITEM,
    {
      title: 'Folder list',
      app: 'Paper Trail',
      platform: 'Web',
      imageUrl: 'https://images.example.test/folders.png',
      sourceUrl: 'https://mobbin.example.test/screens/folders',
    },
    {
      title: 'Search notes',
      app: 'Daybook',
      platform: 'Android',
      imageUrl: 'https://images.example.test/search.png',
      sourceUrl: 'https://mobbin.example.test/screens/search',
    },
  ] as const;
  await withPage(url, async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    await showReferences(page);
    await agent.references(QUERY, items);
    const set = referenceSet(page, QUERY);
    await set.getByRole('heading', { name: `“${QUERY}”`, exact: true }).waitFor();
    expect(await set.getByRole('listitem').count()).toBe(3);
    for (const [index, item] of items.entries()) {
      const card = set.getByRole('button', { name: `${item.title}, ${item.app}`, exact: true });
      await card.getByText(item.title, { exact: true }).waitFor();
      await card.getByText(`${item.app} · ${item.platform}`, { exact: true }).waitFor();
      const image = card.locator('img');
      await expectImage(image);
      expect(await image.getAttribute('src')).toBe(`/api/references/s1/i${index + 1}/image`);
    }
    await screenshot(page, 'set.png');

    const newer = 'Recent notes search';
    await agent.references(newer, [items[2]], 's2');
    await referenceSet(page, newer).waitFor();
    expect(await references(page).getByRole('heading', { level: 3 }).allTextContents()).toEqual([
      `“${newer}”`,
      `“${QUERY}”`,
    ]);
  });
});

test('a failed download shows the item title and source link', async () => {
  const { url, agent } = await start(committedDemo());
  await agent.references(QUERY, [ITEM, FAILED_ITEM], 's1', 1);
  await withPage(url, async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    await showReferences(page);
    const set = referenceSet(page, QUERY);
    await expectImage(set.locator('img'));
    const failed = set.getByRole('listitem').filter({ hasText: FAILED_ITEM.title });
    await failed.getByText('Image unavailable', { exact: true }).waitFor();
    await failed.getByText(FAILED_ITEM.title, { exact: true }).waitFor();
    const source = failed.getByRole('link');
    await source.waitFor();
    expect(await source.getAttribute('href')).toBe(FAILED_ITEM.sourceUrl);
    await screenshot(page, 'failed-image.png');
  });
});

test('the empty References panel tells the owner how to get a set', async () => {
  const { url } = await start(committedDemo());
  await withPage(url, async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    await showReferences(page);
    await references(page)
      .getByText('No references yet. Ask the art director for some.', { exact: true })
      .waitFor();
    await screenshot(page, 'empty.png');
  });
});

test('Start from this one delivers the selected reference and comment, then returns to Chat', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    await showReferences(page);
    const dialog = await openItem(page);
    await expectImage(dialog.locator('img'));
    const source = dialog.getByRole('link');
    await source.waitFor();
    expect(await source.getAttribute('href')).toBe(ITEM.sourceUrl);
    const comment = 'Keep the notebook navigation in view';
    await dialog.getByRole('textbox', { name: 'Comment (optional)' }).fill(comment);
    await screenshot(page, 'dialog.png');
    await chooseItem(dialog);
    expect(await agent.next('reference')).toStrictEqual({ ...SELECTION, comment });
    expect(readFileSync(join(root, IMAGE))).toEqual(images.get(ITEM.imageUrl));
    await chat(page).waitFor();
  });
});

test('choosing a reference during an IA checkpoint resumes work and allows another checkpoint', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    const iteration = await agent.plan();
    async function checkpoint(path: string, heading: string) {
      writeFileSync(join(root, path), `# ${heading}\n\n- Overview\n- Settings\n`);
      await agent.call('checkpoint', { iteration, step: 'IA', artifacts: [{ label: 'IA', path }] });
      await iterationCard(page).getByText('ready', { exact: true }).waitFor();
      const card = chat(page)
        .getByRole('region', { name: 'Checkpoint · IA' })
        .filter({ has: page.getByRole('heading', { name: heading, exact: true }) });
      const accept = card.getByRole('button', { name: 'Accept', exact: true });
      await accept.waitFor();
      expect(await accept.isEnabled()).toBe(true);
      return accept;
    }

    const first = await checkpoint('design/IA.md', 'Notes information architecture');
    await showReferences(page);
    await chooseItem(await openItem(page));
    expect(await agent.next('reference')).toStrictEqual(SELECTION);
    await chat(page).waitFor();
    await iterationCard(page).getByText('working', { exact: true }).waitFor();
    await first.waitFor({ state: 'hidden' });

    await checkpoint('design/IA-revised.md', 'Revised notes information architecture');
    expect(await first.isVisible()).toBe(false);
  });
});

test('choosing a reference while working queues it until the owner accepts the iteration', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const iteration = await agent.plan();
    await agent.call('activity', {
      iteration,
      worker: 'page-worker',
      file: OVERVIEW,
      state: 'running',
    });
    edit(join(root, OVERVIEW), '"title": "Pinned notes"', '"title": "Favorite notes"');
    const card = iterationCard(page);
    await card.getByText('working', { exact: true }).waitFor();
    await showReferences(page);
    await chooseItem(await openItem(page));
    await chat(page).waitFor();
    await agent.expectNoEvent();

    await showReferences(page);
    const queued = referenceSet(page, QUERY)
      .getByRole('button', { name: `${ITEM.title}, ${ITEM.app}`, exact: true })
      .getByText('Queued', { exact: true });
    await queued.waitFor();
    await screenshot(page, 'queued.png');
    await agent.call('ready', { iteration, summary: 'Rename the notes section' });
    await card.getByText('ready', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Accept', exact: true }).click();
    await card.waitFor({ state: 'hidden' });
    expect(await agent.next('iteration')).toMatchObject({ outcome: 'accepted' });
    expect(await agent.next('reference')).toStrictEqual(SELECTION);
    await queued.waitFor({ state: 'hidden' });
    await referenceSet(page, QUERY).waitFor();
  });
});

test('a missing item delivers no event, and a 404 closes the dialog and reloads the panel', async () => {
  const { url, agent } = await start(committedDemo());
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    await showReferences(page);
    const dialog = await openItem(page);
    const result = await page.evaluate(async () => {
      const response = await fetch('/api/reference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ set: 's1', item: 'i2' }),
      });
      return { status: response.status, data: await response.json() };
    });
    expect(result).toEqual({ status: 404, data: MISSING });
    await agent.expectNoEvent();

    // The real server retains this set in memory. Simulate it disappearing after the dialog opens.
    await page.route(
      '**/api/reference',
      async (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().postDataJSON()).toEqual({ set: 's1', item: 'i1' });
        await route.fulfill({ status: 404, json: MISSING });
      },
      { times: 1 },
    );
    const [reloaded] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/state'),
      chooseItem(dialog),
    ]);
    expect(reloaded.ok()).toBe(true);
    const alert = references(page).getByRole('alert');
    await alert.waitFor();
    expect(await alert.textContent()).toBe(MISSING.error.message);
    expect(
      await alert.evaluate((element) =>
        element.nextElementSibling?.getAttribute('aria-labelledby'),
      ),
    ).toBe('reference-s1');
    await referenceSet(page, QUERY).waitFor();
    await screenshot(page, 'gone.png');
  });
});

test('a late error after dismissing the dialog shows a banner in References', async () => {
  const { url, agent } = await start(committedDemo());
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    await showReferences(page);
    const dialog = await openItem(page);
    const message = 'Studio could not start from this reference';
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      '**/api/reference',
      async (route) => {
        await held;
        await route.fulfill({ status: 500, json: { error: { message } } });
      },
      { times: 1 },
    );
    try {
      await Promise.all([
        page.waitForRequest(
          (request) =>
            request.method() === 'POST' && new URL(request.url()).pathname === '/api/reference',
        ),
        startButton(dialog).click(),
      ]);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
    } finally {
      release();
    }

    const alert = references(page).getByRole('alert');
    await expect.poll(() => alert.allTextContents()).toEqual([message]);
    expect(await page.getByRole('dialog').count()).toBe(0);
  });
});

test('drawing, browsing, enlarging and choosing a reference only request studio URLs', async () => {
  const { url, agent } = await start(committedDemo());
  await agent.references();
  await withPage(url, async (page) => {
    const context = page.context();
    const pageRequests: string[] = [];
    const contextRequests: string[] = [];
    const fromPage = (request: Awaited<ReturnType<Page['waitForRequest']>>) =>
      pageRequests.push(request.url());
    const fromContext: typeof fromPage = (request) => contextRequests.push(request.url());
    // Source popups are exercised separately so this trace covers the main page and its frames.
    page.on('request', fromPage);
    context.on('request', fromContext);
    try {
      await page.goto(url);
      await chooseOverview(page);
      await showReferences(page);
      await expectImage(referenceSet(page, QUERY).locator('img'));
      const dialog = await openItem(page);
      await expectImage(dialog.locator('img'));
      await chooseItem(dialog);
      await chat(page).waitFor();
      expect(await agent.next('reference')).toStrictEqual(SELECTION);
    } finally {
      page.off('request', fromPage);
      context.off('request', fromContext);
    }
    const origin = new URL(url).origin;
    for (const requests of [pageRequests, contextRequests]) {
      const urls = requests.map((request) => new URL(request));
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.some(({ pathname }) => pathname.startsWith('/draw/state/'))).toBe(true);
      expect(urls.some(({ pathname }) => pathname === '/api/references/s1/i1/image')).toBe(true);
      expect(urls.filter((request) => !localUrl(request, origin))).toEqual([]);
    }
  });
});

test('the source link opens a separate page with no opener and keeps the studio open', async () => {
  const { url, agent } = await start(committedDemo());
  await agent.references();
  await withPage(url, async (page) => {
    await page.goto(url);
    await showReferences(page);
    const dialog = await openItem(page);
    const source = dialog.getByRole('link');
    expect(await source.getAttribute('href')).toBe(ITEM.sourceUrl);
    expect(await source.getAttribute('target')).toBe('_blank');
    expect((await source.getAttribute('rel'))?.split(/\s+/)).toEqual(
      expect.arrayContaining(['noopener', 'noreferrer']),
    );
    const studioUrl = page.url();
    const context = page.context();
    await context.route(ITEM.sourceUrl, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Reference source</h1>' }),
    );
    const [popup] = await Promise.all([
      context.waitForEvent('page', { timeout: 8000 }),
      source.click(),
    ]);
    try {
      await popup.getByRole('heading', { name: 'Reference source', exact: true }).waitFor();
      expect(popup.url()).toBe(ITEM.sourceUrl);
      expect(await popup.evaluate(() => window.opener === null)).toBe(true);
      expect(page.url()).toBe(studioUrl);
      await dialog.waitFor();
    } finally {
      await popup.close();
    }
  });
});
