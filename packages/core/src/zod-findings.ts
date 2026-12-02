import type { z } from 'zod';
import { type Finding, finding, pointerOf } from './finding.js';

type Issue = z.core.$ZodIssue;
type Path = readonly (string | number | symbol)[];

/** The issues of a zod error as `{ pointer, message }`; one per unknown key. */
export function flattenIssues(
  issues: readonly Issue[],
  base: Path = [],
): { pointer: string; message: string }[] {
  const out: { pointer: string; message: string }[] = [];
  for (const issue of issues) {
    const path = [...base, ...issue.path];
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.push({ pointer: pointerOf([...path, key]), message: `Unrecognized key: "${key}"` });
      }
    } else if (issue.code === 'invalid_key') {
      const reasons = issue.issues.map((i) => i.message).join('; ');
      out.push({ pointer: pointerOf(path), message: `Invalid key: ${reasons}` });
    } else if (issue.code === 'invalid_union') {
      const branches = issue.errors as Issue[][];
      // The branch that got furthest says the most about what is wrong.
      const best = [...branches].sort(
        (a, b) =>
          Math.max(0, ...b.map((i) => i.path.length)) - Math.max(0, ...a.map((i) => i.path.length)),
      )[0];
      if (best && best.length > 0 && best.some((i) => i.path.length > 0)) {
        out.push(...flattenIssues(best, path));
      } else {
        const expected = branches.map((b) => b[0]?.message ?? '').filter(Boolean);
        out.push({
          pointer: pointerOf(path),
          message: expected.length > 0 ? `Invalid value (${expected.join(' | ')})` : issue.message,
        });
      }
    } else {
      out.push({ pointer: pointerOf(path), message: issue.message });
    }
  }
  return out;
}

/** The `schema` findings of a zod error, one per issue. */
export function schemaFindings(file: string, error: z.ZodError): Finding[] {
  return flattenIssues(error.issues).map((i) =>
    finding('schema', file, i.message, { pointer: i.pointer }),
  );
}
