import {
  type CNode,
  type ComposedState,
  type DataRecord,
  isAction,
  type Model,
  own,
  type PageEntry,
  type PropValue,
  type SizeClass,
} from '@studio/core';
import {
  cloneElement,
  createElement,
  Fragment,
  type FunctionComponent,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { nodeName } from './names.js';
import type { KitMap, KitProps } from './types.js';

/** What a drawing step knows about where it is. */
export interface Ctx {
  model: Model;
  page: PageEntry;
  stateId: string;
  sizeClass: SizeClass;
  kit: KitMap;
  /** Kit nodes that failed alone: drawn as an error box, with the reason. */
  broken: Map<CNode, string>;
  origins: Map<string, { file: string; pointer: string }>;
  href: (stateId: string) => string | undefined;
  /** The record whose view is being drawn. */
  record?: { entity: string; id: string; data: DataRecord } | undefined;
  /** The heading level of a `Section` here. */
  depth: number;
}

const spacePath = (path: unknown): string | undefined =>
  typeof path === 'string' && path !== '' ? `var(--${path.replaceAll('.', '-')})` : undefined;

const ALIGN: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};

/** A prop value as the node's record gives it: `{ bind }` reads a field. */
function resolve(value: PropValue | undefined, ctx: Ctx): unknown {
  // The record composition gave, not a lookup by id: stress sets share ids with `typical`.
  if (value && typeof value === 'object' && 'bind' in value) return ctx.record?.data[value.bind];
  return value;
}

export function attrsOf(c: CNode, ctx: Ctx, kind: 'primitive' | 'kit'): Record<string, string> {
  const drawing = ctx.page.id;
  const sheetNode = drawing.startsWith('@kit:') || (drawing.startsWith('@entity:') && !ctx.record);
  // Generated sheet paths repeat across sheets. Record view nodes keep their model identities.
  const name = `${sheetNode ? `${drawing}/` : ''}${nodeName(c.origin, c.id)}`;
  ctx.origins.set(name, c.origin);
  const attrs: Record<string, string> = {
    'data-studio-page': ctx.page.id,
    'data-studio-state': ctx.stateId,
    'data-studio-node': name,
    'data-studio-type': c.sourceType,
  };
  if (kind === 'kit') attrs['data-studio-component'] = c.type;
  const axes = ctx.model.kit[c.type]?.kit.variants;
  const pairs = Object.entries(c.variant);
  if (pairs.length > 0) {
    const order = axes ? Object.keys(axes) : [];
    pairs.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    attrs['data-studio-variant'] = pairs.map(([k, v]) => `${k}=${v}`).join(';');
  }
  if (ctx.record) {
    attrs['data-studio-entity'] = ctx.record.entity;
    attrs['data-studio-record'] = ctx.record.id;
  }
  return attrs;
}

function drawList(nodes: readonly CNode[], ctx: Ctx): ReactNode[] {
  return nodes.map((n, i) => createElement(Fragment, { key: i }, drawNode(n, ctx)));
}

const PRIMITIVE_TAGS = new Set([
  'Stack',
  'Inline',
  'Grid',
  'Section',
  'Text',
  'Icon',
  'Entity',
  'Collection',
]);

export function drawNode(c: CNode, ctx: Ctx): ReactNode {
  switch (c.type) {
    case '@page':
      return drawPage(c, ctx);
    case '@record': {
      const record = c.record;
      const inner = record
        ? {
            ...ctx,
            record: { entity: record.entity, id: String(record.data.id), data: record.data },
          }
        : ctx;
      return (
        <div
          className="studio-record"
          data-studio-page={ctx.page.id}
          data-studio-state={ctx.stateId}
          data-studio-entity={record?.entity}
          data-studio-record={record ? String(record.data.id) : undefined}
        >
          {drawList(c.children, inner)}
        </div>
      );
    }
    case '@group':
      return (
        <section className="studio-group">
          {c.slots.header ? drawList(c.slots.header, ctx) : null}
          {drawList(c.children, ctx)}
        </section>
      );
    case '@disclosure':
      return (
        <details className="studio-disclosure" {...attrsOf(c, ctx, 'primitive')}>
          <summary>{String(c.props.label ?? '')}</summary>
          {drawList(c.children, ctx)}
        </details>
      );
    default:
      break;
  }
  if (PRIMITIVE_TAGS.has(c.type) && !ctx.model.kit[c.type]) return drawPrimitive(c, ctx);
  return drawKit(c, ctx);
}

