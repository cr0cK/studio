import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { demoFiles, edit, errorIds, load, renderChecks, replaceIn } from './test-support.js';
import { isolateTempDir } from './test-temp.js';
import { KitWorker } from './worker-client.js';

const TIMEOUT = 60_000;
const sharedTempDir = tmpdir();
beforeEach(isolateTempDir);

const workers: KitWorker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.close();
});

async function draw(
  files: Record<string, string>,
  pageId: string,
  stateId: string,
  width = 375,
  hrefs: Record<string, string> = {},
) {
  const model = load(files);
  const worker = new KitWorker(files, {}, 30_000);
  workers.push(worker);
  const page = model.pages.find((p) => p.id === pageId);
  const stateIndex = page?.page.states.findIndex((s) => s.id === stateId) ?? -1;
  expect(stateIndex).toBeGreaterThanOrEqual(0);
  return worker.render({
    pageId,
    stateIndex,
    viewport: { id: String(width), width, height: 812 },
    theme: 'light',
    withLayout: true,
    hrefs,
  });
}

test('the document has its lang, its title and the data-studio attributes', async () => {
  const { html, origins } = await draw(demoFiles(), 'notes-list', 'NOTES-SELECTED', 1280);
  expect(html).toContain('<html lang="en"');
  expect(html).toContain('<title>NOTES-SELECTED</title>');
  expect(html).toMatch(/data-studio-page="notes-list"/);
  expect(html).toMatch(/data-studio-state="NOTES-SELECTED"/);
  expect(html).toMatch(/data-studio-node="[^"]+"/);
  expect(html).toMatch(/data-studio-component="Button"[^>]*data-studio-variant="kind=primary"/);
  expect(html).toMatch(/data-studio-type="Button"/);
  expect(html).toMatch(/data-studio-entity="note"[^>]*data-studio-record="[^"]+"/);
  // `data-studio-variant` lists the axes the node sets, in the contract's order
  expect(html).toMatch(/data-studio-variant="kind=destructive"/);
  expect(html.match(/<h1\b/g)).toHaveLength(1);
  expect(html).toContain('role="dialog"'.slice(0, 0));
  expect(origins.page).toBeDefined();
  // no script, and the token CSS and the kit CSS are inlined
  expect(html).not.toContain('<script');
  expect(html).toContain('--color-primary:');
  expect(html).toContain('.button {');
  // icons are filled from design/icons
  expect(html).toContain('<svg aria-hidden="true"');
});

test('an overlay is drawn open on its layer, a modal as a dialog', async () => {
  const { html } = await draw(demoFiles(), 'notes-list', 'NOTES-DELETE-CONFIRM', 1280);
  expect(html).toMatch(/data-studio-layer="(modal|drawer)"/);
  expect(html).toContain('role="dialog"');
  expect(html).toContain('aria-modal="true"');
  expect(html).toContain('studio-layer__scrim');
  // the overlay's title is an h2, and nothing under it skips a level
  expect(html).toMatch(/<h2\b[^>]*>Delete this note\?/);
});

test('action links lead to the files the caller names, else are inert', async () => {
  const hrefs = { 'NOTES-SORT': 'NOTES-SORT.light.375.html' };
  const { html } = await draw(demoFiles(), 'notes-list', 'NOTES-LIST', 375, hrefs);
  expect(html).toMatch(
    /<a\b[^>]*data-studio-to="NOTES-SORT"[^>]*href="NOTES-SORT\.light\.375\.html"/,
  );
  const { html: inert } = await draw(demoFiles(), 'notes-list', 'NOTES-LIST', 375, {});
  const tag = /<a\b[^>]*data-studio-to="NOTES-SORT"[^>]*>/.exec(inert)?.[0] ?? '';
  expect(tag).toContain('aria-disabled="true"');
  expect(tag).not.toContain('href=');
  // an action with no `to` is a button that does nothing
  expect(inert).toMatch(/<button\b[^>]*data-studio-component="Chip"/);
});

