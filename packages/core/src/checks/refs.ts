import { parseBinding } from '../compose.js';
import { escapePointer, type Finding, finding, pointerOf } from '../finding.js';
import { colorRoles, FILES, type Model, overlayRoots, type PageEntry } from '../model.js';
import { own } from '../own.js';
import { SIZE_CLASSES } from '../schema/common.js';
import { listRoots, nodeFindings } from './nodes.js';

/** The names of the pattern files of a model. */
export function patternNames(model: Model): string[] {
  return Object.keys(model.files)
    .map((f) => /^design\/patterns\/([^/]+)\.md$/.exec(f)?.[1])
    .filter((n): n is string => n !== undefined);
}

/** `unknown-ref` between pages, entities and navigation, and the rest of the stage-ia ones. */
export function headerRefs(model: Model): Finding[] {
  const out: Finding[] = [];
  const ref = (file: string, pointer: string, message: string) =>
    out.push(finding('unknown-ref', file, message, { pointer }));
  const icons = new Set(Object.keys(model.icons ?? {}));
  const roles = new Set(colorRoles(model));
  const entities = model.entities ?? {};
  for (const [name, entity] of Object.entries(entities)) {
    if (!icons.has(entity.icon))
      ref(FILES.entities, pointerOf([name, 'icon']), `icon ${entity.icon} does not exist`);
    if (roles.size > 0 && !roles.has(entity.hue)) {
      ref(FILES.entities, pointerOf([name, 'hue']), `${entity.hue} is not a color role`);
    }
    for (const [field, def] of Object.entries(entity.fields)) {
      if (def.ref && !Object.hasOwn(entities, def.ref)) {
        ref(
          FILES.entities,
          pointerOf([name, 'fields', field, 'ref']),
          `entity ${def.ref} does not exist`,
        );
      }
    }
    for (const view of ['ref', 'row', 'card', 'header'] as const) {
      out.push(
        ...nodeFindings(model, listRoots(entity.views[view], pointerOf([name, 'views', view])), {
          file: FILES.entities,
          entity: { name, entity },
          targets: false,
        }),
      );
    }
  }
  for (const [name, d] of Object.entries(model.data)) {
    if (model.entities && !(name in entities)) ref(d.file, '', `entity ${name} does not exist`);
  }
  const patterns = new Set(patternNames(model));
  for (const { file, page } of model.pages) {
    if (model.failed.archetypes.length === 0 && !(page.archetype in model.archetypes)) {
      ref(file, '/archetype', `archetype ${page.archetype} does not exist`);
    }
    for (const [binding, def] of Object.entries(page.data)) {
      if (model.entities && !(def.entity in entities)) {
        ref(file, pointerOf(['data', binding, 'entity']), `entity ${def.entity} does not exist`);
      }
    }
    page.intent?.patterns.forEach((p, i) => {
      if (!patterns.has(p.pattern))
        ref(file, `/intent/patterns/${i}/pattern`, `pattern ${p.pattern} does not exist`);
    });
  }
  model.layout?.navigation.forEach((item, i) => {
    // Pages may have no state yet at stage ia: a target is resolved once any state exists.
    if (model.states.size > 0 && model.failed.pages.length === 0 && !model.states.has(item.to)) {
      ref(
        FILES.layout,
        `/navigation/${i}/to`,
        `to names the state ${item.to}, which does not exist`,
      );
    }
    if (!icons.has(item.icon))
      ref(FILES.layout, `/navigation/${i}/icon`, `icon ${item.icon} does not exist`);
  });
  return out;
}

/** Kit, layers and archetype references, from stage `direction`. */
export function systemRefs(model: Model): Finding[] {
  const out: Finding[] = [];
  const ref = (file: string, pointer: string, message: string) =>
    out.push(finding('unknown-ref', file, message, { pointer }));
  const components = new Set([
    ...Object.keys(model.kit),
    'Stack',
    'Inline',
    'Grid',
    'Section',
    'Text',
    'Icon',
    'Entity',
    'Collection',
  ]);
  const paths = new Set(model.tokenEntries.map((t) => t.path));
  for (const [, { file, kit }] of Object.entries(model.kit)) {
    for (const [slot, def] of Object.entries(kit.slots)) {
      def.accepts.forEach((a, i) => {
        if (!components.has(a))
          ref(
            file,
            `/slots/${escapePointer(slot)}/accepts/${i}`,
            `${a} is neither a primitive nor a kit component`,
          );
      });
    }
    kit.tokens.forEach((t, i) => {
      if (!paths.has(t)) ref(file, `/tokens/${i}`, `token ${t} does not exist`);
    });
    for (const cls of SIZE_CLASSES) {
      const a = kit.adapt[cls];
      if (!a) continue;
      if (a.as && !(a.as in model.kit))
        ref(file, `/adapt/${cls}/as`, `component ${a.as} does not exist`);
      for (const [axis, value] of Object.entries(a.variant ?? {})) {
        if (!own(kit.variants, axis)?.includes(value))
          ref(
            file,
            `/adapt/${cls}/variant/${axis}`,
            `${axis} "${value}" is not a variant of ${kit.name}`,
          );
      }
      if (a.overflow && !(a.overflow.slot in kit.slots)) {
        ref(file, `/adapt/${cls}/overflow/slot`, `${kit.name} has no slot "${a.overflow.slot}"`);
      }
    }
  }
  const layerNames = new Set(model.layers?.layers.map((l) => l.name));
  model.layers?.layers.forEach((layer, i) => {
    if (
      layer.elevation !== null &&
      !(paths.has(layer.elevation) && layer.elevation.startsWith('elevation.'))
    ) {
      ref(FILES.layers, `/layers/${i}/elevation`, `${layer.elevation} is not an elevation token`);
    }
    layer.over.forEach((o, j) => {
      if (!layerNames.has(o))
        ref(FILES.layers, `/layers/${i}/over/${j}`, `layer ${o} does not exist`);
    });
  });
  for (const [, { file, kit }] of Object.entries(model.kit)) {
    if (kit.layer && model.layers && !layerNames.has(kit.layer)) {
      ref(file, '/layer', `layer ${kit.layer} does not exist`);
    }
  }
  return out;
}

