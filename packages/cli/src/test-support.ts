import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceName } from '@studio/core';
import type { Critic } from './index.js';

/** A one-pixel PNG: the stand-in of a reference when a test does not start Chromium. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

/** `renderReferences` without a browser: a placeholder document and picture for each reference. */
export const noBrowserReferences: Critic['renderReferences'] = async ({ plan }) => ({
  references: plan.map((r) => ({
    name: referenceName(r),
    html: `<!doctype html>\n<title>${referenceName(r)}</title>\n`,
    png: PIXEL,
  })),
  findings: [],
});

const FONTS = fileURLToPath(new URL('../../core/fixtures/fonts', import.meta.url));

/**
 * The demo model's fonts: a subset of Liberation Sans and Liberation Mono (SIL OFL) under
 * `<design>/fonts/`, named by `fontFiles` in `type.json`, as an export needs (HOF §6).
 */
export function addDemoFonts(design: string): void {
  mkdirSync(join(design, 'fonts'), { recursive: true });
  for (const file of readdirSync(FONTS))
    copyFileSync(join(FONTS, file), join(design, 'fonts', file));
  const path = join(design, 'tokens', 'type.json');
  const json = JSON.parse(readFileSync(path, 'utf8'));
  const files = {
    sans: { 400: 'Sans-400.ttf', 700: 'Sans-700.ttf' },
    mono: { 400: 'Mono-400.ttf' },
  };
  for (const [name, fontFiles] of Object.entries(files)) {
    json.type.family[name].$extensions = { studio: { fontFiles } };
  }
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
}
