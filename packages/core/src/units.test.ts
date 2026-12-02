import { describe, expect, test } from 'vitest';
import { designMdFindings, parseFrontMatter } from './checks/docs.js';
import { literalProblems, parseCss } from './checks/kit-source.js';
import { composeState } from './compose.js';
import { renderIA } from './ia.js';
import { parseJson } from './json.js';
import { loadModel } from './model.js';
import { notesModel } from './test-support.js';
import {
  composite,
  contrastRatio,
  flattenTokenFile,
  type Rgba,
  resolveTokens,
  TOKEN_DIR,
  toRgba,
} from './tokens.js';

describe('parseJson', () => {
  test('parses valid JSON', () => {
    expect(parseJson('{"a": [1, 2]}')).toEqual({ ok: true, value: { a: [1, 2] } });
  });
  test.each([
    ['{\n  "a": 1,\n  "b": \n}', 4],
    ['{\n  "a": 1\n  "b": 2\n}', 3],
    ['[1,\n2,\n', 3],
    ['{"a": "x\ny"}', 1],
    ['{"a": tru}', 1],
    ['{"a": 1}\n\nnope', 3],
    ['', 1],
    ['{\n  "a": "x\ty"\n}', 2],
    ['{\n  "a": "x\\qy"\n}', 2],
    ['{\n  "a": "\\u12g4"\n}', 2],
  ])('gives the line of the error in %j', (text, line) => {
    const r = parseJson(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.line).toBe(line);
  });
});

