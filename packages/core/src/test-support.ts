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

const fontRaw = import.meta.glob('../fixtures/fonts/*.ttf', {
  query: '?inline',
  import: 'default',
  eager: true,
});
/** The demo's font files, as base64 by path under `design/fonts/`: a subset of Liberation (SIL OFL). */
export function demoFonts(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, url] of Object.entries(fontRaw)) {
    out[path.replace('../fixtures/fonts/', '')] = String(url).slice(String(url).indexOf(',') + 1);
  }
  // Next to the fonts, as the export copies it; the real text is in `fixtures/fonts/OFL.txt`.
  out['OFL.txt'] = 'T0ZM';
  return out;
}

/** A model whose type families name the demo's font files, as an export needs. */
export function withDemoFontFiles(files: Record<string, string>): Record<string, string> {
  return editJson(files, 'design/tokens/type.json', (j: Json) => {
    j.type.family.sans.$extensions = {
      studio: { fontFiles: { 400: 'Sans-400.ttf', 700: 'Sans-700.ttf' } },
    };
    j.type.family.mono.$extensions = { studio: { fontFiles: { 400: 'Mono-400.ttf' } } };
  });
}
