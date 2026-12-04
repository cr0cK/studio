import { buildBundle, type PlannedReference, referencePlan } from '@studio/core';
import { chromium } from 'playwright';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { renderReferences } from './references.js';
import { demoFonts, fontedFiles, load, replaceIn } from './test-support.js';
import { isolateTempDir } from './test-temp.js';
import { KitWorker } from './worker-client.js';

const TIMEOUT = 180_000;

beforeEach(isolateTempDir);

const workers: KitWorker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.close();
});

/** The references of some states of the demo's `notes` feature. */
async function references(
  files: Record<string, string>,
  states: string[],
  filter: (r: PlannedReference) => boolean = () => true,
  fonts: Record<string, string> = demoFonts(),
) {
  const model = load(files);
  const plan = referencePlan(model, 'notes').filter((r) => states.includes(r.state) && filter(r));
  expect(plan.length).toBeGreaterThan(0);
  const result = await renderReferences({
    model,
    files,
    fonts,
    plan,
    withLayout: true,
    renderTimeoutMs: 60_000,
  });
  return { ...result, plan };
}

/** The size a PNG header claims. */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

describe('references (HOF §6)', () => {
  test(
    'each reference is the viewport at scale factor 2, with a document that stands alone',
    async () => {
      const {
        references: out,
        findings,
        plan,
      } = await references(fontedFiles(), ['NOTES-LIST', 'NOTES-DELETE-CONFIRM']);
      // a dialog over a scrim leaves axe's contrast "incomplete": a warning, never an error
      expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
      expect(out.map((r) => r.name).sort()).toEqual(
        plan.map((r) => `${r.state}.${r.theme}.${r.viewport}`).sort(),
      );
      for (const r of out) {
        const ref = plan.find((p) => `${p.state}.${p.theme}.${p.viewport}` === r.name);
        expect(pngSize(r.png), r.name).toEqual({
          width: (ref?.width ?? 0) * 2,
          height: (ref?.height ?? 0) * 2,
        });
        // self-contained: nothing is loaded from the network, nothing runs
        // (the SVG namespace is a name, not an address that is fetched)
        expect(r.html.replaceAll('xmlns="http://www.w3.org/2000/svg"', '')).not.toMatch(
          /https?:\/\//,
        );
        expect(r.html).not.toContain('<script');
        expect(r.html).not.toMatch(/url\((?!data:)/);
        expect(r.html).toContain('<html lang="en"');
        expect(r.html).toContain('@font-face');
      }
    },
    TIMEOUT,
  );

  test(
    'a bordered reference screen can clip content vertically without a truncation finding',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/IconButton.css'] +=
          '\n.studio-screen { border: 1px solid; }\n.studio-zone--main { min-height: 1000px; }\n';
      });
      const { references: out, findings } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(out).toHaveLength(1);
      expect(findings.filter((f) => f.check === 'truncation')).toEqual([]);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
        await page.setContent(out[0]?.html as string, { waitUntil: 'load' });
        const clip = await page.locator('body > .studio-screen').evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          overflowY: getComputedStyle(el).overflowY,
        }));
        expect(clip).toMatchObject({ height: 812, clientHeight: 810, overflowY: 'hidden' });
        expect(clip.scrollHeight).toBeGreaterThan(clip.clientHeight);
      } finally {
        await browser.close();
      }
    },
    TIMEOUT,
  );

  test(
    'a document loads with the network disabled and its fonts applied',
    async () => {
      const { references: out } = await references(
        fontedFiles(),
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      const html = out[0]?.html as string;
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ offline: true });
        const requests: string[] = [];
        await context.route('**/*', (route) => {
          requests.push(route.request().url());
          return route.abort();
        });
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        expect(requests.filter((u) => !u.startsWith('data:'))).toEqual([]);
        const faces = await page.evaluate(() =>
          [...document.fonts].map((f) => `${f.family}/${f.weight}/${f.status}`).sort(),
        );
        // the weights the type roles use, no more; the ones the page draws with are loaded
        expect(faces).toEqual([
          'Inter/400/loaded',
          'Inter/700/loaded',
          'JetBrains Mono/400/unloaded',
        ]);
        // the text is drawn with an embedded font, not a system one
        const cdp = await context.newCDPSession(page);
        await cdp.send('DOM.enable');
        await cdp.send('CSS.enable');
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeId } = await cdp.send('DOM.querySelector', {
          nodeId: root.nodeId,
          selector: '.list-item__title',
        });
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        expect(fonts.length).toBeGreaterThan(0);
        expect(fonts.every((f) => f.isCustomFont)).toBe(true);
      } finally {
        await browser.close();
      }
    },
    TIMEOUT,
  );

  test(
    'a layer is anchored to the viewport: the sheet is on screen, over a page that scrolls',
    async () => {
      const { references: out } = await references(
        fontedFiles(),
        ['NOTES-DELETE-CONFIRM'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
        await page.setContent(out[0]?.html as string, { waitUntil: 'load' });
        const box = await page.evaluate(() => {
          const r = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
          return r ? { top: r.top, bottom: r.bottom } : undefined;
        });
        expect(box).toBeDefined();
        expect(box?.top).toBeGreaterThan(0);
        expect(box?.bottom).toBeLessThanOrEqual(812);
      } finally {
        await browser.close();
      }
    },
    TIMEOUT,
  );

  test(
    'two runs give the same documents',
    async () => {
      const filter = (r: PlannedReference) => r.theme === 'light' && r.viewport !== '768';
      const a = await references(fontedFiles(), ['NOTES-LIST'], filter);
      const b = await references(fontedFiles(), ['NOTES-LIST'], filter);
      expect(a.references.map((r) => r.html)).toEqual(b.references.map((r) => r.html));
    },
    TIMEOUT,
  );

  test(
    'a kit component that throws is a render error',
    async () => {
      const files = fontedFiles((f) => {
        replaceIn(
          f,
          'design/kit/web/Status.tsx',
          'export default function Status({ variant, props }: KitProps) {',
          'export default function Status({ variant, props }: KitProps) {\n  throw new Error("boom");',
        );
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(
        findings.some(
          (f) => f.check === 'render' && f.severity === 'error' && f.message.includes('boom'),
        ),
      ).toBe(true);
    },
    TIMEOUT,
  );
});

describe('the render worker of an export (HOF §1)', () => {
  const stamp = `
import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const parts = [
    new Date().toISOString(),
    String(Date.now()),
    new Date(2026, 0, 1, 12).toString(),
    new Intl.DateTimeFormat('en', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(),
    Intl.DateTimeFormat('en', { timeZone: 'UTC', hour: 'numeric' }).format(),
    String(Math.random()),
    crypto.randomUUID(),
    Array.from(bytes).join(','),
    new Intl.DateTimeFormat().resolvedOptions().locale,
  ];
  return <span data-stamp={parts.join('|')}>{String(props.label)}</span>;
}
`;
  const stampOf = async (deterministic: boolean, tz?: string, lang?: string) => {
    const files = fontedFiles((f) => {
      f['design/kit/web/Status.tsx'] = stamp;
    });
    const model = load(files);
    const previous = process.env.TZ;
    const previousLang = process.env.LC_ALL;
    if (tz) process.env.TZ = tz;
    if (lang) process.env.LC_ALL = lang;
    try {
      const worker = new KitWorker(files, demoFonts(), 30_000, 60_000, deterministic);
      workers.push(worker);
      const page = model.pages.find((p) => p.id === 'notes-list');
      const stateIndex = page?.page.states.findIndex((s) => s.id === 'NOTES-ERROR') ?? -1;
      const { html } = await worker.render({
        pageId: 'notes-list',
        stateIndex,
        viewport: { id: '375', width: 375, height: 812 },
        theme: 'light',
        withLayout: true,
        hrefs: {},
      });
      return /data-stamp="([^"]*)"/.exec(html)?.[1]?.split('|') ?? [];
    } finally {
      if (tz) {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
      if (lang) {
        if (previousLang === undefined) delete process.env.LC_ALL;
        else process.env.LC_ALL = previousLang;
      }
    }
  };

  test(
    'the clock, the time zone and the randomness are fixed',
    async () => {
      const a = await stampOf(true, 'Asia/Tokyo');
      const b = await stampOf(true, 'America/Los_Angeles', 'fr_FR.UTF-8');
      // the host's locale does not reach the worker either
      expect(a).toEqual(b);
      expect(a[0]).toBe('2026-01-01T12:00:00.000Z');
      expect(a[1]).toBe(String(Date.UTC(2026, 0, 1, 12)));
      // TZ=UTC: the local time of a date made from fields is UTC
      expect(a[2]).toContain('GMT+0000');
      // `format()` without a date formats the fixed instant; with the call form too
      expect(a[3]).toBe('1/1/26, 12:00 PM');
      expect(a[4]).toBe('12 PM');
      // generators seeded with 1: the same values in every worker
      expect(a[5]).toMatch(/^0\.\d+$/);
      expect(a[6]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(a[7]).toMatch(/^\d+(,\d+){3}$/);
      // the default locale is the product's, whatever the host says
      expect(a[8]).toBe('en-US');
    },
    TIMEOUT,
  );

  test(
    "without it the worker keeps the real clock and the caller's time zone",
    async () => {
      const a = await stampOf(false, 'Asia/Tokyo');
      expect(a[0]).not.toBe('2026-01-01T12:00:00.000Z');
      expect(a[2]).toContain('GMT+0900');
    },
    TIMEOUT,
  );
});

describe('what a reference draws with', () => {
  test(
    'duplicate family tokens embed the file the bundle selects for that family and weight',
    async () => {
      const files = fontedFiles((f) => {
        const path = 'design/tokens/type.json';
        const type = JSON.parse(f[path] as string);
        type.type.family = {
          alternate: {
            $type: 'fontFamily',
            $value: 'Inter',
            $extensions: { studio: { fontFiles: { book: 'Mono-400.ttf' } } },
          },
          ...type.type.family,
          fallback: {
            $type: 'fontFamily',
            $value: 'Inter',
            $extensions: { studio: { fontFiles: { 400: 'Mono-400.ttf' } } },
          },
        };
        f[path] = JSON.stringify(type);
      });
      const fonts = demoFonts();
      const { bundle, findings } = buildBundle({
        model: load(files),
        fonts,
        feature: 'notes',
        studioVersion: '0.1.0',
        head: null,
        dirty: true,
        measures: [],
      });
      expect(findings).toEqual([]);
      expect(bundle?.text['HANDOFF.md']).toContain('| Inter | 400 | `tokens/fonts/Sans-400.ttf` |');
      expect(bundle?.text['HANDOFF.md']).toContain(
        '| JetBrains Mono | 400 | `tokens/fonts/Mono-400.ttf` |',
      );
      const bundledFonts = Object.entries(fonts).filter(
        ([path]) => bundle?.binary[`tokens/fonts/${path}`] !== undefined,
      );
      const { references: out } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
        Object.fromEntries(bundledFonts),
      );
      const embedded = [
        ...(out[0]?.html ?? '').matchAll(
          /@font-face\s*\{[^}]*font-family: "Inter";\s*font-weight: 400;\s*src: url\(([^)]+)/g,
        ),
      ];
      expect(
        embedded.map(
          ([, src]) => bundledFonts.find(([, bytes]) => src?.endsWith(`;base64,${bytes}`))?.[0],
        ),
      ).toEqual(['Sans-400.ttf']);
      const source = JSON.parse(bundle?.text['tokens/source/type.json'] as string);
      expect(source.type.family.alternate.$extensions.studio.fontFiles).toEqual({});
      expect(source.type.family.fallback.$extensions.studio.fontFiles).toEqual({});
    },
    TIMEOUT,
  );

  test(
    'a font weight given by name still embeds its file',
    async () => {
      const files = fontedFiles((f) => {
        f['design/tokens/type.json'] = (f['design/tokens/type.json'] as string).replaceAll(
          '"$value": 700',
          '"$value": "bold"',
        );
      });
      const { references: out } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(out[0]?.html).toMatch(/@font-face\s*{[^}]*font-weight: 700/);
    },
    TIMEOUT,
  );

  test.each([
    {
      kind: 'an HTTP address',
      css: 'body { background-image: url(http://127.0.0.1:9/x.png); }',
      address: 'http://127.0.0.1:9/x.png',
    },
    {
      kind: 'a lowercase HTTPS address in a hover rule',
      css: '.button:hover { background-image: url(https://example.test/x.png); }',
      address: 'https://example.test/x.png',
    },
    {
      kind: 'a W3C resource in an inactive rule',
      css: '.button:hover { background-image: url(https://www.w3.org/a.png); }',
      address: 'https://www.w3.org/a.png',
    },
    {
      kind: 'a scheme-relative image-set() string in a hover rule',
      css: '.button:hover { background-image: image-set(url(data:,a) 1x, "//x/a.png" 2x); }',
      address: '//x/a.png',
    },
    {
      kind: 'a CSS-escaped scheme-relative image-set() string',
      css: String.raw`.button:focus { background-image: image-set("\2f\2f x/a.png" 1x); }`,
      address: '//x/a.png',
    },
    {
      kind: 'a scheme-relative image-set() fallback',
      css: '.button:hover { background-image: image-set(var(--hero, "//x/a.png") 1x); }',
      address: '//x/a.png',
    },
    {
      kind: 'a scheme-relative image-set() string supplied by a custom property in a hover rule',
      css: ':root { --bg: "//cdn.example/a.png"; } .button:hover { background: image-set(var(--bg) 1x); }',
      address: '//cdn.example/a.png',
    },
    {
      kind: 'a scheme-relative image-set() string reached through a custom-property fallback',
      css: String.raw`.button:hover { background: -webkit-image-set(var(--bg) 1x); }
:root { --bg: var(--missing, var(--im\61 ge)); --image: "//x/a.png"; }`,
      address: '//x/a.png',
    },
    {
      kind: 'escaped selector punctuation before a scheme-relative URL',
      css: String.raw`.content-\[\"x\"\]::before { --tw-content: "x"; }
.button:hover { background-image: url(//x/a.png); }
.unused { font-family: "F"; }`,
      address: '//x/a.png',
    },
    {
      kind: 'escaped selector punctuation before a scheme-relative @import',
      css: String.raw`.unused\( { color: red; } @import "//x/theme.css";`,
      address: '//x/theme.css',
    },
    {
      kind: 'an HTTPS address supplied by a custom property',
      css: ':root { --hero: "https://x/a.png"; } .button:hover { background-image: image-set(var(--hero) 1x); }',
      address: 'https://x/a.png',
    },
    {
      kind: 'an HTTPS URL with omitted slashes',
      css: '.button:hover { background-image: url(https:x/a.png); }',
      address: 'https:x/a.png',
    },
    {
      kind: 'an uppercase HTTPS address in a hover rule',
      css: '.button:hover { background-image: url(HTTPS://example.test/x.png); }',
      address: 'HTTPS://example.test/x.png',
    },
    {
      kind: 'a scheme-relative url() in a hover rule',
      css: '.button:hover { background-image: url("//example.test/y.png"); }',
      address: '//example.test/y.png',
    },
    {
      kind: 'a scheme-relative URL() in a hover rule',
      css: '.button:hover { background-image: URL("//example.test/y.png"); }',
      address: '//example.test/y.png',
    },
    {
      kind: 'a scheme-relative @import',
      css: '@import "//example.test/theme.css";',
      address: '//example.test/theme.css',
    },
    {
      kind: 'a scheme-relative @IMPORT',
      css: '@IMPORT "//example.test/theme.css";',
      address: '//example.test/theme.css',
    },
  ])(
    'the self-contained CSS scan reports $kind',
    async ({ css, address }) => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Button.css'] = `${css}\n${f['design/kit/web/Button.css']}`;
      });
      const { findings } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      const messages = findings
        .filter((f) => f.check === 'render' && f.severity === 'error')
        .map((f) => f.message);
      expect(messages).toContain(
        `the reference refers to the network (${address}): it must be self-contained`,
      );
    },
    TIMEOUT,
  );

  test.each([
    { kind: 'an address in a comment', css: '/* see https://x */' },
    { kind: 'the SVG namespace address', css: '@namespace svg url(http://www.w3.org/2000/svg);' },
    {
      kind: 'scheme-relative text in a custom property used as content or an image-set() type',
      css: ':root { --label: "//x/display"; --LABEL: "data:,a"; } .button:hover { background: image-set(var(--LABEL) 1x type(var(--label))); } .button::after { content: var(--label); }',
    },
    {
      kind: 'a custom-property cycle with no network address',
      css: ':root { --bg: var(--image); --image: var(--bg); } .button:hover { background: image-set(var(--bg) 1x); }',
    },
  ])(
    'the self-contained CSS scan allows $kind',
    async ({ css }) => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Button.css'] = `${css}\n${f['design/kit/web/Button.css']}`;
      });
      const { findings } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(findings.filter((f) => f.check === 'render' && f.severity === 'error')).toEqual([]);
    },
    TIMEOUT,
  );

  test.each([
    { kind: 'a scheme-relative URL in a style attribute', background: 'url(//x/a.png)' },
    {
      kind: 'a URL before an unterminated inline comment',
      background: 'url(//x/a.png); /* see https://ignored.test',
    },
  ])(
    'the self-contained CSS scan reports $kind',
    async ({ background }) => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.tsx'] = `import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  return <span style={{ background: ${JSON.stringify(background)} }}>{String(props.label)}</span>;
}
`;
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(findings.filter((f) => f.check === 'render' && f.severity === 'error')).toEqual([
        expect.objectContaining({
          message: 'the reference refers to the network (//x/a.png): it must be self-contained',
        }),
      ]);
    },
    TIMEOUT,
  );

  test(
    'the self-contained CSS scan follows an image-set() variable to an inline style',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.css'] +=
          '\n.status:hover { background: image-set(var(--bg) 1x); }';
        f['design/kit/web/Status.tsx'] = `import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  return <span className="status" style={{ '--bg': '"//x/a.png"' }}>{String(props.label)}</span>;
}
`;
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(findings).toContainEqual(
        expect.objectContaining({
          check: 'render',
          severity: 'error',
          message: 'the reference refers to the network (//x/a.png): it must be self-contained',
        }),
      );
    },
    TIMEOUT,
  );

  test(
    'the self-contained CSS scan follows an image-set() variable to a registered default',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.css'] += `
