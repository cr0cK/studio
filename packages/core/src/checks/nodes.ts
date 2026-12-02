import { type Finding, finding } from '../finding.js';
import { type Model, walkNode } from '../model.js';
import { own } from '../own.js';
import { TYPE_ROLES, VIEW_NAMES } from '../schema/common.js';
import type { Entity, Page } from '../schema/files.js';
import { isAction, type Node } from '../schema/node.js';

/** Where a node tree is read: a page, the layout, or one entity's views. */
export interface NodeScope {
  file: string;
  page?: Page | undefined;
  entity?: { name: string; entity: Entity } | undefined;
  layout?: boolean;
  /** Whether action targets (state ids) are resolved. */
  targets: boolean;
}

const ALIGN = ['start', 'center', 'end', 'stretch'];

interface PrimitiveSpec {
  required: string[];
  props: string[];
}
const PRIMITIVE_SPECS: Record<string, PrimitiveSpec> = {
  Stack: { required: [], props: ['gap', 'align', 'wrap'] },
  Inline: { required: [], props: ['gap', 'align', 'wrap'] },
  Grid: { required: [], props: ['gap', 'minColumn'] },
  Section: { required: ['title'], props: ['title'] },
  Text: { required: ['role', 'text'], props: ['role', 'text'] },
  Icon: { required: ['name'], props: ['name'] },
  Entity: { required: ['bind', 'view'], props: ['bind', 'view'] },
  Collection: {
    required: ['bind', 'view'],
    props: ['bind', 'view', 'layout', 'groupBy', 'open', 'openView'],
  },
};

/** The roots of a list of nodes under a pointer. */
export function listRoots(nodes: readonly Node[], base: string): { node: Node; pointer: string }[] {
  return nodes.map((node, i) => ({ node, pointer: `${base}/${i}` }));
}

