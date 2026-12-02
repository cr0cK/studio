import type { z } from 'zod';
import { escapePointer, type Finding, finding, pointerOf } from './finding.js';
import { parseJson } from './json.js';
import { SIZE_CLASSES, VIEW_NAMES } from './schema/common.js';
import {
  type Archetype,
  archetypeSchema,
  type DataFile,
  dataSchema,
  type Entities,
  entitiesSchema,
  type IconsIndex,
  iconsIndexSchema,
  type Kit,
  kitSchema,
  type Layers,
  type Layout,
  layersSchema,
  layoutSchema,
  type Page,
  pageSchema,
  type Studio,
  studioSchema,
} from './schema/files.js';
import type { Node } from './schema/node.js';
import {
  dimensionPx,
  type Flattened,
  flattenTokenFile,
  resolveTokens,
  TOKEN_DIR,
  TOKEN_FILES,
  type TokenEntry,
  type TokenFileName,
  type TokenSet,
  toRgba,
} from './tokens.js';
import { schemaFindings } from './zod-findings.js';

/** Groups of files a check may depend on (FND §4.1: a failed file skips what depends on it). */
export type Group =
  | 'studio'
  | 'tokens'
  | 'entities'
  | 'data'
  | 'kit'
  | 'archetypes'
  | 'layers'
  | 'layout'
  | 'pages'
  | 'icons';

export interface PageEntry {
  id: string;
  feature: string;
  file: string;
  page: Page;
}

export interface Model {
  files: Record<string, string>;
  studio?: Studio;
  tokens?: TokenSet;
  /** Every token of the model, the themed ones once per theme file. */
  tokenEntries: TokenEntry[];
  entities?: Entities;
  /** `design/data/<entity>.json`, by entity. */
  data: Record<string, { file: string; sets: DataFile }>;
  kit: Record<string, { file: string; kit: Kit }>;
  archetypes: Record<string, { file: string; archetype: Archetype }>;
  layers?: Layers;
  layout?: Layout;
  icons?: IconsIndex;
  pages: PageEntry[];
  /** Icons drawn in `design/icons/`. */
  iconFiles: string[];
  /** Every state id of the model, with where it is. */
  states: Map<string, { page: string; file: string; pointer: string; index: number }>;
  /** The files that failed to parse or validate, by group. */
  failed: Record<Group, string[]>;
}

export const FILES = {
  studio: 'design/studio.json',
  designMd: 'design/DESIGN.md',
  entities: 'design/entities.json',
  layers: 'design/layers.json',
  layout: 'design/layout/app.json',
  icons: 'design/icons/index.json',
} as const;

export type Fatal =
  | { code: 'no-studio'; message: string }
  | { code: 'unsupported-model'; message: string };

export interface LoadResult {
  model: Model;
  findings: Finding[];
  fatal?: Fatal;
}

const emptyFailed = (): Record<Group, string[]> => ({
  studio: [],
  tokens: [],
  entities: [],
  data: [],
  kit: [],
  archetypes: [],
  layers: [],
  layout: [],
  pages: [],
  icons: [],
});

