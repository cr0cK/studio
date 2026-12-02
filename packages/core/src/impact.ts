import { parseFrontMatter } from './checks/docs.js';
import { moduleSpecifiers } from './checks/kit-source.js';
import { type CNode, composeState, layerOf, walkComposed } from './compose.js';
import { type Model, type PageEntry, walkNodes } from './model.js';
import { own } from './own.js';
import { PRIMITIVES, SIZE_CLASSES } from './schema/common.js';
import type { Node } from './schema/node.js';

/** What a page, or the layout, draws (FND §5 "Impact"). */
interface Uses {
  components: Set<string>;
  entities: Set<string>;
  icons: Set<string>;
  layers: Set<string>;
}

const emptyUses = (): Uses => ({
  components: new Set(),
  entities: new Set(),
  icons: new Set(),
  layers: new Set(),
});

export interface ImpactTarget {
  /** What the target names: a component, token, entity, archetype, pattern, layout or file. */
  kinds: string[];
  /** The ids of the pages that use it, sorted. */
  pages: string[];
}

const PRIMITIVE_NAMES: readonly string[] = [...PRIMITIVES, 'Slot'];

/** Everything every page reads, whatever it draws. */
const GLOBAL_FILE =
  /^design\/(studio\.json|layers\.json|icons\/index\.json|layout\/.+|fonts\/.+|tokens\/(color\.(light|dark)|space|size|type|size-class)\.json)$/;
/** Files that change no drawing. */
const INERT_FILE =
  /^design\/(DESIGN\.md|IA\.md|\.gitignore|extract\/.+|\.studio\/.+|\.render\/.+|\.export\/.+)$/;

class Reach {
  private readonly pages = new Map<string, Uses>();
  private readonly layout = emptyUses();
  /** `design/kit/web/<file>` to the components that import it, directly or not. */
  private readonly importers = new Map<string, Set<string>>();

  constructor(readonly model: Model) {
    for (const entry of model.pages) this.pages.set(entry.id, this.pageUses(entry));
    this.collect(this.layout, composeLayout(model));
    this.mapImports();
  }

  get all(): string[] {
    return this.model.pages.map((p) => p.id).sort();
  }

  private addComponent(uses: Uses, name: string): void {
    if (uses.components.has(name) || PRIMITIVE_NAMES.includes(name) || name.startsWith('@')) return;
    uses.components.add(name);
    const contract = own(this.model.kit, name)?.kit;
    if (!contract) return;
    for (const adapt of Object.values(contract.adapt)) {
      if (adapt?.as) this.addComponent(uses, adapt.as);
      if (adapt?.overflow) this.addComponent(uses, adapt.overflow.into);
    }
  }

  private addNode(uses: Uses, node: Node): void {
    this.addComponent(uses, node.type);
    const contract = own(this.model.kit, node.type)?.kit;
    for (const [name, value] of Object.entries(node.props ?? {})) {
      if (typeof value !== 'string') continue;
      if (node.type === 'Icon' && name === 'name') uses.icons.add(value);
      else if (contract?.props[name]?.type === 'icon') uses.icons.add(value);
    }
  }

  /** The entity of a binding, with the entity a `groupBy` field joins. */
  private addEntity(uses: Uses, name: string): void {
    if (uses.entities.has(name)) return;
    uses.entities.add(name);
    const entity = own(this.model.entities, name);
    if (!entity) return;
    for (const field of Object.values(entity.fields))
      if (field.ref) this.addEntity(uses, field.ref);
    for (const view of Object.values(entity.views)) {
      walkNodes(view, '', (node) => {
        this.addNode(uses, node);
        // An icon name bound to a field is any value of that field in the entity's data.
        const contract = own(this.model.kit, node.type)?.kit;
        for (const [prop, value] of Object.entries(node.props ?? {})) {
          const isIcon =
            (node.type === 'Icon' && prop === 'name') || contract?.props[prop]?.type === 'icon';
          if (!isIcon || !value || typeof value !== 'object' || !('bind' in value)) continue;
          for (const records of Object.values(own(this.model.data, name)?.sets ?? {})) {
            for (const record of records) {
              const icon = record[String(value.bind)];
              if (typeof icon === 'string') uses.icons.add(icon);
            }
          }
        }
      });
    }
  }

  private collect(uses: Uses, composed: CNode[][]): void {
    for (const roots of composed) {
      walkComposed(roots, (c) => {
        this.addComponent(uses, c.type);
        this.addComponent(uses, c.sourceType);
        const contract = own(this.model.kit, c.type)?.kit;
        for (const [name, value] of Object.entries(c.props)) {
          if (typeof value !== 'string') continue;
          if (c.type === 'Icon' && name === 'name') uses.icons.add(value);
          else if (contract?.props[name]?.type === 'icon') uses.icons.add(value);
        }
        const layer = layerOf(this.model, c);
        if (layer) uses.layers.add(layer);
      });
    }
  }

