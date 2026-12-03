import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('declares an inline favicon in the studio page', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  expect(html).toMatch(
    /<link\b(?=[^>]*\srel=["']icon["'])(?=[^>]*\shref=["']data:[^"']*["'])[^>]*>/i,
  );
});
