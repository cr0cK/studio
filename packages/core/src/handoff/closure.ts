import { PATTERN_FAMILIES, parseFrontMatter } from '../checks/docs.js';
import { DERIVED_SET_NAMES } from '../fixtures.js';
import { kitImportGraph } from '../impact.js';
import { type Model, type PageEntry, walkNodes, walkPage } from '../model.js';
import { own } from '../own.js';
import { PRIMITIVES } from '../schema/common.js';
import type { Node } from '../schema/node.js';

/** What a feature's bundle holds besides the files copied whole (HOF §2 "The closure"). */
export interface Closure {
  pages: PageEntry[];
  /** The components, sorted. */
  components: string[];
  /** The entities, sorted. */
  entities: string[];
  icons: string[];
  /** Files of `design/kit/web/` the components' implementations import, with their own. */
  kitFiles: string[];
  /** The patterns the bundle holds, as file names under `design/patterns/`. */
  patterns: string[];
  archetypes: string[];
  /** The fixture sets to bundle, by entity: `typical` and each set a state names. */
  sets: Record<string, string[]>;
  /** A set a state names for an entity whose data file does not hold it. */
  missingSets: { entity: string; set: string; page: string; state: string }[];
}

const NOT_COMPONENT: readonly string[] = [...PRIMITIVES, 'Slot'];

/** The set a binding value names, or undefined for `loading` and `error`. */
function setOf(value: string): string | undefined {
  if (value === 'loading' || value === 'error') return undefined;
  return value.split('/')[0];
}

/** The closure of a feature (HOF §2): everything its pages, states, overlays and layout draw. */
export function closureOf(model: Model, feature: string): Closure {
  return collect(
    model,
    model.pages.filter((p) => p.feature === feature),
    true,
  );
}

/** What one page of a feature draws, without the layout. */
export function pageClosure(model: Model, page: PageEntry): Closure {
  return collect(model, [page], false);
}

