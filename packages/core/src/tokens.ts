import { z } from 'zod';
import { type Finding, finding, pointerOf } from './finding.js';

/** The token files studio reads, each with the group its tokens live under (FND §2.3). */
export const TOKEN_FILES = {
  'color.light.json': 'color',
  'color.dark.json': 'color',
  'space.json': 'space',
  'size.json': 'size',
  'type.json': 'type',
  'radius.json': 'radius',
  'elevation.json': 'elevation',
  'size-class.json': 'size-class',
} as const;
export type TokenFileName = keyof typeof TOKEN_FILES;
export const TOKEN_DIR = 'design/tokens/';

export type TokenType =
  | 'color'
  | 'dimension'
  | 'fontFamily'
  | 'fontWeight'
  | 'number'
  | 'typography'
  | 'shadow';
const TOKEN_TYPES: readonly string[] = [
  'color',
  'dimension',
  'fontFamily',
  'fontWeight',
  'number',
  'typography',
  'shadow',
];

/** The `$type`s a token file may hold. */
const ALLOWED_TYPES: Record<TokenFileName, readonly TokenType[]> = {
  'color.light.json': ['color'],
  'color.dark.json': ['color'],
  'space.json': ['dimension'],
  'size.json': ['dimension'],
  'type.json': ['typography', 'fontFamily', 'fontWeight', 'number', 'dimension'],
  'radius.json': ['dimension'],
  'elevation.json': ['shadow'],
  'size-class.json': ['dimension'],
};

export interface TokenEntry {
  path: string;
  segments: string[];
  file: string;
  pointer: string;
  type: TokenType;
  value: unknown;
  extensions: Record<string, unknown> | undefined;
}

export interface ColorValue {
  colorSpace: 'srgb';
  components: [number, number, number];
  alpha?: number | undefined;
  hex: string;
}
export interface DimensionValue {
  value: number;
  unit: 'px';
}

const unit = z.number().min(0).max(1);
const colorValue = z
  .strictObject({
    colorSpace: z.literal('srgb'),
    components: z.tuple([unit, unit, unit]),
    alpha: unit.optional(),
    hex: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'hex is #rrggbb'),
  })
  .superRefine((c, ctx) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(c.hex)) return;
    c.components.forEach((v, i) => {
      const byte = Number.parseInt(c.hex.slice(1 + 2 * i, 3 + 2 * i), 16);
      if (Math.abs(v * 255 - byte) > 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['components', i],
          message: 'components do not match hex',
        });
      }
    });
  });
const dimensionValue = z.strictObject({ value: z.number(), unit: z.literal('px') });
const WEIGHT_KEYWORDS = [
  'thin',
  'extra-light',
  'light',
  'normal',
  'regular',
  'medium',
  'semi-bold',
  'bold',
  'extra-bold',
  'black',
];
const leafSchemas: Record<string, z.ZodType> = {
  color: colorValue,
  dimension: dimensionValue,
  fontFamily: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  fontWeight: z.union([
    z.number().min(1).max(1000),
    z.enum(WEIGHT_KEYWORDS as [string, ...string[]]),
  ]),
  number: z.number(),
};
const TYPOGRAPHY_FIELDS: Record<string, string> = {
  fontFamily: 'fontFamily',
  fontSize: 'dimension',
  fontWeight: 'fontWeight',
  lineHeight: 'number',
  letterSpacing: 'dimension',
};
const SHADOW_FIELDS: Record<string, string> = {
  color: 'color',
  offsetX: 'dimension',
  offsetY: 'dimension',
  blur: 'dimension',
  spread: 'dimension',
};

const ALIAS = /^\{([^{}]+)\}$/;
export function aliasTarget(value: unknown): string | undefined {
  return typeof value === 'string' ? ALIAS.exec(value)?.[1] : undefined;
}

interface Issue {
  path: (string | number)[];
  message: string;
}
interface AliasUse {
  path: (string | number)[];
  target: string;
  expected: string;
}

/** Checks the shape of a `$value` and lists the aliases it holds. */
function validateValue(
  type: TokenType,
  raw: unknown,
  issues: Issue[],
  aliases: AliasUse[],
  path: (string | number)[] = [],
): void {
  const leaf = (t: string, v: unknown, at: (string | number)[]) => {
    const target = aliasTarget(v);
    if (target !== undefined) {
      aliases.push({ path: at, target, expected: t });
      return;
    }
    const r = (leafSchemas[t] as z.ZodType).safeParse(v);
    if (!r.success) {
      for (const i of r.error.issues) issues.push(...mapIssue(i, at));
    }
  };
  if (type === 'typography' || type === 'shadow') {
    const fields = type === 'typography' ? TYPOGRAPHY_FIELDS : SHADOW_FIELDS;
    const one = (obj: unknown, at: (string | number)[]) => {
      if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
        issues.push({ path: at, message: `a ${type} value is an object` });
        return;
      }
      const record = obj as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (!(key in fields) && !(type === 'shadow' && key === 'inset')) {
          issues.push({ path: [...at, key], message: `Unrecognized key: "${key}"` });
        }
      }
      for (const [key, t] of Object.entries(fields)) {
        if (!(key in record)) issues.push({ path: [...at, key], message: `missing ${key}` });
        else leaf(t, record[key], [...at, key]);
      }
      if (type === 'shadow' && 'inset' in record && typeof record.inset !== 'boolean') {
        issues.push({ path: [...at, 'inset'], message: 'inset is a boolean' });
      }
    };
    if (type === 'shadow' && Array.isArray(raw)) {
      for (const [i, s] of raw.entries()) one(s, [...path, i]);
    } else one(raw, path);
    return;
  }
  leaf(type, raw, path);
}

