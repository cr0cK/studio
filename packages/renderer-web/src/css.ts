import {
  dimensionPx,
  fontFileWeightOf,
  type HandoffFont,
  type Model,
  type ResolvedToken,
  type SizeClass,
  toRgba,
} from '@studio/core';

type Theme = 'light' | 'dark';

const WEIGHTS: Record<string, number> = {
  thin: 100,
  'extra-light': 200,
  light: 300,
  normal: 400,
  regular: 400,
  medium: 500,
  'semi-bold': 600,
  bold: 700,
  'extra-bold': 800,
  black: 900,
};
const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
]);

const px = (value: unknown): string => `${dimensionPx(value) ?? 0}px`;

function color(value: unknown): string {
  const c = toRgba(value);
  if (!c) return 'transparent';
  const channel = (v: number) => Math.round(v * 255);
  return c.a === 1
    ? `#${[c.r, c.g, c.b].map((v) => channel(v).toString(16).padStart(2, '0')).join('')}`
    : `rgb(${channel(c.r)} ${channel(c.g)} ${channel(c.b)} / ${c.a})`;
}

function family(value: unknown): string {
  const names = Array.isArray(value) ? value : [value];
  return names
    .map((n) => String(n))
    .map((n) => (GENERIC.has(n) ? n : `"${n.replaceAll('"', '')}"`))
    .join(', ');
}

const weight = (value: unknown): string =>
  typeof value === 'number' ? String(value) : String(WEIGHTS[String(value)] ?? 400);

function declarations(token: ResolvedToken): [string, string][] {
  const { entry, value } = token;
  const name = `--${entry.path.replaceAll('.', '-')}`;
  switch (entry.type) {
    case 'color':
      return [[name, color(value)]];
    case 'dimension':
      return [[name, px(value)]];
    case 'fontFamily':
      return [[name, family(value)]];
    case 'fontWeight':
      return [[name, weight(value)]];
    case 'number':
      return [[name, String(value)]];
    case 'typography': {
      const t = value as Record<string, unknown>;
      return [
        [`${name}-font-family`, family(t.fontFamily)],
        [`${name}-font-size`, px(t.fontSize)],
        [`${name}-font-weight`, weight(t.fontWeight)],
        [`${name}-line-height`, String(t.lineHeight)],
        [`${name}-letter-spacing`, px(t.letterSpacing)],
      ];
    }
    case 'shadow': {
      const s = value as Record<string, unknown>;
      return [
        [name, `${px(s.offsetX)} ${px(s.offsetY)} ${px(s.blur)} ${px(s.spread)} ${color(s.color)}`],
      ];
    }
    default:
      return [];
  }
}

/** The token CSS custom properties of a theme (FND §2.3): `--<path, dots as dashes>`. */
export function tokenCss(model: Model, theme: Theme): string {
  const map = model.tokens?.[theme];
  if (!map) return '';
  const lines: string[] = [];
  for (const token of map.values()) {
    for (const [name, value] of declarations(token)) lines.push(`  ${name}: ${value};`);
  }
  return `:root {\n${lines.sort().join('\n')}\n}`;
}

