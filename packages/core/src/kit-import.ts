const KIT_WEB = 'design/kit/web/';
// esbuild's default resolveExtensions, for both file and directory index lookup.
const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.css', '.json'];

export const isKitScript = (file: string): boolean =>
  file.startsWith(KIT_WEB) && /\.(?:[jt]sx?|mjs|cjs)$/.test(file);

/** Resolve a relative kit import within the requested part of the in-memory design snapshot. */
export function resolveKitImport(
  files: Readonly<Record<string, string>>,
  importer: string,
  specifier: string,
  scope: 'kit' | 'design' = 'kit',
): { path?: string; problem?: 'outside-kit' | 'missing' } {
  const parts = importer.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  const base = parts.join('/');
  const root = scope === 'design' ? 'design/' : KIT_WEB;
  const inScope = base.startsWith(root);
  if (!inScope && `${base}/` !== root) return { problem: 'outside-kit' };

  const exists = (file: string) => Object.hasOwn(files, file);
  // esbuild probes only the CSS extension for stylesheet @import rules.
  const extensions = importer.endsWith('.css') ? ['.css'] : EXTENSIONS;
  const withExtension = (stem: string) => extensions.map((ext) => `${stem}${ext}`).find(exists);
  if (inScope && !specifier.endsWith('/')) {
    if (exists(base)) return { path: base };
    const file = withExtension(base);
    if (file) return { path: file };

    // esbuild tries TypeScript substitutions for .js/.jsx before directory lookup.
    const stem = base.replace(/\.jsx?$/, '');
    if (stem !== base) {
      const source = [`${stem}.ts`, `${stem}.tsx`].find(exists);
      if (source) return { path: source };
    }
  }
  const index = withExtension(`${base}/index`);
  return index ? { path: index } : { problem: 'missing' };
}