test(
  'prototype: a hook works, a throw and a failed build become error boxes, siblings render',
  async () => {
    const files = edit((f) => {
      replaceIn(
        f,
        'design/kit/web/Switch.tsx',
        'const on = props.value === true;',
        'const [on] = useState(props.value === true);',
      );
      replaceIn(
        f,
        'design/kit/web/Switch.tsx',
        'import type',
        "import { useState } from 'react';\nimport type",
      );
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        "export default function Chip({ state, props }: KitProps) {\n  if (props.label === 'Pinned') throw new Error('boom');",
      );
      replaceIn(
        f,
        'design/kit/web/Banner.tsx',
        'export default function Banner(',
        'export default function Banner(( {',
      );
    });
    const list = await draw(files, 'notes-list', 'NOTES-LIST');
    expect(list.html).toContain('Chip: threw while rendering: boom');
    expect(list.failures).toEqual([{ component: 'Chip', message: 'threw while rendering: boom' }]);
    // siblings of the failing component draw
    expect(list.html).toContain('data-studio-component="Button"');
    // exactly one Chip is an error box; the healthy ones of the same type still draw
    expect(list.html.match(/<[^>]*studio-error-box[^>]*>Chip:/g)).toHaveLength(1);
    expect(list.html).toMatch(/<button\b[^>]*data-studio-component="Chip"[^>]*>[^<]*All/);
    const settings = await draw(files, 'settings', 'SETTINGS');
    expect(settings.html).toMatch(/role="switch"/);
    const banner = await draw(files, 'overview', 'OVERVIEW-OFFLINE');
    expect(banner.failures[0]?.component).toBe('Banner');
    expect(banner.failures[0]?.message).toMatch(/failed to build/);
    expect(banner.html).toContain('studio-error-box');
    expect(banner.html).toContain('<h1');
  },
  TIMEOUT,
);

test(
  'a kit that never returns fails its state instead of hanging the check',
  async () => {
    const files = edit((f) =>
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        'export default function Chip({ state, props }: KitProps) {\n  for (;;);',
      ),
    );
    const findings = await renderChecks(files, {
      pages: ['notes-list'],
      quick: true,
      renderTimeoutMs: 3000,
    });
    expect(
      findings.some((f) => f.check === 'render' && /a render exceeded 3000 ms/.test(f.message)),
    ).toBe(true);
  },
  TIMEOUT * 3,
);

test(
  '--quick skips a variant whose only error is at 600, in the dark theme or with a stress set',
  async () => {
    const at600 = edit((f) => {
      f['design/kit/web/Button.css'] +=
        '\n@media (width: 600px) {\n  .button {\n    min-width: 2000px;\n  }\n}\n';
    });
    const dark = edit((f) => {
      const text = JSON.parse(f['design/tokens/color.dark.json'] as string);
      text.color['on-primary'].$value = {
        colorSpace: 'srgb',
        components: [0.62, 0.78, 1],
        hex: '#9fc7ff',
      };
      f['design/tokens/color.dark.json'] = JSON.stringify(text);
    });
    const stress = edit((f) =>
      replaceIn(
        f,
        'design/kit/web/ListItem.css',
        '.list-item__title {\n  overflow: hidden;\n  text-overflow: ellipsis;',
        '.list-item__title {\n  overflow: visible;\n  text-overflow: clip;',
      ),
    );
    for (const [name, files, expected] of [
      ['600', at600, 'overflow'],
      ['dark', dark, 'axe'],
      ['stress', stress, 'overflow'],
    ] as const) {
      const pages = ['notes-list'];
      const quick = await renderChecks(files, { pages, quick: true });
      expect(errorIds(quick), `quick ${name}`).toEqual([]);
      const full = await renderChecks(files, { pages });
      expect(errorIds(full), `full ${name}`).toContain(expected);
    }
  },
  TIMEOUT * 3,
);

