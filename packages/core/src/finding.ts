import { z } from 'zod';

export const severitySchema = z.enum(['error', 'warning']);

/** One result of the critic (FND §4). */
export const findingSchema = z.strictObject({
  check: z.string(),
  severity: severitySchema,
  file: z.string(),
  pointer: z.string().optional(),
  line: z.number().int().positive().optional(),
  page: z.string().optional(),
  state: z.string().optional(),
  width: z.number().optional(),
  viewport: z.string().optional(),
  theme: z.enum(['light', 'dark']).optional(),
  fixture: z.string().optional(),
  nodes: z.array(z.string()).optional(),
  component: z.string().optional(),
  message: z.string(),
});

export type Finding = z.infer<typeof findingSchema>;
export type Severity = z.infer<typeof severitySchema>;

/** Escapes one reference token of a JSON Pointer (RFC 6901). */
export function escapePointer(segment: string | number): string {
  return String(segment).replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Builds a JSON Pointer from path segments; the empty path is the empty string. */
export function pointerOf(path: readonly (string | number | symbol)[]): string {
  return path.map((s) => `/${escapePointer(String(s))}`).join('');
}

export function finding(
  check: string,
  file: string,
  message: string,
  where: Partial<Omit<Finding, 'check' | 'file' | 'message'>> = {},
): Finding {
  return { check, severity: 'error', file, ...where, message };
}

/** A stable key for deduplication. */
export function findingKey(f: Finding): string {
  return JSON.stringify([
    f.check,
    f.severity,
    f.file,
    f.pointer,
    f.line,
    f.page,
    f.state,
    f.message,
  ]);
}

export function dedupeFindings(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const f of findings) {
    const key = findingKey(f);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}
