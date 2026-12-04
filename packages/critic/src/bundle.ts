import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveKitImport } from '@studio/core';
import type { KitMap } from '@studio/renderer-web';
import { describeThrown } from '@studio/renderer-web';
import { build, type Loader, type Message, type Plugin } from 'esbuild';

const require = createRequire(import.meta.url);
/** studio's own React, shared by the kit bundles and the server renderer (FND §3). */
const REACT = require.resolve('react');
const JSX_RUNTIME = require.resolve('react/jsx-runtime');

const LOADERS: Partial<Record<string, Loader>> = {
  '.tsx': 'tsx',
  '.jsx': 'jsx',
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.json': 'json',
};

function plugin(files: Record<string, string>): Plugin {
  return {
    name: 'studio-kit',
    setup(b) {
      b.onResolve({ filter: /^studio:/ }, (args) => ({
        path: args.path.slice('studio:'.length),
        namespace: 'studio',
      }));
      b.onResolve({ filter: /^studio-external:/ }, (args) => ({
        path: args.path === 'studio-external:react' ? REACT : JSX_RUNTIME,
        external: true,
      }));
      b.onResolve({ filter: /^(react|react\/jsx-runtime)$/ }, (args) => ({
        path: args.path,
        namespace: 'studio-react',
      }));
      b.onLoad({ filter: /.*/, namespace: 'studio-react' }, (args) => {
        // Shim React through ESM re-exports so CommonJS kit helpers (`require('react')`) work in ESM output.
        const ext = `studio-external:${args.path}`;
        return {
          contents: `import m from ${JSON.stringify(ext)}; export * from ${JSON.stringify(ext)}; export default m;`,
          loader: 'js',
        };
      });
      b.onResolve({ filter: /^\.{1,2}\// }, (args) => {
        // The worker can preview shared files in this snapshot. Source checks enforce FND §2.5.
        const { path } = resolveKitImport(files, args.importer, args.path, 'design');
        return path
          ? { path, namespace: 'studio' }
          : { errors: [{ text: `cannot resolve "${args.path}" under design/` }] };
      });
      b.onResolve({ filter: /.*/ }, (args) => ({
        errors: [
          { text: `"${args.path}" is not allowed: a kit imports react and design/kit/web/ only` },
        ],
      }));
      b.onLoad({ filter: /.*/, namespace: 'studio' }, (args) => {
        const contents = files[args.path] ?? '';
        if (args.path.endsWith('.css')) return { contents: '', loader: 'js' };
        return { contents, loader: LOADERS[extname(args.path)] ?? 'ts' };
      });
    },
  };
}

const describe = (m: Message | undefined): string =>
  m
    ? `${m.text}${m.location ? ` (${m.location.file}:${m.location.line})` : ''}`
    : 'the build failed';

/**
 * Bundles each kit component with esbuild, `react` and `react/jsx-runtime` left external and
 * resolved to this installation's React, and loads it. A component that fails to build is an
 * error entry; the others are unaffected (FND §3 "Failures").
 */
export async function loadKit(
  files: Record<string, string>,
  names: string[],
  dir: string,
): Promise<KitMap> {
  const kit: KitMap = {};
  for (const name of names) {
    const entry = `design/kit/web/${name}.tsx`;
    if (!(entry in files)) {
      kit[name] = { error: `${entry} is missing` };
      continue;
    }
    try {
      const result = await build({
        entryPoints: [`studio:${entry}`],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        jsx: 'automatic',
        absWorkingDir: dir,
        logLevel: 'silent',
        plugins: [plugin(files)],
      });
      const file = join(dir, `${name}.mjs`);
      writeFileSync(file, result.outputFiles[0]?.text ?? '');
      const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
      kit[name] =
        typeof mod.default === 'function'
          ? { component: mod.default as never }
          : { error: `${entry} does not default-export a component` };
    } catch (error) {
      const failure = error as { errors?: Message[] } | null;
      kit[name] = {
        error: `failed to build: ${failure?.errors?.[0] ? describe(failure.errors[0]) : describeThrown(error)}`,
      };
    }
  }
  return kit;
}
