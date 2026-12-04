import type { Finding, Model, PlannedReference } from '@studio/core';
import { referenceName, STANDARD_VIEWPORTS, selectHandoffFonts } from '@studio/core';
import { describeThrown, sizeClassOf } from '@studio/renderer-web';
import { transform } from 'esbuild';
import { openBrowser } from './browser.js';
import { type Context, type Job, measureArgsOf, mergeWidths, runAxe, toFinding } from './checks.js';
import { type MeasureArgs, measure, type RawFinding } from './measure.js';
import { KIT_LOAD_TIMEOUT_MS, KitWorker } from './worker-client.js';

// Keep escapes inside identifiers so var() names can be compared to CSSOM declaration names.
const CSS_TOKEN =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\((?:\\.|[^()"'\\])*\)|\/\*[\s\S]*?\*\/|(@?(?:[-\w\u0080-\uFFFF]|\\(?:[\da-f]{1,6}[\t\n\f\r ]?|.))+)(\()?|[()[\]{};,]/gis;
const CSS_ESCAPE = /\\(?:([\da-f]{1,6})[\t\n\f\r ]?|(.))/gis;

function unescapeCss(value: string): string {
  return value.replaceAll(CSS_ESCAPE, (_, hex: string | undefined, escaped: string) => {
    if (hex === undefined) return escaped;
    const point = Number.parseInt(hex, 16);
    if (point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return '\uFFFD';
    return String.fromCodePoint(point);
  });
}

/** Scheme-relative addresses select their own host regardless of the containing page's host. */
function isSchemeRelative(address: string): boolean {
  const first = URL.parse(address, 'https://reference.invalid');
  const second = URL.parse(address, 'https://other.invalid');
  return first !== null && first.host === second?.host;
}

function scanCss(
  css: string,
  addresses: Set<string>,
  urlVariables: Set<string>,
  variableValue = false,
): void {
  const groups: string[] = [];
  let atRule = '';
  let firstVarArgument = false;
  for (const [token, rawName, open] of css.matchAll(CSS_TOKEN)) {
    if (token.startsWith('/*')) continue;
    const name = rawName === undefined ? undefined : unescapeCss(rawName);
    const lower = (name ?? token).toLowerCase();
    // var() fallbacks can supply an image-set option. Other nested functions can take strings
    // that are not URLs, such as image-set's type() descriptor.
    const parent = groups.findLast((group) => group !== 'var');
    const namespace = atRule === '@namespace';
    const urlContext =
      parent === 'url' ||
      parent === 'image-set' ||
      parent === '-webkit-image-set' ||
      (parent === undefined && (variableValue || namespace || atRule === '@import'));
    if (firstVarArgument && urlContext && !open && name?.startsWith('--')) urlVariables.add(name);
    firstVarArgument = open !== undefined && lower === 'var';

    if (lower.startsWith('@')) atRule = lower;
    else if (open || token === '(' || token === '[' || (variableValue && token === '{')) {
      groups.push(lower);
    } else if (token === ')' || token === ']' || (variableValue && token === '}')) groups.pop();
    else if (token === ';' || token === '{' || token === '}') atRule = '';
    else {
      const urlToken = lower.startsWith('url(');
      if (!urlToken && !token.startsWith('"') && !token.startsWith("'")) continue;
      const address = unescapeCss(token.slice(urlToken ? 4 : 1, -1)).trim();
      const absolute = URL.parse(address);
      if (absolute) {
        if (namespace && absolute.hostname === 'www.w3.org') continue;
        if (absolute.protocol === 'http:' || absolute.protocol === 'https:') addresses.add(address);
      } else if ((urlToken || urlContext) && isSchemeRelative(address)) addresses.add(address);
    }
  }
}

/** A capture might never request these addresses, even if it exercises hover and focus (HOF §6). */
async function cssNetworkAddresses(
  styles: readonly string[],
  customProperties: readonly [name: string, value: string][],
): Promise<Set<string>> {
  const addresses = new Set<string>();
  const urlVariables = new Set<string>();
  for (const css of new Set(styles)) {
    // esbuild retains inactive rules and misplaced @imports. Parse blocks separately so an
    // unterminated comment or block cannot swallow another stylesheet or style attribute.
    const { code } = await transform(`${css}\n/**/`, {
      loader: 'css',
      charset: 'utf8',
      legalComments: 'none',
      logLevel: 'silent',
    });
    scanCss(code, addresses, urlVariables);
  }
  if (urlVariables.size === 0) return addresses;

  const valuesByName = new Map<string, Set<string>>();
  for (const [name, value] of customProperties) {
    const values = valuesByName.get(name) ?? new Set<string>();
    values.add(value);
    valuesByName.set(name, values);
  }
  // Consider declarations from inactive rules too. The set visits each name once, including
  // aliases added during iteration, so a cycle cannot stall the scan.
  for (const name of urlVariables) {
    for (const value of valuesByName.get(name) ?? []) scanCss(value, addresses, urlVariables, true);
  }
  return addresses;
}

export interface ReferenceOptions {
  model: Model;
  /** `design/…` paths to contents, as the model was loaded from. */
  files: Record<string, string>;
  /** The font files as base64, by path under `design/fonts/`. */
  fonts: Record<string, string>;
  /** The references to produce (HOF §6), as `referencePlan` gives them. */
  plan: readonly PlannedReference[];
  withLayout: boolean;
  /** One render may take this long; a kit that loops forever fails the export. */
  renderTimeoutMs?: number;
}

/** One reference: its self-contained HTML, and the PNG it draws at device scale factor 2. */
export interface ReferenceFile {
  name: string;
  html: string;
  png: Buffer;
}

export interface ReferenceResult {
  references: ReferenceFile[];
  /** Font asset, render, geometry and `axe` findings (HOF §§2, 6). */
  findings: Finding[];
}

/** Runs in Chromium so HTML attribute values are decoded without resolving them against about:blank. */
function htmlNetworkAddresses(): string[] {
  const attributes = {
    src: 'audio, embed, frame, iframe, img, input[type=image], script, source, track, video',
    srcset: 'img, source',
    imagesrcset: 'link',
    href: 'base, link',
    poster: 'video',
    data: 'object',
    background: 'body, col, colgroup, table, tbody, td, tfoot, th, thead, tr',
  };
  // A candidate URL can contain commas (especially in a data URL). Only trailing commas
  // or commas outside parentheses in the descriptors separate candidates.
  const srcsetCandidate = /([^\t\n\f\r ,][^\t\n\f\r ]*)(?:(?<=,)|(?:[^,(]|\([^)]*(?:\)|$))*)/g;
  const addresses: string[] = [];
  for (const [attribute, elements] of Object.entries(attributes)) {
    for (const element of document.querySelectorAll(`:is(${elements})[${attribute}]`)) {
      const value = element.getAttribute(attribute) ?? '';
      const urls = attribute.endsWith('srcset')
        ? Array.from(value.matchAll(srcsetCandidate), ([, url]) => (url ?? '').replace(/,+$/, ''))
        : [value];
      for (const url of urls) {
        const address = url.trim();
        const absolute = URL.parse(address);
        const resolved = absolute ?? URL.parse(address, 'https://reference.invalid');
        if (resolved?.protocol !== 'http:' && resolved?.protocol !== 'https:') continue;
        // A scheme-relative address supplies its own host. File paths and fragments inherit it.
        if (absolute || resolved.host === URL.parse(address, 'https://other.invalid')?.host) {
          addresses.push(address);
        }
      }
    }
  }
  return addresses;
}

/**
 * Draws the references of a feature (HOF §6): each state's document with the clock and randomness
 * fixed, the render checks of FND §4.2 on it at its size and scale factor 1, and its PNG at scale
 * factor 2. Chromium and the render worker are closed when it returns, or throws.
 */
export async function renderReferences(options: ReferenceOptions): Promise<ReferenceResult> {
  const { model, plan } = options;
  const { selected: referenceFonts, findings: fontFindings } = selectHandoffFonts(
    model,
    options.fonts,
  );
  if (fontFindings.length > 0) return { references: [], findings: fontFindings };
  const locale = model.studio?.locale ?? 'en';
  const names = new Set(plan.map(referenceName));
  const stateIds = [...new Set(model.pages.flatMap((p) => p.page.states.map((s) => s.id)))];
  const standard = new Set(STANDARD_VIEWPORTS.map((v) => v.id));
  const pageOf = new Map(model.pages.map((p) => [p.id, p]));
  /**
   * The file an action to `stateId` leads to, for every state of the model (as the render checks
   * draw them): the same viewport and theme, else the 375 one. A state outside the feature has no
   * file in the bundle: its link stays, and `flows.json` lists the target.
   */
  const hrefsFor = (r: PlannedReference) =>
    Object.fromEntries(
      stateIds.map((id) => {
        const same = referenceName({ state: id, theme: r.theme, viewport: r.viewport });
        const exists = names.has(same) || standard.has(r.viewport);
        const viewport = exists ? r.viewport : '375';
        return [id, `${referenceName({ state: id, theme: r.theme, viewport })}.html`];
      }),
    );

  const findings: { finding: Finding; total: number[] }[] = [];
  const failures = new Map<string, Finding>();
  /** Where each node of a reference comes from, for the findings. */
  const origins = new Map<string, Record<string, { file: string; pointer: string }>>();

  // 1. The documents, from the render worker.
  const worker = new KitWorker(
    options.files,
    options.fonts,
    options.renderTimeoutMs ?? 30_000,
    KIT_LOAD_TIMEOUT_MS,
    true,
    locale,
  );
  const drawn: { ref: PlannedReference; html: string }[] = [];
  try {
    await worker.start();
    for (const ref of plan) {
      const entry = pageOf.get(ref.page);
      const file = entry?.file ?? '';
      const at = {
        page: ref.page,
        state: ref.state,
        width: ref.width,
        viewport: ref.viewport,
        theme: ref.theme,
      };
      try {
        const rendered = await worker.render({
          pageId: ref.page,
          stateIndex: ref.stateIndex,
          viewport: { id: ref.viewport, width: ref.width, height: ref.height },
          theme: ref.theme,
          withLayout: options.withLayout,
          reference: { fonts: referenceFonts },
          hrefs: hrefsFor(ref),
        });
        for (const failure of rendered.failures) {
          const component = failure.component;
          const f: Finding = {
            check: 'render',
            severity: 'error',
            file: component ? `design/kit/web/${component}.tsx` : file,
            ...at,
            ...(component ? { component } : {}),
            message: failure.message,
          };
          failures.set(JSON.stringify([f.file, f.state, f.viewport, f.theme, f.message]), f);
        }
        drawn.push({ ref, html: rendered.html });
        origins.set(referenceName(ref), rendered.origins);
      } catch (error) {
        const f: Finding = {
          check: 'render',
          severity: 'error',
          file,
          ...at,
          message: `the state could not be drawn: ${describeThrown(error)}`,
        };
        failures.set(JSON.stringify([f.file, f.state, f.viewport, f.theme, f.message]), f);
      }
    }
  } finally {
    worker.close();
  }

  // 2. The render checks, at scale factor 1: geometry on the light references, `axe` on the light
  // ones and the dark `1280`.
  const wantsAxe = (r: PlannedReference) =>
    r.theme === 'light' || (r.theme === 'dark' && r.viewport === '1280');
  const totals = new Map<string, number[]>();
  const totalKey = (r: PlannedReference, kind: 'measure' | 'axe') =>
    `${r.state}/${r.theme}/${kind}`;
  for (const { ref } of drawn) {
    if (ref.theme === 'light')
      totals.set(totalKey(ref, 'measure'), [
        ...(totals.get(totalKey(ref, 'measure')) ?? []),
        ref.width,
      ]);
    if (wantsAxe(ref))
      totals.set(totalKey(ref, 'axe'), [...(totals.get(totalKey(ref, 'axe')) ?? []), ref.width]);
  }
  const checks = drawn.filter(({ ref }) => ref.theme === 'light' || wantsAxe(ref));
  if (checks.length > 0) {
    const session = await openBrowser({ locale });
    try {
      await runLanes(checks, async ({ ref, html }) => {
        const raws = await session.withPage(async (page) => {
          await page.route(/^https?:/i, (route) => route.abort());
          await page.setViewportSize({ width: ref.width, height: ref.height });
          await page.setContent(html, { waitUntil: 'load' });
          await page.evaluate(() => document.fonts.ready.then(() => true));
          const found: RawFinding[] = [];
          if (ref.theme === 'light') {
            const args: MeasureArgs = measureArgsOf(model, sizeClassOf(ref.width));
            found.push(
              ...((await page.evaluate(
                `(${measure.toString()})(${JSON.stringify(args)})`,
              )) as RawFinding[]),
            );
          }
          if (wantsAxe(ref)) found.push(...(await runAxe(page)));
          return found;
        });
        const entry = pageOf.get(ref.page);
        const job: Job = {
          page: entry as NonNullable<typeof entry>,
          stateIndex: ref.stateIndex,
          width: ref.width,
          height: ref.height,
          viewport: ref.viewport,
          theme: ref.theme,
          axe: false,
          measure: false,
        };
        const ctx: Context = { job, pageId: ref.page, stateId: ref.state, file: entry?.file ?? '' };
        for (const raw of raws) {
          const total = totals.get(totalKey(ref, raw.check === 'axe' ? 'axe' : 'measure')) ?? [];
          findings.push({
            finding: toFinding(raw, ctx, origins.get(referenceName(ref)) ?? {}),
            total,
          });
        }
      });
    } finally {
      await session.close();
    }
  }

  // 3. The pictures, at scale factor 2: the viewport only, the top of the page.
  const references: ReferenceFile[] = [];
  if (drawn.length > 0) {
    const session = await openBrowser({ deviceScaleFactor: 2, locale });
    try {
      const shots = new Map<string, Buffer>();
      /** What makes a reference not stand alone: a message for each reference. */
      const unfit = new Map<string, { ref: PlannedReference; message: string }>();
      const flag = (ref: PlannedReference, message: string) =>
        unfit.set(`${referenceName(ref)} ${message}`, { ref, message });
      await runLanes(drawn, async ({ ref, html }) => {
        const png = await session.withPage(async (page) => {
          await page.route(/^https?:/i, (route) => {
            flag(ref, `the reference asks the network for ${route.request().url()}`);
            return route.abort();
          });
          await page.setViewportSize({ width: ref.width, height: ref.height });
          await page.setContent(html, { waitUntil: 'load' });
          for (const address of await page.evaluate(htmlNetworkAddresses)) {
            flag(
              ref,
              `the reference refers to the network (${address}): it must be self-contained`,
            );
          }
          // A font Chromium cannot load (empty, truncated, not a font) would be drawn in a fallback.
          // Every face is loaded, drawn or not: a role no state draws still ships its file.
          const { broken, styles, customProperties } = await page.evaluate(async () => {
            await Promise.all([...document.fonts].map((f) => f.load().catch(() => undefined)));
            const styleBlocks = [...document.querySelectorAll('style')];
            const styledElements = [...document.querySelectorAll('[style]')];
            const customProperties: [string, string][] = [];
            const collect = (style: CSSStyleDeclaration) => {
              for (const name of style) {
                if (name.startsWith('--'))
                  customProperties.push([name, style.getPropertyValue(name)]);
              }
            };
            // Read declarations without applying the cascade or matching the current viewport.
            const collectRules = (rules: CSSRuleList) => {
              for (const rule of rules) {
                if ('style' in rule && rule.style instanceof CSSStyleDeclaration)
                  collect(rule.style);
                if (rule instanceof CSSPropertyRule && rule.initialValue)
                  customProperties.push([rule.name, rule.initialValue]);
                if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList)
                  collectRules(rule.cssRules);
              }
            };
            for (const block of styleBlocks) {
              if (block.sheet) collectRules(block.sheet.cssRules);
            }
            for (const element of styledElements) {
              if ('style' in element && element.style instanceof CSSStyleDeclaration)
                collect(element.style);
            }
            return {
              broken: [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family),
              styles: [
                ...styleBlocks.map((style) => style.textContent ?? ''),
                ...styledElements.map((element) => `:root { ${element.getAttribute('style')} }`),
              ],
              customProperties,
            };
          });
          for (const family of broken) {
            flag(ref, `the font ${family} could not be loaded: the reference would use a fallback`);
          }
          for (const address of await cssNetworkAddresses(styles, customProperties)) {
            flag(
              ref,
              `the reference refers to the network (${address}): it must be self-contained`,
            );
          }
          return page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'device' });
        });
        shots.set(referenceName(ref), png);
      });
      for (const { ref, message } of unfit.values()) {
        const entry = pageOf.get(ref.page);
        const f: Finding = {
          check: 'render',
          severity: 'error',
          file: entry?.file ?? '',
          page: ref.page,
          state: ref.state,
          width: ref.width,
          viewport: ref.viewport,
          theme: ref.theme,
          message,
        };
        failures.set(JSON.stringify([f.file, f.state, f.viewport, f.theme, f.message]), f);
      }
      for (const { ref, html } of drawn) {
        const name = referenceName(ref);
        references.push({ name, html, png: shots.get(name) as Buffer });
      }
    } finally {
      await session.close();
    }
  }

  // A finding that repeats at several viewports of one state and theme becomes one (FND §4.2).
  return { references, findings: [...mergeWidths(findings), ...failures.values()] };
}

/** Runs `fn` on every item with at most four at a time; the first error ends the others. */
async function runLanes<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let stopped = false;
  const lane = async () => {
    for (;;) {
      const item = items[next++];
      if (item === undefined || stopped) return;
      try {
        await fn(item);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: 4 }, lane));
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}
