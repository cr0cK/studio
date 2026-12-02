/// <reference lib="dom" />
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureGitignore, type StudioEvent, startStudio } from '@studio/server';
import { expect, test } from 'vitest';
import { BIN, ports } from './bridge-support.js';
import {
  browserSuite,
  button,
  chooseOverview,
  edit,
  frame,
  OVERVIEW,
  type Page,
  screenshot,
  WEB_DIST,
} from './browser-test-support.js';

const browser = browserSuite();
const BASELINE = 'design: demo baseline';
const BACKGROUND = 'design/tokens/color.light.json';
const SETTINGS = 'design/pages/settings/settings.json';
const WHITE = 'rgb(255, 255, 255)';
const PEACH = 'rgb(255, 238, 204)';
const PLAN = { level: 'page', targets: ['overview'], reason: 'Improve the overview' };

function git(root: string, ...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function commit(root: string, subject: `design: ${string}`) {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', subject);
  return git(root, 'rev-parse', 'HEAD');
}

function committedDemo() {
  const root = browser.demo();
  ensureGitignore(root);
  git(root, 'config', 'user.name', 'Studio Test');
  git(root, 'config', 'user.email', 'studio@example.invalid');
  return { root, baseline: commit(root, BASELINE) };
}

function changeBackground(root: string) {
  const path = join(root, BACKGROUND);
  const tokens = JSON.parse(readFileSync(path, 'utf8'));
  tokens.color.background.$value = {
    colorSpace: 'srgb',
    components: [1, 238 / 255, 204 / 255],
    hex: '#ffeecc',
  };
  writeFileSync(path, `${JSON.stringify(tokens, null, 2)}\n`);
}

const renameSection = (root: string, from: string, to: string) =>
  edit(join(root, OVERVIEW), `"title": "${from}"`, `"title": "${to}"`);

async function start(root: string) {
  const studio = await startStudio({
    root,
    agent: true,
    mode: 'inbox',
    entry: BIN,
    webDir: WEB_DIST,
    ports: ports(),
    checkRunner: async () => [],
  });
  browser.track(studio.close);

  async function send(path: string, body?: unknown) {
    return fetch(`http://127.0.0.1:${studio.port}/agent/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${studio.token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(6000),
    });
  }

  async function call<T = unknown>(path: string, body: unknown = {}): Promise<T> {
    const response = await send(path, body);
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data as T;
  }

  async function next(kind: StudioEvent['kind']) {
    const response = await send('next?wait=5');
    expect(response.status, `waiting for ${kind}`).toBe(200);
    const event = (await response.json()) as StudioEvent;
    expect(event.kind).toBe(kind);
    await call('ack', { id: event.id });
    return event.payload;
  }

  await call('hello');
  return {
    url: studio.url,
    call,
    next,
    async plan(annotations: number[] = []) {
      return (await call<{ iteration: number }>('plan', { ...PLAN, annotations })).iteration;
    },
  };
}

function visit(url: string, run: (page: Page) => Promise<void>) {
  return browser.withPage(async (page) => {
    page.setDefaultTimeout(8000);
    await page.goto(url);
    await run(page);
  });
}

const history = (page: Page) => page.getByRole('tabpanel', { name: 'History', exact: true });
const rows = (page: Page) => history(page).getByRole('listitem');
const states = (page: Page) => page.getByRole('tablist', { name: 'Touched states' });
const stateTab = (page: Page, name: string | RegExp) =>
  states(page).getByRole('tab', { name, exact: true });
const side = (page: Page, label: 'Before' | 'After') =>
  page.frameLocator(`iframe[title="${label} drawing"]`);
const screen = (drawing: ReturnType<typeof frame>, id: string) =>
  drawing.locator(`.studio-screen[data-studio-state="${id}"]`);
const undo = (page: Page) => history(page).getByRole('button', { name: 'Undo', exact: true });
const shot = (page: Page, name: string) => screenshot(page, name, 'liv-p4-shots');

async function showHistory(page: Page) {
  await page.getByRole('tab', { name: 'History', exact: true }).click();
}

async function selectCommit(page: Page, summary: string) {
  const label = page.getByText(summary, { exact: true });
  const row = rows(page).filter({ has: label });
  await row.getByRole('button').filter({ has: label }).click();
  await states(page).waitFor();
  return row;
}

async function confirmUndo(page: Page, subject: string) {
  await undo(page).click();
  const dialog = page.getByRole('dialog', { name: `Undo ${subject}?`, exact: true });
  await dialog.getByText('This adds a new commit reverting these changes.').waitFor();
  return dialog;
}

async function expectBackground(drawing: ReturnType<typeof frame>, expected: string) {
  await screen(drawing, 'OVERVIEW').waitFor();
  await expect
    .poll(() =>
      drawing.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe(expected);
}

async function expectMissing(drawing: ReturnType<typeof frame>, message: string) {
  const text = drawing.getByText(message, { exact: true });
  await text.waitFor();
  const fontSize = await text.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).fontSize),
  );
  const scale = await drawing
    .owner()
    .evaluate(
      (iframe) => iframe.getBoundingClientRect().width / (iframe as HTMLIFrameElement).offsetWidth,
    );
  expect(scale * fontSize).toBeGreaterThanOrEqual(12);
}

test('a token-only commit compares drawings and touches states from several pages', async () => {
  const { root } = committedDemo();
  const subject = 'design: warm the page background';
  changeBackground(root);
  commit(root, subject);
  expect(git(root, 'diff', '--name-only', 'HEAD^', 'HEAD')).toBe(BACKGROUND);

  const { url } = await start(root);
  await visit(url, async (page) => {
    await showHistory(page);
    await selectCommit(page, subject);
    // OVERVIEW and SETTINGS belong to different pages in the demo.
    const ids = await states(page).getByRole('tab').locator('code').allTextContents();
    expect(ids).toEqual(expect.arrayContaining(['OVERVIEW', 'SETTINGS']));
    await stateTab(page, 'OVERVIEW').click();
    await expectBackground(side(page, 'Before'), WHITE);
    await expectBackground(side(page, 'After'), PEACH);
    await shot(page, 'history-token.png');
  });
});

test('added, removed and root states show the missing side in their comparison', async () => {
  const { root } = committedDemo();
  const subject = 'design: replace the settings saved state';
  const file = join(root, SETTINGS);
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  settings.states = [
    ...settings.states.filter(({ id }: { id: string }) => id !== 'SETTINGS-SAVED'),
    { id: 'SETTINGS-PREVIEW', label: 'Preview', data: {} },
  ];
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  commit(root, subject);

  const { url } = await start(root);
  await visit(url, async (page) => {
    await showHistory(page);
    await selectCommit(page, subject);
    const removed = stateTab(page, /^SETTINGS-SAVED\b/);
    const added = stateTab(page, /^SETTINGS-PREVIEW\b/);
    expect((await removed.textContent())?.match(/Removed/g)).toEqual(['Removed']);
    expect((await added.textContent())?.match(/Added/g)).toEqual(['Added']);

    const before = side(page, 'Before');
    const after = side(page, 'After');
    await added.click();
    await expectMissing(before, 'No earlier version');
    await screen(after, 'SETTINGS-PREVIEW').waitFor();
    await removed.click();
    await screen(before, 'SETTINGS-SAVED').waitFor();
    await expectMissing(after, 'No later version');
    await shot(page, 'history-added-removed.png');

    await selectCommit(page, BASELINE);
    const ids = await states(page).getByRole('tab').locator('code').allTextContents();
    expect(ids).toEqual(expect.arrayContaining(['OVERVIEW', 'SETTINGS-SAVED']));
    for (const id of ids) {
      await stateTab(page, new RegExp(`^${id}\\s*\\+ Added$`)).click();
      await expectMissing(before, 'No earlier version');
      await screen(after, id).waitFor();
    }
  });
});

test('Undo can be canceled and then confirmed, recording a revert and redrawing the canvas', async () => {
  const { root, baseline } = committedDemo();
  const subject = 'design: tint the canvas';
  changeBackground(root);
  const target = commit(root, subject);

  const { url } = await start(root);
  await visit(url, async (page) => {
    await chooseOverview(page);
    await expectBackground(frame(page), PEACH);
    await showHistory(page);
    await selectCommit(page, subject);
    await stateTab(page, 'OVERVIEW').click();
    await expectBackground(side(page, 'After'), PEACH);
    const dialog = await confirmUndo(page, subject);
    await shot(page, 'history-undo-dialog.png');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(git(root, 'rev-parse', 'HEAD')).toBe(target);
    expect(git(root, 'status', '--porcelain')).toBe('');

    await confirmUndo(page, subject);
    await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const revert = `Revert "${subject}"`;
    const first = rows(page).first();
    await first.getByText(revert, { exact: true }).waitFor();
    expect(git(root, 'rev-parse', 'HEAD^')).toBe(target);
    expect(git(root, 'show', '-s', '--format=%s', 'HEAD')).toBe(revert);
    expect(git(root, 'rev-parse', 'HEAD:design')).toBe(
      git(root, 'rev-parse', `${baseline}:design`),
    );

    await selectCommit(page, revert);
    await stateTab(page, 'OVERVIEW').click();
    await expectBackground(side(page, 'After'), WHITE);
    expect(await undo(page).count()).toBe(0);
    await button(page, 'Back to canvas').click();
    await expectBackground(frame(page), WHITE);
    await shot(page, 'history-undone.png');
  });
});

test('a conflicting Undo preserves HEAD, the index, checkout status and file bytes', async () => {
  const { root } = committedDemo();
  const subject = 'design: rename pinned notes';
  renameSection(root, 'Pinned notes', 'Favorite notes');
  commit(root, subject);
  renameSection(root, 'Favorite notes', 'Starred notes');
  commit(root, 'design: rename the same section again');
  const checkout = () => ({
    head: git(root, 'rev-parse', 'HEAD'),
    index: git(root, 'write-tree'),
    status: git(root, 'status', '--porcelain'),
    file: readFileSync(join(root, OVERVIEW)),
  });

  const { url } = await start(root);
  await visit(url, async (page) => {
    await showHistory(page);
    await selectCommit(page, subject);
    await stateTab(page, 'OVERVIEW').click();
    await screen(side(page, 'After'), 'OVERVIEW').waitFor();
    const before = checkout();
    expect(before.status).toBe('');
    const confirmation = await confirmUndo(page, subject);
    await confirmation.getByRole('button', { name: 'Undo', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Undo conflicts', exact: true });
    await conflict.getByText('Undo conflicts with later changes. Nothing was changed.').waitFor();
    expect(await conflict.getByRole('listitem').allTextContents()).toEqual([OVERVIEW]);
    expect(checkout()).toEqual(before);
    expect(existsSync(join(root, '.git/REVERT_HEAD'))).toBe(false);
    await shot(page, 'history-undo-conflict.png');
  });
});

test('ineligible commits display disabled Undo reasons and a revert has no Undo button', async () => {
  const { root } = committedDemo();
  const mixed = 'design: adjust overview and document it';
  renameSection(root, 'Pinned notes', 'Favorite notes');
  writeFileSync(join(root, 'README.md'), 'Notes studio\n');
  commit(root, mixed);

  const subject = 'design: tint the background';
  changeBackground(root);
  const target = commit(root, subject);
  git(root, 'revert', '--no-edit', target);
  const revert = `Revert "${subject}"`;
  const outside = 'unrelated.txt';
  writeFileSync(join(root, outside), 'staged separately\n');
  git(root, 'add', outside);

  const studio = await start(root);
  await visit(studio.url, async (page) => {
    async function expectDisabled(reason: string) {
      await history(page).getByText(reason, { exact: true }).waitFor();
      expect(await undo(page).isDisabled()).toBe(true);
      expect(await undo(page).getAttribute('title')).toBe(reason);
    }

    await showHistory(page);
    await selectCommit(page, subject);
    expect(git(root, 'status', '--porcelain')).toBe(`A  ${outside}`);
    await expectDisabled('Commit or remove the changes outside design/ first.');
    await selectCommit(page, mixed);
    await expectDisabled('This commit changes files outside design/.');

    await selectCommit(page, revert);
    await stateTab(page, 'OVERVIEW').click();
    await expectBackground(side(page, 'After'), WHITE);
    expect(await undo(page).count()).toBe(0);

    git(root, 'restore', '--staged', outside);
    rmSync(join(root, outside));
    expect(git(root, 'status', '--porcelain')).toBe('');
    await selectCommit(page, subject);
    await studio.plan();
    await expectDisabled('Undo is unavailable while an iteration runs.');
    await stateTab(page, 'OVERVIEW').click();
    await expectBackground(side(page, 'After'), PEACH);
    await shot(page, 'history-undo-disabled.png');
  });
});

test('History includes a refused pin and folds the accepted iteration and its commit into one row', async () => {
  const { root, baseline } = committedDemo();
  const studio = await start(root);
  await visit(studio.url, async (page) => {
    await chooseOverview(page);
    const comment = 'Keep the pinned notes heading recognizable';
    await page.locator('[aria-keyshortcuts="A"]').click();
    await frame(page).getByText('Pinned notes', { exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Annotation comment' });
    await input.fill(comment);
    await button(page, 'Send annotation').click();
    await input.waitFor({ state: 'hidden' });
    const pin = await studio.next('annotation');
    expect(pin).toMatchObject({ id: 1, comment, state: 'OVERVIEW' });

    const card = page.getByRole('region', { name: 'Open iteration' });
    const refused = 'Try a shorter heading';
    const first = await studio.plan([1]);
    renameSection(root, 'Pinned notes', 'Pinned');
    await studio.call('ready', { iteration: first, summary: refused });
    await frame(page).getByText('Pinned', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Refuse', exact: true }).click();
    await card.waitFor({ state: 'hidden' });
    const refusal = await studio.next('iteration');
    expect(refusal).toMatchObject({ outcome: 'refused' });
    expect(refusal).not.toHaveProperty('commit');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(baseline);

    await showHistory(page);
    const refusedRow = rows(page).filter({ hasText: refused });
    await refusedRow.getByText(/\brefused$/).waitFor();
    const { node, type, component } = pin;
    await refusedRow.getByText(`Pin 1 · ${component ?? type} · ${node}`, { exact: true }).waitFor();
    expect(await refusedRow.getByRole('button').count()).toBe(0);
    await refusedRow.getByText(refused, { exact: true }).click();
    expect(await states(page).count()).toBe(0);

    const accepted = 'Give pinned notes a clearer heading';
    const second = await studio.plan();
    renameSection(root, 'Pinned notes', 'Favorite notes');
    await studio.call('ready', { iteration: second, summary: accepted });
    await frame(page).getByText('Favorite notes', { exact: true }).waitFor();
    await card.getByRole('button', { name: 'Accept', exact: true }).click();
    await card.waitFor({ state: 'hidden' });
    const head = git(root, 'rev-parse', 'HEAD');
    expect(await studio.next('iteration')).toMatchObject({ outcome: 'accepted', commit: head });
    expect(git(root, 'rev-parse', 'HEAD^')).toBe(baseline);
    expect(git(root, 'show', '-s', '--format=%s', 'HEAD')).toBe(`design: ${accepted}`);

    const acceptedRow = await selectCommit(page, accepted);
    await acceptedRow.getByText(/\baccepted$/).waitFor();
    expect(await rows(page).count()).toBe(3);
    await stateTab(page, 'OVERVIEW').click();
    await side(page, 'Before').getByText('Pinned notes', { exact: true }).waitFor();
    await side(page, 'After').getByText('Favorite notes', { exact: true }).waitFor();
    expect(await side(page, 'After').owner().getAttribute('src')).toContain(
      `/draw/history/${head}/after/`,
    );
    await shot(page, 'history-iterations.png');
  });
});