@layer defaults {
  @property --bg { syntax: "<string>"; inherits: true; initial-value: "//x/a.png"; }
}
.status:hover { background: image-set(var(--bg) 1x); }
`;
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(findings).toContainEqual(
        expect.objectContaining({
          check: 'render',
          severity: 'error',
          message: 'the reference refers to the network (//x/a.png): it must be self-contained',
        }),
      );
    },
    TIMEOUT,
  );

  test(
    'a font Chromium cannot load is an error, not a quiet fallback',
    async () => {
      const fonts = demoFonts();
      // The empty SFNT directory fits in the file, but Chromium requires font tables.
      // The feature never draws the code role this font serves.
      const emptySfnt = Buffer.alloc(12);
      emptySfnt.writeUInt32BE(0x00010000);
      fonts['Mono-400.ttf'] = emptySfnt.toString('base64');
      const { findings } = await references(
        fontedFiles(),
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
        fonts,
      );
      expect(
        findings.filter((f) => f.severity === 'error' && f.message.includes('could not be loaded')),
      ).toHaveLength(1);
    },
    TIMEOUT,
  );

  test(
    'the self-contained HTML scan reports a scheme-relative image source',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.tsx'] = `import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  return <img alt={String(props.label)} src="//cdn.example/a.png" width="16" height="16" />;
}
`;
      });
      const { references: out, findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(out[0]?.html).toContain('src="//cdn.example/a.png"');
      expect(findings).toContainEqual(
        expect.objectContaining({
          check: 'render',
          severity: 'error',
          message:
            'the reference refers to the network (//cdn.example/a.png): it must be self-contained',
        }),
      );
    },
    TIMEOUT,
  );

  test(
    'the self-contained HTML scan reads resource attributes and srcset candidates',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.tsx'] = `import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  return <div data-src="//example.test/metadata">
    <link rel="alternate" href="HTTPS://example.test/alternate" />
    <link rel="alternate" href="https:example.test/no-slashes" />
    <link rel="alternate" href="./notes.html#details" />
    <picture>
      <source media="(min-width: 9999px)" srcSet="//example.test/wide.png, //example.test/wider.png 2x" />
      <img alt={String(props.label)} width="16" height="16"
        srcSet="data:,//embedded 1x, //example.test/retina.png?a=1&amp;b=2 2x" />
    </picture>
    <video poster="//example.test/poster.png">
      <source src="//example.test/video.mp4" />
    </video>
    <object data="//example.test/object.svg" />
    <table>
      <colgroup background="//example.test/group.png"><col background="//example.test/col.png" /></colgroup>
      <thead background="//example.test/head.png"><tr><th>Title</th></tr></thead>
      <tbody background="//example.test/table.png"><tr><td>Note</td></tr></tbody>
      <tfoot background="//example.test/foot.png"><tr><td>One result</td></tr></tfoot>
    </table>
    <a href="NOTES-LIST.light.375.html">Back to notes</a>
  </div>;
}
`;
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      const messages = findings
        .filter((f) => f.check === 'render' && f.severity === 'error')
        .map((f) => f.message);
      expect(messages.sort()).toEqual(
        [
          '//example.test/col.png',
          '//example.test/foot.png',
          '//example.test/group.png',
          '//example.test/head.png',
          '//example.test/object.svg',
          '//example.test/poster.png',
          '//example.test/retina.png?a=1&b=2',
          '//example.test/table.png',
          '//example.test/video.mp4',
          '//example.test/wide.png',
          '//example.test/wider.png',
          'HTTPS://example.test/alternate',
          'https:example.test/no-slashes',
        ].map(
          (address) =>
            `the reference refers to the network (${address}): it must be self-contained`,
        ),
      );
    },
    TIMEOUT,
  );

  test(
    'a request the CSS scan cannot see is blocked and reported',
    async () => {
      const files = fontedFiles((f) => {
        f['design/kit/web/Status.tsx'] = `import type { KitProps } from './types';
export default function Status({ props }: KitProps) {
  return <img alt={String(props.label)} src="http://127.0.0.1:9/a.png" width="16" height="16" />;
}
`;
      });
      const { findings } = await references(
        files,
        ['NOTES-ERROR'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(
        findings.some(
          (f) =>
            f.severity === 'error' &&
            f.message.includes('asks the network for http://127.0.0.1:9/a.png'),
        ),
      ).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'page copy that looks like a CSS address is not a network reference',
    async () => {
      const files = fontedFiles((f) => {
        f['design/pages/notes/notes-list.json'] = (
          f['design/pages/notes/notes-list.json'] as string
        ).replace('"title": "Notes"', '"title": "Copy url(https://example.test/x)"');
      });
      const { findings } = await references(
        files,
        ['NOTES-LIST'],
        (r) => r.theme === 'light' && r.viewport === '375',
      );
      expect(findings.filter((f) => f.message.includes('network'))).toEqual([]);
    },
    TIMEOUT,
  );
});
