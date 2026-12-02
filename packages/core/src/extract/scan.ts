import { CssSyntaxError, scanCss } from './css.js';
import { DartScanner } from './dart.js';
import { type Inventory, ItemCollector } from './inventory.js';

/** Directories the scanner never reads (FND §6.1). */
export const IGNORED_DIRS: readonly string[] = ['build', '.dart_tool', 'node_modules'];

/** Whether a path is one the scanner reads: Dart or CSS, outside the ignored directories. */
export function isScanned(path: string): boolean {
  const parts = path.split('/');
  if (parts.slice(0, -1).some((p) => IGNORED_DIRS.includes(p))) return false;
  const name = parts[parts.length - 1] as string;
  if (name.endsWith('.g.dart') || name.endsWith('.freezed.dart')) return false;
  return name.endsWith('.dart') || name.endsWith('.css');
}

/**
 * Scans source files, a map of `/`-separated paths to contents (FND §6.1). It never runs the code;
 * a file it cannot parse is listed under `skipped`, and the others are read.
 */
export function scanSources(files: Record<string, string>): Inventory {
  const paths = Object.keys(files).filter(isScanned).sort();
  const items = new ItemCollector();
  const dart = new DartScanner();
  const skipped: { file: string; reason: string }[] = [];
  for (const path of paths) {
    const src = files[path] as string;
    if (path.endsWith('.dart')) dart.add(path, src);
    else {
      // A file's items are kept apart until it parses, so a late error leaves none of them.
      const own = new ItemCollector();
      try {
        scanCss(path, src, own);
      } catch (error) {
        if (!(error instanceof CssSyntaxError)) throw error;
        skipped.push({ file: path, reason: `not parsable as CSS: ${error.message}` });
        continue;
      }
      for (const item of own.items) {
        const { locations, ...draft } = item;
        for (const location of locations) items.add(draft, location);
      }
    }
  }
  dart.collect(items);
  skipped.push(...dart.skipped);
  skipped.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { items: items.items, skipped };
}
