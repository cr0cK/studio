/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { type FSWatcher, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import type { Finding } from '@studio/core';
import { ensureGitignore, type RunningStudio, type StudioEvent, startStudio } from '@studio/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { BIN, ports } from './bridge-support.js';
import {
  browserSuite,
  button,
  chooseOverview,
  edit,
  FRAME,
  frame,
  OVERVIEW,
  type Page,
  WEB_DIST,
} from './browser-test-support.js';
import { runUp } from './up.js';

const browser = browserSuite();
const { demo, track } = browser;
const ROW = 'entity.note.row.0';
const SETTINGS = 'design/pages/settings/settings.json';
const PLAN = { level: 'page', targets: ['overview'], reason: 'Improve the overview' };
// Give Git, SSE updates, and Chromium time to settle on loaded CI runners.
const BROWSER_WAIT_MS = 15_000;
const BROWSER_BUDGET_MS = 55_000;

let browserDeadline: number;
beforeEach(() => {
  browserDeadline = performance.now() + BROWSER_BUDGET_MS;
});

function withPage(fn: (page: Page) => Promise<void>) {
  return browser.withPage(async (page) => {
    page.setDefaultTimeout(BROWSER_WAIT_MS);
    // Include setup in the deadline so page waits finish before Vitest's 60 s timeout.
    const remaining = browserDeadline - performance.now();
    const reason = `Browser steps exceeded the ${BROWSER_BUDGET_MS} ms deadline`;
    if (remaining <= 0) throw new Error(reason);
    const timer = setTimeout(() => {
      void page.close({ reason }).catch(() => {});
    }, remaining);
    try {
      await fn(page);
    } finally {
      clearTimeout(timer);
    }
  });
}

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function committedDemo() {
  const root = demo();
  ensureGitignore(root);
  git(root, 'config', 'user.name', 'Studio Test');
  git(root, 'config', 'user.email', 'studio@example.invalid');
  git(root, 'add', 'design');
  git(root, 'commit', '-qm', 'design: demo baseline');
  return root;
}

function trackDesignWatcher(root: string) {
  const designDir = join(root, 'design');
  let designWatcher: FSWatcher | undefined;
  const realWatch = fs.watch;
  const watch = vi.spyOn(fs, 'watch').mockImplementation(
    new Proxy(realWatch, {
      apply(target, receiver, args) {
        const watcher: FSWatcher = Reflect.apply(target, receiver, args);
        if (args[0] === designDir) designWatcher = watcher;
        return watcher;
      },
    }),
  );
  syncBuiltinESMExports();
  track(async () => {
    watch.mockRestore();
    syncBuiltinESMExports();
  });
  return () => {
    assert(designWatcher);
    const close = vi.spyOn(designWatcher, 'close');
    try {
      // The error handler closes the watcher and cancels any pending notifications.
      designWatcher.emit('error', new Error('Test stopped the design watcher'));
      expect(close).toHaveBeenCalledOnce();
    } finally {
      close.mockRestore();
    }
  };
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
    async plan() {
      return (await call<{ iteration: number }>('plan', PLAN)).iteration;
    },
    async rejectedPlan(code: 'busy' | 'dirty') {
      const result = await send('plan', PLAN);
      expect(result).toMatchObject({ status: 409, data: { error: { code } } });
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
      entry: BIN,
      webDir: WEB_DIST,
      ports: ports(),
      ready,
      stop: stop.signal,
    },
  });
  const close = async () => {
    stop.abort();
    expect(await up, errors.join('')).toBe(0);
  };
  track(close);
  const studio = await Promise.race([
    listening,
    up.then((code) => {
      throw new Error(`studio up exited with ${code}: ${errors.join('')}`);
    }),
  ]);
  const agent = artDirector(studio);
  await agent.call('hello');
  return { url: studio.url, agent, end, close };
}

const annotateButton = (page: Page) => page.locator('[aria-keyshortcuts="A"]');
const iterationCard = (page: Page) => page.getByRole('region', { name: 'Open iteration' });
const chat = (page: Page) => page.getByRole('tabpanel', { name: 'Chat' });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const inFrame = (page: Page, value: string) => frame(page).getByText(value, { exact: true });
const overviewFile = (root: string) => join(root, OVERVIEW);
const renameSection = (root: string, title: string) =>
  edit(overviewFile(root), '"title": "Pinned notes"', `"title": "${title}"`);

