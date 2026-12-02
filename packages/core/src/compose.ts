import { escapePointer } from './finding.js';
import { DERIVED_SET_NAMES } from './fixtures.js';
import { FILES, type Model, overlayRoots, type PageEntry } from './model.js';
import { own } from './own.js';
import { type SizeClass, VIEW_NAMES } from './schema/common.js';
import type { DataRecord, Entity, Kit, Page, State } from './schema/files.js';
import type { Node, PropValue } from './schema/node.js';

/** A node of a composed tree (FND §1): after `when`, adaptation and `priority`. */
export interface CNode {
  /** The type drawn: the written one, or its `adapt.as` replacement. */
  type: string;
  /** The type the node was written with. */
  sourceType: string;
  variant: Record<string, string>;
  props: Record<string, PropValue>;
  slots: Record<string, CNode[]>;
  children: CNode[];
  id?: string | undefined;
  /** The state written on the node. */
  state?: string | undefined;
  origin: { file: string; pointer: string };
  /** On a `@record` node of a per-record composition: the record its view draws. */
  record?: { entity: string; data: DataRecord } | undefined;
}

export interface ComposedOverlay {
  root: CNode;
  layer: string | undefined;
  index: number;
  pointer: string;
}

/** The set a stress model keeps the original `typical` records under, for joins. */
export const JOIN_SET = '@join';

export interface ComposedZone {
  name: string;
  nodes: CNode[];
  /** The zone holds the `Slot` where the page goes. */
  hasSlot: boolean;
}

export interface ComposedState {
  base: CNode[];
  /** The layout's zones in order; empty when the layout is not composed. */
  zones: ComposedZone[];
  overlays: ComposedOverlay[];
}

export interface ComposeOptions {
  /**
   * Draw the view of each record of an `Entity` or `Collection` (a `@record` node per record, a
   * `@group` node per `groupBy` value), as the renderer does. The default draws each view once,
   * as the checks read it (FND §1).
   */
  perRecord?: boolean;
}

export type Binding = { kind: 'loading' | 'error' } | { kind: 'set'; set: string; id?: string };

export function parseBinding(value: string | undefined): Binding | undefined {
  if (value === undefined) return undefined;
  if (value === 'loading' || value === 'error') return { kind: value };
  const [set, id] = value.split('/') as [string, string | undefined];
  return id === undefined ? { kind: 'set', set } : { kind: 'set', set, id };
}

interface Env {
  model: Model;
  sizeClass: SizeClass;
  page?: Page | undefined;
  state?: State | undefined;
  inView: boolean;
  /** What a layout `Slot` stands for, at any depth. */
  pageRoot?: CNode | undefined;
  perRecord: boolean;
}

/** The records a state gives to a binding of its page. */
export function recordsOf(model: Model, page: Page, state: State, name: string): DataRecord[] {
  const def = own(page.data, name);
  const binding = parseBinding(own(state.data, name));
  if (!def || binding?.kind !== 'set') return [];
  const all = own(own(model.data, def.entity)?.sets, binding.set) ?? [];
  if (def.cardinality === 'many') return all;
  if (binding.id !== undefined) return all.filter((r) => r.id === binding.id);
  return all.slice(0, 1);
}

function isVisible(when: Node['when'], env: Env): boolean {
  if (!when) return true;
  return Object.entries(when).every(([key, expected]) => {
    let actual: string | boolean | undefined;
    if (key.startsWith('@')) {
      const binding = parseBinding(env.state ? own(env.state.data, key.slice(1)) : undefined);
      actual =
        binding === undefined ? undefined : binding.kind === 'set' ? binding.set : binding.kind;
    } else actual = env.state?.flags ? own(env.state.flags, key) : undefined;
    if (actual === undefined) return false;
    const list = Array.isArray(expected) ? expected : [expected];
    return list.some((v) => String(v) === String(actual));
  });
}

function expand(node: Node, file: string, pointer: string, env: Env): CNode | null {
  if (node.type === 'Slot' && file === FILES.layout && env.pageRoot) return env.pageRoot;
  if (!isVisible(node.when, env)) return null;
  const c: CNode = {
    type: node.type,
    sourceType: node.type,
    variant: { ...node.variant },
    props: { ...node.props },
    slots: {},
    children: [],
    id: node.id,
    state: node.state,
    origin: { file, pointer },
  };
  const list = (nodes: readonly Node[] | undefined, base: string, into: CNode[]) => {
    nodes?.forEach((n, i) => {
      const e = expand(n, file, `${base}/${i}`, env);
      if (e) into.push(e);
    });
  };
  for (const [slot, nodes] of Object.entries(node.slots ?? {})) {
    c.slots[slot] = [];
    list(nodes, `${pointer}/slots/${escapePointer(slot)}`, c.slots[slot] as CNode[]);
  }
  if ((node.type === 'Entity' || node.type === 'Collection') && !env.inView) {
    expandData(node, c, env);
  } else list(node.children, `${pointer}/children`, c.children);

  const contract = env.model.kit[node.type]?.kit;
  if (contract) adapt(c, contract, env.sizeClass);
  if (node.type === 'Section' && env.sizeClass === 'compact') gatherSecondary(c, node, env);
  return c;
}