function collect(model: Model, pages: PageEntry[], withLayout: boolean): Closure {
  const components = new Set<string>();
  const entities = new Set<string>();
  const icons = new Set<string>();
  // Entity-view icon props bound to a field: the values of that field in the bundled sets.
  const boundIcons: { entity: string; field: string }[] = [];

  const addIcon = (value: unknown) => {
    if (typeof value === 'string') icons.add(value);
  };

  const addNode = (node: Node, page: PageEntry | undefined, entity: string | undefined) => {
    addComponent(node.type);
    const contract = own(model.kit, node.type)?.kit;
    for (const [name, value] of Object.entries(node.props ?? {})) {
      const isIcon =
        (node.type === 'Icon' && name === 'name') || contract?.props[name]?.type === 'icon';
      if (!isIcon) continue;
      if (typeof value === 'object' && value !== null && 'bind' in value) {
        if (entity !== undefined) boundIcons.push({ entity, field: value.bind });
      } else addIcon(value);
    }
    if (node.type === 'Entity' || node.type === 'Collection') {
      const bind = node.props?.bind;
      const binding = page && typeof bind === 'string' ? own(page.page.data, bind) : undefined;
      if (binding) addEntity(binding.entity);
    }
  };

  const addNodes = (
    nodes: readonly Node[],
    page: PageEntry | undefined,
    entity: string | undefined,
  ) => walkNodes(nodes, '', (node) => addNode(node, page, entity));

  function addComponent(name: string): void {
    if (components.has(name) || NOT_COMPONENT.includes(name) || name.startsWith('@')) return;
    const contract = own(model.kit, name)?.kit;
    if (!contract) return;
    components.add(name);
    for (const adapt of Object.values(contract.adapt)) {
      if (adapt?.as) addComponent(adapt.as);
      if (adapt?.overflow) addComponent(adapt.overflow.into);
    }
    for (const example of contract.examples ?? []) {
      const pseudo: Node = { type: name, props: example.props as Node['props'] };
      addNode(pseudo, undefined, undefined);
      for (const list of Object.values(example.slots ?? {})) addNodes(list, undefined, undefined);
    }
  }

  function addEntity(name: string): void {
    if (entities.has(name)) return;
    const entity = own(model.entities, name);
    if (!entity) return;
    entities.add(name);
    addIcon(entity.icon);
    for (const field of Object.values(entity.fields)) if (field.ref) addEntity(field.ref);
    for (const view of Object.values(entity.views)) addNodes(view, undefined, name);
  }

  for (const entry of pages) {
    walkPage(entry.page, (node) => addNode(node, entry, undefined));
    // A binding the page declares is a reference to its entity, drawn or only read by a `when`.
    for (const binding of Object.values(entry.page.data)) addEntity(binding.entity);
  }
  if (withLayout) {
    for (const nodes of Object.values(model.layout?.zones ?? {})) {
      addNodes(nodes, undefined, undefined);
    }
    for (const item of model.layout?.navigation ?? []) addIcon(item.icon);
  }

  // The fixture sets: `typical`, and each set a state names for a binding of an entity.
  const sets: Record<string, string[]> = {};
  const missingSets: Closure['missingSets'] = [];
  for (const name of entities) sets[name] = ['typical'];
  for (const entry of pages) {
    for (const state of entry.page.states) {
      for (const [bindName, value] of Object.entries(state.data)) {
        const binding = own(entry.page.data, bindName);
        const set = setOf(value);
        if (!binding || set === undefined || !entities.has(binding.entity)) continue;
        const list = sets[binding.entity] as string[];
        if (!list.includes(set)) list.push(set);
        if (!own(own(model.data, binding.entity)?.sets, set)) {
          missingSets.push({ entity: binding.entity, set, page: entry.id, state: state.id });
        }
      }
    }
  }
  // A grouped collection joins the records of a custom set to the same set of the entity a `key`
  // points to (compose.ts); that set travels with it, and so on down the references.
  const custom = (set: string) =>
    set !== 'typical' && !(DERIVED_SET_NAMES as readonly string[]).includes(set);
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of entities) {
      for (const set of [...(sets[name] ?? [])].filter(custom)) {
        for (const field of Object.values(own(model.entities, name)?.fields ?? {})) {
          const target = field.ref;
          if (target === undefined || !entities.has(target)) continue;
          const list = sets[target] as string[];
          if (!list.includes(set) && own(own(model.data, target)?.sets, set)) {
            list.push(set);
            changed = true;
          }
        }
      }
    }
  }
  for (const { entity, field } of boundIcons) {
    if (!entities.has(entity)) continue;
    for (const set of sets[entity] ?? []) {
      for (const record of own(own(model.data, entity)?.sets, set) ?? []) addIcon(record[field]);
    }
  }

  // The implementations: each component's files, and what they import, recursively.
  const imports = kitImportGraph(model.files);
  const kitFiles = new Set<string>();
  const stack = [...components].flatMap((name) => [
    `design/kit/web/${name}.tsx`,
    `design/kit/web/${name}.css`,
  ]);
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (kitFiles.has(file) || !(file in model.files)) continue;
    kitFiles.add(file);
    stack.push(...(imports.get(file) ?? []));
  }

  // The patterns of the components, and every family file.
  const patterns: string[] = [];
  for (const file of Object.keys(model.files).sort()) {
    const m = /^design\/patterns\/([^/]+\.md)$/.exec(file);
    if (!m) continue;
    const name = (m[1] as string).replace(/\.md$/, '');
    const fm = parseFrontMatter(model.files[file] as string);
    const component = 'data' in fm ? fm.data.component : undefined;
    if (
      PATTERN_FAMILIES.includes(name) ||
      (typeof component === 'string' && components.has(component))
    ) {
      patterns.push(m[1] as string);
    }
  }

  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    pages,
    components: [...components].sort(byName),
    entities: [...entities].sort(byName),
    icons: [...icons].sort(byName),
    kitFiles: [...kitFiles].sort(byName),
    patterns,
    archetypes: [...new Set(pages.map((p) => p.page.archetype))].sort(byName),
    sets,
    missingSets,
  };
}