async function expectPrimaryColors(button: ReturnType<Page['locator']>) {
  expect(
    await button.evaluate((element) => {
      const { color, backgroundColor } = getComputedStyle(element);
      return { color, backgroundColor };
    }),
  ).toEqual({ color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(37, 99, 235)' });
}

async function annotate(page: Page, node: ReturnType<Page['locator']>, comment: string) {
  if ((await annotateButton(page).getAttribute('aria-pressed')) !== 'true') {
    await annotateButton(page).click();
  }
  await node.click();
  const input = page.getByRole('textbox', { name: 'Annotation comment' });
  await input.fill(comment);
  const send = button(page, 'Send annotation');
  await expectPrimaryColors(send);
  await send.click();
  await input.waitFor({ state: 'hidden' });
}

async function expectOutcome(page: Page, id: number, outcome: string) {
  await iterationCard(page).waitFor({ state: 'hidden' });
  await tab(page, 'Activity').click();
  await page.getByRole('heading', { name: `Iteration ${id} ${outcome}`, exact: true }).waitFor();
}

test('frame shortcuts and two entity row pins send complete payloads, and share a scope answer with Chat', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await button(page, 'Kit').click();
    await button(page, 'Note').click();
    const row = (record: string) =>
      frame(page).locator(
        `[data-studio-fixture="typical"] [data-studio-node="${ROW}"][data-studio-record="${record}"]`,
      );
    await frame(page).getByRole('heading', { name: 'row', exact: true }).click();
    expect(await page.locator(FRAME).evaluate((el) => el.ownerDocument.activeElement === el)).toBe(
      true,
    );
    await page.keyboard.press('a');
    await expect.poll(() => annotateButton(page).getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Escape');
    await expect.poll(() => annotateButton(page).getAttribute('aria-pressed')).toBe('false');

    for (const [id, record, comment] of [
      [1, 'note-1', 'Keep the grocery title visible'],
      [2, 'note-2', 'Align the sprint date'],
    ] as const) {
      await annotate(page, row(record), comment);
      await button(page, `Pin ${id}`).waitFor();
      expect(await agent.next('annotation')).toStrictEqual({
        id,
        page: null,
        state: null,
        node: ROW,
        type: 'ListItem',
        component: 'ListItem',
        entity: 'note',
        record,
        fixture: 'typical',
        width: 1280,
        theme: 'light',
        revision: { head: git(root, 'rev-parse', 'HEAD'), dirty: false },
        comment,
      });
    }
    const question = 'How far should it go?';
    const { id } = await agent.call<{ id: number }>('ask', {
      question,
      options: ['This element', 'Every row'],
      annotation: 1,
    });
    const pin = page.getByRole('region', { name: 'Pin 1' });
    await pin.getByText(question).waitFor();
    await pin.getByRole('button', { name: 'Every row', exact: true }).click();
    const answer = chat(page).getByRole('button', { name: 'Every row', exact: true });
    await expect.poll(() => answer.getAttribute('aria-pressed')).toBe('true');
    expect(await answer.isDisabled()).toBe(true);
    expect(await agent.next('answer')).toMatchObject({
      ask: id,
      annotation: 1,
      answer: 'Every row',
    });
  });
});

test('a pin anchors to the top left of a wide element and stays inside the scrolled pane', async () => {
  const root = committedDemo();
  const { url } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const pane = page.locator('.drawing-region');
    const title = inFrame(page, 'Folders');
    const section = frame(page).locator('.studio-section').filter({ has: title });
    await annotate(page, title, 'Keep the folder heading');
    await pane.evaluate((el) => {
      el.scrollLeft = 0;
    });
    const pin = button(page, 'Pin 1');
    const anchor = await section.boundingBox();
    const paneBounds = await pane.boundingBox();
    assert(anchor && paneBounds);
    expect(anchor.x + anchor.width).toBeGreaterThan(paneBounds.x + paneBounds.width);

    await expect.poll(async () => (await pin.boundingBox())?.x).toBeCloseTo(anchor.x, 0);
    expect((await pin.boundingBox())?.y).toBeCloseTo(anchor.y, 0);

    await pane.evaluate(
      (el, shift) => {
        el.scrollLeft += shift;
      },
      anchor.x - paneBounds.x + 40,
    );
    expect((await section.boundingBox())?.x).toBeLessThan(paneBounds.x);
    await expect.poll(async () => (await pin.boundingBox())?.x).toBeCloseTo(paneBounds.x, 0);
    await pin.click();
    await page
      .getByRole('region', { name: 'Pin 1' })
      .getByText('Keep the folder heading')
      .waitFor();
  });
});