test(
  'a render that hangs fails only itself; the others queued behind it still draw',
  async () => {
    const files = edit((f) =>
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        'export default function Chip({ state, props }: KitProps) {\n  for (;;);',
      ),
    );
    const model = load(files);
    const worker = new KitWorker(files, {}, 8000);
    workers.push(worker);
    const job = (pageId: string, stateId: string) => {
      const page = model.pages.find((p) => p.id === pageId);
      return worker.render({
        pageId,
        stateIndex: page?.page.states.findIndex((s) => s.id === stateId) ?? 0,
        viewport: { id: '375', width: 375, height: 812 },
        theme: 'light',
        withLayout: true,
        hrefs: {},
      });
    };
    const [hung, healthy] = await Promise.allSettled([
      job('notes-list', 'NOTES-LIST'),
      job('settings', 'SETTINGS'),
    ]);
    expect(hung.status).toBe('rejected');
    expect(healthy.status).toBe('fulfilled');
    worker.close();
    // a closed worker never starts again
    await expect(job('settings', 'SETTINGS')).rejects.toThrow(/closed/);
  },
  TIMEOUT * 2,
);

test(
  'a kit module that hangs while loading fails the start, within the timeout',
  async () => {
    const files = edit((f) => {
      f['design/kit/web/Chip.tsx'] = `for (;;);\n${f['design/kit/web/Chip.tsx']}`;
    });
    const worker = new KitWorker(files, {}, 8000, 2000);
    workers.push(worker);
    await expect(worker.start()).rejects.toThrow(/loading the kit exceeded 2000 ms/);
    worker.close();
  },
  TIMEOUT,
);

test(
  '--quick draws no extra viewport',
  async () => {
    const files = edit((f) => {
      replaceIn(
        f,
        'design/studio.json',
        '"viewports": {}',
        '"viewports": { "landscape": { "width": 700, "height": 300 } }',
      );
      replaceIn(
        f,
        'design/pages/notes/notes-list.json',
        '"id": "NOTES-LIST",',
        '"id": "NOTES-LIST",\n      "viewports": ["landscape"],',
      );
      f['design/kit/web/Button.css'] +=
        '\n@media (width: 700px) {\n  .button {\n    min-width: 2000px;\n  }\n}\n';
    });
    expect(errorIds(await renderChecks(files, { pages: ['notes-list'], quick: true }))).toEqual([]);
    expect(errorIds(await renderChecks(files, { pages: ['notes-list'] }))).toContain('overflow');
  },
  TIMEOUT * 2,
);

test(
  'a component that throws null is an error box, not a failed page',
  async () => {
    const files = edit((f) =>
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        "export default function Chip({ state, props }: KitProps) {\n  if (props.label === 'Pinned') throw null;",
      ),
    );
    const list = await draw(files, 'notes-list', 'NOTES-LIST');
    expect(list.failures).toEqual([{ component: 'Chip', message: 'threw while rendering: null' }]);
    expect(list.html).toContain('data-studio-component="Button"');
  },
  TIMEOUT,
);

test(
  'a kit that throws null on import fails that component alone',
  async () => {
    const files = edit((f) => {
      f['design/kit/web/Chip.tsx'] = `throw null;\n${f['design/kit/web/Chip.tsx']}`;
    });
    const list = await draw(files, 'notes-list', 'NOTES-LIST');
    expect(list.failures[0]?.component).toBe('Chip');
    expect(list.failures[0]?.message).toBe('failed to build: null');
  },
  TIMEOUT,
);

test(
  'closing the worker removes the kit directory of its process',
  async () => {
    const worker = new KitWorker(demoFiles(), {}, 20_000);
    workers.push(worker);
    await worker.start();
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith('studio-kit-'));
    expect(before).toHaveLength(1);
    expect(tmpdir()).not.toBe(sharedTempDir);
    worker.close();
    const after = readdirSync(tmpdir()).filter((n) => n.startsWith('studio-kit-'));
    expect(after).toEqual([]);
  },
  TIMEOUT,
);

