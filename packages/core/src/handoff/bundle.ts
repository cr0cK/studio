import { type Finding, finding } from '../finding.js';
import type { Model } from '../model.js';
import { own } from '../own.js';
import { PRIMITIVES } from '../schema/common.js';
import { TOKEN_DIR, TOKEN_FILES, type TokenEntry, type TokenFileName } from '../tokens.js';
import { closureOf } from './closure.js';
import { buildFlows } from './flows.js';
import { handoffMarkdown, type MeasureRow, pageMarkdown } from './markdown.js';
import { referenceManifest, referencePlan, referenceSheet } from './references.js';
import { firstFamily, fontFileWeightOf, fontWeightOf, generateTokenFiles } from './tokens-out.js';

export interface BundleInput {
  model: Model;
  /** The font files of `design/fonts/` as base64, by path under it. */
  fonts: Record<string, string>;
  feature: string;
  studioVersion: string;
  head: string | null;
  dirty: boolean;
  /** Renderer measures, optionally generated from the archetypes selected for this bundle. */
  measures: readonly MeasureRow[] | ((archetypes: readonly string[]) => readonly MeasureRow[]);
}

export interface Bundle {
  /** Text files, by bundle path. */
  text: Record<string, string>;
  /** Binary files (the fonts) as base64, by bundle path. */
  binary: Record<string, string>;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// ---- fonts ------------------------------------------------------------------------------------

export interface HandoffFont {
  family: string;
  weight: number;
  /** Path under `design/fonts/`. */
  path: string;
}

const FONT_EXT = /\.(ttf|otf)$/i;

// Node and browsers provide this global. Core uses only the ECMAScript type library.
declare function atob(data: string): string;

const SFNT_TAGS = [0x00010000, 0x74727565, 0x4f54544f]; // TrueType, 'true', 'OTTO'
const TTC_TAG = 0x74746366; // 'ttcf'
const FONT_HEADER_SIZE = 12;
const TABLE_RECORD_SIZE = 16;

function hasCompleteTableDirectory(font: DataView, start: number): boolean {
  if (start + FONT_HEADER_SIZE > font.byteLength || !SFNT_TAGS.includes(font.getUint32(start))) {
    return false;
  }
  const firstRecord = start + FONT_HEADER_SIZE;
  const end = firstRecord + font.getUint16(start + 4) * TABLE_RECORD_SIZE;
  if (end > font.byteLength) return false;
  for (let record = firstRecord; record < end; record += TABLE_RECORD_SIZE) {
    // Both standalone fonts and collections store table offsets from the start of the file.
    const offset = font.getUint32(record + 8);
    const length = font.getUint32(record + 12);
    if (offset + length > font.byteLength) return false;
  }
  return true;
}

/** Whether the font's directories and the tables they reference fit within the file. */
function isFontData(data: string): boolean {
  let decoded: string;
  try {
    decoded = atob(data);
  } catch {
    return false;
  }
  if (decoded.length < FONT_HEADER_SIZE) return false;
  const font = new DataView(Uint8Array.from(decoded, (byte) => byte.charCodeAt(0)).buffer);
  if (font.getUint32(0) !== TTC_TAG) return hasCompleteTableDirectory(font, 0);

  const numFonts = font.getUint32(8);
  const end = FONT_HEADER_SIZE + numFonts * 4;
  if (numFonts === 0 || end > font.byteLength) return false;
  for (let entry = FONT_HEADER_SIZE; entry < end; entry += 4) {
    if (!hasCompleteTableDirectory(font, font.getUint32(entry))) return false;
  }
  return true;
}

interface FontFamilyUse {
  weights: Set<number>;
  firstRole: TokenEntry;
}

/** Families used by the light-theme type roles, with their weights and file declarations. */
export function* handoffFontFamilies(model: Model) {
  const used = new Map<string, FontFamilyUse>();
  for (const token of model.tokens?.light.values() ?? []) {
    if (token.entry.type !== 'typography') continue;
    const value = token.value as Record<string, unknown>;
    const family = firstFamily(value.fontFamily);
    const entry = used.get(family) ?? { weights: new Set<number>(), firstRole: token.entry };
    entry.weights.add(fontWeightOf(value.fontWeight) ?? 400);
    used.set(family, entry);
  }
  for (const family of [...used.keys()].sort()) {
    const use = used.get(family) as FontFamilyUse;
    // Every `fontFamily` token that names this family: where its files are declared.
    const declared = model.tokenEntries.filter(
      (entry) =>
        entry.type === 'fontFamily' &&
        firstFamily(model.tokens?.light.get(entry.path)?.value) === family,
    );
    const hasFontFiles = declared.some(
      (entry) => Object.keys(fontFilesOf(entry.extensions)).length > 0,
    );
    yield { family, ...use, declared, hasFontFiles };
  }
}

/** The first qualifying file for each family and weight used by the type roles (HOF §2). */
export function selectHandoffFonts(
  model: Model,
  fonts: Record<string, string>,
): { selected: HandoffFont[]; findings: Finding[] } {
  const selected: HandoffFont[] = [];
  const findings: Finding[] = [];
  for (const { family, weights, firstRole, declared, hasFontFiles } of handoffFontFamilies(model)) {
    const roleFile = firstRole.file;
    if (!hasFontFiles) {
      findings.push(
        finding(
          'asset',
          declared[0]?.file ?? roleFile,
          `the family ${family} is used by a type role and has no fontFiles: a bundle needs its font files`,
          declared[0] ? { pointer: `${declared[0].pointer}/$extensions/studio` } : {},
        ),
      );
      continue;
    }
    for (const weight of [...weights].sort((a, b) => a - b)) {
      let chosen: string | undefined;
      let problem: string | undefined;
      for (const entry of declared) {
        for (const [key, path] of Object.entries(fontFilesOf(entry.extensions))) {
          if (fontFileWeightOf(key) !== weight || chosen !== undefined) continue;
          if (!FONT_EXT.test(path)) problem = `${path} is neither a .ttf nor an .otf file`;
          else if (own(fonts, path) === undefined)
            problem = `${path} is missing from design/fonts/`;
          else if (!isFontData(fonts[path] as string))
            problem = `${path} is not a TrueType or OpenType font`;
          else chosen = path;
        }
      }
      if (chosen === undefined) {
        findings.push(
          finding(
            'asset',
            declared[0]?.file ?? roleFile,
            problem ??
              `the weight ${weight} of the family ${family} is used by a type role and has no file in fontFiles`,
            declared[0] ? { pointer: `${declared[0].pointer}/$extensions/studio/fontFiles` } : {},
          ),
        );
        continue;
      }
      selected.push({ family, weight, path: chosen });
    }
  }
  return { selected, findings };
}

/** Bundle the selected font files and the licenses next to them. */
function bundleFonts(selected: readonly HandoffFont[], fonts: Record<string, string>) {
  const files: Record<string, string> = {};
  for (const path of new Set(selected.map((font) => font.path))) {
    files[`tokens/fonts/${path}`] = fonts[path] as string;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    for (const [other, data] of Object.entries(fonts)) {
      const name = other.slice(dir.length);
      if (
        other.startsWith(dir) &&
        !name.includes('/') &&
        (name.startsWith('LICENSE') || name.startsWith('OFL'))
      ) {
        files[`tokens/fonts/${other}`] = data;
      }
    }
  }
  return files;
}

function fontFilesOf(extensions: Record<string, unknown> | undefined): Record<string, string> {
  const studio = extensions?.studio;
  const files =
    typeof studio === 'object' && studio !== null
      ? (studio as { fontFiles?: unknown }).fontFiles
      : undefined;
  if (typeof files !== 'object' || files === null) return {};
  return Object.fromEntries(
    Object.entries(files).filter(([, v]) => typeof v === 'string'),
  ) as Record<string, string>;
}

/** A token file as the bundle holds it: its `fontFiles` point into `tokens/fonts/`. */
function tokenSource(
  model: Model,
  name: TokenFileName,
  selected: readonly HandoffFont[],
): string | undefined {
  const file = `${TOKEN_DIR}${name}`;
  const text = model.files[file];
  if (text === undefined) return undefined;
  const entries = model.tokenEntries.filter(
    (e) =>
      e.file === file &&
      e.type === 'fontFamily' &&
      Object.keys(fontFilesOf(e.extensions)).length > 0,
  );
  if (entries.length === 0) return text;
  const root = JSON.parse(text) as Record<string, unknown>;
  for (const entry of entries) {
    let node: unknown = root;
    for (const segment of entry.segments) node = (node as Record<string, unknown>)[segment];
    const studio = ((node as Record<string, unknown>).$extensions as Record<string, unknown>)
      .studio as Record<string, unknown>;
    const kept: Record<string, string> = {};
    const family = firstFamily(model.tokens?.light.get(entry.path)?.value);
    for (const [key, path] of Object.entries(fontFilesOf(entry.extensions))) {
      const weight = fontFileWeightOf(key);
      if (
        selected.some(
          (font) => font.family === family && font.weight === weight && font.path === path,
        )
      ) {
        kept[key] = `tokens/fonts/${path}`;
      }
    }
    studio.fontFiles = kept;
  }
  return json(root);
}

// ---- the bundle -------------------------------------------------------------------------------

/** The bundle of one feature as files in memory (HOF §2), or the findings that stop it. */
export function buildBundle(input: BundleInput): { bundle?: Bundle; findings: Finding[] } {
  const { model, feature } = input;
  const findings: Finding[] = [];
  const closure = closureOf(model, feature);

  for (const name of closure.entities) {
    const file = `design/data/${name}.json`;
    if (!own(own(model.data, name)?.sets, 'typical')) {
      findings.push(finding('fixture', file, `entity ${name} has no \`typical\` fixture set`));
    }
  }
  for (const m of closure.missingSets) {
    findings.push(
      finding(
        'fixture',
        `design/data/${m.entity}.json`,
        `state ${m.state} of page ${m.page} names the set ${m.set}, which ${m.entity} does not have`,
        { page: m.page, state: m.state },
      ),
    );
  }
  const tokens = generateTokenFiles(model);
  findings.push(...tokens.findings);
  const fontPlan = selectHandoffFonts(model, input.fonts);
  findings.push(...fontPlan.findings);
  if (findings.length > 0 || !tokens.files) return { findings };

  const { selected } = fontPlan;
  const references = referencePlan(model, feature);
  const text: Record<string, string> = {};
  const designMd = model.files['design/DESIGN.md'] ?? '';

  text['bundle.json'] = json({
    format: 1,
    feature,
    studioVersion: input.studioVersion,
    head: input.head,
    dirty: input.dirty,
  });
  const studio = model.studio;
  text['model.json'] = json({
    model: studio?.model ?? 1,
    product: studio?.product,
    locale: studio?.locale,
    minTarget: studio?.minTarget,
    viewports: studio?.viewports,
    copy: studio?.copy,
  });

  for (const name of Object.keys(TOKEN_FILES) as TokenFileName[]) {
    const source = tokenSource(model, name, selected);
    if (source !== undefined) text[`tokens/source/${name}`] = source;
  }
  text['tokens/tokens.css'] = tokens.files.css;
  text['tokens/tokens.dart'] = tokens.files.dart;
  text['tokens/Tokens.swift'] = tokens.files.swift;

  for (const name of closure.icons) {
    const svg = model.files[`design/icons/${name}.svg`];
    if (svg !== undefined) text[`icons/${name}.svg`] = svg;
  }

  const held = new Set<string>([...closure.components, ...PRIMITIVES]);
  for (const name of closure.components) {
    const contract = own(model.kit, name)?.kit;
    if (!contract) continue;
    const slots = Object.fromEntries(
      Object.entries(contract.slots).map(([slot, def]) => [
        slot,
        { ...def, accepts: def.accepts.filter((a) => held.has(a)) },
      ]),
    );
    text[`kit/${name}.json`] = json({ ...contract, slots });
  }
  for (const file of closure.kitFiles) {
    text[file.replace(/^design\//, '')] = model.files[file] as string;
  }
  for (const file of closure.patterns) {
    text[`patterns/${file}`] = model.files[`design/patterns/${file}`] as string;
  }
  for (const name of closure.archetypes) {
    const raw = model.files[`design/archetypes/${name}.json`];
    if (raw !== undefined) text[`archetypes/${name}.json`] = raw;
  }
  for (const [path, out] of [
    ['design/layers.json', 'layers.json'],
    ['design/layout/app.json', 'layout/app.json'],
  ] as const) {
    const raw = model.files[path];
    if (raw !== undefined) text[out] = raw;
  }
  text['entities.json'] = json(
    Object.fromEntries(
      Object.entries(model.entities ?? {}).filter(([name]) => closure.entities.includes(name)),
    ),
  );
  for (const name of closure.entities) {
    const sets = own(model.data, name)?.sets ?? {};
    const wanted = closure.sets[name] ?? [];
    text[`data/${name}.json`] = json(
      Object.fromEntries(Object.entries(sets).filter(([set]) => wanted.includes(set))),
    );
  }
  for (const entry of closure.pages) {
    text[`pages/${entry.id}.json`] = model.files[entry.file] as string;
    text[`pages/${entry.id}.md`] = pageMarkdown(model, entry, designMd, closure);
  }
  text['flows.json'] = json(buildFlows(model, feature));
  text['reference/manifest.json'] = referenceManifest(references);
  text['reference/index.html'] = referenceSheet(
    studio?.product ?? '',
    studio?.locale ?? 'en',
    feature,
    references,
    Object.fromEntries(
      closure.pages.flatMap((entry) => entry.page.states.map((s) => [s.id, s.label])),
    ),
  );
  text['DESIGN.md'] = designMd;
  text['HANDOFF.md'] = handoffMarkdown({
    model,
    feature,
    closure,
    measures:
      typeof input.measures === 'function' ? input.measures(closure.archetypes) : input.measures,
    fonts: selected.map(({ family, weight, path }) => ({
      family,
      weight,
      file: `tokens/fonts/${path}`,
    })),
    references,
  });
  return { bundle: { text, binary: bundleFonts(selected, input.fonts) }, findings };
}