/** The page: its title as the only `h1`, then the archetype's slots in order. */
function drawPage(c: CNode, ctx: Ctx): ReactNode {
  const { page } = ctx.page;
  const archetype = own(ctx.model.archetypes, page.archetype)?.archetype;
  const declared = Object.keys(archetype?.slots ?? {});
  const order = [...declared, ...Object.keys(c.slots).filter((n) => !declared.includes(n))];
  const present = order.filter((n) => (c.slots[n]?.length ?? 0) > 0);
  const panes =
    archetype?.adapt[ctx.sizeClass]?.panes === 2 &&
    present.includes('list') &&
    present.includes('detail');
  const slot = (name: string) => (
    <div className="studio-slot" data-studio-slot={name} key={name}>
      {drawList(c.slots[name] ?? [], ctx)}
    </div>
  );
  const parts: ReactNode[] = [];
  for (const name of present) {
    if (panes && name === 'list') {
      parts.push(
        <div className="studio-panes" key="panes">
          {slot('list')}
          {slot('detail')}
        </div>,
      );
    } else if (!(panes && name === 'detail')) parts.push(slot(name));
  }
  ctx.origins.set('page', { file: ctx.page.file, pointer: '' });
  return (
    <div
      className="studio-page"
      data-studio-page={page.id}
      data-studio-state={ctx.stateId}
      data-studio-node="page"
      data-studio-archetype={page.archetype}
    >
      <h1 className="studio-title">{page.title}</h1>
      {parts}
    </div>
  );
}

function drawPrimitive(c: CNode, ctx: Ctx): ReactNode {
  const attrs = attrsOf(c, ctx, 'primitive');
  const gap = spacePath(c.props.gap);
  switch (c.type) {
    case 'Stack': {
      const align = typeof c.props.align === 'string' ? c.props.align : 'stretch';
      return (
        <div
          className="studio-stack"
          {...attrs}
          data-studio-align={align}
          style={{ ...(gap ? { gap } : {}), alignItems: ALIGN[align] ?? 'stretch' }}
        >
          {drawList(c.children, ctx)}
        </div>
      );
    }
    case 'Inline': {
      const align = typeof c.props.align === 'string' ? c.props.align : undefined;
      return (
        <div
          className="studio-inline"
          {...attrs}
          data-studio-wrap={c.props.wrap === true ? 'true' : 'false'}
          style={{ ...(gap ? { gap } : {}), ...(align ? { alignItems: ALIGN[align] } : {}) }}
        >
          {drawList(c.children, ctx)}
        </div>
      );
    }
    case 'Grid': {
      const column = spacePath(c.props.minColumn);
      return (
        <div
          className="studio-grid"
          {...attrs}
          style={{
            ...(gap ? { gap } : {}),
            ...(column ? ({ '--studio-column': column } as Record<string, string>) : {}),
          }}
        >
          {drawList(c.children, ctx)}
        </div>
      );
    }
    case 'Section': {
      const level = Math.min(ctx.depth, 6);
      const inner = { ...ctx, depth: ctx.depth + 1 };
      return (
        <section className="studio-section" {...attrs}>
          {createElement(
            `h${level}`,
            { className: 'studio-section__title' },
            String(resolve(c.props.title as PropValue, ctx) ?? ''),
          )}
          {drawList(c.children, inner)}
        </section>
      );
    }
    case 'Text': {
      const role = String(c.props.role ?? 'body');
      const text = resolve(c.props.text as PropValue | undefined, ctx);
      return (
        <p className={`studio-text studio-text--${role}`} {...attrs} data-studio-role={role}>
          {text === undefined ? '' : String(text)}
        </p>
      );
    }
    case 'Icon':
      return (
        <span
          className="studio-icon"
          data-icon={String(resolve(c.props.name as PropValue | undefined, ctx) ?? '')}
          aria-hidden="true"
          {...attrs}
        />
      );
    case 'Entity': {
      const bind = c.props.bind;
      const record = ctx.page.id.startsWith('@entity:') ? c.children[0]?.record : undefined;
      const fixture =
        record && typeof bind === 'string'
          ? own(ctx.page.page.states[0]?.data, bind)?.split('/', 1)[0]
          : undefined;
      return (
        <div
          className="studio-entity"
          {...attrs}
          data-studio-entity={entityOf(c, ctx)}
          data-studio-record={record ? String(record.data.id) : attrs['data-studio-record']}
          data-studio-fixture={fixture}
        >
          {drawList(c.children, ctx)}
        </div>
      );
    }
    case 'Collection': {
      const layout = c.props.layout === 'grid' ? 'grid' : 'stack';
      return (
        <div
          className={`studio-collection studio-collection--${layout}`}
          {...attrs}
          data-studio-entity={entityOf(c, ctx)}
        >
          {drawList(c.children, ctx)}
        </div>
      );
    }
    default:
      return null;
  }
}

function entityOf(c: CNode, ctx: Ctx): string | undefined {
  const bind = c.props.bind;
  return typeof bind === 'string' ? own(ctx.page.page.data, bind)?.entity : undefined;
}