/** Entity and Collection draw the views of their records (a Collection's view counts once). */
function expandData(node: Node, c: CNode, env: Env): void {
  const { model, page, state } = env;
  const bindName = node.props?.bind;
  if (!page || !state || typeof bindName !== 'string') return;
  const def = own(page.data, bindName);
  const entity = def && own(model.entities, def.entity);
  if (!def || !entity) return;
  const records = recordsOf(model, page, state, bindName);
  if (env.perRecord) {
    expandRecords(node, c, env, { entityName: def.entity, entity, records });
    return;
  }
  const viewOf = (name: unknown) =>
    typeof name === 'string' && (VIEW_NAMES as readonly string[]).includes(name)
      ? (name as keyof typeof entity.views)
      : undefined;
  const draw = (viewName: unknown) => {
    const view = viewOf(viewName);
    const nodes = view && entity.views[view];
    if (!nodes) return;
    nodes.forEach((n, i) => {
      const e = expand(n, FILES.entities, `/${escapePointer(def.entity)}/views/${view}/${i}`, {
        ...env,
        inView: true,
      });
      if (e) c.children.push(e);
    });
  };
  if (node.type === 'Entity') {
    if (records.length > 0) draw(node.props?.view);
    return;
  }
  const openFlag =
    typeof node.props?.open === 'string' ? state.flags?.[node.props.open] : undefined;
  const open = typeof openFlag === 'string' ? records.find((r) => r.id === openFlag) : undefined;
  if (records.some((r) => r !== open)) draw(node.props?.view);
  if (open) draw(node.props?.openView);
}

function viewNameOf(name: unknown): keyof Entity['views'] | undefined {
  return typeof name === 'string' && (VIEW_NAMES as readonly string[]).includes(name)
    ? (name as keyof Entity['views'])
    : undefined;
}

/** A `@record` node: the view of one record, expanded with that record in scope. */
function recordNode(
  env: Env,
  entityName: string,
  entity: Entity,
  record: DataRecord,
  viewName: unknown,
): CNode | undefined {
  const view = viewNameOf(viewName);
  if (!view) return undefined;
  const base = `/${escapePointer(entityName)}/views/${view}`;
  const rec: CNode = {
    type: '@record',
    sourceType: '@record',
    variant: {},
    props: {},
    slots: {},
    children: [],
    origin: { file: FILES.entities, pointer: base },
    record: { entity: entityName, data: record },
  };
  entity.views[view].forEach((n, i) => {
    const e = expand(n, FILES.entities, `${base}/${i}`, { ...env, inView: true });
    if (e) rec.children.push(e);
  });
  return rec;
}

