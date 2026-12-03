import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Use in a Vitest setup hook so its cleanup runs after the corresponding teardown hooks. */
export function isolateTempDir(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'studio-critic-'));
  // Node and native subprocesses can consult these variables in different orders.
  const keys = ['TMPDIR', 'TMP', 'TEMP'];
  const previous = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) process.env[key] = dir;
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  };
}