test('a pin survives studio restart and moves to Chat as Orphaned when its node disappears', async () => {
  const root = committedDemo();
  const first = await start(root);
  const comment = 'Keep the sync summary visible';
  await withPage(async (page) => {
    await page.goto(first.url);
    await chooseOverview(page);
    await annotate(page, inFrame(page, 'Sync'), comment);
    await button(page, 'Pin 1').waitFor();
    await first.close();

    const second = await start(root);
    await page.goto(second.url);
    await chooseOverview(page);
    await button(page, 'Pin 1').click();
    await page.getByRole('region', { name: 'Pin 1' }).getByText(comment).waitFor();
    await page
      .getByRole('region', { name: 'Pin 1' })
      .getByRole('button', { name: 'Close' })
      .click();

    const model = JSON.parse(readFileSync(overviewFile(root), 'utf8'));
    model.tree.summary = [];
    writeFileSync(overviewFile(root), JSON.stringify(model));
    await inFrame(page, 'Sync').waitFor({ state: 'hidden' });
    await button(page, 'Pin 1').waitFor({ state: 'hidden' });
    const orphan = chat(page).getByRole('listitem').filter({ hasText: 'Orphaned · Pin 1' });
    await orphan.getByText(comment, { exact: true }).waitFor();
  });
});

test('the owner reads the IA and previews and chooses a direction from their checkpoint cards', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    const ia = await agent.plan();
    writeFileSync(
      join(root, 'design/IA.md'),
      '# Notes information architecture\n\n- Overview\n- Settings\n',
    );
    const { id: iaCard } = await agent.call<{ id: number }>('checkpoint', {
      iteration: ia,
      step: 'IA',
      artifacts: [{ label: 'IA', path: 'design/IA.md' }],
    });
    const iaPanel = chat(page).getByRole('region', { name: 'Checkpoint · IA' });
    await iaPanel.getByRole('heading', { name: 'Notes information architecture' }).waitFor();
    await iaPanel.getByRole('button', { name: 'Accept', exact: true }).click();
    await iaPanel.getByText('Accepted', { exact: true }).waitFor();
    expect(await agent.next('checkpoint')).toMatchObject({ checkpoint: iaCard, action: 'accept' });
    await agent.next('iteration');

    const direction = await agent.plan();
    const path = 'design/.render/direction-2/NOTES-LIST.light.1280.html';
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), '<!doctype html><h1>Quiet notes preview</h1>');
    const { id: directionCard } = await agent.call<{ id: number }>('checkpoint', {
      iteration: direction,
      step: 'Direction',
      artifacts: [{ label: 'Quiet notes', path }],
    });
    const directionPanel = chat(page).getByRole('region', { name: 'Checkpoint · Direction' });
    await directionPanel.getByRole('link', { name: 'Quiet notes' }).click();
    await frame(page).getByRole('heading', { name: 'Quiet notes preview' }).waitFor();
    await button(page, 'Back to canvas').waitFor();
    await directionPanel.getByRole('button', { name: 'Choose Quiet notes' }).click();
    await directionPanel.getByText('Chosen · Quiet notes', { exact: true }).waitFor();
    expect(await agent.next('checkpoint')).toMatchObject({
      checkpoint: directionCard,
      action: 'choose',
      choice: 2,
    });
  });
});

