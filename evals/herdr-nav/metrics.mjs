#!/usr/bin/env node
// Distinct text styles and spacing values per state (FND §7 "before" and "after").
//   node metrics.mjs before [--out <dir>] [--theme dark|light]
//       Draws each state of input/NAV.html in its viewer (phone, landscape or tablet as the state
//       says), measures it, and saves <dir>/<ID>.png.
//   node metrics.mjs after <render dir> [--out <dir>] [--theme light|dark]
//       Measures the files `studio render --all --out <render dir>` wrote (theme dark by default, as the input):
//       <ID>.<theme>.<viewport>.html, one per state at its input viewport (375, landscape, tablet).
// Prints one JSON document { perState, union } and writes <out>/metrics-<mode>.json.
//
// A text style is the tuple (font family, size, weight, line height, letter spacing, style,
// transform) of an element with its own visible text. A spacing value is a non-zero computed
// padding, non-auto margin or gap, in px (at most 64), of a visible element inside the screen root
// (`.phone` in the mockup, `.studio-screen` in a rendered state).
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAV, parseStates } from './states.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(HERE, '../../packages/critic/package.json'));
const { chromium } = require('playwright');

/** Runs in the page: returns { styles: [..], spacing: [..] } for the document. */
export function measureDocument() {
  const styles = new Map();
  const spacing = new Map();
  const px = (v) => (v.endsWith('px') ? Math.round(Number.parseFloat(v) * 100) / 100 : null);
  // The mockup's viewer centers `.phone` in a body with its own padding: measure the screen only.
  const root = document.querySelector('.phone, .studio-screen') ?? document.body;
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.closest('svg, script, style, template, [hidden], [aria-hidden="true"] svg')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    // Typed OM preserves the cascaded `auto` keyword even when layout assigns a pixel margin.
    const computed = el.computedStyleMap();
    for (const p of [
      'padding-top',
      'padding-right',
      'padding-bottom',
      'padding-left',
      'margin-top',
      'margin-right',
      'margin-bottom',
      'margin-left',
      'row-gap',
      'column-gap',
    ]) {
      if (p.startsWith('margin-') && computed.get(p)?.toString() === 'auto') continue;
      const v = px(cs.getPropertyValue(p));
      if (v && v > 0 && v <= 64) spacing.set(v, (spacing.get(v) ?? 0) + 1);
    }
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
    if (!own && !(el.matches('input, textarea') && (el.value || el.placeholder))) continue;
    const size = px(cs.fontSize);
    const lh = cs.lineHeight === 'normal' ? `normal` : px(cs.lineHeight);
    const family = cs.fontFamily.split(',')[0].replaceAll('"', '').trim();
    const key = [
      family,
      size,
      cs.fontWeight,
      lh,
      cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
      cs.fontStyle,
      cs.textTransform,
    ].join('|');
    styles.set(key, (styles.get(key) ?? 0) + 1);
  }
  return { styles: [...styles], spacing: [...spacing] };
}

function median(a) {
  const b = [...a].sort((x, y) => x - y);
  return b.length ? (b[(b.length - 1) >> 1] + b[b.length >> 1]) / 2 : 0;
}

function summarize(all) {
  // A state that was not drawn (missing file) is reported, never counted as zero.
  const perState = Object.fromEntries(Object.entries(all).filter(([, s]) => !s.missing));
  const styles = new Map();
  const spacing = new Map();
  for (const s of Object.values(perState)) {
    for (const [k, n] of s.styles) styles.set(k, (styles.get(k) ?? 0) + n);
    for (const [k, n] of s.spacing) spacing.set(k, (spacing.get(k) ?? 0) + n);
  }
  const sorted = (m, f) => [...m].sort((a, b) => f(a[0], b[0]));
  const ns = Object.values(perState).map((s) => s.styles.length);
  const nv = Object.values(perState).map((s) => s.spacing.length);
  return {
    states: ns.length,
    perStateMedian: { styles: median(ns), spacing: median(nv) },
    perStateMax: { styles: Math.max(...ns), spacing: Math.max(...nv) },
    lineHeightNormal: [...styles].filter(([k]) => k.split('|')[3] === 'normal').length,
    offScale: [...spacing.keys()].filter((v) => v % 4 !== 0),
    textStyles: styles.size,
    spacingValues: spacing.size,
    styles: sorted(styles, (a, b) => a.localeCompare(b)),
    spacing: sorted(spacing, (a, b) => a - b),
    perStateStyles: Object.fromEntries(
      Object.entries(perState).map(([id, s]) => [id, s.styles.length]),
    ),
    perStateSpacing: Object.fromEntries(
      Object.entries(perState).map(([id, s]) => [id, s.spacing.length]),
    ),
  };
}

const VIEWER = {
  phone: { width: 1100, height: 900 },
  landscape: { width: 1300, height: 700 },
  tablet: { width: 1400, height: 1000 },
};

async function before(browser, out, theme) {
  const perState = {};
  const ctx = await browser.newContext({ viewport: VIEWER.phone, deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    for (const s of parseStates()) {
      await page.setViewportSize(VIEWER[s.vp]);
      await page.goto(`file://${NAV}#/@${encodeURIComponent(s.id)}`);
      await page.reload();
      await page.click(`[data-act=${theme}]`);
      if (s.vp !== 'phone') await page.click(`[data-act=vp-${s.vp}]`);
      await page.waitForFunction(() => document.querySelector('iframe')?.contentDocument?.body);
      await page.waitForTimeout(150);
      const frame = page.frames().find((f) => f !== page.mainFrame());
      await frame.evaluate(() => document.fonts.ready);
      perState[s.id] = await frame.evaluate(measureDocument);
      if (out) await page.locator('iframe').screenshot({ path: join(out, `${s.id}.png`) });
    }
  } finally {
    await ctx.close();
  }
  return perState;
}

async function after(browser, dir, theme) {
  const perState = {};
  const ctx = await browser.newContext({ deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    const files = readdirSync(dir).filter((f) => f.endsWith('.html'));
    const wanted = new Map(parseStates().map((s) => [s.id, s.vp === 'phone' ? '375' : s.vp]));
    for (const [id, vp] of wanted) {
      const f = `${id}.${theme}.${vp}.html`;
      if (!files.includes(f)) {
        perState[id] = { missing: true, styles: [], spacing: [] };
        continue;
      }
      const w = vp === '375' ? 375 : vp === 'landscape' ? 844 : 1024;
      const h = vp === '375' ? 812 : vp === 'landscape' ? 390 : 768;
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`file://${resolve(dir, f)}`);
      await page.evaluate(() => document.fonts.ready);
      perState[id] = await page.evaluate(measureDocument);
    }
  } finally {
    await ctx.close();
  }
  return perState;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, ...rest] = process.argv.slice(2);
  const flag = (n, d) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : d);
  const out = resolve(flag('--out', join(HERE, 'out')));
  const theme = flag('--theme', 'dark'); // the mockup's default; compare like with like
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    const perState =
      mode === 'before'
        ? await before(browser, out, theme)
        : await after(browser, resolve(rest[0]), theme);
    const doc = { mode, theme, ...summarize(perState) };
    const missing = Object.entries(perState)
      .filter(([, s]) => s.missing)
      .map(([id]) => id);
    if (missing.length) {
      doc.missing = missing;
      process.exitCode = 1; // a truncated render set must not look like a lower count
    }
    writeFileSync(join(out, `metrics-${mode}.json`), `${JSON.stringify(doc, null, 2)}\n`);
    console.log(
      JSON.stringify(
        { mode, theme, textStyles: doc.textStyles, spacingValues: doc.spacingValues, missing },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
  }
}