/** The per-record drawing of an `Entity` or a `Collection` (see `ComposeOptions.perRecord`). */
function expandRecords(
  node: Node,
  c: CNode,
  env: Env,
  data: { entityName: string; entity: Entity; records: DataRecord[] },
): void {
  const { model, state } = env;
  const { entityName, entity, records } = data;
  if (node.type === 'Entity') {
    const first = records[0];
    const rec = first && recordNode(env, entityName, entity, first, node.props?.view);
    if (rec) c.children.push(rec);
    return;
  }
  const openFlag =
    typeof node.props?.open === 'string' ? state?.flags?.[node.props.open] : undefined;
  const items = (list: DataRecord[], into: CNode[]) => {
    for (const record of list) {
      const isOpen = typeof openFlag === 'string' && record.id === openFlag;
      const rec = recordNode(
        env,
        entityName,
        entity,
        record,
        isOpen ? node.props?.openView : node.props?.view,
      );
      if (rec) into.push(rec);
    }
  };
  const groupBy = typeof node.props?.groupBy === 'string' ? node.props.groupBy : undefined;
  const field = groupBy === undefined ? undefined : own(entity.fields, groupBy);
  if (groupBy === undefined || !field?.ref) {
    items(records, c.children);
    return;
  }
  const target = own(model.entities, field.ref);
  const bindName = String(node.props?.bind);
  const set = parseBinding(own(state?.data, bindName));
  const setName = set?.kind === 'set' ? set.set : 'typical';
  const targetSets = own(model.data, field.ref)?.sets;
  // A `key` of a derived set keeps the values of `typical` (FND §2.4), so it joins to `typical`
  // records; under a stress set the original ones are kept apart (`JOIN_SET`).
  const derived =
    setName === 'typical' || (DERIVED_SET_NAMES as readonly string[]).includes(setName);
  const targets =
    (derived ? own(targetSets, JOIN_SET) : undefined) ??
    own(targetSets, derived ? 'typical' : setName) ??
    own(targetSets, 'typical') ??
    [];
  const groups = new Map<string, DataRecord[]>();
  for (const record of records) {
    const key = String(record[groupBy]);
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  for (const [key, list] of groups) {
    const group: CNode = {
      type: '@group',
      sourceType: '@group',
      variant: {},
      props: { key },
      slots: {},
      children: [],
      origin: c.origin,
    };
    const header = targets.find((r) => r.id === key);
    const headerNode = header && target && recordNode(env, field.ref, target, header, 'header');
    if (headerNode) group.slots.header = [headerNode];
    items(list, group.children);
    c.children.push(group);
  }
}

function adapt(c: CNode, contract: Kit, sizeClass: SizeClass): void {
  const a = contract.adapt[sizeClass];
  if (!a) return;
  if (a.as) {
    c.type = a.as;
    c.variant = {};
  }
  if (a.variant) c.variant = { ...c.variant, ...a.variant };
  const overflow = a.overflow;
  const slot = overflow && own(c.slots, overflow.slot);
  if (overflow && slot && slot.length > overflow.keep) {
    const rest = slot.splice(overflow.keep);
    slot.push({
      type: overflow.into,
      sourceType: overflow.into,
      variant: {},
      props: {},
      slots: {},
      children: rest,
      origin: c.origin,
    });
  }
}

/** At compact, the secondary nodes of a Section leave the flow, behind one disclosure. */
function gatherSecondary(c: CNode, node: Node, env: Env): void {
  const written = node.children ?? [];
  const secondary = c.children.filter((child) => {
    const source =
      written.find((w) => w.id !== undefined && w.id === child.id) ??
      written[c.children.indexOf(child)];
    return source?.priority === 'secondary';
  });
  if (secondary.length === 0) return;
  c.children = c.children.filter((x) => !secondary.includes(x));
  c.children.push({
    type: '@disclosure',
    sourceType: '@disclosure',
    variant: {},
    props: { label: env.model.studio?.copy.more ?? 'More' },
    slots: {},
    children: secondary,
    origin: c.origin,
  });
}

/** The layer of a composed overlay root, after `adapt.as`. */
export function layerOf(model: Model, c: CNode): string | undefined {
  return model.kit[c.type]?.kit.layer;
}

/** Composes one state of a page at a size class, or the layout alone when `entry` is undefined. */
export function composeState(
  model: Model,
  entry: PageEntry | undefined,
  stateIndex: number,
  sizeClass: SizeClass,
  withLayout = true,
  options: ComposeOptions = {},
): ComposedState {
  const layout = model.layout;
  const page = entry?.page;
  const state: State | undefined = page?.states[stateIndex];
  const env: Env = {
    model,
    sizeClass,
    page,
    state,
    inView: false,
    perRecord: options.perRecord === true,
  };
  const pageRoot: CNode = {
    type: `@page`,
    sourceType: '@page',
    variant: {},
    props: {},
    slots: {},
    children: [],
    origin: { file: entry?.file ?? FILES.layout, pointer: '' },
  };
  env.pageRoot = pageRoot;
  if (page && entry) {
    const archetype = model.archetypes[page.archetype]?.archetype;
    let dropped: string | undefined;
    if (
      archetype?.adapt[sizeClass]?.panes === 1 &&
      'list' in archetype.slots &&
      'detail' in archetype.slots
    ) {
      const selected = state && recordsOf(model, page, state, 'selected').length > 0;
      dropped = selected ? 'list' : 'detail';
    }
    for (const [slot, nodes] of Object.entries(page.tree)) {
      if (slot === dropped) continue;
      pageRoot.slots[slot] = [];
      nodes.forEach((n, i) => {
        const e = expand(n, entry.file, `/tree/${escapePointer(slot)}/${i}`, env);
        if (e) (pageRoot.slots[slot] as CNode[]).push(e);
      });
    }
  }
  const base: CNode[] = [];
  const zones: ComposedZone[] = [];
  if (layout && withLayout) {
    for (const [zone, nodes] of Object.entries(layout.zones)) {
      const composed: CNode[] = [];
      for (const [i, n] of nodes.entries()) {
        const e = expand(n, FILES.layout, `/zones/${escapePointer(zone)}/${i}`, env);
        if (e) composed.push(e);
      }
      base.push(...composed);
      zones.push({ name: zone, nodes: composed, hasSlot: nodes.some(holdsSlot) });
    }
  } else base.push(pageRoot);

  const overlays: ComposedOverlay[] = [];
  if (page && entry) {
    overlayRoots(page, stateIndex).forEach(({ node, pointer }, index) => {
      const root = expand(node, entry.file, pointer, env);
      if (root) overlays.push({ root, layer: layerOf(model, root), index, pointer });
    });
  }
  return { base, zones, overlays };
}

function holdsSlot(node: Node): boolean {
  return (
    node.type === 'Slot' ||
    Object.values(node.slots ?? {}).some((list) => list.some(holdsSlot)) ||
    (node.children ?? []).some(holdsSlot)
  );
}

/** Visits a composed tree depth first, with the ancestors of each node. */
export function walkComposed(
  nodes: readonly CNode[],
  visit: (node: CNode, ancestors: readonly CNode[]) => void,
  ancestors: readonly CNode[] = [],
): void {
  for (const node of nodes) {
    visit(node, ancestors);
    const next = [...ancestors, node];
    for (const list of Object.values(node.slots)) walkComposed(list, visit, next);
    walkComposed(node.children, visit, next);
  }
}
