import { z } from 'zod';
import {
  identName,
  kebabName,
  LAYERS,
  OVERLAY_LAYERS,
  pascalName,
  provenanceSchema,
  SIZE_CLASSES,
  stateIdName,
  tokenPathName,
} from './common.js';
import { pageNodeSchema, viewNodeSchema } from './node.js';

const sizeClass = z.enum(SIZE_CLASSES);

/** `design/studio.json` (FND §2.8). */
export const studioSchema = z.strictObject({
  model: z.literal(1),
  product: z.string().min(1),
  locale: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'must be a BCP 47 tag'),
  stage: z.enum(['ia', 'direction', 'kit', 'layout', 'pages']),
  minTarget: z.union([z.literal(44), z.literal(48)]),
  viewports: z.record(
    kebabName,
    z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() }),
  ),
  copy: z.strictObject({ more: z.string() }),
  provenance: provenanceSchema,
});
export type Studio = z.infer<typeof studioSchema>;
export type Stage = Studio['stage'];

/** One field of an entity (FND §2.4). */
const fieldSchema = z.strictObject({
  type: z.enum(['string', 'number', 'boolean', 'date', 'enum']),
  values: z.array(z.string()).min(1).optional(),
  optional: z.boolean().optional(),
  key: z.boolean().optional(),
  unique: z.boolean().optional(),
  ref: kebabName.optional(),
});
export type Field = z.infer<typeof fieldSchema>;

const entitySchema = z
  .strictObject({
    label: z.string().min(1),
    icon: kebabName,
    hue: z.string().min(1),
    fields: z.record(identName, fieldSchema),
    views: z.strictObject({
      ref: z.array(viewNodeSchema),
      row: z.array(viewNodeSchema),
      card: z.array(viewNodeSchema),
      header: z.array(viewNodeSchema),
    }),
    provenance: provenanceSchema,
  })
  .superRefine((entity, ctx) => {
    const id = entity.fields.id;
    if (!id) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'an entity has an `id` field' });
    } else if (id.type !== 'string' || id.unique !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['fields', 'id'],
        message: '`id` is a `string` field marked `unique`',
      });
    }
    for (const [name, field] of Object.entries(entity.fields)) {
      const at = ['fields', name];
      if (field.type === 'enum' && !field.values) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'values'],
          message: 'an enum lists its values',
        });
      }
      if (field.type !== 'enum' && field.values) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'values'],
          message: '`values` is for enum fields',
        });
      }
      if (field.unique && !['string', 'number', 'date'].includes(field.type)) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'unique'],
          message: '`unique` is for string, number and date fields',
        });
      }
      if (field.unique && field.key) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'unique'],
          message: '`unique` excludes `key`',
        });
      }
      if (field.ref && !field.key) {
        ctx.addIssue({ code: 'custom', path: [...at, 'ref'], message: '`ref` needs `key: true`' });
      }
    }
  });
export const entitiesSchema = z.record(kebabName, entitySchema);
export type Entity = z.infer<typeof entitySchema>;
export type Entities = z.infer<typeof entitiesSchema>;

/** `design/data/<entity>.json`: a fixture set name to its records. */
export const dataSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9]*$/, 'a fixture set name is lowercase'),
  z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))),
);
export type DataFile = z.infer<typeof dataSchema>;
export type DataRecord = DataFile[string][number];

const propType = z.union([
  z.enum(['string', 'number', 'boolean', 'icon', 'action']),
  z.array(z.string()).min(1),
]);

const adaptEntry = z
  .strictObject({
    as: pascalName.optional(),
    variant: z.record(z.string(), z.string()).optional(),
    overflow: z
      .strictObject({
        slot: z.string(),
        keep: z.number().int().min(0),
        into: z.literal('Menu'),
      })
      .optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.as && (entry.variant || entry.overflow)) {
      ctx.addIssue({
        code: 'custom',
        path: ['as'],
        message: '`as` excludes `variant` and `overflow`',
      });
    }
  });

/** `design/kit/<Name>.json` (FND §2.5). */
export const kitSchema = z.strictObject({
  name: pascalName,
  description: z.string(),
  variants: z.record(z.string(), z.array(z.string()).min(1)),
  states: z.array(z.string()).min(1),
  slots: z.record(
    z.string(),
    z.strictObject({ accepts: z.array(z.string()), required: z.boolean(), many: z.boolean() }),
  ),
  props: z.record(z.string(), z.strictObject({ type: propType, required: z.boolean() })),
  tokens: z.array(tokenPathName),
  interactive: z.boolean(),
  truncate: z.boolean(),
  dismissible: z.boolean().optional(),
  adapt: z.partialRecord(sizeClass, adaptEntry),
  layer: z.enum(OVERLAY_LAYERS).optional(),
  examples: z
    .array(
      z.strictObject({
        label: z.string(),
        variant: z.record(z.string(), z.string()).optional(),
        state: z.string().optional(),
        props: z.record(z.string(), z.unknown()),
        slots: z.record(z.string(), z.array(pageNodeSchema)).optional(),
      }),
    )
    .optional(),
  provenance: provenanceSchema,
});
export type Kit = z.infer<typeof kitSchema>;

