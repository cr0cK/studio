import { z } from 'zod';

/** A W3C DTCG design token: a typed value, with an optional description. */
export const tokenSchema = z.object({
  $type: z.string(),
  $value: z.union([z.string(), z.number(), z.record(z.string(), z.unknown())]),
  $description: z.string().optional(),
});

export type Token = z.infer<typeof tokenSchema>;
