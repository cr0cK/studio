import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { outputPath, specPath } from './sdp-paths.js';

test('resolves cwd-relative specs and root-relative exports through in-repo symlinks', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'studio-sdp-paths-')));
  try {
    const root = join(dir, 'product');
    const nested = join(root, 'nested');
    const alias = join(dir, 'alias');
    const outside = join(dir, 'product-sibling');
    mkdirSync(nested, { recursive: true });
    mkdirSync(outside);
    mkdirSync(join(root, 'design'));
    symlinkSync(root, alias);
    symlinkSync(nested, join(root, 'linked'));
    writeFileSync(join(nested, 'spec.md'), 'inside');
    writeFileSync(join(outside, 'spec.md'), 'outside');
    writeFileSync(join(dir, 'outside.md'), 'outside');
    writeFileSync(join(root, 'X.md'), 'inside');
    symlinkSync(join(outside, 'spec.md'), join(nested, 'outside.md'));
    symlinkSync(join(outside, 'missing'), join(root, 'dangling'));
    expect(specPath(alias, join(alias, 'nested'), 'spec.md')).toEqual({
      absolute: join(nested, 'spec.md'),
      name: join('nested', 'spec.md'),
    });
    expect(specPath(alias, alias, 'linked/spec.md')).toEqual(specPath(root, nested, 'spec.md'));
    expect(specPath(root, root, 'design/../X.md')).toEqual({
      absolute: join(root, 'X.md'),
      name: 'X.md',
    });
    expect(outputPath(alias, 'linked/new/bundle')).toEqual({
      absolute: join(nested, 'new', 'bundle'),
      name: join('nested', 'new', 'bundle'),
    });
    expect(() => specPath(root, root, '../outside.md')).toThrow(
      expect.objectContaining({ code: 'invalid-path' }),
    );
    for (const spec of ['outside.md', 'missing.md', '.']) {
      expect(() => specPath(root, nested, spec)).toThrow(
        expect.objectContaining({ code: 'invalid-path' }),
      );
    }
    for (const out of ['dangling/bundle', join(outside, 'new', 'bundle')]) {
      expect(() => outputPath(root, out)).toThrow(
        expect.objectContaining({ code: 'invalid-path' }),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
