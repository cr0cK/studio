import type { Studio } from './schema/files.js';

/**
 * The files `studio init` writes (FND §5), as a map of `design/…` paths to contents: the seed
 * catalog given as a map of paths relative to `design/` (kit, icons, archetypes, patterns, layers,
 * layout, placeholder tokens), plus `studio.json` at `stage: ia`, `.gitignore`, `DESIGN.md` with
 * its two empty sections, and an empty `entities.json`.
 */
export function initFiles(
  seed: Readonly<Record<string, string>>,
  product: string,
): Record<string, string> {
  const studio: Studio = {
    model: 1,
    product,
    locale: 'en',
    stage: 'ia',
    minTarget: 44,
    viewports: {},
    copy: { more: 'More' },
    provenance: { source: 'seed' },
  };
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(seed)) files[`design/${path}`] = text;
  files['design/studio.json'] = `${JSON.stringify(studio, null, 2)}\n`;
  files['design/.gitignore'] = '/.render/\n/.export/\n';
  files['design/DESIGN.md'] = `# ${product} design\n\n## Intent\n\n## Decisions\n`;
  files['design/entities.json'] = '{}\n';
  return files;
}
