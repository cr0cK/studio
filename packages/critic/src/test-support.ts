import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Finding, loadModel, type Model } from '@studio/core';
import { type RenderChecksOptions, runRenderChecks } from './checks.js';

const DEMO = fileURLToPath(new URL('../../core/fixtures/notes', import.meta.url));

/** The demo model as a map of `design/…` paths to contents. */
export function demoFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[relative(DEMO, full).split(sep).join('/')] = readFileSync(full, 'utf8');
    }
  };
  walk(join(DEMO, 'design'));
  return files;
}

/** Edits a copy of the demo files. */
export function edit(change: (files: Record<string, string>) => void): Record<string, string> {
  const files = demoFiles();
  change(files);
  return files;
}

export function replaceIn(files: Record<string, string>, path: string, from: string, to: string) {
  const text = files[path];
  if (text === undefined || !text.includes(from)) throw new Error(`${path} has no "${from}"`);
  files[path] = text.replace(from, to);
}

export function load(files: Record<string, string>): Model {
  const { model, findings } = loadModel(files);
  const errors = findings.filter((f) => f.severity === 'error');
  if (errors.length > 0) throw new Error(`the model does not load: ${JSON.stringify(errors)}`);
  return model;
}

/** The render checks over some pages of a model made of `files`. */
export function renderChecks(
  files: Record<string, string>,
  options: { pages?: string[]; quick?: boolean } & Partial<Omit<RenderChecksOptions, 'pages'>> = {},
): Promise<Finding[]> {
  const model = load(files);
  const { pages, quick, ...rest } = options;
  return runRenderChecks({
    layout: false,
    withLayout: true,
    ...rest,
    model,
    files,
    pages: pages ? model.pages.filter((p) => pages.includes(p.id)) : model.pages,
    quick: quick ?? false,
  });
}

export const errorIds = (findings: Finding[]) =>
  [...new Set(findings.filter((f) => f.severity === 'error').map((f) => f.check))].sort();

const FONT_DIR = fileURLToPath(new URL('../../core/fixtures/fonts', import.meta.url));

/** The demo's font files as base64, by path under `design/fonts/`. */
export function demoFonts(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(FONT_DIR).map((name) => [
      name,
      readFileSync(join(FONT_DIR, name)).toString('base64'),
    ]),
  );
}

/** The demo files with type families that name the demo's font files, as an export needs. */
export function fontedFiles(change: (files: Record<string, string>) => void = () => {}) {
  return edit((files) => {
    const type = JSON.parse(files['design/tokens/type.json'] as string);
    type.type.family.sans.$extensions = {
      studio: { fontFiles: { 400: 'Sans-400.ttf', 700: 'Sans-700.ttf' } },
    };
    type.type.family.mono.$extensions = { studio: { fontFiles: { 400: 'Mono-400.ttf' } } };
    files['design/tokens/type.json'] = `${JSON.stringify(type, null, 2)}\n`;
    change(files);
  });
}