test('dirty design blocks plans until the owner commits or confirms discard, and an open plan stays busy', async () => {
  const root = committedDemo();
  renameSection(root, 'Saved baseline');
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const dirty = page.getByRole('region', { name: 'Uncommitted design files' });
    await dirty.getByText(OVERVIEW, { exact: true }).waitFor();
    await agent.rejectedPlan('dirty');
    expect(await iterationCard(page).count()).toBe(0);
    await dirty.getByRole('button', { name: 'Commit', exact: true }).click();
    await dirty.waitFor({ state: 'hidden' });

    edit(overviewFile(root), 'Saved baseline', 'Draft baseline');
    await inFrame(page, 'Draft baseline').waitFor();
    await dirty.getByText(OVERVIEW, { exact: true }).waitFor();
    await agent.rejectedPlan('dirty');
    await dirty.getByRole('button', { name: 'Discard', exact: true }).click();
    await dirty.getByText('Discard these changes and restore design/ to HEAD?').waitFor();
    await dirty.getByRole('button', { name: 'Confirm discard', exact: true }).click();
    await dirty.waitFor({ state: 'hidden' });
    await inFrame(page, 'Saved baseline').waitFor();

    const id = await agent.plan();
    await iterationCard(page).getByText('planned', { exact: true }).waitFor();
    await agent.rejectedPlan('busy');
    await iterationCard(page).getByText(`Iteration ${id}`, { exact: true }).waitFor();
  });
});

test('the owner can Commit and Discard after the art director exits', async () => {
  const root = committedDemo();
  renameSection(root, 'Saved baseline');
  const stopWatching = trackDesignWatcher(root);
  const { url, end } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const dirty = page.getByRole('region', { name: 'Uncommitted design files' });
    await dirty.getByText(OVERVIEW, { exact: true }).waitFor();
    end();
    await page.getByText('The art director session ended. Run studio up again.').waitFor();
    const commit = dirty.getByRole('button', { name: 'Commit', exact: true });
    expect(await commit.isEnabled()).toBe(true);
    await commit.click();
    await dirty.waitFor({ state: 'hidden' });

    edit(overviewFile(root), 'Saved baseline', 'Draft baseline');
    await inFrame(page, 'Draft baseline').waitFor();
    stopWatching();
    await dirty.getByRole('button', { name: 'Discard', exact: true }).click();
    await dirty.getByRole('button', { name: 'Confirm discard', exact: true }).click();
    await dirty.waitFor({ state: 'hidden' });
    await inFrame(page, 'Saved baseline').waitFor();
  });
});

test('plan, worker activity and Before/After lead to a design-only Accept that releases a queued pin', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const iteration = await agent.plan();
    const card = iterationCard(page);
    const accept = card.getByRole('button', { name: 'Accept', exact: true });
    await card.getByText('planned', { exact: true }).waitFor();
    await tab(page, 'Activity').click();
    const activity = page.getByRole('tabpanel', { name: 'Activity' });
    await activity.getByText(PLAN.reason, { exact: true }).waitFor();
    const worker = { iteration, worker: 'page-worker', file: OVERVIEW };
    await agent.call('activity', { ...worker, state: 'running' });
    await activity.getByText(worker.worker, { exact: true }).waitFor();
    await activity.getByText('running', { exact: true }).waitFor();

    renameSection(root, 'Favorite notes');
    await agent.call('activity', { ...worker, state: 'passed' });
    await activity.getByText('passed', { exact: true }).waitFor();
    await agent.call('ready', { iteration, summary: 'Rename the notes section' });
    await card.getByText('Rename the notes section').waitFor();
    await inFrame(page, 'Favorite notes').waitFor();
    await expectPrimaryColors(accept);
    const before = card.getByRole('button', { name: 'Before', exact: true });
    await before.click();
    await inFrame(page, 'Pinned notes').waitFor();
    await before.hover();
    expect(await before.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
      'rgba(84, 133, 214, 0.216)',
    );
    expect(await accept.isDisabled()).toBe(true);
    await card.getByRole('button', { name: 'After', exact: true }).click();
    await inFrame(page, 'Favorite notes').waitFor();

    const comment = 'Review the next change to this section too';
    await annotate(page, inFrame(page, 'Favorite notes'), comment);
    await button(page, 'Pin 1, Queued').waitFor();
    expect((await agent.call<{ pending: number[] }>('hello')).pending).toEqual([]);

    writeFileSync(join(root, 'outside.txt'), 'separately staged\n');
    git(root, 'add', 'outside.txt');
    await accept.click();
    await expectOutcome(page, iteration, 'accepted');
    await button(page, 'Pin 1').waitFor();
    await button(page, 'Pin 1, Queued').waitFor({ state: 'hidden' });
    expect(await agent.next('iteration')).toMatchObject({ outcome: 'accepted' });
    expect(await agent.next('annotation')).toMatchObject({ comment });
    expect(git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).toBe(OVERVIEW);
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('outside.txt');
  });
});