  private pageUses(entry: PageEntry): Uses {
    const uses = emptyUses();
    const composed: CNode[][] = [];
    entry.page.states.forEach((_, index) => {
      for (const sizeClass of SIZE_CLASSES) {
        const state = composeState(this.model, entry, index, sizeClass, false);
        composed.push(
          state.base,
          state.overlays.map((o) => o.root),
        );
        // An overlay root's layer is the one that stacks it.
        for (const overlay of state.overlays) if (overlay.layer) uses.layers.add(overlay.layer);
      }
    });
    this.collect(uses, composed);
    for (const binding of Object.values(entry.page.data)) this.addEntity(uses, binding.entity);
    return uses;
  }

  private mapImports(): void {
    const imports = kitImportGraph(this.model.files);
    for (const name of Object.keys(this.model.kit)) {
      const seen = new Set<string>();
      const stack = [`design/kit/web/${name}.tsx`, `design/kit/web/${name}.css`];
      while (stack.length > 0) {
        const file = stack.pop() as string;
        for (const dep of imports.get(file) ?? []) {
          if (seen.has(dep)) continue;
          seen.add(dep);
          stack.push(dep);
          const set = this.importers.get(dep) ?? new Set();
          set.add(name);
          this.importers.set(dep, set);
        }
      }
    }
  }

  private pagesWhere(test: (uses: Uses) => boolean): string[] {
    if (test(this.layout)) return this.all;
    return this.model.pages.filter((p) => test(this.pages.get(p.id) as Uses)).map((p) => p.id);
  }

  component(name: string): string[] {
    return this.pagesWhere((u) => u.components.has(name));
  }
  entity(name: string): string[] {
    return this.pagesWhere((u) => u.entities.has(name));
  }
  icon(name: string): string[] {
    return this.pagesWhere((u) => u.icons.has(name));
  }
  archetype(name: string): string[] {
    return this.model.pages.filter((p) => p.page.archetype === name).map((p) => p.id);
  }

  /** A token reaches the components whose contract lists it and the pages of the layers it lifts. */
  token(path: string): string[] {
    const entry = this.model.tokenEntries.find((t) => t.path === path);
    if (!entry) return [];
    // Color, space, size and type are read by every page; radius and elevation by what lists them.
    if (!['radius', 'elevation'].includes(entry.segments[0] as string)) return this.all;
    const out = new Set<string>();
    for (const [name, { kit }] of Object.entries(this.model.kit)) {
      if (kit.tokens.includes(path)) for (const id of this.component(name)) out.add(id);
    }
    for (const layer of this.model.layers?.layers ?? []) {
      if (layer.elevation === path) for (const id of this.layer(layer.name)) out.add(id);
    }
    return [...out].sort();
  }

  layer(name: string): string[] {
    return this.pagesWhere((u) => u.layers.has(name));
  }

  pattern(name: string): string[] {
    const text = this.model.files[`design/patterns/${name}.md`];
    if (text === undefined) return [];
    const fm = parseFrontMatter(text);
    const component = 'data' in fm ? fm.data.component : undefined;
    return typeof component === 'string' ? this.component(component) : [];
  }

  file(path: string): string[] {
    if (INERT_FILE.test(path) || !path.startsWith('design/')) return [];
    if (GLOBAL_FILE.test(path)) return this.all;
    const rules: [RegExp, (name: string) => string[]][] = [
      [/^design\/pages\/[^/]+\/([^/]+)\.json$/, (id) => (this.pageIds().has(id) ? [id] : [])],
      [/^design\/tokens\/(radius|elevation)\.json$/, () => this.tokenFile(path)],
      [/^design\/entities\.json$/, () => this.pagesWhere((u) => u.entities.size > 0)],
      [/^design\/data\/([^/]+)\.json$/, (name) => this.entity(name)],
      [
        /^design\/kit\/web\/([A-Z][A-Za-z0-9]*)\.(?:tsx|css)$/,
        // A PascalCase file with no contract is a helper: its importers are the components.
        (name) =>
          [
            ...new Set([
              ...(own(this.model.kit, name) ? this.component(name) : []),
              ...this.importedBy(path),
            ]),
          ].sort(),
      ],
      [/^design\/kit\/web\/.+$/, () => this.importedBy(path)],
      [/^design\/kit\/([^/]+)\.json$/, (name) => this.component(name)],
      [/^design\/icons\/([^/]+)\.svg$/, (name) => this.icon(name)],
      [/^design\/archetypes\/([^/]+)\.json$/, (name) => this.archetype(name)],
      [/^design\/patterns\/([^/]+)\.md$/, (name) => this.pattern(name)],
    ];
    for (const [re, reach] of rules) {
      const m = re.exec(path);
      if (m) return reach(m[1] as string);
    }
    // A file this version does not know reaches every page, never none.
    return this.all;
  }

