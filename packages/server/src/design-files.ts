import { type Dirent, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const TEXT = /\.(json|md|tsx?|css|svg)$/;
const SKIPPED_DIRS = new Set(['.studio', '.render', '.export', 'extract', 'node_modules']);

/**
 * Every file of `design/` as a map of `design/…` paths to contents. Callers can include additional
 * text formats. Other files (such as fonts) are listed with empty content.
 */
export function readDesignFiles(root: string, extraText?: RegExp): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) || dir !== join(root, 'design')) walk(full);
      } else if (entry.isFile()) {
        const path = relative(root, full).split(sep).join('/');
        const text = TEXT.test(entry.name) || extraText?.test(entry.name);
        files[path] = text ? readFileSync(full, 'utf8') : '';
      }
    }
  };
  walk(join(root, 'design'));
  return files;
}

/** The font files of `design/fonts/` as base64, by path under it (the renderer inlines them). */
export function readFonts(root: string): Record<string, string> {
  const fonts: Record<string, string> = {};
  const base = join(root, 'design', 'fonts');
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        fonts[relative(base, full).split(sep).join('/')] = readFileSync(full).toString('base64');
      }
    }
  };
  walk(base);
  return fonts;
}
