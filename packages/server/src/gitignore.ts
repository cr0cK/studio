import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What `design/.gitignore` lists once studio has run (LIV §1). */
export const GITIGNORE_LINES = ['/.studio/', '/.render/', '/.export/'] as const;

/** Adds the missing lines to `design/.gitignore`, before studio writes any file under them. */
export function ensureGitignore(root: string): void {
  const dir = join(root, 'design');
  const file = join(dir, '.gitignore');
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    // no file yet
  }
  const have = new Set(text.split('\n').map((line) => line.trim()));
  const missing = GITIGNORE_LINES.filter((line) => !have.has(line));
  if (missing.length === 0) return;
  mkdirSync(dir, { recursive: true });
  const head = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  const temp = `${file}.${process.pid}.tmp`;
  // Renamed over the file, so a link at `.gitignore` is replaced, never followed.
  writeFileSync(temp, `${head}${missing.join('\n')}\n`, { flag: 'wx' });
  renameSync(temp, file);
}
