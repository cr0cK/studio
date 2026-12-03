import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What `design/.gitignore` lists once studio has run (LIV §1). */
export const GITIGNORE_LINES = ['/.studio/', '/.render/', '/.export/'] as const;

export function withStudioIgnoreLines(contents: Buffer): Buffer {
  const text = contents.toString('utf8');
  const have = new Set(text.split('\n').map((line) => line.trim()));
  const missing = GITIGNORE_LINES.filter((line) => !have.has(line));
  if (missing.length === 0) return contents;
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  return Buffer.concat([contents, Buffer.from(`${separator}${missing.join('\n')}\n`)]);
}

/** Adds the missing lines to `design/.gitignore`, before studio writes any file under them. */
export function ensureGitignore(root: string): void {
  const dir = join(root, 'design');
  const file = join(dir, '.gitignore');
  let contents: Buffer;
  try {
    contents = readFileSync(file);
  } catch {
    // no file yet
    contents = Buffer.alloc(0);
  }
  const updated = withStudioIgnoreLines(contents);
  if (updated === contents) return;
  mkdirSync(dir, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  // Renamed over the file, so a link at `.gitignore` is replaced, never followed.
  writeFileSync(temp, updated, { flag: 'wx' });
  renameSync(temp, file);
}
