import { findingSchema } from '@studio/core';
import { z } from 'zod';

const feature = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, 'feature must be kebab-case');
const nonempty = z.string().min(1);
const count = z.int().nonnegative();
const iterationId = z.int();

export const errorSchema = z.strictObject({
  code: z.enum([
    'invalid-input',
    'no-commit',
    'invalid-model',
    'unknown-feature',
    'stage',
    'busy',
    'invalid-path',
    'check-failed',
    'studio-failed',
  ]),
  message: z.string(),
  findings: findingSchema.array().optional(),
});

export const openInput = z.strictObject({
  feature,
  spec: nonempty,
  code: nonempty.optional(),
});
export const openOutput = z.strictObject({
  url: z.string(),
  feature,
  active: z.boolean(),
  queuedBehind: iterationId.nullable(),
});

export const statusInput = z.strictObject({ feature });
export const liveStatus = z.strictObject({
  agent: z.enum(['running', 'deaf', 'ended', 'none']),
  starting: z.boolean(),
  awaiting: z.enum(['owner', 'agent']).nullable(),
  active: z.string().nullable(),
  queued: z.string().nullable(),
  iteration: z
    .strictObject({
      id: iterationId,
      state: z.enum(['planned', 'working', 'ready', 'failed', 'accepting', 'refusing']),
      feature: z.string().nullable(),
    })
    .nullable(),
  last: z
    .strictObject({
      id: iterationId,
      outcome: z.enum(['accepted', 'refused', 'abandoned']),
    })
    .nullable(),
  findings: z
    .strictObject({
      errors: count,
      warnings: count,
      snapshot: z.string(),
      outdated: z.boolean(),
    })
    .nullable(),
});
export const statusOutput = liveStatus.omit({ starting: true }).extend({
  running: z.boolean(),
  url: z.string().nullable(),
  stage: z.string().nullable(),
  dirty: z.boolean(),
  pages: count,
  states: count,
  proposed: count,
});

export const decisionsInput = z.strictObject({
  feature: feature.optional(),
  all: z.boolean().optional(),
});
export const decisionSchema = z.strictObject({
  id: z.string().regex(/^D\d+$/),
  date: z.iso.date(),
  proposed: z.boolean(),
  rule: nonempty,
  tags: z.string().array(),
  replaces: z
    .string()
    .regex(/^D\d+$/)
    .nullable(),
  struck: z.boolean(),
});
export const decisionsOutput = z.strictObject({
  decisions: decisionSchema.array(),
  partial: z.boolean(),
});

export const exportInput = z.strictObject({
  feature,
  out: nonempty.optional(),
});
export const exportOutput = z.strictObject({
  bundle: z.string(),
  head: z.string(),
  references: z.strictObject({ count, index: z.string(), manifest: z.string() }),
});

export type ErrorCode = z.infer<typeof errorSchema>['code'];
