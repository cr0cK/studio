import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { decorate } from './draw.js';

const html = (node: unknown) => renderToStaticMarkup(node as never);

test('a kit root that is already a link leads to the target picture, not where the kit pointed', () => {
  const root = createElement('a', { href: 'https://elsewhere.test/', className: 'x' }, 'Go');
  const to = html(decorate(root, {}, { to: 'S2', href: 'S2.light.375.html' }));
  expect(to).toContain('href="S2.light.375.html"');
  expect(to).toContain('data-studio-to="S2"');
  expect(to).not.toContain('elsewhere');
  // no picture: inert, and the authored href is gone
  const inert = html(decorate(root, {}, { to: 'S2', href: undefined }));
  expect(inert).not.toContain('href=');
  expect(inert).toContain('aria-disabled="true"');
});