/** Loads a model from a map of paths (`design/…`) to contents: parses and validates every file. */
export function loadModel(files: Record<string, string>): LoadResult {
  const model: Model = {
    files,
    tokenEntries: [],
    // No prototype: a component named "constructor" is a name, never an inherited member.
    data: Object.create(null),
    kit: Object.create(null),
    archetypes: Object.create(null),
    pages: [],
    iconFiles: [],
    states: new Map(),
    failed: emptyFailed(),
  };
  const findings: Finding[] = [];
  const fail = (group: Group, file: string) => {
    if (!model.failed[group].includes(file)) model.failed[group].push(file);
  };

  const studioText = files[FILES.studio];
  if (studioText === undefined) {
    return {
      model,
      findings,
      fatal: { code: 'no-studio', message: `${FILES.studio} is missing; run studio init` },
    };
  }
  const studioJson = parseJson(studioText);
  if (!studioJson.ok) {
    findings.push(finding('schema', FILES.studio, studioJson.message, { line: studioJson.line }));
    fail('studio', FILES.studio);
  } else {
    const v = studioJson.value;
    if (
      typeof v === 'object' &&
      v !== null &&
      'model' in v &&
      (v as { model: unknown }).model !== 1
    ) {
      const found = JSON.stringify((v as { model: unknown }).model);
      return {
        model,
        findings,
        fatal: {
          code: 'unsupported-model',
          message: `${FILES.studio} declares model ${found}; this studio reads model 1 only`,
        },
      };
    }
    const parsed = studioSchema.safeParse(v);
    if (parsed.success) model.studio = parsed.data;
    else {
      findings.push(...schemaFindings(FILES.studio, parsed.error));
      fail('studio', FILES.studio);
    }
  }

  /** Reads one JSON file through its schema; `undefined` when it is missing or invalid. */
  const read = <T>(
    group: Group,
    file: string,
    schema: z.ZodType<T>,
    required = false,
  ): T | undefined => {
    const text = files[file];
    if (text === undefined) {
      if (required) {
        findings.push(finding('schema', file, 'required file is missing', { pointer: '' }));
        fail(group, file);
      }
      return undefined;
    }
    const json = parseJson(text);
    if (!json.ok) {
      findings.push(finding('schema', file, json.message, { line: json.line }));
      fail(group, file);
      return undefined;
    }
    const parsed = schema.safeParse(json.value);
    if (!parsed.success) {
      findings.push(...schemaFindings(file, parsed.error));
      fail(group, file);
      return undefined;
    }
    return parsed.data;
  };

  const paths = Object.keys(files).sort();

  // Tokens.
  const flattened: Record<string, Flattened> = {};
  for (const name of Object.keys(TOKEN_FILES) as TokenFileName[]) {
    const file = TOKEN_DIR + name;
    const text = files[file];
    if (text === undefined) {
      findings.push(finding('schema', file, 'required file is missing', { pointer: '' }));
      fail('tokens', file);
      continue;
    }
    const json = parseJson(text);
    if (!json.ok) {
      findings.push(finding('schema', file, json.message, { line: json.line }));
      fail('tokens', file);
      continue;
    }
    const flat = flattenTokenFile(name, json.value);
    findings.push(...flat.findings);
    if (flat.findings.length > 0) fail('tokens', file);
    else flattened[name] = flat;
    model.tokenEntries.push(...flat.entries);
  }
  if (model.failed.tokens.length === 0) {
    const set = resolveTokens(flattened);
    if (set.findings.length > 0) {
      for (const f of set.findings) {
        findings.push(f);
        fail('tokens', f.file);
      }
    } else model.tokens = set;
  }

  const entities = read('entities', FILES.entities, entitiesSchema, true);
  if (entities) model.entities = entities;

  for (const file of paths) {
    const dataM = /^design\/data\/([^/]+)\.json$/.exec(file);
    const kitM = /^design\/kit\/([^/]+)\.json$/.exec(file);
    const archetypeM = /^design\/archetypes\/([^/]+)\.json$/.exec(file);
    const pageM = /^design\/pages\/([^/]+)\/([^/]+)\.json$/.exec(file);
    const iconM = /^design\/icons\/([^/]+)\.svg$/.exec(file);
    if (dataM) {
      const entity = dataM[1] as string;
      const sets = read('data', file, dataSchema);
      if (sets) model.data[entity] = { file, sets };
    } else if (kitM) {
      const name = kitM[1] as string;
      const kit = read('kit', file, kitSchema);
      if (kit) {
        if (kit.name !== name) {
          findings.push(
            finding('schema', file, `name must be "${name}", the file's name`, {
              pointer: '/name',
            }),
          );
          fail('kit', file);
        } else model.kit[name] = { file, kit };
      }
    } else if (archetypeM) {
      const name = archetypeM[1] as string;
      const archetype = read('archetypes', file, archetypeSchema);
      if (archetype) {
        if (archetype.name !== name) {
          findings.push(
            finding('schema', file, `name must be "${name}", the file's name`, {
              pointer: '/name',
            }),
          );
          fail('archetypes', file);
        } else model.archetypes[name] = { file, archetype };
      }
    } else if (pageM) {
      const feature = pageM[1] as string;
      const id = pageM[2] as string;
      const page = read('pages', file, pageSchema);
      if (page) {
        if (page.id !== id) {
          findings.push(
            finding('schema', file, `id must be "${id}", the file's name`, { pointer: '/id' }),
          );
          fail('pages', file);
        } else model.pages.push({ id, feature, file, page });
      }
      if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(feature)) {
        findings.push(finding('schema', file, 'a feature folder is kebab-case', { pointer: '' }));
        fail('pages', file);
      }
    } else if (iconM) {
      model.iconFiles.push(iconM[1] as string);
    }
  }
  const layers = read('layers', FILES.layers, layersSchema, true);
  if (layers) model.layers = layers;
  const layout = read('layout', FILES.layout, layoutSchema, true);
  if (layout) model.layout = layout;
  const icons = read('icons', FILES.icons, iconsIndexSchema, true);
  if (icons) model.icons = icons;

  findings.push(...modelSchemaFindings(model));
  return { model, findings };
}