test('Refuse restores changed and deleted drawings and removes the newly added drawing', async () => {
  const root = committedDemo();
  const stopWatching = trackDesignWatcher(root);
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const iteration = await agent.plan();
    const original = readFileSync(join(root, SETTINGS), 'utf8');
    const extra = JSON.parse(original);
    extra.id = 'preferences';
    extra.title = 'Preferences';
    extra.route = '/preferences';
    extra.states = [{ ...extra.states[0], id: 'PREFERENCES', label: 'Preferences' }];
    writeFileSync(join(root, 'design/pages/settings/preferences.json'), JSON.stringify(extra));
    renameSection(root, 'Changed by worker');
    rmSync(join(root, SETTINGS));
    const added = button(page, 'PREFERENCES Preferences');
    const deleted = button(page, 'SETTINGS Settings');
    await added.waitFor();
    await deleted.waitFor({ state: 'hidden' });
    await agent.call('ready', { iteration, summary: 'Reorganize the notes pages' });
    await inFrame(page, 'Changed by worker').waitFor();
    stopWatching();
    await iterationCard(page).getByRole('button', { name: 'Refuse', exact: true }).click();
    await expectOutcome(page, iteration, 'refused');
    expect(git(root, 'status', '--porcelain', '--', 'design/')).toBe('');
    await added.waitFor({ state: 'hidden' });
    await deleted.waitFor();
    await inFrame(page, 'Pinned notes').waitFor();
  });
});

test('failed work can be retried with a comment, then abandoned from the next failure', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    const iteration = await agent.plan();
    const card = iterationCard(page);
    await agent.call('failed', { iteration, message: 'A worker could not finish' });
    await card.getByText('A worker could not finish', { exact: true }).waitFor();
    await card.getByRole('textbox', { name: 'Retry comment' }).fill('Try a smaller change');
    await card.getByRole('button', { name: 'Retry', exact: true }).click();
    await card.getByText('working', { exact: true }).waitFor();
    expect(await agent.next('iteration')).toMatchObject({
      outcome: 'retry',
      text: 'Try a smaller change',
    });
    await agent.call('failed', { iteration, message: 'The smaller change also failed' });
    await card.getByText('The smaller change also failed', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Abandon', exact: true }).click();
    await expectOutcome(page, iteration, 'abandoned');
  });
});

test('the owner can Abandon working changes after the art director exits', async () => {
  const root = committedDemo();
  const { url, agent, end } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const iteration = await agent.plan();
    await agent.call('activity', {
      iteration,
      worker: 'page-worker',
      file: OVERVIEW,
      state: 'running',
    });
    renameSection(root, 'Partially edited');
    await inFrame(page, 'Partially edited').waitFor();
    const abandon = iterationCard(page).getByRole('button', { name: 'Abandon', exact: true });
    expect(await abandon.count()).toBe(0);
    end();
    await page.getByText('The art director session ended. Run studio up again.').waitFor();
    await abandon.click();
    await expectOutcome(page, iteration, 'abandoned');
    await inFrame(page, 'Pinned notes').waitFor();
  });
});