function mapIssue(issue: z.core.$ZodIssue, base: (string | number)[]): Issue[] {
  const path = [...base, ...issue.path.map((p) => (typeof p === 'symbol' ? String(p) : p))];
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((k) => ({ path: [...path, k], message: `Unrecognized key: "${k}"` }));
  }
  return [{ path, message: issue.message }];
}

const GROUP_KEYS = new Set(['$type', '$description', '$extensions']);
const SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface Flattened {
  entries: TokenEntry[];
  /** Aliases to check once the whole set is known. */
  aliasUses: { entry: TokenEntry; uses: AliasUse[] }[];
  findings: Finding[];
}

/** Walks one token file into its tokens, inheriting `$type` from groups. */
export function flattenTokenFile(
  name: TokenFileName,
  json: unknown,
  file = TOKEN_DIR + name,
): Flattened {
  const out: Flattened = { entries: [], aliasUses: [], findings: [] };
  const root = TOKEN_FILES[name];
  const err = (path: (string | number)[], message: string) =>
    out.findings.push(finding('schema', file, message, { pointer: pointerOf(path) }));
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    err([], 'a token file is an object');
    return out;
  }
  const checkExtensions = (node: Record<string, unknown>, path: string[]) => {
    const ext = node.$extensions;
    if (ext !== undefined && (typeof ext !== 'object' || ext === null || Array.isArray(ext))) {
      err([...path, '$extensions'], '$extensions is an object');
    }
  };
  const walk = (node: Record<string, unknown>, path: string[], inherited: string | undefined) => {
    const isToken = '$value' in node;
    checkExtensions(node, path);
    if (typeof node.$description !== 'undefined' && typeof node.$description !== 'string') {
      err([...path, '$description'], '$description is a string');
    }
    let type = inherited;
    if (node.$type !== undefined) {
      if (typeof node.$type === 'string' && TOKEN_TYPES.includes(node.$type)) type = node.$type;
      else err([...path, '$type'], `unsupported $type; supported: ${TOKEN_TYPES.join(', ')}`);
    }
    if (isToken) {
      for (const key of Object.keys(node)) {
        if (!['$value', ...GROUP_KEYS].includes(key)) {
          err([...path, key], `Unrecognized key: "${key}"`);
        }
      }
      if (type === undefined) return err(path, "a token has a $type, its own or its group's");
      const t = type as TokenType;
      const allowed = ALLOWED_TYPES[name];
      if (!allowed.includes(t)) {
        return err(path, `${name} does not hold ${t} tokens (allowed: ${allowed.join(', ')})`);
      }
      const issues: Issue[] = [];
      const uses: AliasUse[] = [];
      validateValue(t, node.$value, issues, uses);
      for (const i of issues) err([...path, '$value', ...i.path], i.message);
      const entry: TokenEntry = {
        path: path.join('.'),
        segments: path,
        file,
        pointer: pointerOf(path),
        type: t,
        value: node.$value,
        extensions: node.$extensions as Record<string, unknown> | undefined,
      };
      out.entries.push(entry);
      if (uses.length > 0) out.aliasUses.push({ entry, uses });
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith('$')) {
        if (!GROUP_KEYS.has(key)) err([...path, key], `Unrecognized key: "${key}"`);
        continue;
      }
      if (!SEGMENT.test(key)) {
        err([...path, key], 'a token name is lowercase, with digits and dashes');
        continue;
      }
      if (typeof child !== 'object' || child === null || Array.isArray(child)) {
        err([...path, key], 'must be a group or a token');
        continue;
      }
      walk(child as Record<string, unknown>, [...path, key], type);
    }
  };
  const top = json as Record<string, unknown>;
  for (const key of Object.keys(top)) {
    if (key.startsWith('$')) {
      if (!GROUP_KEYS.has(key)) err([key], `Unrecognized key: "${key}"`);
    } else if (key !== root) err([key], `${name} holds the group "${root}" only`);
  }
  const rootNode = top[root];
  if (rootNode === undefined) err([], `${name} holds the group "${root}"`);
  else if (typeof rootNode !== 'object' || rootNode === null || Array.isArray(rootNode)) {
    err([root], 'must be a group');
  } else walk(rootNode as Record<string, unknown>, [root], top.$type as string | undefined);
  return out;
}

