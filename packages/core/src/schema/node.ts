import { z } from 'zod';
import { ACTION_KINDS, stateIdName } from './common.js';

export const actionSchema = z.strictObject({
  kind: z.enum(ACTION_KINDS),
  to: stateIdName.optional(),
  confirm: stateIdName.optional(),
});
export type Action = z.infer<typeof actionSchema>;

export const bindSchema = z.strictObject({ bind: z.string() });

export type PropValue = string | number | boolean | Action | { bind: string };
export type WhenValue = string | number | boolean;

/** A node of a page, of the layout, or of an entity view (FND §2.7). */
export interface Node {
  type: string;
  id?: string | undefined;
  variant?: Record<string, string> | undefined;
  state?: string | undefined;
  props?: Record<string, PropValue> | undefined;
  slots?: Record<string, Node[]> | undefined;
  children?: Node[] | undefined;
  when?: Record<string, WhenValue | WhenValue[]> | undefined;
  priority?: 'primary' | 'secondary' | undefined;
}

const whenValue = z.union([z.string(), z.number(), z.boolean()]);

function makeNodeSchema(allowBind: boolean): z.ZodType<Node> {
  const propValue = allowBind
    ? z.union([z.string(), z.number(), z.boolean(), actionSchema, bindSchema])
    : z.union([z.string(), z.number(), z.boolean(), actionSchema]);
  const node: z.ZodType<Node> = z.lazy(() =>
    z.strictObject({
      type: z.string().min(1),
      id: z.string().min(1).optional(),
      variant: z.record(z.string(), z.string()).optional(),
      state: z.string().optional(),
      props: z.record(z.string(), propValue).optional(),
      slots: z.record(z.string(), z.array(node)).optional(),
      children: z.array(node).optional(),
      when: z.record(z.string(), z.union([whenValue, z.array(whenValue)])).optional(),
      priority: z.enum(['primary', 'secondary']).optional(),
    }),
  );
  return node;
}

export const pageNodeSchema = makeNodeSchema(false);
export const viewNodeSchema = makeNodeSchema(true);

export function isAction(value: unknown): value is Action {
  return typeof value === 'object' && value !== null && 'kind' in value;
}
