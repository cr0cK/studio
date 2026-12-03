import { type Rgba, toHex } from './color.js';
import type { ItemCollector, ItemDraft } from './inventory.js';

export class CssSyntaxError extends Error {}

export const CSS_NON_SPACING_LENGTH_DECLARATION =
  /^(?:(?:min-|max-)?(?:width|height)|top|right|bottom|left|inset(?:-[a-z]+)*|(?:border|outline)(?:-[a-z]+)*-width): /;

const SKIPPED_AT_RULES = /^@(?:font-face|keyframes|-webkit-keyframes|property|page|counter-style)/i;
const SPACING_PROPS = /^(?:padding|margin)(?:-[a-z-]+)?$|^(?:gap|row-gap|column-gap)$/;
const RADIUS_PROPS = /^border(?:-[a-z]+){0,2}-radius$/;
const COLOR_KEYWORD_PROPS =
  /color|background|border|outline|shadow|fill|stroke|caret|accent|column-rule/;
const FONT_NAME = /font|family/i;
const UNITS = 'px|rem|em|%|vw|vh|vmin|vmax|pt|ch|ex|cm|mm|in';
/** The color keywords besides white, black and transparent; their value is not read (null). */
const NAMED_COLORS =
  'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|whitesmoke|yellow|yellowgreen';