export interface ResolvedToken {
  entry: TokenEntry;
  /** The `$value` with its aliases replaced. */
  value: unknown;
}
export type TokenMap = Map<string, ResolvedToken>;

export interface TokenSet {
  light: TokenMap;
  dark: TokenMap;
  findings: Finding[];
}

/**
 * The one token resolver (FND §2.3): resolves aliases for each theme. Aliases of the shared files
 * see the theme's color tokens, so a shadow may name a color.
 */
export function resolveTokens(flattened: Record<string, Flattened>): TokenSet {
  const findings: Finding[] = [];
  for (const f of Object.values(flattened)) findings.push(...f.findings);
  const resolveTheme = (colorFile: TokenFileName): TokenMap => {
    const parts = Object.entries(flattened).filter(
      ([n]) => !n.startsWith('color.') || n === colorFile,
    );
    const raw = new Map<string, TokenEntry>();
    for (const [, f] of parts) for (const e of f.entries) raw.set(e.path, e);
    const uses = new Map<string, AliasUse[]>();
    for (const [, f] of parts) for (const u of f.aliasUses) uses.set(u.entry.path, u.uses);
    const done: TokenMap = new Map();
    const visiting = new Set<string>();
    const at = (e: TokenEntry, sub: (string | number)[]) =>
      pointerOf([...e.segments, '$value', ...sub]);
    const resolve = (path: string): ResolvedToken | undefined => {
      const cached = done.get(path);
      if (cached) return cached;
      const entry = raw.get(path);
      if (!entry) return undefined;
      visiting.add(path);
      let value: unknown = JSON.parse(JSON.stringify(entry.value));
      for (const use of uses.get(path) ?? []) {
        let replacement: unknown;
        if (visiting.has(use.target)) {
          findings.push(
            finding('schema', entry.file, `alias {${use.target}} is a cycle`, {
              pointer: at(entry, use.path),
            }),
          );
        } else {
          const target = raw.get(use.target);
          if (!target) {
            findings.push(
              finding('schema', entry.file, `alias {${use.target}} resolves to no token`, {
                pointer: at(entry, use.path),
              }),
            );
          } else if (target.type !== use.expected) {
            findings.push(
              finding(
                'schema',
                entry.file,
                `alias {${use.target}} is a ${target.type} token, expected ${use.expected}`,
                { pointer: at(entry, use.path) },
              ),
            );
          } else replacement = resolve(use.target)?.value;
        }
        value = setAt(value, use.path, replacement);
      }
      visiting.delete(path);
      const resolved = { entry, value };
      done.set(path, resolved);
      return resolved;
    };
    for (const path of raw.keys()) resolve(path);
    return done;
  };
  return {
    light: resolveTheme('color.light.json'),
    dark: resolveTheme('color.dark.json'),
    findings,
  };
}

function setAt(root: unknown, path: (string | number)[], value: unknown): unknown {
  if (path.length === 0) return value;
  const copy = root as Record<string | number, unknown>;
  let cursor = copy;
  for (const key of path.slice(0, -1)) cursor = cursor[key] as Record<string | number, unknown>;
  cursor[path.at(-1) as string | number] = value;
  return copy;
}

// ---- colors ---------------------------------------------------------------------------------

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function toRgba(value: unknown): Rgba | undefined {
  const parsed = colorValue.safeParse(value);
  if (!parsed.success) return undefined;
  const [r, g, b] = parsed.data.components;
  return { r, g, b, a: parsed.data.alpha ?? 1 };
}

/** Source-over compositing of `fg` on `bg`. */
export function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (f: number, b2: number) => (f * fg.a + b2 * bg.a * (1 - fg.a)) / a;
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
}

/** WCAG 2 relative luminance. */
export function luminance(c: Rgba): number {
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG 2 contrast ratio of two opaque colors. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function dimensionPx(value: unknown): number | undefined {
  const parsed = dimensionValue.safeParse(value);
  return parsed.success ? parsed.data.value : undefined;
}

/**
 * The CSS custom properties the renderer generates, each mapped back to its token path (FND §2.3):
 * `--<path with dashes>`, and `--type-<role>-<property>` for a typography token.
 */
export function cssVarPaths(tokens: Iterable<TokenEntry>): Map<string, string> {
  const vars = new Map<string, string>();
  for (const e of tokens) {
    const dashed = e.path.replaceAll('.', '-');
    if (e.type === 'typography') {
      for (const p of [
        'font-family',
        'font-size',
        'font-weight',
        'line-height',
        'letter-spacing',
      ]) {
        vars.set(`--${dashed}-${p}`, e.path);
      }
    } else vars.set(`--${dashed}`, e.path);
  }
  return vars;
}
