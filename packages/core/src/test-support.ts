import { checkModel, type Finding } from './index.js';

const raw = import.meta.glob('../fixtures/notes/**/*.{json,md,ts,tsx,css,svg}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const seedRaw = import.meta.glob('../seed/**/*.{json,md,tsx,ts,css,svg}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The seed catalog, a map of paths relative to `design/` to contents. */
export function seedCatalog(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(seedRaw)) files[path.replace('../seed/', '')] = text;
  return files;
}

/** The demo model, a map of `design/…` paths to contents. */
export function notesModel(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(raw)) {
    files[path.replace('../fixtures/notes/', '')] = text;
  }
  return files;
}

// biome-ignore lint/suspicious/noExplicitAny: tests edit JSON files freely
export type Json = any;

/** A copy of a model with one JSON file edited. */
export function editJson(files: Record<string, string>, path: string, edit: (json: Json) => void) {
  const json = JSON.parse(files[path] as string);
  edit(json);
  return { ...files, [path]: `${JSON.stringify(json, null, 2)}\n` };
}

/** A copy of a model with one text file changed. */
export function editText(
  files: Record<string, string>,
  path: string,
  edit: (text: string) => string,
) {
  return { ...files, [path]: edit(files[path] as string) };
}

export function errors(findings: readonly Finding[]): Finding[] {
  return findings.filter((f) => f.severity === 'error');
}

/** The error findings of a model's check. */
export function run(files: Record<string, string>): Finding[] {
  return errors(checkModel(files).findings);
}