describe('WCAG 2 contrast', () => {
  const c = (hex: string) =>
    toRgba({
      colorSpace: 'srgb',
      components: [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255),
      hex,
    }) as Rgba;
  test('black on white is 21:1, a color on itself 1:1', () => {
    expect(contrastRatio(c('#000000'), c('#ffffff'))).toBeCloseTo(21, 5);
    expect(contrastRatio(c('#777777'), c('#777777'))).toBeCloseTo(1, 5);
  });
  test('#767676 on white is just above 4.5:1, #777777 just below', () => {
    expect(contrastRatio(c('#767676'), c('#ffffff'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c('#777777'), c('#ffffff'))).toBeLessThan(4.5);
  });
  test('alpha composites over the background', () => {
    const half = composite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 1, g: 1, b: 1, a: 1 });
    expect(half).toEqual({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
  });
});

describe('token resolver', () => {
  const file = (name: 'type.json', json: unknown) => flattenTokenFile(name, json);
  test('resolves aliases inside a typography value, per theme', () => {
    const set = resolveTokens({
      'type.json': file('type.json', {
        type: {
          weight: { bold: { $type: 'fontWeight', $value: 700 } },
          title: {
            $type: 'typography',
            $value: {
              fontFamily: ['Inter'],
              fontSize: { value: 24, unit: 'px' },
              fontWeight: '{type.weight.bold}',
              lineHeight: 1.3,
              letterSpacing: { value: 0, unit: 'px' },
            },
          },
        },
      }),
    });
    expect(set.findings).toEqual([]);
    const title = set.light.get('type.title')?.value as { fontWeight: number } | undefined;
    expect(title?.fontWeight).toBe(700);
  });
  test('an alias in a color file sees its own theme', () => {
    const light = flattenTokenFile('color.light.json', {
      color: {
        a: {
          $type: 'color',
          $value: { colorSpace: 'srgb', components: [1, 1, 1], hex: '#ffffff' },
        },
        b: { $type: 'color', $value: '{color.a}' },
      },
    });
    const dark = flattenTokenFile('color.dark.json', {
      color: {
        a: {
          $type: 'color',
          $value: { colorSpace: 'srgb', components: [0, 0, 0], hex: '#000000' },
        },
        b: { $type: 'color', $value: '{color.a}' },
      },
    });
    const set = resolveTokens({ 'color.light.json': light, 'color.dark.json': dark });
    expect(set.findings).toEqual([]);
    expect(toRgba(set.light.get('color.b')?.value)?.r).toBe(1);
    expect(toRgba(set.dark.get('color.b')?.value)?.r).toBe(0);
  });
  test('findings point into the file', () => {
    const flat = file('type.json', {
      type: { x: { $type: 'number', $value: '{type.nope}' }, y: 1 },
    });
    expect(flat.findings.map((f) => [f.file, f.pointer])).toEqual([
      [`${TOKEN_DIR}type.json`, '/type/y'],
    ]);
    const set = resolveTokens({ 'type.json': flat });
    expect(set.findings.some((f) => f.pointer === '/type/x/$value')).toBe(true);
  });
  test('an unsupported $type, a file holding the wrong group, a bad name', () => {
    expect(
      file('type.json', { type: { x: { $type: 'gradient', $value: 1 } } }).findings.length,
    ).toBeGreaterThan(0);
    expect(file('type.json', { color: {} }).findings.length).toBeGreaterThan(0);
    expect(
      file('type.json', { type: { Bad: { $type: 'number', $value: 1 } } }).findings[0]?.pointer,
    ).toBe('/type/Bad');
  });
});

describe('css tokenizer', () => {
  test('declarations with their lines and selectors, nested rules, comments, strings', () => {
    const { decls, atRules } = parseCss(
      '/* c */\n.a {\n  color: var(--x); /* ; */\n  content: "a;b";\n  &:hover { margin: 0 }\n}\n@media (min-width: 1px) {\n  .b { gap: 0 }\n}\n',
    );
    expect(decls.map((d) => [d.prop, d.line, d.selector])).toEqual([
      ['color', 3, '.a'],
      ['content', 4, '.a'],
      ['margin', 5, '.a &:hover'],
      ['gap', 8, '@media (min-width: 1px) .b'],
    ]);
    expect(atRules).toEqual([{ name: '@media', line: 7 }]);
  });
  test.each([
    ['color', 'var(--c)', []],
    ['margin', '0', []],
    ['width', 'calc(100% - var(--space-4))', []],
    ['border', 'var(--w) solid var(--c)', []],
    ['background', 'transparent', []],
    ['color', 'currentColor', []],
    ['width', '#fff', ['literal color #fff']],
    ['width', 'rgb(0 0 0)', ['literal color rgb()']],
    ['margin', '4px', ['literal 4px']],
    ['margin', '1rem 0', ['literal 1rem']],
    ['gap', 'var(--a, 4px)', ['var() with a fallback']],
    ['width', 'calc(var(--a) + 2px)', ['literal 2px']],
    ['border-color', 'Red', ['literal color Red']],
    ['z-index', '10', ['literal z-index 10']],
    ['z-index', 'var(--z)', []],
    ['animation-duration', '0.2s', ['literal 0.2s']],
  ])('%s: %s', (prop, value, expected) => {
    expect(literalProblems(prop, value)).toEqual(expected);
  });
});

describe('front matter', () => {
  test('reads scalars, flow lists and maps, and indented blocks', () => {
    const fm = parseFrontMatter(
      '---\ncomponent: Button\nprovenance:\n  source: extracted\n  from:\n    - a.dart:1\n---\nbody',
    );
    expect(fm).toEqual({
      data: { component: 'Button', provenance: { source: 'extracted', from: ['a.dart:1'] } },
      bodyLine: 8,
      keyLines: { component: 2, provenance: 3 },
    });
    expect(
      parseFrontMatter('---\nprovenance: { source: seed, from: [a:1, b:2] }\n---\n'),
    ).toMatchObject({
      data: { provenance: { source: 'seed', from: ['a:1', 'b:2'] } },
    });
    expect(
      parseFrontMatter('---\nprovenance: { source: seed, from: ["a,b.ts:8", c] }\n---\n'),
    ).toMatchObject({
      data: { provenance: { from: ['a,b.ts:8', 'c'] } },
    });
    expect('error' in parseFrontMatter('no front matter')).toBe(true);
  });
});

describe('design-md', () => {
  const doc = (decisions: string) => `## Intent\n\nx\n\n## Decisions\n\n${decisions}\n`;
  test('accepts the forms of FND §2.2', () => {
    const text = doc(
      '- **D1** (2026-12-02) Rule one. [page:home] [component:Button]\n- ~~**D2** (2026-12-02) Old.~~\n- **D3** (2026-12-02) (proposed) New. (replaces D2) [token:color.primary] [state:HOME-LIST] [entity:note]',
    );
    expect(designMdFindings('design/DESIGN.md', text)).toEqual([]);
  });
  test('rejects a bad date and prose between bullets', () => {
    const found = designMdFindings(
      'design/DESIGN.md',
      doc('- **D1** (2026-13-40) Rule.\nSome prose.'),
    );
    expect(found.map((f) => f.line)).toEqual([7, 8]);
  });
});

describe('composition', () => {
  const { model } = loadModel(notesModel());
  const list = model.pages.find((p) => p.id === 'notes-list');
  const edit = model.pages.find((p) => p.id === 'note-edit');
  const types = (
    nodes: { type: string; slots: Record<string, unknown[]>; children: unknown[] }[],
  ): string[] => nodes.map((n) => n.type);

  test('list-detail draws the list only at compact, the detail instead when a note is selected', () => {
    const slotsAt = (index: number, cls: 'compact' | 'expanded') => {
      const composed = composeState(model, list, index, cls);
      const root = composed.base.find((n) => n.type === '@page');
      return Object.keys(root?.slots ?? {});
    };
    expect(slotsAt(0, 'expanded')).toEqual(['list', 'detail', 'actions']);
    expect(slotsAt(0, 'compact')).toEqual(['list', 'actions']);
    expect(slotsAt(1, 'compact')).toEqual(['detail', 'actions']);
  });

  test('when, entity views and component adaptation', () => {
    const empty = composeState(model, list, 2, 'expanded');
    const root = empty.base.find((n) => n.type === '@page');
    // The Collection (drawing nothing), the Status shown by `when`, and the filter row remain.
    expect(types(root?.slots.list ?? [])).toEqual(['Collection', 'Status', 'Inline']);
    const typical = composeState(model, list, 0, 'expanded').base.find((n) => n.type === '@page');
    expect(types((typical?.slots.list?.[0]?.children ?? []) as never)).toEqual(['ListItem']);
    // Dialog is drawn as a Sheet at compact, on the drawer layer, and stays a Dialog by its written type.
    const compact = composeState(model, list, 5, 'compact').overlays[0];
    expect([compact?.root.type, compact?.root.sourceType, compact?.layer]).toEqual([
      'Sheet',
      'Dialog',
      'drawer',
    ]);
    const wide = composeState(model, list, 5, 'expanded').overlays[0];
    expect([wide?.root.type, wide?.layer]).toEqual(['Dialog', 'modal']);
  });

  test('a Slot nested in a layout zone is replaced by the page', () => {
    const files = notesModel();
    const layout = JSON.parse(files['design/layout/app.json'] as string);
    layout.zones.main = [{ type: 'Stack', children: layout.zones.main }];
    files['design/layout/app.json'] = JSON.stringify(layout);
    const loaded = loadModel(files).model;
    const entry = loaded.pages.find((p) => p.id === 'notes-list');
    const stack = composeState(loaded, entry, 0, 'expanded').base.find((n) => n.type === 'Stack');
    expect(types(stack?.children ?? [])).toEqual(['@page']);
  });

  test('AppBar actions overflow into a Menu at compact', () => {
    const bar = (cls: 'compact' | 'expanded') =>
      composeState(model, edit, 0, cls).base.find((n) => n.type === 'AppBar');
    expect(types(bar('expanded')?.slots.actions ?? [])).toEqual(['IconButton', 'IconButton']);
    expect(types(bar('compact')?.slots.actions ?? [])).toEqual(['IconButton', 'Menu']);
  });
});

describe('IA.md', () => {
  test('lists entities, pages and navigation, in the order of the files', () => {
    const ia = renderIA(loadModel(notesModel()).model);
    expect(ia.startsWith('# Information architecture\n')).toBe(true);
    expect(ia).toContain('### folder');
    expect(ia).toContain('| notes/note-edit | `/notes/:id` | form | note: note |');
    expect(ia.endsWith('\n')).toBe(true);
  });
});