// ---- model-wide schema rules ------------------------------------------------------------------

/** Walks a node and its descendants with their JSON Pointers. */
export function walkNode(
  node: Node,
  pointer: string,
  visit: (node: Node, pointer: string) => void,
): void {
  visit(node, pointer);
  for (const [slot, list] of Object.entries(node.slots ?? {})) {
    walkNodes(list, `${pointer}/slots/${escapePointer(slot)}`, visit);
  }
  walkNodes(node.children ?? [], `${pointer}/children`, visit);
}

export function walkNodes(
  nodes: readonly Node[],
  base: string,
  visit: (node: Node, pointer: string) => void,
): void {
  for (const [i, node] of nodes.entries()) walkNode(node, `${base}/${i}`, visit);
}

/** The root nodes of a state's overlay, with their pointers. */
export function overlayRoots(page: Page, stateIndex: number): { node: Node; pointer: string }[] {
  const overlay = page.states[stateIndex]?.overlay;
  const base = `/states/${stateIndex}/overlay`;
  if (!overlay) return [];
  return Array.isArray(overlay)
    ? overlay.map((node, i) => ({ node, pointer: `${base}/${i}` }))
    : [{ node: overlay, pointer: base }];
}

/** Every node a page writes, tree and overlays, with its pointer. */
export function walkPage(page: Page, visit: (node: Node, pointer: string) => void): void {
  for (const [slot, list] of Object.entries(page.tree)) {
    walkNodes(list, `/tree/${escapePointer(slot)}`, visit);
  }
  page.states.forEach((_, i) => {
    for (const root of overlayRoots(page, i)) walkNode(root.node, root.pointer, visit);
  });
}

function modelSchemaFindings(model: Model): Finding[] {
  const out: Finding[] = [];
  const err = (file: string, pointer: string, message: string) =>
    out.push(finding('schema', file, message, { pointer }));

  // The global index of state ids.
  for (const entry of model.pages) {
    entry.page.states.forEach((state, index) => {
      const known = model.states.get(state.id);
      const pointer = `/states/${index}/id`;
      if (known) {
        err(
          entry.file,
          pointer,
          `state id ${state.id} is also used in ${known.file}${known.pointer}`,
        );
      } else {
        model.states.set(state.id, { page: entry.id, file: entry.file, pointer, index });
      }
    });
    // Node ids are unique in a page.
    const seen = new Map<string, string>();
    walkPage(entry.page, (node, pointer) => {
      if (node.id === undefined) return;
      const first = seen.get(node.id);
      if (first !== undefined)
        err(entry.file, `${pointer}/id`, `node id "${node.id}" is also used at ${first}`);
      else seen.set(node.id, pointer);
    });
  }

  if (model.tokens) out.push(...tokenSchemaFindings(model));
  if (model.entities && model.studio && stageAtLeast(model.studio.stage, 'kit')) {
    for (const [name, entity] of Object.entries(model.entities)) {
      for (const view of VIEW_NAMES) {
        if (entity.views[view].length === 0) {
          err(
            FILES.entities,
            pointerOf([name, 'views', view]),
            `entity view "${view}" is required from stage kit`,
          );
        }
      }
    }
  }
  return out;
}

const STAGES = ['ia', 'direction', 'kit', 'layout', 'pages'] as const;
export function stageAtLeast(stage: Studio['stage'], min: Studio['stage']): boolean {
  return STAGES.indexOf(stage) >= STAGES.indexOf(min);
}

export const REQUIRED_COLOR_ROLES = [
  'background',
  'surface',
  'surface-raised',
  'primary',
  'danger',
  'warning',
  'success',
  'info',
] as const;

