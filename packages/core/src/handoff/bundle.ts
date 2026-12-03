import { type Finding, finding } from '../finding.js';
import type { Model } from '../model.js';
import { own } from '../own.js';
import { PRIMITIVES } from '../schema/common.js';
import { TOKEN_DIR, TOKEN_FILES, type TokenFileName } from '../tokens.js';
import { closureOf } from './closure.js';
import { buildFlows } from './flows.js';
import { type FontUse, handoffMarkdown, type MeasureRow, pageMarkdown } from './markdown.js';
import { referenceManifest, referencePlan, referenceSheet } from './references.js';
import { firstFamily, fontWeightOf, generateTokenFiles } from './tokens-out.js';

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

interface FontPlan {
  uses: FontUse[];
  /** Bundle path to base64. */
  files: Record<string, string>;
  /** Design paths (under `design/fonts/`) that the bundle keeps. */
  kept: Set<string>;
}

const FONT_EXT = /\.(ttf|otf)$/i;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Whether base64 `data` starts like a TrueType, OpenType or collection font (its sfnt tag). */
function isFontData(data: string): boolean {
  const bits = [...data.slice(0, 8)].map((c) => B64.indexOf(c));
  if (bits.length < 6 || bits.includes(-1)) return false;
  const bytes: number[] = [];
  for (let i = 0; i + 1 < bits.length; i += 4) {
    const [a = 0, b = 0, c = 0, d = 0] = bits.slice(i, i + 4);
    bytes.push((a << 2) | (b >> 4), ((b & 15) << 4) | (c >> 2), ((c & 3) << 6) | d);
  }
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  return ['\0\x01\0\0', 'true', 'OTTO', 'ttcf'].includes(tag);
}

/** The font files of the weights the type roles use, with the license files next to them. */
function planFonts(
  model: Model,
  fonts: Record<string, string>,
): { plan: FontPlan; findings: Finding[] } {
  const used = new Map<string, { weights: Set<number>; file: string }>();
  for (const token of model.tokens?.light.values() ?? []) {
    if (token.entry.type !== 'typography') continue;
    const value = token.value as Record<string, unknown>;
    const family = firstFamily(value.fontFamily);
    const entry = used.get(family) ?? { weights: new Set<number>(), file: token.entry.file };
    entry.weights.add(fontWeightOf(value.fontWeight) ?? 400);
    used.set(family, entry);
  }
  const plan: FontPlan = { uses: [], files: {}, kept: new Set() };
  const findings: Finding[] = [];
  for (const family of [...used.keys()].sort()) {
    const { weights, file: roleFile } = used.get(family) as { weights: Set<number>; file: string };
    // Every `fontFamily` token that names this family: where its files are declared.
    const declared = model.tokenEntries.filter(
      (entry) =>
        entry.type === 'fontFamily' &&
        firstFamily(model.tokens?.light.get(entry.path)?.value) === family,
    );
    if (declared.every((entry) => Object.keys(fontFilesOf(entry.extensions)).length === 0)) {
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
          if (fontWeightOf(Number(key) || key) !== weight || chosen !== undefined) continue;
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
      plan.kept.add(chosen);
      plan.uses.push({ family, weight, file: `tokens/fonts/${chosen}` });
    }
  }
  for (const path of plan.kept) {
    plan.files[`tokens/fonts/${path}`] = fonts[path] as string;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    for (const [other, data] of Object.entries(fonts)) {
      const name = other.slice(dir.length);
      if (
        other.startsWith(dir) &&
        !name.includes('/') &&
        (name.startsWith('LICENSE') || name.startsWith('OFL'))
      ) {
        plan.files[`tokens/fonts/${other}`] = data;
      }
    }
  }
  return { plan, findings };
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
function tokenSource(model: Model, name: TokenFileName, plan: FontPlan): string | undefined {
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
    for (const [key, path] of Object.entries(fontFilesOf(entry.extensions))) {
      if (plan.kept.has(path)) kept[key] = `tokens/fonts/${path}`;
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
  const fontPlan = planFonts(model, input.fonts);
  findings.push(...fontPlan.findings);
  if (findings.length > 0 || !tokens.files) return { findings };

  const plan = fontPlan.plan;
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
    const source = tokenSource(model, name, plan);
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
    fonts: plan.uses,
    references,
  });
  return { bundle: { text, binary: plan.files }, findings };
}
