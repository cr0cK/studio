import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { loadKit } from './bundle.js';

const kitDir = 'design/kit/web';
const modules = ['theme.js', 'theme/index.tsx', 'theme.tsx'];
const combinations = Array.from({ length: 1 << modules.length }, (_, mask) => {
  const present = modules.filter((_, i) => mask & (1 << i));
  return { label: present.join(', ') || 'no files', present };
});

describe.each(['./theme', './theme.js'])('kit import %s', (specifier) => {
  test.each(combinations)('matches esbuild with $label', async ({ present }) => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-kit-resolution-'));
    const files = Object.fromEntries(
      present.map((name) => [`${kitDir}/${name}`, `export default ${JSON.stringify(name)};`]),
    );
    files[`${kitDir}/Button.tsx`] =
      `import theme from '${specifier}'; export default function Button() { return theme; }`;
    try {
      for (const [file, contents] of Object.entries(files)) {
        const path = join(dir, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
      }
      let expected: string | undefined;
      await build({
        stdin: { contents: '' },
        absWorkingDir: dir,
        bundle: true,
        write: false,
        platform: 'node',
        logLevel: 'silent',
        plugins: [
          {
            name: 'native-resolution',
            setup(b) {
              b.onStart(async () => {
                const { path } = await b.resolve(specifier, {
                  importer: join(dir, kitDir, 'Button.tsx'),
                  resolveDir: join(dir, kitDir),
                  kind: 'import-statement',
                });
                if (path) expected = relative(join(dir, kitDir), path);
              });
            },
          },
        ],
      });
      const { Button } = await loadKit(files, ['Button'], dir);
      const actual =
        Button && 'component' in Button
          ? renderToStaticMarkup(
              createElement(Button.component, { variant: {}, state: '', props: {}, slots: {} }),
            )
          : undefined;
      expect(actual, Button && 'error' in Button ? Button.error : undefined).toBe(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