/** The values of the `space` tokens, in px. */
export function spaceValues(model: Model): number[] {
  const out = new Set<number>();
  for (const token of model.tokens?.light.values() ?? []) {
    if (token.entry.segments[0] !== 'space') continue;
    const v = dimensionPx(token.value);
    if (v !== undefined) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** The `space` token path of a value, `space.<n>`. */
const spaceVar = (n: number) => `var(--space-${n})`;

/** The space step nearest to a target, never 0 (studio's own gaps use the model's scale). */
function nearestSpace(model: Model, target: number): string {
  const steps = spaceValues(model).filter((v) => v > 0);
  if (steps.length === 0) return '0';
  const best = steps.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
  return spaceVar(best);
}

const MIME: Record<string, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

function fontFace(name: string, weight: string | number, source: string): string {
  return `@font-face {\n  font-family: "${name.replaceAll('"', '')}";\n  font-weight: ${weight};\n  src: url(${source});\n}`;
}

/** CSS for the font assignments selected by the handoff bundle (HOF §§2, 6). */
export function referenceFontCss(
  selected: readonly HandoffFont[],
  fonts: Record<string, string>,
): string {
  return selected
    .map(({ family, weight, path }) => {
      const ext = path.split('.').pop()?.toLowerCase() ?? '';
      return fontFace(family, weight, `data:${MIME[ext]};base64,${fonts[path]}`);
    })
    .join('\n');
}

/** The `(family, weight)` pairs the type roles use, as `family\0weight`. */
function usedFonts(model: Model): Set<string> {
  const used = new Set<string>();
  for (const token of model.tokens?.light.values() ?? []) {
    if (token.entry.type !== 'typography') continue;
    const value = token.value as { fontFamily?: unknown; fontWeight?: unknown };
    const family = String(Array.isArray(value.fontFamily) ? value.fontFamily[0] : value.fontFamily);
    used.add(`${family}\0${weight(value.fontWeight ?? 400)}`);
  }
  return used;
}

/**
 * `@font-face` rules for the font files of the weights the type roles use; `fonts` maps a path to
 * base64. A weight no role uses is left out, so a document embeds no more than it draws with.
 */
export function fontFaceCss(
  model: Model,
  fonts: Record<string, string>,
  urls?: Record<string, string>,
): string {
  const rules: string[] = [];
  const used = usedFonts(model);
  const seen = new Set<string>();
  for (const entry of model.tokenEntries) {
    if (entry.type !== 'fontFamily') continue;
    const files = (entry.extensions?.studio as { fontFiles?: Record<string, string> } | undefined)
      ?.fontFiles;
    if (!files || typeof files !== 'object') continue;
    const resolved = model.tokens?.light.get(entry.path)?.value;
    const name = String(Array.isArray(resolved) ? resolved[0] : resolved);
    for (const [w, path] of Object.entries(files)) {
      const fileWeight = fontFileWeightOf(w);
      if (fileWeight === undefined) continue;
      const key = `${name}\0${fileWeight}`;
      if (!used.has(key) || seen.has(key)) continue;
      const data = fonts[path];
      if (data === undefined || data === '') continue;
      // One available file per (family, weight) for the live renderer.
      seen.add(key);
      const ext = path.split('.').pop() ?? '';
      const url = urls?.[path];
      const source = url ? JSON.stringify(url) : `data:${MIME[ext] ?? 'font/woff2'};base64,${data}`;
      rules.push(fontFace(name, fileWeight, source));
    }
  }
  return rules.join('\n');
}

/**
 * What makes a document a reference (HOF §6): the screen is exactly the viewport and clips what is
 * below it, with the layers anchored to it, and nothing moves or blinks.
 */
export function referenceCss(height: number): string {
  return `.studio-screen--reference { height: ${height}px; overflow: hidden; }
*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }`;
}

/** One measure of the studio renderer, per size class (HOF §3 "the measures"). */
export interface Measure {
  name: string;
  compact: string;
  medium: string;
  expanded: string;
}

/** A space step as `space.<n> (<n> px)`, the nearest to a target, as `nearestSpace` picks it. */
function spaceText(model: Model, target: number): string {
  const steps = spaceValues(model).filter((v) => v > 0);
  if (steps.length === 0) return '0';
  const best = steps.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
  return `space.${best} (${best} px)`;
}

/** A token of the `size` scale as `<path> (<n> px)`, or its fallback when the model has none. */
function sizeText(model: Model, path: string, fallback: number): string {
  const value = dimensionPx(model.tokens?.light.get(path)?.value);
  return value === undefined ? `${fallback} px` : `${path} (${value} px)`;
}

/**
 * The measures `shellCss` gives primitives and archetypes, from the same constants, for
 * `HANDOFF.md` (HOF §3): paddings, gaps, heading type roles, the "More" disclosure, pane widths.
 * When given a feature's archetypes, only describe panes if they apply to that feature.
 */
export function shellMeasures(model: Model, archetypes?: readonly string[]): Measure[] {
  const same = (name: string, value: string): Measure => ({
    name,
    compact: value,
    medium: value,
    expanded: value,
  });
  const gap = spaceText(model, 16);
  const gapSm = spaceText(model, 8);
  const more = model.studio?.copy.more ?? 'More';
  const rows: Measure[] = [
    same('Page padding, and gap between the title and the slots', gap),
    same('Gap between the nodes of a slot, a `Section`, a `Collection` and a group', gapSm),
    same('Page title (`h1`)', 'type role `title`'),
    same('`Section` heading (`h2`, then one level deeper per nesting)', 'type role `heading`'),
    same('`Text` maximum width (`code`: none)', '65ch'),
    same('`Grid` column minimum, when no `minColumn` is given', '240 px'),
    same('`Collection` grid column minimum', sizeText(model, 'size.column.md', 240)),
    same(
      `"${more}" disclosure: summary height`,
      `\`minTarget\` (${model.studio?.minTarget ?? 44} px)`,
    ),
  ];
  // As `composeState` reads them: an archetype with a `list` slot and a `detail` slot.
  const withDetail = Object.entries(model.archetypes)
    .filter(([name]) => archetypes === undefined || archetypes.includes(name))
    .map(([, { archetype }]) => archetype)
    .filter(({ slots }) => 'list' in slots && 'detail' in slots);
  if (archetypes === undefined || withDetail.length > 0) {
    const panes = (c: SizeClass) =>
      withDetail.some((a) => a.adapt[c]?.panes === 2)
        ? `two panes, list 1fr and detail 2fr, gap ${gap}`
        : 'one pane';
    rows.push({
      name: 'Panes of an archetype with a `list` and a `detail` slot',
      compact: panes('compact'),
      medium: panes('medium'),
      expanded: panes('expanded'),
    });
  }
  rows.push(
    same('Overlay: padding around its body', gap),
    same('Modal width', `at most ${sizeText(model, 'size.column.lg', 480)}, centered`),
    {
      name: 'Drawer',
      compact: 'full width, at the bottom',
      medium: 'full width, at the bottom',
      expanded: `${sizeText(model, 'size.column.md', 320)} wide, at the end, full height`,
    },
    same('Popover', 'top, at the end'),
    same('Toast', 'bottom, centered'),
    same('Tooltip', 'top, centered'),
  );
  const nav = (c: SizeClass) => model.layout?.adapt[c] ?? 'none';
  rows.push({
    name: 'Navigation form of the layout',
    compact: nav('compact'),
    medium: nav('medium'),
    expanded: nav('expanded'),
  });
  return rows;
}

const TYPE_ROLES = ['display', 'title', 'heading', 'body', 'label', 'caption', 'code'];

/** Studio's own stylesheet: the reset, the primitives, the archetypes and the layers. */
export function shellCss(model: Model, sizeClass: SizeClass): string {
  const gap = nearestSpace(model, 16);
  const gapSm = nearestSpace(model, 8);
  const layers = (model.layers?.layers ?? [])
    .filter((l) => l.elevation !== null)
    .map(
      (l) =>
        `.studio-layer[data-studio-layer="${l.name}"] > .studio-layer__body { box-shadow: var(--${(l.elevation as string).replaceAll('.', '-')}); }`,
    );
  const role = (r: string) =>
    `.studio-text--${r} { font-family: var(--type-${r}-font-family); font-size: var(--type-${r}-font-size); font-weight: var(--type-${r}-font-weight); line-height: var(--type-${r}-line-height); letter-spacing: var(--type-${r}-letter-spacing); }`;
  return `*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-text-size-adjust: 100%; }
body { background: var(--color-background); color: var(--color-on-surface); font-family: var(--type-body-font-family); font-size: var(--type-body-font-size); font-weight: var(--type-body-font-weight); line-height: var(--type-body-line-height); letter-spacing: var(--type-body-letter-spacing); }
button, input, select, textarea { font: inherit; letter-spacing: inherit; color: inherit; }
button { background: none; border: 0; }
a { color: inherit; text-decoration: none; }
svg { display: block; }
[data-icon] { display: inline-flex; flex: none; }
[data-icon] > svg { width: 100%; height: 100%; }
.studio-icon { width: var(--size-icon-md, 24px); height: var(--size-icon-md, 24px); }
.studio-screen { position: relative; transform: translateZ(0); display: flex; flex-direction: column; min-height: 100vh; --studio-gap: ${gap}; --studio-gap-sm: ${gapSm}; }
.studio-shell { display: flex; flex: 1; flex-direction: column; }
.studio-zone { display: block; }
.studio-zone--main { flex: 1; }
.studio-page { display: flex; flex-direction: column; gap: ${gap}; padding: ${gap}; }
.studio-title { font-family: var(--type-title-font-family); font-size: var(--type-title-font-size); font-weight: var(--type-title-font-weight); line-height: var(--type-title-line-height); letter-spacing: var(--type-title-letter-spacing); }
.studio-slot { display: flex; flex-direction: column; gap: ${gapSm}; }
.studio-panes { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: ${gap}; }
.studio-panes > .studio-slot { min-width: 0; }
.studio-stack { display: flex; flex-direction: column; }
.studio-inline { display: flex; flex-direction: row; align-items: center; }
.studio-inline[data-studio-wrap="true"] { flex-wrap: wrap; }
.studio-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--studio-column, 240px)), 1fr)); }
.studio-section { display: flex; flex-direction: column; gap: ${gapSm}; }
.studio-section__title { font-family: var(--type-heading-font-family); font-size: var(--type-heading-font-size); font-weight: var(--type-heading-font-weight); line-height: var(--type-heading-line-height); letter-spacing: var(--type-heading-letter-spacing); }
.studio-text { max-width: 65ch; overflow-wrap: anywhere; }
.studio-text--code { max-width: none; }
${TYPE_ROLES.map(role).join('\n')}
.studio-record { display: block; }
.studio-collection--stack { display: flex; flex-direction: column; gap: ${gapSm}; }
.studio-collection--grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--size-column-md, 240px)), 1fr)); gap: ${gapSm}; }
.studio-group { display: flex; flex-direction: column; gap: ${gapSm}; }
.studio-disclosure > summary { display: flex; align-items: center; min-height: var(--studio-min-target-px); cursor: pointer; }
.studio-error-box { border: var(--size-border-thin, 1px) solid var(--color-danger); padding: ${gapSm}; }
.studio-layer { position: absolute; inset: 0; display: flex; padding: ${gap}; }
.studio-layer__scrim { position: absolute; inset: 0; background: rgb(0 0 0 / 0.4); }
.studio-layer__body { position: relative; max-width: 100%; pointer-events: auto; }
.studio-layer[data-studio-layer="modal"] { align-items: center; justify-content: center; }
.studio-layer[data-studio-layer="modal"] > .studio-layer__body { width: min(100%, var(--size-column-lg, 480px)); }
.studio-layer[data-studio-layer="drawer"] { ${sizeClass === 'expanded' ? 'justify-content: flex-end; align-items: stretch;' : 'align-items: flex-end; justify-content: stretch;'} padding: 0; }
.studio-layer[data-studio-layer="drawer"] > .studio-layer__body { ${sizeClass === 'expanded' ? 'width: var(--size-column-md, 320px);' : 'width: 100%;'} }
.studio-layer[data-studio-layer="popover"] { align-items: flex-start; justify-content: flex-end; }
.studio-layer[data-studio-layer="toast"] { align-items: flex-end; justify-content: center; }
.studio-layer[data-studio-layer="tooltip"] { align-items: flex-start; justify-content: center; }
.studio-layer[data-studio-layer="popover"], .studio-layer[data-studio-layer="toast"], .studio-layer[data-studio-layer="tooltip"] { pointer-events: none; }
${layers.join('\n')}
.studio-device-page { background: #16161a; display: flex; justify-content: center; padding: 24px; }
.studio-device { border: 12px solid #000; border-radius: 44px; overflow: hidden; background: var(--color-background); }
`;
}