/** The source with its comments blanked (newlines kept), so offsets and lines stay. */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | undefined;
  while (i < src.length) {
    const c = src[i] as string;
    if (quote) {
      out += c;
      if (c === '\\') {
        out += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = undefined;
      i++;
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
      i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) {
        const line = src.slice(0, i).split('\n').length;
        throw new CssSyntaxError(`unterminated comment at line ${line}`);
      }
      out += src.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

interface Decl {
  prop: string;
  value: string;
  line: number;
  important?: boolean;
  // Shorthand resets participate in the cascade without adding a source expression.
  implicit?: boolean;
  unresolved?: boolean;
}

/** Walks a block, calling `onBlock` with the declarations each rule holds; nested rules recurse. */
function walk(
  text: string,
  start: number,
  end: number,
  lineAt: (offset: number) => number,
  onBlock: (decls: Decl[]) => void,
): void {
  const decls: Decl[] = [];
  let pos = start;
  let seg = start;
  const flush = (to: number) => {
    const body = text.slice(seg, to);
    const colon = body.indexOf(':');
    if (colon > 0) {
      const prop = body.slice(0, colon).trim();
      if (/^-{0,2}[a-zA-Z][\w-]*$/.test(prop)) {
        const lead = body.length - body.trimStart().length;
        const value = body.slice(colon + 1).trim();
        const important = /\s*!\s*important$/i.test(value);
        decls.push({
          prop: prop.startsWith('--') ? prop : prop.toLowerCase(),
          value: important ? value.replace(/\s*!\s*important$/i, '') : value,
          line: lineAt(seg + lead),
          important,
        });
      }
    }
  };
  let parens = 0;
  while (pos < end) {
    const c = text[pos] as string;
    if (c === '"' || c === "'") {
      let n = pos + 1;
      while (n < end && text[n] !== c) n += text[n] === '\\' ? 2 : 1;
      if (n >= end) throw new CssSyntaxError(`unterminated string at line ${lineAt(pos)}`);
      pos = n + 1;
      continue;
    }
    if (c === '(') parens++;
    else if (c === ')') parens = Math.max(0, parens - 1);
    else if (c === ';' && parens === 0) {
      flush(pos);
      seg = pos + 1;
    } else if (c === '{') {
      const prelude = text.slice(seg, pos).trim();
      const close = matchBrace(text, pos, end, lineAt);
      if (!SKIPPED_AT_RULES.test(prelude)) walk(text, pos + 1, close, lineAt, onBlock);
      pos = close;
      seg = close + 1;
    } else if (c === '}') {
      throw new CssSyntaxError(`unbalanced '}' at line ${lineAt(pos)}`);
    }
    pos++;
  }
  flush(end);
  onBlock(decls);
}

function matchBrace(
  text: string,
  open: number,
  end: number,
  lineAt: (o: number) => number,
): number {
  let depth = 0;
  for (let i = open; i < end; i++) {
    const c = text[i] as string;
    if (c === '"' || c === "'") {
      i++;
      while (i < end && text[i] !== c) i += text[i] === '\\' ? 2 : 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  throw new CssSyntaxError(`unclosed '{' at line ${lineAt(open)}`);
}

/** The index of the closing parenthesis that matches `open`, or -1. */
function groupEnd(value: string, open: number): number {
  let depth = 0;
  for (let i = open; i < value.length; i++) {
    const c = value[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < value.length && value[i] !== c) i += value[i] === '\\' ? 2 : 1;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

function parseChannel(text: string, percentOf: number): number | undefined {
  const m = /^(-?\d*\.?\d+)(%?)$/.exec(text.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] ? (n / 100) * percentOf : n;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** A CSS color literal to `#rrggbbaa`; `null` when a function's arguments are not literals. */
function cssColor(text: string): string | null {
  let m = /^#([0-9a-f]{3,8})$/i.exec(text);
  if (m) {
    let h = m[1] as string;
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length === 6) h += 'ff';
    return h.length === 8 ? `#${h.toLowerCase()}` : null;
  }
  const keyword = text.toLowerCase();
  if (keyword === 'transparent') return '#00000000';
  if (keyword === 'white') return '#ffffffff';
  if (keyword === 'black') return '#000000ff';
  m = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(text);
  if (!m) return null;
  const fn = (m[1] as string).toLowerCase();
  const parts = (m[2] as string)
    .trim()
    .split(/\s*[,/]\s*|\s+/)
    .filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const alpha = parts[3] === undefined ? 1 : parseChannel(parts[3], 1);
  if (alpha === undefined) return null;
  let rgb: [number, number, number];
  if (fn.startsWith('rgb')) {
    const c = parts.slice(0, 3).map((p) => parseChannel(p, 255));
    if (c.some((x) => x === undefined)) return null;
    rgb = c as [number, number, number];
  } else {
    const h = Number((parts[0] as string).replace(/deg$/, ''));
    const s = parseChannel(parts[1] as string, 1);
    const l = parseChannel(parts[2] as string, 1);
    if (Number.isNaN(h) || s === undefined || l === undefined) return null;
    rgb = hslToRgb(h, s, l);
  }
  const ch = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
  const color: Rgba = { r: ch(rgb[0]), g: ch(rgb[1]), b: ch(rgb[2]), a: ch(alpha * 255) };
  return toHex(color);
}

const COLOR_TOKEN = new RegExp(
  `#[0-9a-f]+(?![\\w-])|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\\(|(?<![\\w#.-])(?:transparent|white|black|${NAMED_COLORS})(?![\\w-])`,
  'gi',
);

/** The colors written in a value: `[raw, #rrggbbaa or null]`. */
function colorsIn(value: string, keywords: boolean): [string, string | null][] {
  const found: [string, string | null][] = [];
  COLOR_TOKEN.lastIndex = 0;
  for (let m = COLOR_TOKEN.exec(value); m; m = COLOR_TOKEN.exec(value)) {
    let raw = m[0];
    if (raw.endsWith('(')) {
      const close = groupEnd(value, m.index + raw.length - 1);
      if (close < 0) continue;
      raw = value.slice(m.index, close + 1);
      COLOR_TOKEN.lastIndex = close + 1;
    } else if (raw.startsWith('#')) {
      if (![4, 5, 7, 9].includes(raw.length)) continue;
    } else if (!keywords) continue;
    const hex = /^(?:#|rgb|hsl)/i.test(raw) || !/\(/.test(raw) ? cssColor(raw) : null;
    found.push([raw.replace(/\s+/g, ' '), hex]);
  }
  return found;
}

const LENGTH = new RegExp(`(?<![\\w.#-])(-?(?:\\d+\\.?\\d*|\\.\\d+))(${UNITS})?(?![\\w%.-])`, 'gi');

/** The lengths written in a value; unitless numbers count only when they are 0. */
function lengthsIn(value: string): { raw: string; value: number; unit: string }[] {
  const found: { raw: string; value: number; unit: string }[] = [];
  LENGTH.lastIndex = 0;
  for (let m = LENGTH.exec(value); m; m = LENGTH.exec(value)) {
    const n = Number(m[1]);
    if (!m[2] && n !== 0) continue;
    found.push({ raw: m[0], value: n, unit: (m[2] ?? 'px').toLowerCase() });
  }
  return found;
}

function textOnly(value: string): string {
  // Quoted strings and url() contents are not values to read.
  return value
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
    .replace(/url\([^)]*\)/gi, 'url()');
}

function firstFamily(value: string): string | undefined {
  const first = value.split(',')[0]?.trim() ?? '';
  const m = /^["']([^"']+)["']$/.exec(first);
  const family = m ? (m[1] as string) : first;
  return family === '' || /^(?:inherit|initial|unset|revert)$/i.test(family) ? undefined : family;
}

/** Reads a CSS file's custom properties and literal values into the collector. */
export function scanCss(path: string, src: string, out: ItemCollector): void {
  const text = stripComments(src);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const lineAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] as number) <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const add = (draft: ItemDraft, line: number) => out.add(draft, `${path}:${line}`);
  walk(text, 0, text.length, lineAt, (decls) => {
    // The font properties the block sets; a later declaration, shorthand or not, replaces an earlier one.
    const font = new Map<string, Decl>();
    for (const d of decls) {
      const value = textOnly(d.value);
      const hasFunction = /\b(?:var|calc|min|max|clamp)\(/i.test(value);
      if (d.prop.startsWith('--')) {
        const colors = colorsIn(value, true);
        const whole = lengthsIn(value);
        if (whole.length === 1 && whole[0]?.raw === value.trim()) {
          add(
            {
              kind: 'length',
              raw: value.trim(),
              value: whole[0].value,
              unit: whole[0].unit,
              name: d.prop,
            },
            d.line,
          );
        } else if (colors.length > 0) {
          for (const [raw, hex] of colors)
            add({ kind: 'color', raw, value: hex, name: d.prop }, d.line);
        } else if (FONT_NAME.test(d.prop) && !hasFunction) {
          const family = firstFamily(d.value);
          if (family)
            add(
              { kind: 'text-style', raw: d.value, value: null, fontFamily: family, name: d.prop },
              d.line,
            );
        }
        continue;
      }
      for (const [raw, hex] of colorsIn(value, COLOR_KEYWORD_PROPS.test(d.prop))) {
        add({ kind: 'color', raw, value: hex }, d.line);
      }
      const declarationPrefix = `${d.prop}: `;
      const isNonSpacingLength = CSS_NON_SPACING_LENGTH_DECLARATION.test(declarationPrefix);
      const kind =
        isNonSpacingLength || SPACING_PROPS.test(d.prop)
          ? 'length'
          : RADIUS_PROPS.test(d.prop)
            ? 'radius'
            : undefined;
      if (kind) {
        // Keep the property so the debt report can distinguish lengths with the same value.
        const rawPrefix = isNonSpacingLength ? declarationPrefix : '';
        if (hasFunction) add({ kind, raw: `${rawPrefix}${d.value}`, value: null }, d.line);
        else
          for (const l of lengthsIn(value))
            add({ kind, raw: `${rawPrefix}${l.raw}`, value: l.value, unit: l.unit }, d.line);
      }
      // An `!important` declaration is not replaced by one that is not.
      const setFont = (l: Decl) => {
        if (!font.get(l.prop)?.important || l.important) font.set(l.prop, l);
      };
      if (/^font-(?:size|weight|style|family)$|^line-height$|^letter-spacing$/.test(d.prop))
        setFont(d);
      else if (d.prop === 'font') for (const l of fontShorthand(d)) setFont(l);
    }
    const fontDecls = [...font.values()];
    if (fontDecls.some((d) => /^font-(?:size|weight|family)$/.test(d.prop)))
      textStyle(fontDecls, add);
  });
}

function textStyle(font: Decl[], add: (draft: ItemDraft, line: number) => void): void {
  const draft: ItemDraft = {
    kind: 'text-style',
    raw: font
      .filter((d) => !d.implicit)
      .map((d) => `${d.prop}: ${d.value}`)
      .join('; '),
    value: null,
  };
  const unresolved: Record<string, string> = {};
  for (const d of font) {
    const value = textOnly(d.value).trim();
    const literal = !/\b(?:var|calc|min|max|clamp)\(/i.test(value);
    if (d.prop === 'font-family') {
      const family = literal ? firstFamily(d.value) : undefined;
      if (family) draft.fontFamily = family;
      else if (!literal) unresolved.fontFamily = d.value;
    } else if (d.prop === 'font-size') {
      const [l] = lengthsIn(value);
      if (literal && l && l.raw === value) {
        draft.value = l.value;
        draft.unit = l.unit;
      } else unresolved.fontSize = d.value;
    } else if (d.prop === 'font-weight') {
      const keyword = { normal: 400, bold: 700 }[value.toLowerCase()];
      const n = keyword ?? (/^\d+$/.test(value) ? Number(value) : undefined);
      if (n !== undefined) draft.fontWeight = n;
      else unresolved.fontWeight = d.value;
    } else if (d.prop === 'line-height') {
      if (d.unresolved) unresolved.height = d.value;
      else if (/^\d*\.?\d+$/.test(value)) draft.height = Number(value);
    } else if (d.prop === 'letter-spacing') {
      const m = /^(-?\d*\.?\d+)px$/.exec(value);
      if (m) draft.letterSpacing = Number(m[1]);
    }
  }
  if (Object.keys(unresolved).length > 0) draft.unresolved = unresolved;
  add(draft, (font[0] as Decl).line);
}

const FONT_SIZE = new RegExp(
  `^((?:[^\\s()/,"']+\\s+)*?)(-?\\d*\\.?\\d+(?:${UNITS}))(?=\\s|/)`,
  'i',
);

/** Expands the tracked parts of `[style] [weight] size[/height] family`. */
function fontShorthand(d: Decl): Decl[] {
  const size = FONT_SIZE.exec(d.value);
  let family = size ? d.value.slice(size[0].length).trimStart() : d.value;
  let height = 'normal';
  let functionalHeight = false;
  if (size && family.startsWith('/')) {
    const afterSlash = family.slice(1).trimStart();
    const token = /^(?:[-\w]+\(|\S+(?=\s))/.exec(afterSlash)?.[0];
    if (!token) return [];
    // Whitespace, commas and division inside a function are part of the height token.
    functionalHeight = token.endsWith('(');
    const end = functionalHeight ? groupEnd(afterSlash, token.length - 1) + 1 : token.length;
    if (!end) return [];
    height = afterSlash.slice(0, end);
    family = afterSlash.slice(end).trimStart();
  }
  // A variable supplies the whole shorthand: nothing it sets is known.
  if (/\b(?:var|calc|min|max|clamp)\(/i.test(textOnly(family))) {
    return ['font-size', 'font-weight', 'font-style', 'font-family', 'line-height'].map((prop) => ({
      ...d,
      prop,
      implicit: prop === 'font-style',
    }));
  }
  if (!size || !family) return [];
  const prefix = size[1] ?? '';
  const weight = /(?:^|\s)(\d{3}|bold|bolder|lighter)(?=\s)/i.exec(prefix)?.[1];
  const style =
    /(?:^|\s)(italic|oblique(?:\s+[+-]?(?:\d*\.)?\d+(?:deg|grad|rad|turn))?)(?=\s)/i.exec(
      prefix,
    )?.[1] ?? /(?:^|\s)(normal)(?=\s)/i.exec(prefix)?.[1];
  // The shorthand resets what it does not name.
  return [
    { ...d, prop: 'font-size', value: size[2] as string },
    { ...d, prop: 'font-weight', value: weight ?? 'normal' },
    { ...d, prop: 'font-style', value: style ?? 'normal', implicit: style === undefined },
    { ...d, prop: 'line-height', value: height, unresolved: functionalHeight },
    { ...d, prop: 'font-family', value: family },
  ];
}