/** The slots a kit node passes: its written slots, and a synthetic node's children (a `Menu`). */
function slotsOf(c: CNode, ctx: Ctx): Record<string, ReactNode> {
  const slots: Record<string, ReactNode> = {};
  for (const [name, nodes] of Object.entries(c.slots)) slots[name] = drawList(nodes, ctx);
  if (c.children.length > 0) {
    const first = Object.keys(ctx.model.kit[c.type]?.kit.slots ?? {})[0];
    if (first && slots[first] === undefined) slots[first] = drawList(c.children, ctx);
  }
  return slots;
}

/** The props a kit component receives: bound values read, defaults for variant and state. */
export function kitProps(c: CNode, ctx: Ctx, slots: Record<string, ReactNode>) {
  const contract = ctx.model.kit[c.type]?.kit;
  const variant: Record<string, string> = {};
  for (const [axis, values] of Object.entries(contract?.variants ?? {})) {
    variant[axis] = c.variant[axis] ?? values[0] ?? '';
  }
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(c.props)) props[name] = resolve(value, ctx);
  return { variant, state: c.state ?? contract?.states[0] ?? 'default', props, slots };
}

interface ActionInfo {
  /** The state the preview leads to: the confirmation when there is one. */
  to: string;
  href: string | undefined;
}

/** The first action prop of a node that has a target (FND §3 "Actions in a static preview"). */
function actionOf(c: CNode, ctx: Ctx): ActionInfo | undefined {
  const contract = ctx.model.kit[c.type]?.kit;
  for (const [name, def] of Object.entries(contract?.props ?? {})) {
    if (def.type !== 'action') continue;
    const value = c.props[name];
    if (!isAction(value)) continue;
    const to = value.confirm ?? value.to;
    if (to !== undefined) return { to, href: ctx.href(to) };
  }
  return undefined;
}

/** The kit element with the studio attributes; an action target turns its root into a link. */
export function decorate(
  out: ReactNode,
  attrs: Record<string, string>,
  action: ActionInfo | undefined,
): ReactNode {
  if (isValidElement(out) && typeof out.type === 'string') {
    const el = out as ReactElement<Record<string, unknown>>;
    if (!action) return cloneElement(el, attrs);
    const linked = { ...attrs, 'data-studio-to': action.to };
    if (el.type === 'button' || el.type === 'div') {
      const { type: _type, disabled, children, ...rest } = el.props as Record<string, unknown>;
      return createElement(
        'a',
        {
          ...rest,
          ...linked,
          ...(action.href ? { href: action.href } : {}),
          ...(disabled === true || !action.href ? { 'aria-disabled': 'true' } : {}),
        },
        children as ReactNode,
      );
    }
    if (el.type === 'a') {
      // The preview leads to the target picture, not wherever the kit pointed.
      return cloneElement(el, {
        ...linked,
        href: action.href,
        ...(action.href ? { 'aria-disabled': undefined } : { 'aria-disabled': 'true' }),
      });
    }
    return cloneElement(el, linked);
  }
  return createElement(
    'span',
    {
      style: { display: 'contents' },
      ...attrs,
      ...(action ? { 'data-studio-to': action.to } : {}),
    },
    out,
  );
}

export function KitNodeForCheck(p: {
  impl: { component: FunctionComponent<KitProps> };
  props: unknown;
  attrs: Record<string, string>;
  action: ActionInfo | undefined;
}): ReactNode {
  const out = (p.impl.component as unknown as (props: unknown) => ReactNode)(p.props);
  return decorate(out, p.attrs, p.action);
}

function errorBox(c: CNode, ctx: Ctx, message: string): ReactNode {
  const attrs = attrsOf(c, ctx, 'kit');
  return (
    <div className="studio-error-box" role="note" {...attrs}>
      {c.type}: {message}
    </div>
  );
}

function drawKit(c: CNode, ctx: Ctx): ReactNode {
  const impl = ctx.kit[c.type];
  if (!impl) return errorBox(c, ctx, 'no implementation');
  if ('error' in impl) return errorBox(c, ctx, impl.error);
  const broken = ctx.broken.get(c);
  if (broken !== undefined) return errorBox(c, ctx, broken);
  const props = kitProps(c, ctx, slotsOf(c, ctx));
  return createElement(KitNodeForCheck, {
    impl,
    props,
    attrs: attrsOf(c, ctx, 'kit'),
    action: actionOf(c, ctx),
  });
}

/**
 * The props a kit node is pre-checked with (FND §3 "Failures"): its real slots, drawn. A descendant
 * that failed alone is already an error box there, so a parent is not blamed for its children.
 */
export function aloneProps(c: CNode, ctx: Ctx) {
  return kitProps(c, ctx, slotsOf(c, ctx));
}

/** What a thrown value says, whatever it is (`throw null` included). */
export function describeThrown(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return 'unprintable value';
  }
}

export type { ComposedState };