/** `design/archetypes/<name>.json` (FND §2.6). */
export const archetypeSchema = z.strictObject({
  name: kebabName,
  slots: z.record(z.string(), z.strictObject({ required: z.boolean(), many: z.boolean() })),
  rules: z.strictObject({ primaryAction: z.enum(['one', 'at-most-one']) }),
  adapt: z.partialRecord(
    sizeClass,
    z.strictObject({ panes: z.union([z.literal(1), z.literal(2)]) }),
  ),
  provenance: provenanceSchema,
});
export type Archetype = z.infer<typeof archetypeSchema>;

/** `design/layers.json` (FND §2.6). */
export const layersSchema = z
  .strictObject({
    layers: z.array(
      z.strictObject({
        name: z.string(),
        elevation: tokenPathName.nullable(),
        scrim: z.boolean(),
        focusTrap: z.boolean(),
        over: z.array(z.string()),
      }),
    ),
    provenance: provenanceSchema,
  })
  .superRefine((file, ctx) => {
    const names = file.layers.map((l) => l.name);
    if (names.join() !== LAYERS.join()) {
      ctx.addIssue({
        code: 'custom',
        path: ['layers'],
        message: `layers are, in order, ${LAYERS.join(', ')}`,
      });
    }
    file.layers.forEach((layer, i) => {
      if ((layer.name === 'base') !== (layer.elevation === null)) {
        ctx.addIssue({
          code: 'custom',
          path: ['layers', i, 'elevation'],
          message: '`elevation` is null for `base` only',
        });
      }
    });
  });
export type Layers = z.infer<typeof layersSchema>;

/** `design/layout/app.json` (FND §2.6). */
export const layoutSchema = z
  .strictObject({
    zones: z.record(kebabName, z.array(pageNodeSchema)),
    navigation: z.array(z.strictObject({ label: z.string(), icon: kebabName, to: stateIdName })),
    adapt: z.partialRecord(sizeClass, z.enum(['sidebar', 'bottom-bar', 'drawer'])),
    provenance: provenanceSchema,
  })
  .superRefine((file, ctx) => {
    let slots = 0;
    const count = (
      nodes: {
        type: string;
        slots?: Record<string, unknown[]> | undefined;
        children?: unknown[] | undefined;
      }[],
    ) => {
      for (const n of nodes) {
        if (n.type === 'Slot') slots++;
        for (const list of Object.values(n.slots ?? {})) count(list as typeof nodes);
        count((n.children ?? []) as typeof nodes);
      }
    };
    for (const nodes of Object.values(file.zones)) count(nodes);
    if (slots !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['zones'],
        message: `exactly one zone holds the Slot where the page goes, found ${slots}`,
      });
    }
  });
export type Layout = z.infer<typeof layoutSchema>;

const stateSchema = z.strictObject({
  id: stateIdName,
  label: z.string(),
  data: z.record(identName, z.string().min(1)),
  flags: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  overlay: z.union([pageNodeSchema, z.array(pageNodeSchema)]).optional(),
  viewports: z.array(z.string()).optional(),
});
export type State = z.infer<typeof stateSchema>;

/** `design/pages/<feature>/<page>.json` (FND §2.7). */
export const pageSchema = z.strictObject({
  id: kebabName,
  archetype: kebabName,
  title: z.string(),
  route: z.string().regex(/^\/[^?#\s]*$/, 'a route is a path: no query, no fragment'),
  data: z.record(
    identName,
    z.strictObject({
      entity: kebabName,
      cardinality: z.enum(['one', 'many']),
      local: z.boolean().optional(),
    }),
  ),
  tree: z.record(z.string(), z.array(pageNodeSchema)),
  states: z.array(stateSchema),
  intent: z
    .strictObject({
      summary: z.string(),
      patterns: z.array(z.strictObject({ pattern: kebabName, why: z.string() })),
    })
    .optional(),
  sample: z.boolean().optional(),
  provenance: provenanceSchema,
});
export type Page = z.infer<typeof pageSchema>;

/** `design/icons/index.json`: each icon to its provenance. */
export const iconsIndexSchema = z.record(kebabName, provenanceSchema);
export type IconsIndex = z.infer<typeof iconsIndexSchema>;
