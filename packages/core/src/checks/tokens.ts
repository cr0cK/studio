import { type Finding, finding, pointerOf } from '../finding.js';
import { handoffFontFamilies, selectHandoffFonts } from '../handoff/bundle.js';
import { fontFileWeightOf } from '../handoff/tokens-out.js';
import type { Model } from '../model.js';
import { TYPE_ROLES } from '../schema/common.js';
import type { Rgba, TokenEntry, TokenMap } from '../tokens.js';
import { composite, contrastRatio, dimensionPx, TOKEN_DIR, toRgba } from '../tokens.js';

const inFile = (map: TokenMap, name: string) =>
  [...map.values()].filter((t) => t.entry.file === TOKEN_DIR + name);

/** `token-contrast` (FND §2.3), in each theme. */
export function tokenContrast(model: Model): Finding[] {
  const out: Finding[] = [];
  const tokens = model.tokens;
  if (!tokens) return out;
  for (const theme of ['light', 'dark'] as const) {
    const file = `${TOKEN_DIR}color.${theme}.json`;
    const colors = new Map<string, { rgba: Rgba; entry: TokenEntry }>();
    for (const t of inFile(tokens[theme], `color.${theme}.json`)) {
      const rgba = toRgba(t.value);
      if (rgba && t.entry.segments.length === 2)
        colors.set(t.entry.segments[1] as string, { rgba, entry: t.entry });
    }
    const background = colors.get('background');
    if (!background) continue;
    const effective = (role: string): Rgba | undefined => {
      const c = colors.get(role);
      return c && composite(c.rgba, background.rgba);
    };
    const roles = [...colors.keys()];
    const baseRoles = roles.filter((r) => !r.startsWith('on-'));
    const test = (name: string, over: string, bg: Rgba | undefined, min: number) => {
      const fg = colors.get(name);
      if (!fg || !bg) return;
      const ratio = contrastRatio(composite(fg.rgba, bg), bg);
      if (ratio < min) {
        out.push(
          finding(
            'token-contrast',
            file,
            `${name} over ${over} is ${ratio.toFixed(2)}:1 in the ${theme} theme, ${min}:1 needed`,
            { pointer: fg.entry.pointer },
          ),
        );
      }
    };
    for (const name of roles.filter((r) => r.startsWith('on-'))) {
      const rest = name.slice(3);
      const base = baseRoles
        .filter((r) => rest === r || rest.startsWith(`${r}-`))
        .sort((a, b) => b.length - a.length)[0];
      if (base) test(name, base, effective(base), 4.5);
      else {
        out.push(
          finding('schema', file, `${name} names no role: on-<role> needs its <role>`, {
            pointer: colors.get(name)?.entry.pointer ?? '',
          }),
        );
      }
    }
    test('on-surface', 'background', background.rgba, 4.5);
    for (const role of baseRoles) {
      if (role === 'scrim') continue;
      if (!colors.has(`on-${role}`)) test(role, 'surface', effective('surface'), 3);
    }
  }
  return out;
}

/** `space-grid` (FND §2.3). */
export function spaceGrid(model: Model): Finding[] {
  const out: Finding[] = [];
  if (!model.tokens) return out;
  const file = `${TOKEN_DIR}space.json`;
  const list = inFile(model.tokens.light, 'space.json');
  for (const t of list) {
    const px = dimensionPx(t.value);
    const name = t.entry.segments[1];
    const at = { pointer: t.entry.pointer };
    if (t.entry.segments.length !== 2 || px === undefined) {
      out.push(finding('space-grid', file, 'a space token is space.<n>, a dimension', at));
      continue;
    }
    if (px !== 0 && px % 4 !== 0)
      out.push(finding('space-grid', file, `${px}px is off the 4px grid`, at));
    else if (name !== String(px)) {
      out.push(finding('space-grid', file, `space.${name} is ${px}px: the name is the value`, at));
    }
  }
  if (list.length > 10) {
    out.push(
      finding('space-grid', file, `space has at most 10 steps, found ${list.length}`, {
        pointer: '/space',
      }),
    );
  }
  return out;
}

