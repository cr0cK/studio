import { z } from 'zod';

export const SIZE_CLASSES = ['compact', 'medium', 'expanded'] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];

/** Layers an overlay component may name (FND §2.5). */
export const OVERLAY_LAYERS = ['modal', 'drawer', 'toast', 'popover', 'tooltip'] as const;

/** Every layer, in stack order (FND §2.6). */
export const LAYERS = ['base', 'sticky', 'popover', 'drawer', 'modal', 'toast', 'tooltip'] as const;

export const PRIMITIVES = [
  'Stack',
  'Inline',
  'Grid',
  'Section',
  'Text',
  'Icon',
  'Entity',
  'Collection',
] as const;

export const TYPE_ROLES = [
  'display',
  'title',
  'heading',
  'body',
  'label',
  'caption',
  'code',
] as const;

export const VIEW_NAMES = ['ref', 'row', 'card', 'header'] as const;

export const ACTION_KINDS = ['navigate', 'submit', 'dismiss', 'destructive', 'custom'] as const;

export const RE = {
  pascal: /^[A-Z][A-Za-z0-9]*$/,
  kebab: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
  tokenPath: /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/,
  stateId: /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$/,
  ident: /^[a-z][A-Za-z0-9]*$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
};

export const pascalName = z.string().regex(RE.pascal, 'must be PascalCase');
export const kebabName = z.string().regex(RE.kebab, 'must be kebab-case');
export const tokenPathName = z
  .string()
  .regex(RE.tokenPath, 'must be a dot-separated lowercase token path');
export const stateIdName = z.string().regex(RE.stateId, 'must be uppercase with dashes');
export const identName = z.string().regex(RE.ident, 'must be a camelCase identifier');

export const provenanceSchema = z.strictObject({
  source: z.enum(['seed', 'extracted', 'proposed', 'hand']),
  from: z.array(z.string()).optional(),
});
export type Provenance = z.infer<typeof provenanceSchema>;