/** The color roles of a model: the names under `color.`. */
export function colorRoles(model: Model, theme: 'light' | 'dark' = 'light'): string[] {
  const map = model.tokens?.[theme];
  if (!map) return [];
  return [...map.values()]
    .filter((t) => t.entry.file.endsWith(`color.${theme}.json`))
    .map((t) => t.entry.segments.slice(1).join('.'));
}

/** Rules over the token files of §2.3 that are not about one token's shape. */
function tokenSchemaFindings(model: Model): Finding[] {
  const out: Finding[] = [];
  const tokens = model.tokens as TokenSet;
  const inFile = (map: Map<string, { entry: TokenEntry; value: unknown }>, name: string) =>
    [...map.values()].filter((t) => t.entry.file.endsWith(`/${name}`));
  const err = (file: string, pointer: string, message: string) =>
    out.push(finding('schema', file, message, { pointer }));

  // Colors: flat semantic roles, same paths in both themes, required roles, opaque background.
  const themes = { light: 'color.light.json', dark: 'color.dark.json' } as const;
  const paths = {
    light: new Set(inFile(tokens.light, themes.light).map((t) => t.entry.path)),
    dark: new Set(inFile(tokens.dark, themes.dark).map((t) => t.entry.path)),
  };
  for (const theme of ['light', 'dark'] as const) {
    const file = TOKEN_DIR + themes[theme];
    const other = theme === 'light' ? 'dark' : 'light';
    for (const t of inFile(tokens[theme], themes[theme])) {
      if (t.entry.segments.length !== 2) {
        err(file, t.entry.pointer, 'a color token is a role directly under "color"');
      }
      if (!paths[other].has(t.entry.path)) {
        err(file, t.entry.pointer, `${t.entry.path} is missing from ${themes[other]}`);
      }
    }
    const roles = new Set(inFile(tokens[theme], themes[theme]).map((t) => t.entry.segments[1]));
    for (const role of REQUIRED_COLOR_ROLES) {
      if (!roles.has(role)) err(file, '/color', `required role "${role}" is missing`);
      if (!roles.has(`on-${role}`)) err(file, '/color', `required role "on-${role}" is missing`);
    }
    for (const required of ['border', 'focus']) {
      if (!roles.has(required)) err(file, '/color', `required role "${required}" is missing`);
    }
    const background = tokens[theme].get('color.background');
    const rgba = background && toRgba(background.value);
    if (rgba && rgba.a !== 1)
      err(file, `${background.entry.pointer}/$value/alpha`, '"background" is opaque');
  }

  // Size classes: the three bounds of §1 and nothing else.
  const sizeFile = `${TOKEN_DIR}size-class.json`;
  const bounds: Record<string, number> = { compact: 0, medium: 600, expanded: 840 };
  const classes = inFile(tokens.light, 'size-class.json');
  for (const t of classes) {
    const name = t.entry.segments[1] ?? '';
    if (t.entry.segments.length !== 2 || !(name in bounds)) {
      err(sizeFile, t.entry.pointer, 'size-class.json holds compact, medium and expanded only');
    } else if (dimensionPx(t.value) !== bounds[name]) {
      err(sizeFile, `${t.entry.pointer}/$value`, `the lower bound of ${name} is ${bounds[name]}px`);
    }
  }
  for (const c of SIZE_CLASSES) {
    if (!classes.some((t) => t.entry.segments[1] === c)) {
      err(sizeFile, '/size-class', `size class "${c}" is missing`);
    }
  }

  // Radius and elevation: free scales of at most 6 steps.
  for (const [name, root] of [
    ['radius.json', 'radius'],
    ['elevation.json', 'elevation'],
  ] as const) {
    const list = inFile(tokens.light, name);
    if (list.length > 6)
      err(`${TOKEN_DIR}${name}`, `/${root}`, `${root} has at most 6 steps, found ${list.length}`);
  }

  // Size: the groups of §2.3.
  const sizeGroups = ['border', 'icon', 'control', 'column'];
  for (const t of inFile(tokens.light, 'size.json')) {
    const [, group, ...rest] = t.entry.segments;
    const ok =
      (group === 'focus-ring' && rest.length === 0) ||
      (group !== undefined && sizeGroups.includes(group) && rest.length === 1);
    if (!ok) {
      err(
        `${TOKEN_DIR}size.json`,
        t.entry.pointer,
        'size.json holds size.border.<name>, size.focus-ring, size.icon.<name>, size.control.<name> and size.column.<name>',
      );
    }
  }
  return out;
}