/** `type-roles` (FND §2.3): exactly the seven roles, each a typography token. */
export function typeRoles(model: Model): Finding[] {
  const out: Finding[] = [];
  if (!model.tokens) return out;
  const file = `${TOKEN_DIR}type.json`;
  const present = new Set<string>();
  for (const t of inFile(model.tokens.light, 'type.json')) {
    if (t.entry.type !== 'typography') continue;
    const role = t.entry.segments[1];
    if (t.entry.segments.length === 2 && role && (TYPE_ROLES as readonly string[]).includes(role)) {
      present.add(role);
    } else {
      out.push(
        finding('type-roles', file, `"${t.entry.path}" is not one of the type roles`, {
          pointer: t.entry.pointer,
        }),
      );
    }
  }
  for (const role of TYPE_ROLES) {
    if (!present.has(role)) {
      out.push(
        finding('type-roles', file, `type role "${role}" is missing`, {
          pointer: pointerOf(['type']),
        }),
      );
    }
  }
  return out;
}

const FONT_DIR = 'design/fonts/';
const FONT_EXT = /\.(ttf|otf|woff2?)$/i;

/** Paths of candidate direction folders containing this path relative to `design/fonts/`. */
function directionFolders(path: string): string[] {
  return Array.from(path.matchAll(/(?:^|\/)direction-\d+(?=\/)/g), (match) =>
    path.slice(0, match.index + match[0].length),
  );
}

/** `asset` for font declarations (FND §2.3) and handoff font selection (HOF §2). */
export function fontAssets(model: Model, fonts?: Record<string, string>): Finding[] {
  const out: Finding[] = [];
  const mapped = new Set<string>();
  for (const entry of model.tokenEntries) {
    if (entry.type !== 'fontFamily') continue;
    const studio = (entry.extensions?.studio ?? {}) as { fontFiles?: unknown };
    const files = studio.fontFiles;
    if (files === undefined) continue;
    const base = `${entry.pointer}/$extensions/studio/fontFiles`;
    if (typeof files !== 'object' || files === null || Array.isArray(files)) {
      out.push(
        finding('asset', entry.file, 'fontFiles maps a weight to a file', { pointer: base }),
      );
      continue;
    }
    for (const [weight, path] of Object.entries(files)) {
      const at = { pointer: `${base}/${pointerOf([weight]).slice(1)}` };
      if (fontFileWeightOf(weight) === undefined) {
        out.push(
          finding(
            'asset',
            entry.file,
            `invalid font weight ${JSON.stringify(weight)} in ${entry.path}`,
            at,
          ),
        );
      }
      if (typeof path !== 'string' || path.split('/').includes('..')) {
        out.push(finding('asset', entry.file, 'a font file is a path under design/fonts/', at));
      } else if (!(`${FONT_DIR}${path}` in model.files)) {
        out.push(finding('asset', entry.file, `font file ${FONT_DIR}${path} is missing`, at));
      } else mapped.add(path);
    }
  }
  if (!model.studio || model.studio.stage === 'pages') {
    if (fonts !== undefined) out.push(...selectHandoffFonts(model, fonts).findings);
    return out;
  }

  for (const { family, firstRole, hasFontFiles } of handoffFontFamilies(model)) {
    if (hasFontFiles) continue;
    out.push(
      finding(
        'asset',
        firstRole.file,
        `the family ${family} is used by a type role and has no fontFiles`,
        {
          pointer: `${firstRole.pointer}/$value/fontFamily`,
          severity: 'warning',
        },
      ),
    );
  }
  const chosenDirections = new Set([...mapped].flatMap(directionFolders));
  for (const file of Object.keys(model.files).sort()) {
    if (!file.startsWith(FONT_DIR) || !FONT_EXT.test(file)) continue;
    const path = file.slice(FONT_DIR.length);
    if (mapped.has(path) || directionFolders(path).some((dir) => !chosenDirections.has(dir))) {
      continue;
    }
    out.push(
      finding('asset', file, 'no fontFiles entry maps this font file', { severity: 'warning' }),
    );
  }
  return out;
}