/** The layout's nodes and navigation targets, from stage `layout`. */
export function layoutRefs(model: Model): Finding[] {
  const out: Finding[] = [];
  const layout = model.layout;
  if (!layout) return out;
  const targets = model.failed.pages.length === 0;
  layout.navigation.forEach((item, i) => {
    if (targets && !model.states.has(item.to)) {
      out.push(
        finding(
          'unknown-ref',
          FILES.layout,
          `to names the state ${item.to}, which does not exist`,
          { pointer: `/navigation/${i}/to` },
        ),
      );
    }
  });
  for (const [zone, nodes] of Object.entries(layout.zones)) {
    out.push(
      ...nodeFindings(model, listRoots(nodes, `/zones/${escapePointer(zone)}`), {
        file: FILES.layout,
        layout: true,
        targets,
      }),
    );
  }
  return out;
}

/** The deep references and contract rules of one page: archetype slots, states, trees. */
export function pageDeepFindings(model: Model, entry: PageEntry): Finding[] {
  const out: Finding[] = [];
  const { file, page } = entry;
  const at = { page: page.id };
  const ref = (pointer: string, message: string) =>
    out.push(finding('unknown-ref', file, message, { pointer, ...at }));
  const schema = (pointer: string, message: string) =>
    out.push(finding('schema', file, message, { pointer, ...at }));
  const archetype = model.archetypes[page.archetype]?.archetype;
  if (archetype) {
    for (const slot of Object.keys(page.tree)) {
      if (!own(archetype.slots, slot))
        ref(`/tree/${escapePointer(slot)}`, `archetype ${page.archetype} has no slot "${slot}"`);
    }
    for (const [slot, def] of Object.entries(archetype.slots)) {
      const n = page.tree[slot]?.length ?? 0;
      if (def.required && n === 0)
        schema('/tree', `slot "${slot}" of ${page.archetype} is required`);
      if (!def.many && n > 1)
        schema(`/tree/${escapePointer(slot)}`, `slot "${slot}" holds one node`);
    }
  }
  const scope = { file, page, targets: model.failed.pages.length === 0 };
  for (const [slot, nodes] of Object.entries(page.tree)) {
    out.push(
      ...nodeFindings(model, listRoots(nodes, `/tree/${escapePointer(slot)}`), scope).map((f) => ({
        ...f,
        ...at,
      })),
    );
  }
  page.states.forEach((state, i) => {
    const base = `/states/${i}`;
    for (const binding of Object.keys(page.data)) {
      if (!(binding in state.data))
        schema(`${base}/data`, `state ${state.id} does not map the binding "${binding}"`);
    }
    for (const [binding, value] of Object.entries(state.data)) {
      const def = own(page.data, binding);
      if (!def) {
        ref(`${base}/data/${binding}`, `${binding} is not a binding of the page`);
        continue;
      }
      const parsed = parseBinding(value);
      const sets = own(model.data, def.entity)?.sets;
      if (parsed?.kind === 'set' && sets) {
        const records = own(sets, parsed.set);
        if (!records)
          ref(`${base}/data/${binding}`, `${def.entity} has no fixture set "${parsed.set}"`);
        else if (parsed.id !== undefined && !records.some((r) => r.id === parsed.id)) {
          ref(
            `${base}/data/${binding}`,
            `${def.entity} set "${parsed.set}" has no record "${parsed.id}"`,
          );
        }
      }
    }
    state.viewports?.forEach((v, j) => {
      if (model.studio && !(v in model.studio.viewports))
        ref(`${base}/viewports/${j}`, `viewport ${v} is not in studio.json`);
    });
    const roots = overlayRoots(page, i);
    out.push(...nodeFindings(model, roots, scope).map((f) => ({ ...f, ...at, state: state.id })));
  });
  return out;
}