  private pageIds(): Set<string> {
    return new Set(this.model.pages.map((p) => p.id));
  }

  private tokenFile(path: string): string[] {
    const out = new Set<string>();
    for (const t of this.model.tokenEntries) {
      if (t.file === path) for (const id of this.token(t.path)) out.add(id);
    }
    return [...out].sort();
  }

  private importedBy(path: string): string[] {
    const out = new Set<string>();
    for (const name of this.importers.get(path) ?? []) {
      for (const id of this.component(name)) out.add(id);
    }
    return [...out].sort();
  }
}

/**
 * The relative imports of each file of `design/kit/web/` (`.ts`, `.tsx`, `.css`), each resolved to
 * a file of that directory. Source files are parsed as the kit check parses them; a stylesheet
 * has `@import`.
 */
export function kitImportGraph(modelFiles: Record<string, string>): Map<string, string[]> {
  const files = Object.keys(modelFiles).filter((f) => /^design\/kit\/web\/.+\.(tsx?|css)$/.test(f));
  const imports = new Map<string, string[]>();
  for (const file of files) {
    const found: string[] = [];
    const text = modelFiles[file] ?? '';
    const specs = file.endsWith('.css')
      ? [
          ...text
            .replace(/\/\*[\s\S]*?\*\//g, (c) => ' '.repeat(c.length))
            .matchAll(/@import\s*(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^'"\s)]+))/g),
        ].map((m) => (m[1] ?? m[2] ?? m[3]) as string)
      : moduleSpecifiers(file, text);
    for (const spec of specs) {
      if (!/^\.{1,2}\//.test(spec)) continue;
      const target = resolveRelative(file, spec, files);
      if (target) found.push(target);
    }
    imports.set(file, found);
  }
  return imports;
}

function composeLayout(model: Model): CNode[][] {
  if (!model.layout) return [];
  const out: CNode[][] = [];
  for (const sizeClass of SIZE_CLASSES) {
    const state = composeState(model, undefined, 0, sizeClass, true);
    out.push(state.base);
  }
  return out;
}

/** Resolves a relative import of a kit file to a file of `design/kit/web/`. */
function resolveRelative(from: string, spec: string, files: string[]): string | undefined {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  const base = parts.join('/');
  const candidates = [
    base,
    base.replace(/\.js$/, ''),
    `${base.replace(/\.js$/, '')}.tsx`,
    `${base.replace(/\.js$/, '')}.ts`,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.css`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base.replace(/\.js$/, '')}/index.tsx`,
    `${base.replace(/\.js$/, '')}/index.ts`,
  ];
  return candidates.find((c) => files.includes(c));
}

const cache = new WeakMap<Model, Reach>();
const reachOf = (model: Model): Reach => {
  let reach = cache.get(model);
  if (!reach) {
    reach = new Reach(model);
    cache.set(model, reach);
  }
  return reach;
};

/**
 * The pages that use a target (FND §5): a component, token path, entity, archetype, pattern,
 * layout, or a file under `design/`. A name that is several of those is all of them.
 */
export function impactOf(model: Model, target: string): ImpactTarget {
  const reach = reachOf(model);
  const kinds: string[] = [];
  const pages = new Set<string>();
  const add = (kind: string, ids: string[]) => {
    kinds.push(kind);
    for (const id of ids) pages.add(id);
  };
  if (target.startsWith('design/')) {
    add('file', reach.file(target));
    return { kinds, pages: [...pages].sort() };
  }
  if (own(model.kit, target)) add('component', reach.component(target));
  if (model.tokenEntries.some((t) => t.path === target)) add('token', reach.token(target));
  if (own(model.entities, target)) add('entity', reach.entity(target));
  if (own(model.archetypes, target)) add('archetype', reach.archetype(target));
  if (target === 'layout') add('layout', reach.all);
  if (`design/patterns/${target}.md` in model.files) add('pattern', reach.pattern(target));
  return { kinds, pages: [...pages].sort() };
}

/** The pages that use any of these files, read on `model`. */
export function impactOfFiles(model: Model, files: readonly string[]): string[] {
  const reach = reachOf(model);
  const pages = new Set<string>();
  for (const file of files) for (const id of reach.file(file)) pages.add(id);
  return [...pages].sort();
}