test('Accept of a drawing that changed since ready returns to working and disables review decisions', async () => {
  const root = committedDemo();
  const { url, agent } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await chooseOverview(page);
    const iteration = await agent.plan();
    renameSection(root, 'Reviewed notes');
    await agent.call('ready', { iteration, summary: 'Ready to review' });
    await inFrame(page, 'Reviewed notes').waitFor();
    // Change the tree after the click, before the server sees the submitted review.
    await page.route(
      '**/api/iteration/accept',
      (route) => {
        edit(overviewFile(root), 'Reviewed notes', 'Unreviewed notes');
        return route.continue();
      },
      { times: 1 },
    );
    const card = iterationCard(page);
    const accept = card.getByRole('button', { name: 'Accept', exact: true });
    await accept.click();
    await card.getByText('design/ changed since review', { exact: true }).waitFor();
    await card.getByText('working', { exact: true }).waitFor();
    expect(await accept.isDisabled()).toBe(true);
    expect(await card.getByRole('button', { name: 'Refuse', exact: true }).isDisabled()).toBe(true);
    await inFrame(page, 'Unreviewed notes').waitFor();
  });
});

async function expectDiagnostic(page: Page, state: string, width: number, node: string) {
  await frame(page).locator(`.studio-screen[data-studio-state="${state}"]`).waitFor();
  expect(await page.locator(FRAME).evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(width);
  expect(
    await frame(page)
      .locator(`[data-studio-node="${node}"]`)
      .first()
      .evaluate((el) => getComputedStyle(el).outlineColor),
  ).toBe('rgb(225, 29, 72)');
}

test('a real quick-check finding opens the outlined 1280 drawing in the canvas', async () => {
  const root = committedDemo();
  const css = join(root, 'design/kit/web/Button.css');
  edit(css, 'min-height: var(--size-control-md);', 'min-height: var(--size-icon-md);');
  edit(css, 'padding: var(--space-8) var(--space-16);', 'padding: 0 var(--space-16);');
  const { url } = await start(root);
  await withPage(async (page) => {
    await page.goto(url);
    await tab(page, 'Findings').click();
    const panel = page.getByRole('tabpanel', { name: 'Findings' });
    await panel.getByText(/studio check --changed --quick/).waitFor({ timeout: 50_000 });
    const finding = panel
      .getByRole('link', { name: /touch-target.*notes-list#NOTES-LIST · .*1280/ })
      .first();
    await finding.click();
    const src = await page.locator(FRAME).getAttribute('src');
    const drawing = new URL(src ?? '', 'http://localhost');
    expect(drawing.pathname).toBe('/draw/diagnostic');
    expect(drawing.searchParams.get('width')).toBe('1280');
    const node = drawing.searchParams.get('node');
    expect(node).toBeTruthy();
    await expectDiagnostic(page, 'NOTES-LIST', 1280, node ?? '');
  });
});

test('a finding opens the exact 599px long fixture and remains listed when Outdated', async () => {
  const root = committedDemo();
  renameSection(root, 'First check');
  const finding: Finding = {
    check: 'overflow',
    severity: 'error',
    file: OVERVIEW,
    message: 'A long note title overflows',
    page: 'overview',
    state: 'OVERVIEW',
    width: 599,
    theme: 'dark',
    fixture: 'long',
    nodes: [ROW],
  };
  let first = true;
  const studio = await startStudio({
    root,
    agent: false,
    mode: 'inbox',
    entry: BIN,
    webDir: WEB_DIST,
    ports: ports(),
    checkRunner: async (signal) => {
      if (first) {
        first = false;
        return [finding];
      }
      // The next check stays in flight until teardown, so the stale list stays observable.
      return new Promise<Finding[]>((resolve) => {
        if (signal.aborted) resolve([]);
        else signal.addEventListener('abort', () => resolve([]), { once: true });
      });
    },
  });
  track(studio.close);
  await withPage(async (page) => {
    await page.goto(studio.url);
    await tab(page, 'Findings').click();
    const panel = page.getByRole('tabpanel', { name: 'Findings' });
    const link = panel.getByRole('link', {
      name: /A long note title overflows.*599 · Dark · long/,
    });
    await link.click();
    await expectDiagnostic(page, 'OVERVIEW', 599, ROW);
    await inFrame(page, 'Groceries-Groceries-Groceries-Groceries-Groceries').first().waitFor();
    expect(await frame(page).locator('html').getAttribute('data-studio-theme')).toBe('dark');
    await button(page, 'Back to canvas').click();
    edit(overviewFile(root), 'First check', 'Next check');
    await panel.getByText('Outdated', { exact: true }).waitFor();
    await link.waitFor();
  });
});
