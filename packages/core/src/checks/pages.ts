import { type CNode, composeState, walkComposed } from '../compose.js';
import { escapePointer, type Finding, finding } from '../finding.js';
import { FILES, type Model, type PageEntry, walkPage } from '../model.js';
import { own } from '../own.js';
import { SIZE_CLASSES, type SizeClass } from '../schema/common.js';
import { isAction } from '../schema/node.js';

/** `states-required` (FND §2.7). */
export function statesRequired(entry: PageEntry): Finding[] {
  const out: Finding[] = [];
  const { page, file } = entry;
  for (const [binding, def] of Object.entries(page.data)) {
    if (def.local) continue;
    const wanted =
      def.cardinality === 'many' ? ['empty', 'loading', 'error'] : ['loading', 'error'];
    for (const value of wanted) {
      if (!page.states.some((s) => own(s.data, binding) === value)) {
        out.push(
          finding('states-required', file, `no state sets "${binding}" to ${value}`, {
            pointer: `/data/${binding}`,
            page: page.id,
          }),
        );
      }
    }
  }
  return out;
}

/** `sample` (FND §2.7): exactly one page is flagged. */
export function sampleFindings(model: Model): Finding[] {
  const flagged = model.pages.filter((p) => p.page.sample === true);
  if (flagged.length === 1) return [];
  if (flagged.length === 0) {
    return [finding('sample', FILES.studio, 'no page has "sample": true', { pointer: '/stage' })];
  }
  return flagged.slice(1).map((p) =>
    finding('sample', p.file, `"sample": true is also set on ${(flagged[0] as PageEntry).id}`, {
      pointer: '/sample',
      page: p.id,
    }),
  );
}

/** `entity-text` (FND §4.1): a page Text never holds a value of a bound entity's record. */
export function entityText(model: Model, entry: PageEntry): Finding[] {
  const out: Finding[] = [];
  const { page, file } = entry;
  const values = new Map<string, string>();
  for (const def of Object.values(page.data)) {
    const entity = own(model.entities, def.entity);
    const data = own(model.data, def.entity);
    if (!entity || !data) continue;
    for (const [setName, records] of Object.entries(data.sets)) {
      for (const record of records) {
        for (const [key, field] of Object.entries(entity.fields)) {
          const v = record[key];
          if (field.type === 'string' && typeof v === 'string' && v.trim() !== '') {
            values.set(v.trim(), `${def.entity}.${key} (${setName})`);
          }
        }
      }
    }
  }
  walkPage(page, (node, pointer) => {
    const text = node.props?.text;
    if (node.type !== 'Text' || typeof text !== 'string') return;
    const from = values.get(text.trim());
    if (from) {
      out.push(
        finding(
          'entity-text',
          file,
          `Text holds "${text}", a value of ${from}: draw it through a view`,
          {
            pointer: `${pointer}/props/text`,
            page: page.id,
          },
        ),
      );
    }
  });
  return out;
}

// ---- checks over composed trees -----------------------------------------------------------------

interface Located extends Finding {
  sizeClass: SizeClass;
}

function allActions(node: CNode): { kind: string; confirm?: string | undefined; node: CNode }[] {
  const out: { kind: string; confirm?: string | undefined; node: CNode }[] = [];
  for (const value of Object.values(node.props)) {
    if (isAction(value)) out.push({ kind: value.kind, confirm: value.confirm, node });
  }
  return out;
}

function descendants(root: CNode): CNode[] {
  const list: CNode[] = [root];
  walkComposed([root], (n) => void list.push(n));
  return list.filter((n, i) => list.indexOf(n) === i);
}

/** The variant values a node resolves to, defaults included. */
function variantValues(model: Model, node: CNode): string[] {
  const contract = model.kit[node.type]?.kit ?? model.kit[node.sourceType]?.kit;
  const values = new Set(Object.values(node.variant));
  for (const [axis, list] of Object.entries(contract?.variants ?? {})) {
    if (node.variant[axis] === undefined && list[0] !== undefined) values.add(list[0]);
  }
  return [...values];
}

