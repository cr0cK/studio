#!/usr/bin/env node
// Lists the states of the pinned mockup (input/NAV.html), or splits it for the run's brief.
//   node states.mjs                 -> JSON array of { id, route, kind, vp, screen, label, summary, rules }
//   node states.mjs --split <dir>   -> also writes <dir>/<ID>.html (the state's markup), <dir>/product.css
//                                      (the mockup's stylesheet) and <dir>/index.json
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NAV = join(dirname(fileURLToPath(import.meta.url)), 'input', 'NAV.html');

const decodeEntities = (s) =>
  s
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"');

export function parseStates(html = readFileSync(NAV, 'utf8')) {
  const out = [];
  const re = /<template data-state id="([^"]+)"([^>]*)>([\s\S]*?)<\/template>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attr = (n) => {
      const a = new RegExp(`data-${n}="([^"]*)"`).exec(m[2]);
      return a ? decodeEntities(a[1]) : undefined;
    };
    out.push({
      id: m[1],
      route: attr('route'),
      kind: attr('kind'),
      vp: attr('vp') ?? 'phone',
      screen: attr('screen'),
      label: attr('label'),
      summary: attr('summary'),
      rules: attr('rules'),
      markup: m[3],
    });
  }
  return out;
}

export function productCss(html = readFileSync(NAV, 'utf8')) {
  const m = /<style id="product"[^>]*>([\s\S]*?)<\/style>/.exec(html);
  return m?.[1] ?? '';
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const states = parseStates();
  const i = process.argv.indexOf('--split');
  const index = states.map(({ markup, ...s }) => s);
  if (i > 0) {
    const dir = process.argv[i + 1];
    mkdirSync(dir, { recursive: true });
    for (const s of states) writeFileSync(join(dir, `${s.id}.html`), `${s.markup.trim()}\n`);
    writeFileSync(join(dir, 'product.css'), productCss());
    writeFileSync(join(dir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  }
  console.log(JSON.stringify(index, null, 2));
}
