import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { KitMap } from '@studio/renderer-web';
import { build, type Message, type Plugin } from 'esbuild';

const require = createRequire(import.meta.url);
/** studio's own React, shared by the kit bundles and the server renderer (FND §3). */
const REACT = require.resolve('react');
const JSX_RUNTIME = require.resolve('react/jsx-runtime');

const EXTENSIONS = ['', '.tsx', '.ts', '.css', '/index.tsx', '/index.ts'];

function resolveRelative(importer: string, spec: string, files: Record<string, string>) {
  const parts = importer.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  const base = parts.join('/');
  // `./Button.js` names `./Button.tsx` in a TypeScript source.
  const stripped = base.replace(/\.js$/, '');
  for (const candidate of [base, stripped]) {
    for (const ext of EXTENSIONS) if (candidate + ext in files) return candidate + ext;
  }
  return undefined;
}

function plugin(files: Record<string, string>): Plugin {
  return {
    name: 'studio-kit',
    setup(b) {
      b.onResolve({ filter: /^studio:/ }, (args) => ({
        path: args.path.slice('studio:'.length),
        namespace: 'studio',
      }));
      b.onResolve({ filter: /^react$/ }, () => ({ path: REACT, external: true }));
      b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
        path: JSX_RUNTIME,
        external: true,
      }));
      b.onResolve({ filter: /^\.{1,2}\// }, (args) => {
        const path = resolveRelative(args.importer, args.path, files);
        return path
          ? { path, namespace: 'studio' }
          : { errors: [{ text: `cannot resolve "${args.path}" under design/kit/web/` }] };
      });
      b.onResolve({ filter: /.*/ }, (args) => ({
        errors: [
          { text: `"${args.path}" is not allowed: a kit imports react and design/kit/web/ only` },
        ],
      }));
      b.onLoad({ filter: /.*/, namespace: 'studio' }, (args) => {
        const contents = files[args.path] ?? '';
        if (args.path.endsWith('.css')) return { contents: '', loader: 'js' };
        return { contents, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts' };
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
export async function loadKit(files: Record<string, string>, names: string[]): Promise<KitMap> {
  const kit: KitMap = {};
  const dir = mkdtempSync(join(tmpdir(), 'studio-kit-'));
  try {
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
        const failure = error as { errors?: Message[]; message?: string };
        kit[name] = {
          error: `failed to build: ${describe(failure.errors?.[0]) || failure.message}`,
        };
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return kit;
}
