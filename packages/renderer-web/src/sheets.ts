import { deriveFixtureSets, type Model, type Node, own, type PageEntry } from '@studio/core';

function sheet(id: string, file: string, title: string, groups: Node[]): PageEntry {
  return {
    id,
    feature: 'kit',
    file,
    page: {
      id,
      archetype: 'settings',
      title,
      route: '/',
      data: {},
      tree: { groups },
      states: [{ id, label: title, data: {} }],
      provenance: { source: 'hand' },
    },
  };
}

function section(title: string, children: Node[]): Node {
  return { type: 'Section', props: { title }, children };
}

/** A labeled example for every variant combination and component state. */
export function kitSheetPage(model: Model, name: string): PageEntry | undefined {
  const entry = own(model.kit, name);
  if (!entry) return undefined;
  const { kit, file } = entry;
  let groups: Node[];
  if (kit.examples) {
    groups = kit.examples.map(({ label, variant, state, props, slots }) =>
      section(label, [{ type: name, variant, state, props: props as Node['props'], slots }]),
    );
  } else {
    let variants: Record<string, string>[] = [{}];
    for (const [axis, values] of Object.entries(kit.variants)) {
      variants = variants.flatMap((variant) =>
        values.map((value) => ({ ...variant, [axis]: value })),
      );
    }
    const icon = Object.keys(model.icons ?? {})[0];
    const props = Object.fromEntries(
      Object.entries(kit.props).flatMap(([prop, { type }]) => {
        if (type === 'string') return [[prop, prop]];
        if (type === 'icon' && icon !== undefined) return [[prop, icon]];
        return [];
      }),
    );
    const slots = Object.fromEntries(
      Object.entries(kit.slots)
        .filter(([, slot]) => slot.required)
        .map(([slot]) => [slot, [{ type: 'Text', props: { text: slot } }]]),
    );
    groups = variants.flatMap((variant) =>
      kit.states.map((state) => {
        const label = [
          ...Object.entries(variant).map(([axis, value]) => `${axis}=${value}`),
          state,
        ];
        return section(label.join(' / '), [{ type: name, variant, state, props, slots }]);
      }),
    );
  }
  return sheet(`@kit:${name}`, file, name, groups);
}

/** Provide the long record to the normal binding resolver without editing the model's fixtures. */
export function entitySheetModel(model: Model, name: string): Model {
  const entity = own(model.entities, name);
  const data = own(model.data, name);
  const first = data?.sets.typical?.[0];
  if (!entity || !data || !first || data.sets.long) return model;
  // Only free-text fields participate in the long set. An unrelated unique number or date
  // can make the many set impossible, but must not prevent this sheet from showing its long record.
  const textFields = Object.fromEntries(
    Object.entries(entity.fields).filter(([, f]) => f.type === 'string'),
  );
  const { long } = deriveFixtureSets({ ...entity, fields: textFields }, [first]);
  return { ...model, data: { ...model.data, [name]: { ...data, sets: { ...data.sets, long } } } };
}

/** Draw the first three typical records and the first long record, in each of the four views. */
export function entityPage(model: Model, name: string): PageEntry | undefined {
  const entity = own(model.entities, name);
  if (!entity) return undefined;
  const sets = own(entitySheetModel(model, name).data, name)?.sets;
  const data: PageEntry['page']['data'] = {};
  const bindings: Record<string, string> = {};
  for (const [i, record] of (sets?.typical ?? []).slice(0, 3).entries()) {
    const bind = `typical${i + 1}`;
    data[bind] = { entity: name, cardinality: 'one' };
    bindings[bind] = `typical/${String(record.id)}`;
  }
  if (sets?.long?.length) {
    data.long = { entity: name, cardinality: 'one' };
    bindings.long = 'long';
  }
  const groups = ['ref', 'row', 'card', 'header'].map((view) =>
    section(
      view,
      Object.keys(data).map((bind) => ({ type: 'Entity', props: { bind, view } })),
    ),
  );
  const entry = sheet(`@entity:${name}`, 'design/entities.json', entity.label, groups);
  entry.page.data = data;
  entry.page.states = [{ id: entry.id, label: entity.label, data: bindings }];
  return entry;
}