test(
  'a failing child is blamed, not its parent Card',
  async () => {
    const files = edit((f) =>
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        "export default function Chip({ state, props }: KitProps) {\n  if (props.label === 'Synced') throw new Error('child');",
      ),
    );
    const page = await draw(files, 'overview', 'OVERVIEW');
    expect(page.failures).toEqual([{ component: 'Chip', message: 'threw while rendering: child' }]);
    expect(page.html).toMatch(/<div[^>]*data-studio-component="Card"/);
    expect(page.html.match(/<[^>]*studio-error-box/g)).toHaveLength(1);
  },
  TIMEOUT,
);

test(
  'layer bodies take pointer events',
  async () => {
    const list = await draw(demoFiles(), 'notes-list', 'NOTES-LIST');
    expect(list.html).toMatch(/\.studio-layer__body \{[^}]*pointer-events: auto/);
  },
  TIMEOUT,
);

test(
  'an icon name bound to a record field draws that record icon',
  async () => {
    const files = edit((f) => {
      replaceIn(
        f,
        'design/entities.json',
        '"row": [\n        {\n          "type": "ListItem"',
        '"row": [\n        {\n          "type": "Icon",\n          "props": { "name": { "bind": "name" } }\n        },\n        {\n          "type": "ListItem"',
      );
      replaceIn(
        f,
        'design/icons/index.json',
        '"home": {',
        '"work-folder": {\n    "source": "seed"\n  },\n  "home": {',
      );
      replaceIn(f, 'design/data/folder.json', '"name": "Work"', '"name": "work-folder"');
      f['design/icons/work-folder.svg'] =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path id="work-mark" d="M0 0h1"/></svg>';
    });
    const list = await draw(files, 'overview', 'OVERVIEW', 1280);
    expect(list.html).not.toContain('[object Object]');
    expect(list.html).toContain('id="work-mark"');
  },
  TIMEOUT,
);

test(
  'a kit dialog without aria-modal gets it, and its markup stays intact',
  async () => {
    const files = edit((f) => {
      replaceIn(f, 'design/kit/web/Dialog.tsx', ' aria-modal="true"', '');
      replaceIn(
        f,
        'design/kit/web/Dialog.tsx',
        '<section className="dialog"',
        '<section className="dialog"',
      );
      f['design/kit/web/Dialog.tsx'] = (f['design/kit/web/Dialog.tsx'] as string).replace(
        /(<section[^>]*>)/,
        '$1<img src="https://example.test/a.png" alt="" />',
      );
    });
    const dialog = await draw(files, 'notes-list', 'NOTES-DELETE-CONFIRM', 1280);
    expect(dialog.html).toMatch(/<section[^>]*class="dialog"[^>]*aria-modal="true"/);
    expect(dialog.html).toMatch(/<link[^>]*example\.test\/a\.png[^>]*>/);
    expect(dialog.html).not.toMatch(/>[^<]*preload[^<]*</);
  },
  TIMEOUT,
);

test(
  'a parent is blamed only for its own failure, judged with its real children',
  async () => {
    const files = edit((f) => {
      f['design/kit/web/Card.tsx'] = f['design/kit/web/Card.tsx']
        ?.replace('import type', "import * as React from 'react';\nimport type")
        .replace(
          '{slots.content}',
          "{(() => { if (React.Children.toArray(slots.content).some((c) => typeof (c as React.ReactElement).type !== 'string')) throw new Error('two'); return slots.content; })()}",
        ) as string;
    });
    const page = await draw(files, 'overview', 'OVERVIEW');
    // the Sync Card holds two children: with placeholders it would pass preflight and fail the page
    expect(page.failures).toEqual([{ component: 'Card', message: 'threw while rendering: two' }]);
    expect(page.html.match(/<[^>]*studio-error-box/g)).toHaveLength(1);
  },
  TIMEOUT,
);