function stateFindings(
  model: Model,
  entry: PageEntry | undefined,
  stateIndex: number,
  cls: SizeClass,
  withLayout: boolean,
): Located[] {
  const out: Located[] = [];
  const composed = composeState(model, entry, stateIndex, cls, withLayout);
  const page = entry?.page;
  const state = page?.states[stateIndex];
  const where = (n: CNode) => ({
    pointer: n.origin.pointer,
    ...(page ? { page: page.id } : {}),
    ...(state ? { state: state.id } : {}),
  });
  const add = (check: string, n: CNode, message: string) =>
    out.push({ ...finding(check, n.origin.file, message, where(n)), sizeClass: cls });
  const isPrimary = (n: CNode) =>
    n.sourceType === 'Button' && variantValues(model, n).includes('primary');
  const inputs = new Set(['TextField', 'Switch']);
  for (const [name, { kit }] of Object.entries(model.kit))
    if ('value' in kit.props) inputs.add(name);

  const layers = model.layers?.layers ?? [];
  const layerOver = (name: string) => layers.find((l) => l.name === name)?.over ?? [];

  // primary-action
  const countPrimary = (roots: CNode[], label: string) => {
    const found: CNode[] = [];
    walkComposed(roots, (n) => void (isPrimary(n) && found.push(n)));
    if (found.length > 1)
      add(
        'primary-action',
        found[1] as CNode,
        `${found.length} primary buttons ${label}: one at most`,
      );
    return found.length;
  };
  const baseCount = countPrimary(composed.base, 'on the base layer');
  for (const o of composed.overlays) countPrimary([o.root], `in the overlay ${o.root.sourceType}`);
  if (entry && state) {
    const archetype = model.archetypes[entry.page.archetype]?.archetype;
    const loading = Object.values(state.data).some((v) => v === 'loading' || v === 'error');
    if (archetype?.rules.primaryAction === 'one' && !loading && baseCount === 0) {
      out.push({
        ...finding(
          'primary-action',
          entry.file,
          `${entry.page.archetype} needs a primary button, state ${state.id} has none`,
          {
            pointer: `/states/${stateIndex}`,
            page: entry.page.id,
            state: state.id,
          },
        ),
        sizeClass: cls,
      });
    }
  }

  // overlay-single
  let previous = 'base';
  const seenLayers = new Set<string>();
  for (const o of composed.overlays) {
    if (!o.layer) {
      add('schema', o.root, `overlay ${o.root.sourceType} has no layer`);
      continue;
    }
    if (seenLayers.has(o.layer))
      add('overlay-single', o.root, `a second overlay on the ${o.layer} layer`);
    else if (!layerOver(o.layer).includes(previous)) {
      add('overlay-single', o.root, `a ${o.layer} overlay may not open over ${previous}`);
    }
    seenLayers.add(o.layer);
    previous = o.layer;
  }

  // overlay-dismiss
  for (const o of composed.overlays) {
    const all = descendants(o.root);
    const dismissals = all.flatMap(allActions).filter((a) => a.kind === 'dismiss');
    const contract = model.kit[o.root.type]?.kit;
    if (o.layer === 'modal' || o.layer === 'drawer') {
      const dismissible = contract?.dismissible !== false;
      if (dismissible && dismissals.length !== 1) {
        add(
          'overlay-dismiss',
          o.root,
          `a dismissible ${o.layer} holds exactly one dismiss action, found ${dismissals.length}`,
        );
      }
      if (!dismissible && dismissals.length > 0)
        add('overlay-dismiss', o.root, `a non-dismissible ${o.layer} holds no dismiss action`);
    }
    for (const n of all.filter(isPrimary)) {
      if (allActions(n).some((a) => a.kind === 'dismiss'))
        add('overlay-dismiss', n, 'the primary action of an overlay is not a dismiss');
    }
  }

  // destructive-confirmed
  /** Whether the state `id` opens a Dialog holding a destructive action, as composed. */
  const opensDestructiveDialog = (id: string) => {
    const target = model.states.get(id);
    const targetPage = model.pages.find((p) => p.id === target?.page);
    if (!target || !targetPage) return true; // not loaded: the reference check says so
    return composeState(model, targetPage, target.index, cls, withLayout).overlays.some(
      (o) =>
        o.root.sourceType === 'Dialog' &&
        descendants(o.root).some((n) => allActions(n).some((a) => a.kind === 'destructive')),
    );
  };
  const visitRoots = [...composed.base, ...composed.overlays.map((o) => o.root)];
  walkComposed(visitRoots, (n, ancestors) => {
    for (const a of allActions(n)) {
      if (a.kind !== 'destructive') continue;
      if ([...ancestors, n].some((x) => x.sourceType === 'Dialog')) continue;
      if (a.confirm === undefined) {
        add(
          'destructive-confirmed',
          n,
          'a destructive action outside a Dialog has a confirm state',
        );
        continue;
      }
      if (!model.states.has(a.confirm)) continue;
      if (!opensDestructiveDialog(a.confirm))
        add(
          'destructive-confirmed',
          n,
          `confirm ${a.confirm} does not open a Dialog with a destructive action`,
        );
    }
  });

  // A component drawn by `adapt.as` is checked against its own contract (FND §2.5).
  walkComposed(visitRoots, (n) => {
    const contract = n.type !== n.sourceType ? own(model.kit, n.type)?.kit : undefined;
    if (!contract) return;
    for (const [name, def] of Object.entries(contract.props)) {
      if (def.required && own(n.props, name) === undefined) {
        add(
          'schema',
          n,
          `${n.sourceType} is drawn as ${n.type} at ${cls}, which needs the prop "${name}"`,
        );
      }
    }
    for (const name of Object.keys(n.props)) {
      if (!own(contract.props, name)) {
        add(
          'schema',
          n,
          `${n.sourceType} is drawn as ${n.type} at ${cls}, which has no prop "${name}"`,
        );
      }
    }
    for (const [name, def] of Object.entries(contract.props)) {
      const v = own(n.props, name);
      const t = def.type;
      const ok =
        v === undefined ||
        (typeof v === 'object' && !isAction(v)) ||
        (Array.isArray(t)
          ? typeof v === 'string' && t.includes(v)
          : t === 'action'
            ? isAction(v)
            : t === 'icon'
              ? typeof v === 'string' && Object.hasOwn(model.icons ?? {}, v)
              : typeof v === t);
      if (!ok && t === 'icon' && typeof v === 'string')
        out.push({
          ...finding(
            'unknown-ref',
            n.origin.file,
            `${n.sourceType} is drawn as ${n.type} at ${cls}: icon ${v} does not exist`,
            { ...where(n), pointer: `${n.origin.pointer}/props/${escapePointer(name)}` },
          ),
          sizeClass: cls,
        });
      else if (!ok)
        add(
          'schema',
          n,
          `${n.sourceType} is drawn as ${n.type} at ${cls}: prop "${name}" is not a ${Array.isArray(t) ? 'value of its list' : t}`,
        );
    }
    for (const [slot, def] of Object.entries(contract.slots)) {
      const list = own(n.slots, slot) ?? [];
      if (!def.many && list.length > 1)
        add('schema', n, `slot "${slot}" of ${n.type} holds one node at ${cls}`);
      if (def.required && list.length === 0)
        add('schema', n, `${n.type} needs its "${slot}" slot at ${cls}`);
      for (const child of list) {
        if (!def.accepts.includes(child.sourceType)) {
          add(
            'schema',
            child,
            `slot "${slot}" of ${n.type} does not accept ${child.sourceType} at ${cls}`,
          );
        }
      }
    }
    for (const slot of Object.keys(n.slots)) {
      if (!own(contract.slots, slot)) add('schema', n, `${n.type} has no slot "${slot}" at ${cls}`);
    }
  });

  // long-form-in-modal
  walkComposed(visitRoots, (n) => {
    if (n.sourceType !== 'Dialog') return;
    const count = descendants(n).filter((d) => d !== n && inputs.has(d.sourceType)).length;
    if (count > 3) add('long-form-in-modal', n, `a Dialog holds ${count} inputs: 3 at most`);
  });
  return out;
}

/** The checks over the composed trees of a page (or of the layout alone), at every size class. */
export function composedFindings(
  model: Model,
  entry: PageEntry | undefined,
  withLayout = true,
): Finding[] {
  const count = entry ? entry.page.states.length : 1;
  const all: Located[] = [];
  for (let i = 0; i < count; i++) {
    for (const cls of SIZE_CLASSES) all.push(...stateFindings(model, entry, i, cls, withLayout));
  }
  // A finding that holds at every size class is one; otherwise it says where.
  const groups = new Map<string, Located[]>();
  for (const f of all) {
    const { sizeClass: _s, ...rest } = f;
    const key = JSON.stringify(rest);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.values()].map((g) => {
    const { sizeClass: _s, ...first } = g[0] as Located;
    const classes = [...new Set(g.map((f) => f.sizeClass))];
    return classes.length === SIZE_CLASSES.length
      ? first
      : { ...first, message: `${first.message} (at ${classes.join(', ')})` };
  });
}