/** `unknown-ref` and the contract `schema` findings of the nodes of one tree. */
export function nodeFindings(
  model: Model,
  roots: readonly { node: Node; pointer: string }[],
  scope: NodeScope,
): Finding[] {
  const out: Finding[] = [];
  const ref = (pointer: string, message: string) =>
    out.push(finding('unknown-ref', scope.file, message, { pointer }));
  const schema = (pointer: string, message: string) =>
    out.push(finding('schema', scope.file, message, { pointer }));
  const icons = new Set(Object.keys(model.icons ?? {}));
  const paths = new Set(model.tokenEntries.map((t) => t.path));
  const pathPrefixed = (prefix: string, path: string) => paths.has(path) && path.startsWith(prefix);

  const visit = (node: Node, pointer: string) => {
    const spec = own(PRIMITIVE_SPECS, node.type);
    const contract = own(model.kit, node.type)?.kit;
    const isSlot = node.type === 'Slot' && scope.layout === true;
    if (!spec && !contract && !isSlot) {
      ref(`${pointer}/type`, `"${node.type}" is neither a primitive nor a kit component`);
      return;
    }
    for (const key of Object.keys(node.when ?? {})) {
      if (key.startsWith('@') && !own(scope.page?.data, key.slice(1))) {
        ref(`${pointer}/when/${key}`, `${key.slice(1)} is not a binding of the page`);
      }
    }
    for (const [name, value] of Object.entries(node.props ?? {})) {
      const at = `${pointer}/props/${name}`;
      if (isAction(value)) {
        if (!scope.targets) continue;
        for (const key of ['to', 'confirm'] as const) {
          const target = value[key];
          if (target !== undefined && !model.states.has(target)) {
            ref(`${at}/${key}`, `${key} names the state ${target}, which does not exist`);
          }
        }
      } else if (
        typeof value === 'object' &&
        scope.entity &&
        !(value.bind in scope.entity.entity.fields)
      ) {
        ref(`${at}/bind`, `${value.bind} is not a field of ${scope.entity.name}`);
      }
    }
    if (isSlot) return;
    if (spec) primitive(node, pointer, spec);
    if (contract) component(node, pointer, contract);
  };

  const strProp = (node: Node, name: string) => {
    const v = node.props ? own(node.props, name) : undefined;
    return typeof v === 'string' ? v : undefined;
  };

  const primitive = (node: Node, pointer: string, spec: PrimitiveSpec) => {
    if (node.slots) schema(`${pointer}/slots`, `${node.type} has no slots`);
    for (const name of Object.keys(node.props ?? {})) {
      if (!spec.props.includes(name)) {
        schema(`${pointer}/props/${name}`, `${node.type} has no prop "${name}"`);
      }
    }
    for (const name of spec.required) {
      if ((node.props ? own(node.props, name) : undefined) === undefined)
        schema(`${pointer}/props`, `${node.type} needs "${name}"`);
    }
    const at = (name: string) => `${pointer}/props/${name}`;
    const gap = strProp(node, 'gap');
    if (gap !== undefined && !pathPrefixed('space.', gap))
      ref(at('gap'), `${gap} is not a space token`);
    const column = strProp(node, 'minColumn');
    if (column !== undefined && !pathPrefixed('size.column.', column)) {
      ref(at('minColumn'), `${column} is not a size.column token`);
    }
    const align = strProp(node, 'align');
    if (align !== undefined && !ALIGN.includes(align))
      schema(at('align'), `align is one of ${ALIGN.join(', ')}`);
    if (node.props?.wrap !== undefined && typeof node.props.wrap !== 'boolean')
      schema(at('wrap'), 'wrap is a boolean');
    const role = strProp(node, 'role');
    if (role !== undefined && !(TYPE_ROLES as readonly string[]).includes(role)) {
      ref(at('role'), `${role} is not a type role`);
    }
    const icon = strProp(node, 'name');
    if (node.type === 'Icon' && icon !== undefined && !icons.has(icon))
      ref(at('name'), `icon ${icon} does not exist`);
    for (const key of ['view', 'openView']) {
      const v = strProp(node, key);
      if (v !== undefined && !(VIEW_NAMES as readonly string[]).includes(v)) {
        ref(at(key), `${v} is not a view (${VIEW_NAMES.join(', ')})`);
      }
    }
    const layout = strProp(node, 'layout');
    if (layout !== undefined && !['stack', 'grid'].includes(layout))
      schema(at('layout'), 'layout is stack or grid');
    if (node.type === 'Entity' || node.type === 'Collection') {
      if (scope.entity) {
        schema(pointer, 'an entity view draws fields, not Entity or Collection');
        return;
      }
      const bind = strProp(node, 'bind');
      const def = bind === undefined ? undefined : own(scope.page?.data, bind);
      if (bind !== undefined && !def) ref(at('bind'), `${bind} is not a binding of the page`);
      if (def) {
        const want = node.type === 'Entity' ? 'one' : 'many';
        if (def.cardinality !== want)
          schema(at('bind'), `${node.type} binds a ${want} binding; ${bind} is ${def.cardinality}`);
        const groupBy = strProp(node, 'groupBy');
        const field =
          groupBy === undefined ? undefined : own(own(model.entities, def.entity)?.fields, groupBy);
        if (groupBy !== undefined && !(field?.key && field.ref)) {
          ref(at('groupBy'), `${groupBy} is not a key field with a ref of ${def.entity}`);
        }
      }
    }
  };

  const component = (
    node: Node,
    pointer: string,
    contract: NonNullable<Model['kit'][string]>['kit'],
  ) => {
    if (node.children) schema(`${pointer}/children`, `${node.type} takes slots, not children`);
    for (const [axis, value] of Object.entries(node.variant ?? {})) {
      const values = own(contract.variants, axis);
      if (!values) ref(`${pointer}/variant/${axis}`, `${node.type} has no variant axis "${axis}"`);
      else if (!values.includes(value))
        ref(`${pointer}/variant/${axis}`, `${node.type} has no ${axis} "${value}"`);
    }
    if (node.state !== undefined && !contract.states.includes(node.state)) {
      ref(`${pointer}/state`, `${node.type} has no state "${node.state}"`);
    }
    for (const [name, value] of Object.entries(node.props ?? {})) {
      const def = own(contract.props, name);
      const at = `${pointer}/props/${name}`;
      if (!def) {
        schema(at, `${node.type} has no prop "${name}"`);
        continue;
      }
      if (typeof value === 'object' && !isAction(value)) continue; // a view binding
      const t = def.type;
      if (Array.isArray(t)) {
        if (typeof value !== 'string' || !t.includes(value))
          schema(at, `${name} is one of ${t.join(', ')}`);
      } else if (t === 'action') {
        if (!isAction(value)) schema(at, `${name} is an action`);
      } else if (t === 'icon') {
        if (typeof value !== 'string') schema(at, `${name} is an icon name`);
        else if (!icons.has(value)) ref(at, `icon ${value} does not exist`);
      } else if (typeof value !== t) schema(at, `${name} is a ${t}`);
    }
    for (const [name, def] of Object.entries(contract.props)) {
      if (def.required && (node.props ? own(node.props, name) : undefined) === undefined)
        schema(`${pointer}/props`, `${node.type} needs "${name}"`);
    }
    for (const [slot, def] of Object.entries(contract.slots)) {
      const list = (node.slots ? own(node.slots, slot) : undefined) ?? [];
      if (def.required && list.length === 0)
        schema(`${pointer}/slots`, `${node.type} needs its "${slot}" slot`);
      if (!def.many && list.length > 1)
        schema(`${pointer}/slots/${slot}`, `slot "${slot}" holds one node`);
      list.forEach((child, i) => {
        if (!def.accepts.includes(child.type)) {
          schema(
            `${pointer}/slots/${slot}/${i}`,
            `slot "${slot}" of ${node.type} does not accept ${child.type}`,
          );
        }
      });
    }
    for (const slot of Object.keys(node.slots ?? {})) {
      if (!own(contract.slots, slot))
        ref(`${pointer}/slots/${slot}`, `${node.type} has no slot "${slot}"`);
    }
  };

  for (const root of roots) walkNode(root.node, root.pointer, visit);
  return out;
}
