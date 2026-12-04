import { describe, expect, test } from 'vitest';
import { checkModel, type Finding, findingSchema } from './index.js';
import { editJson, editText, errors, type Json, notesModel, run } from './test-support.js';

const base = notesModel();
const P = 'design/pages/notes/notes-list.json';
const E = 'design/pages/notes/note-edit.json';

/** Errors of a variant, which must all be of one check; returns them. */
function only(files: Record<string, string>, check: string, count?: number): Finding[] {
  const found = run(files);
  if (count !== undefined) expect(found).toHaveLength(count);
  expect(found.map((f) => f.check)).not.toEqual([]);
  expect([...new Set(found.map((f) => f.check))]).toEqual([check]);
  return found;
}

/** The finding at a file and pointer (or line). */
function at(found: Finding[], file: string, where: { pointer?: string; line?: number }): Finding {
  const hit = found.find(
    (f) =>
      f.file === file &&
      (where.pointer === undefined || f.pointer === where.pointer) &&
      (where.line === undefined || f.line === where.line),
  );
  expect(hit, JSON.stringify(found, null, 1)).toBeDefined();
  return hit as Finding;
}

const lineOf = (text: string, needle: string) =>
  text.split('\n').findIndex((l) => l.includes(needle)) + 1;

const setColor = (json: Json, role: string, hex: string, alpha?: number) => {
  const c = [1, 3, 5].map((i) =>
    Number((Number.parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)),
  );
  json.color[role].$value = { colorSpace: 'srgb', components: c, ...(alpha ? { alpha } : {}), hex };
};

test('the demo model checks clean, with no warning', () => {
  expect(checkModel(base).findings).toEqual([]);
});

describe('schema', () => {
  test('malformed JSON gives its line', () => {
    const files = editText(base, 'design/entities.json', (t) =>
      t.replace('"icon": "folder",', '"icon": ,'),
    );
    const found = only(files, 'schema');
    const line = lineOf(files['design/entities.json'] as string, '"icon": ,');
    expect(at(found, 'design/entities.json', { line }).pointer).toBeUndefined();
  });

  test('an unknown key is reported at the key, one finding per key', () => {
    const files = editJson(base, P, (j) => {
      j.extra = 1;
      j.other = 2;
    });
    const found = only(files, 'schema');
    expect(found.map((f) => f.pointer).sort()).toEqual(['/extra', '/other']);
  });

  test('an unknown key deep in a node is reported at its pointer', () => {
    const files = editJson(base, E, (j) => {
      j.tree.actions[0].style = 'x';
    });
    at(only(files, 'schema'), E, { pointer: '/tree/actions/0/style' });
  });

  test('an alias that resolves to nothing', () => {
    const files = editJson(base, 'design/tokens/type.json', (j) => {
      j.type.body.$value.fontWeight = '{type.weight.nope}';
    });
    at(only(files, 'schema'), 'design/tokens/type.json', {
      pointer: '/type/body/$value/fontWeight',
    });
  });

  test('an alias cycle and an alias to another type', () => {
    const files = editJson(base, 'design/tokens/type.json', (j) => {
      j.type.weight.regular.$value = '{type.weight.bold}';
      j.type.weight.bold.$value = '{type.weight.regular}';
      j.type.title.$value.fontFamily = '{type.weight.bold}';
    });
    const found = only(files, 'schema');
    expect(found.some((f) => f.message.includes('cycle'))).toBe(true);
    at(found, 'design/tokens/type.json', { pointer: '/type/title/$value/fontFamily' });
  });

  test('a group $type is inherited, $extensions are kept on tokens and groups', () => {
    const files = editJson(base, 'design/tokens/radius.json', (j) => {
      j.radius.$type = 'dimension';
      delete j.radius.sm.$type;
      j.radius.$extensions = { studio: { note: 'group' } };
      j.radius.sm.$extensions = { vendor: { anything: [1, 2] } };
    });
    expect(checkModel(files).findings).toEqual([]);
  });

  test('$extensions is not allowed elsewhere, nor inside a $value', () => {
    const kit = editJson(base, 'design/kit/Button.json', (j) => {
      j.$extensions = {};
    });
    at(only(kit, 'schema'), 'design/kit/Button.json', { pointer: '/$extensions' });
    const value = editJson(base, 'design/tokens/radius.json', (j) => {
      j.radius.sm.$value.$extensions = {};
    });
    at(only(value, 'schema'), 'design/tokens/radius.json', {
      pointer: '/radius/sm/$value/$extensions',
    });
  });

  test('a color whose hex and components disagree', () => {
    const files = editJson(base, 'design/tokens/color.light.json', (j) => {
      j.color.primary.$value.hex = '#ff0000';
    });
    only(files, 'schema');
  });

  test('a state id used twice, and a node id used twice', () => {
    const dup = editJson(base, P, (j) => {
      j.states[1].id = 'NOTES-LIST';
    });
    at(only(dup, 'schema'), P, { pointer: '/states/1/id' });
    const nodes = editJson(base, P, (j) => {
      j.tree.list[1].id = 'x';
      j.tree.list[2].id = 'x';
    });
    at(only(nodes, 'schema'), P, { pointer: '/tree/list/2/id' });
  });

  test('a color role missing from one theme, and color tokens not under a role', () => {
    const files = editJson(base, 'design/tokens/color.dark.json', (j) => {
      delete j.color['on-surface-muted'];
    });
    at(only(files, 'schema'), 'design/tokens/color.light.json', {
      pointer: '/color/on-surface-muted',
    });
  });

  test('a required file is missing', () => {
    const files = { ...base };
    delete files['design/layers.json'];
    expect(only(files, 'schema')[0]?.file).toBe('design/layers.json');
  });

  test('a node whose slot does not accept its child, or lacks a required prop', () => {
    const accepts = editJson(base, E, (j) => {
      j.tree.fields[1].slots.error = [{ type: 'Text', props: { role: 'body', text: 'x' } }];
    });
    at(only(accepts, 'schema'), E, { pointer: '/tree/fields/1/slots/error/0' });
    const required = editJson(base, E, (j) => {
      delete j.tree.actions[0].props.label;
    });
    at(only(required, 'schema'), E, { pointer: '/tree/actions/0/props' });
  });

  test('a contract without its implementation', () => {
    const files = { ...base };
    delete files['design/kit/web/Menu.css'];
    at(only(files, 'schema'), 'design/kit/Menu.json', { pointer: '' });
  });

  test('entity views are required from the stage kit, not before', () => {
    const empty = editJson(base, 'design/entities.json', (j) => {
      j.folder.views.card = [];
    });
    at(only(empty, 'schema'), 'design/entities.json', { pointer: '/folder/views/card' });
    const ia = editJson(empty, 'design/studio.json', (j) => {
      j.stage = 'ia';
    });
    expect(checkModel(ia).findings).toMatchObject([
      { check: 'asset', severity: 'warning', pointer: '/type/display/$value/fontFamily' },
      { check: 'asset', severity: 'warning', pointer: '/type/code/$value/fontFamily' },
    ]);
  });

  test('size classes keep their bounds', () => {
    const files = editJson(base, 'design/tokens/size-class.json', (j) => {
      j['size-class'].medium.$value.value = 700;
    });
    at(only(files, 'schema'), 'design/tokens/size-class.json', {
      pointer: '/size-class/medium/$value',
    });
  });
});

describe('fixture', () => {
  test('typical has at least 3 records', () => {
    const files = editJson(base, 'design/data/note.json', (j) => {
      j.typical = j.typical.slice(0, 2);
    });
    at(only(files, 'fixture', 1), 'design/data/note.json', { pointer: '/typical' });
  });

  test('a record that fails its fields, a repeated unique value, a dangling key', () => {
    const bad = editJson(base, 'design/data/note.json', (j) => {
      j.typical[1].updated = 'yesterday';
      j.typical[2].id = 'note-1';
      j.typical[0].folderId = 'folder-9';
      j.typical[3].extra = 'x';
    });
    const found = only(bad, 'fixture');
    for (const pointer of [
      '/typical/1/updated',
      '/typical/2/id',
      '/typical/0/folderId',
      '/typical/3/extra',
    ]) {
      at(found, 'design/data/note.json', { pointer });
    }
  });

  test('a derived set is checked against the typical set of the target', () => {
    const files = editJson(base, 'design/data/note.json', (j) => {
      j.many = [{ id: 'note-1-1', title: 'T', folderId: 'folder-1', updated: '2026-01-01' }];
    });
    expect(run(files)).toEqual([]);
    const bad = editJson(files, 'design/data/note.json', (j) => {
      j.many[0].folderId = 'folder-7';
    });
    at(only(bad, 'fixture'), 'design/data/note.json', { pointer: '/many/0/folderId' });
  });
});

describe('design-md', () => {
  const file = 'design/DESIGN.md';
  test('a missing section', () => {
    const files = editText(base, file, (t) => t.replace('## Decisions', '## Notes'));
    const found = only(files, 'design-md');
    expect(found.some((f) => f.message.includes('Decisions'))).toBe(true);
  });
  test('a bullet that matches no form, with its line', () => {
    const files = editText(base, file, (t) => `${t}- D5 no form\n`);
    const line = lineOf(files[file] as string, '- D5 no form');
    at(only(files, 'design-md'), file, { line });
  });
  test('decisions are numbered from 1 without gaps', () => {
    const files = editText(base, file, (t) => `${t}- **D7** (2026-12-02) Skips five.\n`);
    at(only(files, 'design-md'), file, { line: lineOf(files[file] as string, '**D7**') });
  });
  test('replaces names a struck-through decision; tags name items correctly', () => {
    const lonely = editText(base, file, (t) => `${t}- **D5** (2026-12-02) Rule. (replaces D1)\n`);
    at(only(lonely, 'design-md'), file, { line: lineOf(lonely[file] as string, '**D5**') });
    const tag = editText(base, file, (t) => `${t}- **D5** (2026-12-02) Rule. [page:Bad_Id]\n`);
    only(tag, 'design-md');
    const missing = { ...base };
    delete missing[file];
    expect(only(missing, 'design-md')[0]?.file).toBe(file);
  });
});

describe('pattern', () => {
  const file = 'design/patterns/button.md';
  test('a missing heading', () => {
    const files = editText(base, file, (t) => t.replace('## Accessibility', '## Access'));
    const found = only(files, 'pattern');
    expect(found[0]?.line).toBe(6);
    expect(found[0]?.message).toContain('Accessibility');
  });
  test('a missing provenance, an unknown component, a family without its table', () => {
    only(
      editText(base, file, (t) => t.replace('provenance:\n  source: seed\n', '')),
      'pattern',
    );
    only(
      editText(base, file, (t) => t.replace('component: Button', 'component: Nope')),
      'pattern',
    );
    only(
      editText(base, 'design/patterns/overlays.md', (t) => t.replace(/\|.*\n/g, '')),
      'pattern',
    );
  });
});

describe('asset', () => {
  test('a font file that does not exist', () => {
    const files = editJson(base, 'design/tokens/type.json', (j) => {
      j.type.family.sans.$extensions = { studio: { fontFiles: { 400: 'Inter-Regular.woff2' } } };
    });
    at(only(files, 'asset'), 'design/tokens/type.json', {
      pointer: '/type/family/sans/$extensions/studio/fontFiles/400',
    });
    const present = { ...files, 'design/fonts/Inter-Regular.woff2': '' };
    expect(run(present)).toEqual([]);
  });
  test('a font file key that is not a weight, even when the file exists', () => {
    const file = 'design/tokens/type.json';
    const files = editJson(base, file, (j) => {
      j.type.family.sans.$extensions = { studio: { fontFiles: { book: 'Inter-Book.ttf' } } };
    });
    const found = only({ ...files, 'design/fonts/Inter-Book.ttf': '' }, 'asset', 1);
    const hit = at(found, file, { pointer: '/type/family/sans/$extensions/studio/fontFiles/book' });
    expect(hit.message).toContain('"book"');
    expect(hit.message).toContain('type.family.sans');
  });
  test('before pages, warn once per unmapped first family and for each unmapped font file', () => {
    const file = 'design/tokens/type.json';
    const files = editJson(
      { ...base, 'design/fonts/Sans-400.ttf': '' },
      'design/studio.json',
      (j) => {
        j.stage = 'ia';
      },
    );
    const found = checkModel(files).findings;
    expect(found).toHaveLength(3);
    expect(found.every((f) => f.check === 'asset' && f.severity === 'warning')).toBe(true);
    expect(at(found, file, { pointer: '/type/display/$value/fontFamily' }).message).toContain(
      'Inter',
    );
    expect(at(found, file, { pointer: '/type/code/$value/fontFamily' }).message).toContain(
      'JetBrains Mono',
    );
    at(found, 'design/fonts/Sans-400.ttf', {});
  });
  test('early font file warnings skip mapped files, licenses, and unchosen directions', () => {
    const fonts = 'design/fonts/';
    const early = editJson(base, 'design/studio.json', (j) => {
      j.stage = 'direction';
    });
    const files = editJson(
      {
        ...early,
        [`${fonts}direction-2/Inter.ttf`]: '',
        [`${fonts}direction-2/nested/Extra.WOFF2`]: '',
        [`${fonts}direction-1/Other.otf`]: '',
        [`${fonts}direction-2/OFL.txt`]: '',
        [`${fonts}Mono.otf`]: '',
        [`${fonts}Extra.WoFf`]: '',
      },
      'design/tokens/type.json',
      (j) => {
        j.type.family.inter = {
          $type: 'fontFamily',
          $value: '{type.family.sans}',
          $extensions: { studio: { fontFiles: { 400: 'direction-2/Inter.ttf' } } },
        };
        j.type.family.mono.$extensions = { studio: { fontFiles: { 400: 'Mono.otf' } } };
      },
    );
    const found = checkModel(files).findings.filter((f) => f.check === 'asset');
    expect(found.map((f) => f.file).sort()).toEqual([
      `${fonts}Extra.WoFf`,
      `${fonts}direction-2/nested/Extra.WOFF2`,
    ]);
    expect(found.every((f) => f.severity === 'warning')).toBe(true);
  });
  test('at pages, handoff validation supplies one error per unmapped family', () => {
    const files = { ...base, 'design/fonts/Sans-400.ttf': '' };
    const found = checkModel(files, { fonts: { 'Sans-400.ttf': '' } }).findings;
    expect(found).toHaveLength(2);
    expect(found.every((f) => f.check === 'asset' && f.severity === 'error')).toBe(true);
    expect(found.map((f) => f.pointer).sort()).toEqual([
      '/type/family/mono/$extensions/studio',
      '/type/family/sans/$extensions/studio',
    ]);
  });
  test('an icon without its drawing, and a drawing without its entry', () => {
    const gone = { ...base };
    delete gone['design/icons/add.svg'];
    at(only(gone, 'asset'), 'design/icons/index.json', { pointer: '/add' });
    const unlisted = { ...base, 'design/icons/extra.svg': '<svg viewBox="0 0 24 24"/>' };
    at(only(unlisted, 'asset'), 'design/icons/extra.svg', { line: 1 });
    const wrong = editText(base, 'design/icons/add.svg', (t) =>
      t.replace('0 0 24 24', '0 0 16 16'),
    );
    only(wrong, 'asset');
  });
});

describe('token checks', () => {
  const light = 'design/tokens/color.light.json';
  const dark = 'design/tokens/color.dark.json';
  test('token-contrast: a text role, a non-text role, a color with alpha, the dark theme', () => {
    const text = editJson(base, light, (j) => setColor(j, 'on-primary', '#3b82f6'));
    at(only(text, 'token-contrast', 1), light, { pointer: '/color/on-primary' });
    const border = editJson(base, light, (j) => setColor(j, 'border', '#e5e7eb'));
    at(only(border, 'token-contrast', 1), light, { pointer: '/color/border' });
    const alpha = editJson(base, light, (j) => setColor(j, 'on-surface', '#111827', 0.3));
    at(only(alpha, 'token-contrast'), light, { pointer: '/color/on-surface' });
    const night = editJson(base, dark, (j) => setColor(j, 'on-surface-muted', '#4b5563'));
    at(only(night, 'token-contrast'), dark, { pointer: '/color/on-surface-muted' });
  });
  test('token-contrast: an on- variant is checked over its longest role', () => {
    // on-surface-raised is over surface-raised, not surface.
    const files = editJson(base, light, (j) => {
      setColor(j, 'surface-raised', '#374151');
    });
    at(only(files, 'token-contrast'), light, { pointer: '/color/on-surface-raised' });
  });
  test('token-contrast: the scrim exemption applies only to scrim over surface', () => {
    let files = base;
    for (const file of [light, dark]) {
      files = editJson(files, file, (j) => {
        j.color.scrim = { $type: 'color' };
        setColor(j, 'scrim', '#000000', 0.5);
      });
    }
    expect(run(files)).toEqual([]);

    for (const file of [light, dark]) {
      files = editJson(files, file, (j) => {
        j.color['scrim-border'] = { $type: 'color', $value: '{color.scrim}' };
        j.color['on-scrim'] = { $type: 'color' };
        setColor(j, 'on-scrim', file === dark ? '#666666' : '#000000');
      });
    }
    const found = only(files, 'token-contrast', 2);
    const border = at(found, dark, { pointer: '/color/scrim-border' });
    const text = at(found, dark, { pointer: '/color/on-scrim' });
    expect(border.message).toMatch(/^scrim-border over surface is .* 3:1 needed$/);
    expect(text.message).toMatch(/^on-scrim over scrim is .* 4\.5:1 needed$/);
  });
  test('space-grid: off the grid, name differs from value, too many steps', () => {
    const space = 'design/tokens/space.json';
    const dim = (n: number) => ({ $type: 'dimension', $value: { value: n, unit: 'px' } });
    const off = editJson(base, space, (j) => {
      j.space['6'] = dim(6);
    });
    at(only(off, 'space-grid', 1), space, { pointer: '/space/6' });
    const renamed = editJson(base, space, (j) => {
      j.space['8'] = dim(12);
    });
    at(only(renamed, 'space-grid'), space, { pointer: '/space/8' });
    const many = editJson(base, space, (j) => {
      for (const n of [20, 28, 36]) j.space[String(n)] = dim(n);
    });
    at(only(many, 'space-grid'), space, { pointer: '/space' });
  });
  test('type-roles: a missing role, an extra role', () => {
    const type = 'design/tokens/type.json';
    const missing = editJson(base, type, (j) => {
      delete j.type.code;
    });
    at(only(missing, 'type-roles', 1), type, { pointer: '/type' });
    const extra = editJson(base, type, (j) => {
      j.type.mega = j.type.body;
    });
    at(only(extra, 'type-roles'), type, { pointer: '/type/mega' });
  });
});

describe('kit source checks', () => {
  const tsx = 'design/kit/web/Button.tsx';
  const css = 'design/kit/web/Button.css';
  const withLine = (text: string, line: string) => `${line}\n${text}`;

  test('kit-import: a package, a path outside the kit, a missing file, a dynamic import', () => {
    for (const line of [
      "import _ from 'lodash';",
      "import x from '../Other';",
      "import y from './nope';",
      "const z = import('lodash');",
    ]) {
      const files = editText(base, tsx, (t) => withLine(t, line));
      const found = only(files, 'kit-import');
      at(found, tsx, { line: 1 });
    }
  });
  test('kit-import: react and a sibling file are allowed', () => {
    const files = editText(base, tsx, (t) =>
      withLine(t, "import type { KitProps as Props } from './types';"),
    );
    expect(run(files)).toEqual([]);
  });
  test('kit-import: an existing file outside kit/web is reported', () => {
    const files = editText(base, tsx, (t) => withLine(t, "import '../../shared/label.ts';"));
    files['design/shared/label.ts'] = 'export const label = "Shared";';
    const hit = at(only(files, 'kit-import', 1), tsx, { line: 1 });
    expect(hit.message).toContain('outside design/kit/web/');
  });
  test('kit-import: JavaScript helpers resolve and their imports are checked', () => {
    const helper = 'design/kit/web/theme.js';
    const files = editText(base, tsx, (t) => withLine(t, "import './theme';"));
    files[helper] = "import './theme-options';";
    files['design/kit/web/theme-options/index.ts'] = 'export {};';
    expect(run(files)).toEqual([]);
    files[helper] = "import './theme-options.js';";
    at(only(files, 'kit-import'), helper, { line: 1 });
  });
  test('kit-suspense: Suspense, lazy, use(', () => {
    for (const line of [
      "import { Suspense } from 'react';",
      "import { lazy } from 'react'; const L = lazy(() => null as never);",
      "import { use } from 'react'; const v = use(Promise.resolve(1));",
    ]) {
      const files = editText(base, tsx, (t) => withLine(t, line));
      at(only(files, 'kit-suspense'), tsx, { line: 1 });
    }
  });
  test('kit-inline-style: a JSX style attribute, with its line', () => {
    const files = editText(base, tsx, (t) => t.replace('<button', '<button style={{ margin: 0 }}'));
    at(only(files, 'kit-inline-style'), tsx, { line: lineOf(files[tsx] as string, 'style=') });
  });
  test('kit-literal: colors, lengths, durations, z-index, fallbacks, media, motion', () => {
    const cases: [string, string][] = [
      ['color: #ffffff;', 'color: #ffffff'],
      ['color: red;', 'color: red'],
      ['margin-top: 4px;', 'margin-top: 4px'],
      ['transition: opacity 1s;', 'transition'],
      ['animation-name: spin;', 'animation-name'],
      ['z-index: 10;', 'z-index'],
      ['gap: var(--space-8, 4px);', 'gap'],
      ['width: calc(var(--space-8) + 2px);', 'width'],
    ];
    for (const [decl, needle] of cases) {
      const files = editText(base, css, (t) => `${t}\n.button { ${decl} }\n`);
      const found = only(files, 'kit-literal');
      expect(found.some((f) => f.file === css && f.line !== undefined)).toBe(true);
      expect(found.some((f) => f.message.includes(needle.split(':')[0] as string))).toBe(true);
    }
    const media = editText(
      base,
      css,
      (t) => `${t}\n@media (min-width: 600px) {\n  .button { gap: var(--space-8); }\n}\n`,
    );
    at(only(media, 'kit-literal'), css, { line: lineOf(media[css] as string, '@media') });
  });
  test('kit-literal: allowed values pass', () => {
    const files = editText(
      base,
      css,
      (t) =>
        `${t}\n.button { flex: 1; width: 100%; margin: 0; line-height: 1.5; width: calc(var(--space-8) * 2); content: "x"; display: none; border-style: solid; }\n`,
    );
    expect(run(files)).toEqual([]);
  });
  test('kit-position: absolute outside a contract with a layer', () => {
    const files = editText(base, css, (t) => `${t}\n.button { position: fixed; }\n`);
    at(only(files, 'kit-position'), css, { line: lineOf(files[css] as string, 'position') });
    const sticky = editText(
      base,
      'design/kit/web/Dialog.css',
      (t) => `${t}\n.dialog { position: relative; }\n`,
    );
    expect(run(sticky)).toEqual([]);
  });
  test('kit-tokens: used but unlisted, listed but unused, naming no token', () => {
    const unlisted = editJson(base, 'design/kit/Button.json', (j) => {
      j.tokens = j.tokens.filter((t: string) => t !== 'radius.md');
    });
    at(only(unlisted, 'kit-tokens'), css, { line: lineOf(unlisted[css] as string, '--radius-md') });
    const unused = editJson(base, 'design/kit/Button.json', (j) => {
      j.tokens.push('space.4');
    });
    at(only(unused, 'kit-tokens'), 'design/kit/Button.json', {
      pointer: `/tokens/${JSON.parse(unused['design/kit/Button.json'] as string).tokens.length - 1}`,
    });
    const nameless = editText(base, css, (t) => `${t}\n.button { gap: var(--space-9); }\n`);
    only(nameless, 'kit-tokens');
  });
  test('kit-tokens maps typography properties back to the token path', () => {
    // Button uses --type-label-*; its contract lists type.label once.
    expect(run(base)).toEqual([]);
  });
  test('status-role-scope: a status role outside Status, Banner, Toast and destructive variants', () => {
    const files = editText(
      editJson(base, 'design/kit/ListItem.json', (j) => {
        j.tokens.push('color.danger');
      }),
      'design/kit/web/ListItem.css',
      (t) => `${t}\n.list-item--selected { color: var(--color-danger); }\n`,
    );
    at(only(files, 'status-role-scope'), 'design/kit/web/ListItem.css', {
      line: lineOf(files['design/kit/web/ListItem.css'] as string, '--color-danger'),
    });
    const destructive = editText(
      editJson(base, 'design/kit/ListItem.json', (j) => {
        j.tokens.push('color.danger');
      }),
      'design/kit/web/ListItem.css',
      (t) => `${t}\n.list-item--destructive { color: var(--color-danger); }\n`,
    );
    expect(run(destructive)).toEqual([]);
  });
  test('status-cue: Status needs a required label and a required icon', () => {
    const label = editJson(base, 'design/kit/Status.json', (j) => {
      j.props.label.required = false;
    });
    at(only(label, 'status-cue'), 'design/kit/Status.json', { pointer: '/props/label' });
    const icon = editJson(base, 'design/kit/Status.json', (j) => {
      j.props.icon.type = 'string';
    });
    at(only(icon, 'status-cue'), 'design/kit/Status.json', { pointer: '/props/icon' });
  });
});

describe('page checks', () => {
  test('sample: none, or more than one', () => {
    const none = editJson(base, P, (j) => {
      delete j.sample;
    });
    at(only(none, 'sample', 1), 'design/studio.json', { pointer: '/stage' });
    const two = editJson(base, E, (j) => {
      j.sample = true;
    });
    at(only(two, 'sample'), P, { pointer: '/sample' });
  });

  test('unknown-ref: a node, an icon, an action target, a binding, a viewport, a groupBy, a hue', () => {
    const cases: [string, Record<string, string>, string, string][] = [
      [
        'archetype',
        editJson(base, P, (j) => {
          j.archetype = 'nope';
        }),
        P,
        '/archetype',
      ],
      [
        'node type',
        editJson(base, P, (j) => {
          j.tree.list.push({ type: 'Nope' });
        }),
        P,
        '/tree/list/5/type',
      ],
      [
        'icon prop',
        editJson(base, 'design/entities.json', (j) => {
          j.note.views.row[0].props.icon = 'nope';
        }),
        'design/entities.json',
        '/note/views/row/0/props/icon',
      ],
      [
        'icon primitive',
        editJson(base, P, (j) => {
          j.tree.list.push({ type: 'Icon', props: { name: 'nope' } });
        }),
        P,
        '/tree/list/5/props/name',
      ],
      [
        'nav target',
        editJson(base, 'design/layout/app.json', (j) => {
          j.navigation[0].to = 'NOWHERE';
        }),
        'design/layout/app.json',
        '/navigation/0/to',
      ],
      [
        'action to',
        editJson(base, E, (j) => {
          j.tree.actions[1].props.onPress.to = 'NOWHERE';
        }),
        E,
        '/tree/actions/1/props/onPress/to',
      ],
      [
        'confirm',
        editJson(base, P, (j) => {
          j.tree.detail[1].props.onPress.confirm = 'NOWHERE';
        }),
        P,
        '/tree/detail/1/props/onPress/confirm',
      ],
      [
        'when binding',
        editJson(base, P, (j) => {
          j.tree.list[1].when = { '@nope': 'empty' };
        }),
        P,
        '/tree/list/1/when/@nope',
      ],
      [
        'viewport',
        editJson(base, P, (j) => {
          j.states[0].viewports = ['tablet'];
        }),
        P,
        '/states/0/viewports/0',
      ],
      [
        'groupBy',
        editJson(base, P, (j) => {
          j.tree.list[0].props.groupBy = 'title';
        }),
        P,
        '/tree/list/0/props/groupBy',
      ],
      [
        'hue',
        editJson(base, 'design/entities.json', (j) => {
          j.note.hue = 'nope';
        }),
        'design/entities.json',
        '/note/hue',
      ],
      [
        'field ref',
        editJson(base, 'design/entities.json', (j) => {
          j.note.fields.folderId.ref = 'nope';
        }),
        'design/entities.json',
        '/note/fields/folderId/ref',
      ],
      [
        'accepts',
        editJson(base, 'design/kit/Menu.json', (j) => {
          j.slots.items.accepts.push('Nope');
        }),
        'design/kit/Menu.json',
        '/slots/items/accepts/3',
      ],
      [
        'layer over',
        editJson(base, 'design/layers.json', (j) => {
          j.layers[2].over.push('nope');
        }),
        'design/layers.json',
        '/layers/2/over/2',
      ],
      [
        'elevation',
        editJson(base, 'design/layers.json', (j) => {
          j.layers[1].elevation = 'elevation.nope';
        }),
        'design/layers.json',
        '/layers/1/elevation',
      ],
      [
        'variant value',
        editJson(base, P, (j) => {
          j.tree.actions[0].variant.kind = 'nope';
        }),
        P,
        '/tree/actions/0/variant/kind',
      ],
      [
        'state set',
        editJson(base, P, (j) => {
          j.states[0].data.notes = 'nope';
        }),
        P,
        '/states/0/data/notes',
      ],
      [
        'slot of archetype',
        editJson(base, P, (j) => {
          j.tree.nope = [];
        }),
        P,
        '/tree/nope',
      ],
      [
        'data entity',
        editJson(base, P, (j) => {
          j.data.notes.entity = 'nope';
        }),
        P,
        '/data/notes/entity',
      ],
      [
        'type role',
        editJson(base, P, (j) => {
          j.tree.list[2].props.role = 'nope';
        }),
        P,
        '/tree/list/2/props/role',
      ],
      [
        'space token',
        editJson(base, 'design/entities.json', (j) => {
          j.note.views.card[0].props.gap = 'space.7';
        }),
        'design/entities.json',
        '/note/views/card/0/props/gap',
      ],
      [
        'pattern',
        editJson(base, P, (j) => {
          j.intent.patterns[0].pattern = 'nope';
        }),
        P,
        '/intent/patterns/0/pattern',
      ],
      [
        'data file',
        { ...base, 'design/data/ghost.json': '{"typical": []}' },
        'design/data/ghost.json',
        '',
      ],
    ];
    for (const [name, files, file, pointer] of cases) {
      const found = errors(checkModel(files).findings);
      expect([name, [...new Set(found.map((f) => f.check))]]).toEqual([name, ['unknown-ref']]);
      expect([name, found.some((f) => f.file === file && f.pointer === pointer)]).toEqual([
        name,
        true,
      ]);
    }
  });

  test('states-required: a many binding without empty, loading, error; a one binding without loading', () => {
    const noEmpty = editJson(base, P, (j) => {
      j.states = j.states.filter((s: { id: string }) => s.id !== 'NOTES-EMPTY');
    });
    const found = only(noEmpty, 'states-required');
    at(found, P, { pointer: '/data/notes' });
    expect(found[0]?.message).toContain('empty');
    const noLoading = editJson(base, E, (j) => {
      j.states = j.states.filter((s: { id: string }) => s.id !== 'NOTE-EDIT-LOADING');
    });
    at(only(noLoading, 'states-required'), E, { pointer: '/data/note' });
    const local = editJson(base, P, (j) => {
      j.data.selected.local = false;
    });
    expect(only(local, 'states-required').length).toBe(2);
  });

  test('entity-text: a Text holding a value of a bound entity', () => {
    const files = editJson(base, P, (j) => {
      j.tree.list.push({ type: 'Text', props: { role: 'body', text: 'Groceries' } });
    });
    at(only(files, 'entity-text', 1), P, { pointer: '/tree/list/5/props/text' });
    const overlay = editJson(base, P, (j) => {
      j.states[5].overlay.slots.body[0].props.text = 'Sprint review';
    });
    at(only(overlay, 'entity-text'), P, { pointer: '/states/5/overlay/slots/body/0/props/text' });
  });

  test('primary-action: two primary buttons, none where the archetype wants one, two in an overlay', () => {
    const two = editJson(base, E, (j) => {
      j.tree.actions.push({
        type: 'Button',
        variant: { kind: 'primary' },
        props: { label: 'Also' },
      });
    });
    at(only(two, 'primary-action'), E, { pointer: '/tree/actions/2' });
    const none = editJson(base, E, (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    const found = only(none, 'primary-action');
    at(found, E, { pointer: '/states/0' });
    expect(found.some((f) => f.pointer === '/states/2')).toBe(false); // loading: no primary needed
    const layout = editJson(base, 'design/layout/app.json', (j) => {
      j.zones.main.push({
        type: 'Button',
        variant: { kind: 'primary' },
        props: { label: 'Layout' },
      });
    });
    only(layout, 'primary-action');
    const overlay = editJson(base, P, (j) => {
      const actions = j.states[5].overlay.slots.actions;
      actions[1].variant.kind = 'primary';
      actions.push({ type: 'Button', variant: { kind: 'primary' }, props: { label: 'Also' } });
    });
    only(overlay, 'primary-action');
  });

  test('primary-action: a default variant is the first value of its axis', () => {
    const files = editJson(base, E, (j) => {
      delete j.tree.actions[1].variant; // the default of Button is primary
    });
    only(files, 'primary-action');
  });

  test('overlay-single: two overlays on one layer, one over a layer it may not open over', () => {
    const dialog = (j: Json) => JSON.parse(JSON.stringify(j.states[5].overlay));
    const twice = editJson(base, P, (j) => {
      j.states[5].overlay = [dialog(j), dialog(j)];
    });
    at(only(twice, 'overlay-single'), P, { pointer: '/states/5/overlay/1' });
    const over = editJson(base, P, (j) => {
      const sheet = dialog(j);
      sheet.type = 'Sheet';
      sheet.slots.actions[1].props.onPress = { kind: 'submit' };
      j.states[5].overlay = [dialog(j), sheet];
    });
    at(only(over, 'overlay-single'), P, { pointer: '/states/5/overlay/1' });
  });

  test('overlay-dismiss: none, two, a non-dismissible one with a dismiss, a primary dismiss', () => {
    const none = editJson(base, P, (j) => {
      j.states[5].overlay.slots.actions[0].props.onPress = { kind: 'navigate', to: 'NOTES-LIST' };
    });
    at(only(none, 'overlay-dismiss'), P, { pointer: '/states/5/overlay' });
    const two = editJson(base, P, (j) => {
      j.states[5].overlay.slots.actions.push({
        type: 'Button',
        variant: { kind: 'secondary' },
        props: { label: 'Close', onPress: { kind: 'dismiss' } },
      });
    });
    only(two, 'overlay-dismiss');
    const locked = editJson(base, 'design/kit/Dialog.json', (j) => {
      j.dismissible = false;
    });
    const lockedFound = only(locked, 'overlay-dismiss');
    expect(lockedFound.every((f) => f.pointer === '/states/5/overlay')).toBe(true);
    const primary = editJson(base, P, (j) => {
      j.states[5].overlay.slots.actions[0].variant.kind = 'primary';
    });
    at(only(primary, 'overlay-dismiss'), P, { pointer: '/states/5/overlay/slots/actions/0' });
  });

  test('destructive-confirmed: no confirm, or a confirm that is not a destructive Dialog', () => {
    const none = editJson(base, P, (j) => {
      delete j.tree.detail[1].props.onPress.confirm;
    });
    at(only(none, 'destructive-confirmed'), P, { pointer: '/tree/detail/1' });
    const wrong = editJson(base, P, (j) => {
      j.tree.detail[1].props.onPress.confirm = 'NOTES-LIST';
    });
    at(only(wrong, 'destructive-confirmed'), P, { pointer: '/tree/detail/1' });
    const notDestructive = editJson(base, P, (j) => {
      j.states[5].overlay.slots.actions[1].props.onPress = { kind: 'submit' };
    });
    at(only(notDestructive, 'destructive-confirmed'), P, { pointer: '/tree/detail/1' });
  });

  test('long-form-in-modal: a Dialog with more than 3 inputs', () => {
    const files = editJson(base, P, (j) => {
      j.states[5].overlay.slots.body.push(
        ...[1, 2, 3, 4].map((n) => ({ type: 'TextField', props: { label: `F${n}` } })),
      );
    });
    const found = only(files, 'long-form-in-modal', 1);
    at(found, P, { pointer: '/states/5/overlay' });
    const three = editJson(base, P, (j) => {
      j.states[5].overlay.slots.body.push(
        ...[1, 2, 3].map((n) => ({ type: 'TextField', props: { label: `F${n}` } })),
      );
    });
    expect(run(three)).toEqual([]);
  });

  test('component adaptation: a Dialog adapted as a Sheet is still read as a Dialog', () => {
    // Dialog -> Sheet at compact; the destructive-confirmed check reads the written type.
    expect(run(base)).toEqual([]);
  });
});

describe('review regressions', () => {
  test('a node named like an inherited member is an unknown type, not a crash', () => {
    const files = editJson(base, P, (j) => {
      j.tree.list.push({ type: 'constructor' }, { type: 'toString' });
    });
    const found = only(files, 'unknown-ref');
    at(found, P, { pointer: '/tree/list/5/type' });
  });

  test('a Slot nested in a layout zone still stands for the page', () => {
    const files = editJson(base, 'design/layout/app.json', (j) => {
      j.zones.main = [{ type: 'Stack', children: j.zones.main }];
    });
    const two = editJson(files, E, (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    only(two, 'primary-action');
  });

  test('a Dialog drawn as a Sheet is checked against the Sheet contract', () => {
    const files = editJson(base, 'design/kit/Sheet.json', (j) => {
      j.props.size = { type: 'string', required: true };
    });
    const found = only(files, 'schema');
    expect(found.some((f) => f.message.includes('Sheet') && f.message.includes('size'))).toBe(true);
  });

  test('destructive-confirmed reads the composed target: a hidden Dialog does not count', () => {
    const files = editJson(base, P, (j) => {
      j.states[5].overlay.when = { '@notes': 'empty' };
    });
    at(only(files, 'destructive-confirmed'), P, { pointer: '/tree/detail/1' });
  });

  test('a page that failed its schema does not hide the checks of another page', () => {
    const broken = editText(base, P, () => '[');
    const files = editJson(broken, E, (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    const result = checkModel(files, { pages: ['note-edit'] });
    expect(errors(result.findings).map((f) => f.check)).toContain('primary-action');
  });

  test('a layout action target is resolved, and skipped while a page failed its schema', () => {
    const target = 'zones/footer/0/slots/items/0/props/onPress/to';
    const pointer = `/${target}`;
    const bad = editJson(base, 'design/layout/app.json', (j) => {
      j.zones.footer[0].slots.items[0].props.onPress.to = 'NOWHERE';
    });
    at(only(bad, 'unknown-ref'), 'design/layout/app.json', { pointer });
    const broken = editText(bad, P, () => '[');
    const found = errors(checkModel(broken).findings);
    expect(found.filter((f) => f.check === 'unknown-ref')).toEqual([]);
  });

  test('before the stage layout, the layout is not part of the sample page', () => {
    const files = editJson(
      editJson(base, 'design/layout/app.json', (j) => {
        j.zones.main.push({ type: 'Button', variant: { kind: 'primary' }, props: { label: 'A' } });
      }),
      'design/studio.json',
      (j) => {
        j.stage = 'direction';
      },
    );
    expect(run(files)).toEqual([]);
  });

  test('at ia a dangling navigation target is found once some state exists', () => {
    const files = editJson(
      editJson(base, 'design/layout/app.json', (j) => {
        j.navigation[0].to = 'NOWHERE';
      }),
      'design/studio.json',
      (j) => {
        j.stage = 'ia';
      },
    );
    expect(run(files).map((f) => f.pointer)).toEqual(['/navigation/0/to']);
  });

  test('status-role-scope: :not(.destructive) and a mixed selector list do not exempt', () => {
    const add = (selector: string) =>
      editText(
        editJson(base, 'design/kit/ListItem.json', (j) => {
          j.tokens.push('color.danger');
        }),
        'design/kit/web/ListItem.css',
        (t) => `${t}\n${selector} { color: var(--color-danger); }\n`,
      );
    only(add('.list-item:not(.destructive)'), 'status-role-scope');
    only(add('.list-item, .list-item--destructive'), 'status-role-scope');
    only(add('.list-item--destructive.foo\\[, .list-item'), 'status-role-scope');
    expect(run(add('.list-item--destructive'))).toEqual([]);
  });

  test('asset: single-quoted SVG attributes are read', () => {
    const bad = editText(base, 'design/icons/add.svg', (t) =>
      t.replace('fill="none"', "fill='red'"),
    );
    only(bad, 'asset');
    const good = editText(base, 'design/icons/add.svg', (t) =>
      t.replace('viewBox="0 0 24 24"', "viewBox='0 0 24 24'"),
    );
    expect(run(good)).toEqual([]);
  });

  test('pattern: unknown front matter keys are reported on their own line', () => {
    const files = editText(base, 'design/patterns/button.md', (t) =>
      t.replace('component: Button', 'component: Button\nextra: 1'),
    );
    expect(only(files, 'pattern')[0]?.line).toBe(3);
  });

  test('an on- role without its base role is a finding, not a silent skip', () => {
    const files = editJson(
      editJson(base, 'design/tokens/color.light.json', (j) => {
        j.color['on-orphan'] = j.color['on-primary'];
      }),
      'design/tokens/color.dark.json',
      (j) => {
        j.color['on-orphan'] = j.color['on-primary'];
      },
    );
    only(files, 'schema');
  });
});

describe('review regressions, round 2', () => {
  test('inherited names in a view, a fixture set or a binding never crash', () => {
    const view = editJson(base, P, (j) => {
      j.tree.list.push({ type: 'Collection', props: { bind: 'notes', view: 'constructor' } });
    });
    only(view, 'unknown-ref');
    const set = editJson(base, P, (j) => {
      j.states[0].data.notes = 'constructor/n1';
    });
    at(only(set, 'unknown-ref'), P, { pointer: '/states/0/data/notes' });
    const binding = editJson(base, P, (j) => {
      j.data.constructor = { entity: 'note', cardinality: 'many' };
      for (const s of j.states) s.data.constructor = 'typical';
    });
    expect(() => checkModel(binding)).not.toThrow();
  });

  test('a Dialog drawn as a Sheet is checked for prop types and slot cardinality', () => {
    const files = editJson(
      editJson(base, 'design/kit/Sheet.json', (j) => {
        j.props.title.type = 'number';
        j.slots.body.many = false;
      }),
      P,
      (j) => {
        j.states[5].overlay.slots.body.push({
          type: 'Text',
          props: { role: 'body', text: 'More.' },
        });
      },
    );
    const found = only(files, 'schema');
    expect(found.some((f) => f.message.includes('prop "title"'))).toBe(true);
    expect(found.some((f) => f.message.includes('holds one node'))).toBe(true);
  });

  test('a malformed layout does not hide the sample page checks before stage layout', () => {
    const files = editJson(
      editText(base, 'design/layout/app.json', () => '{'),
      'design/studio.json',
      (j) => {
        j.stage = 'direction';
      },
    );
    const bad = editJson(files, P, (j) => {
      j.tree.list.push({ type: 'Nope' });
    });
    const found = errors(checkModel(bad).findings).map((f) => f.check);
    expect(found).toContain('unknown-ref');
  });

  test('a skip warning survives the page selection', () => {
    const broken = editText(base, P, () => '[');
    const warnings = checkModel(broken, { pages: ['note-edit'] }).findings.filter(
      (f) => f.severity === 'warning',
    );
    expect(warnings.some((w) => w.check === 'unknown-ref')).toBe(true);
  });

  test('status-role-scope: an attribute selector must name the variant', () => {
    const add = (selector: string) =>
      editText(
        editJson(base, 'design/kit/ListItem.json', (j) => {
          j.tokens.push('color.danger');
        }),
        'design/kit/web/ListItem.css',
        (t) => `${t}\n${selector} { color: var(--color-danger); }\n`,
      );
    only(add('.list-item[title="destructive"]'), 'status-role-scope');
    expect(run(add('.list-item[data-variant="destructive"]'))).toEqual([]);
  });

  test('asset: mismatched quotes, a raw tab in a JSON string', () => {
    only(
      editText(base, 'design/icons/add.svg', (t) =>
        t.replace('viewBox="0 0 24 24"', `viewBox='0 0 24 24"`),
      ),
      'asset',
    );
    const json = editText(base, 'design/entities.json', (t) => t.replace('"Folder"', '"Fol\tder"'));
    const found = only(json, 'schema');
    expect(found[0]?.line).toBe(lineOf(json['design/entities.json'] as string, 'Fol\tder'));
  });
});

describe('review regressions, round 3', () => {
  test('a binding key, a flag and a kit slot named like Object.prototype members never crash', () => {
    const files = editJson(
      editJson(base, 'design/kit/Sheet.json', (j) => {
        j.slots.constructor = { accepts: ['Text'], required: false, many: true };
      }),
      P,
      (j) => {
        j.tree.list.push({
          type: 'Text',
          when: { '@constructor': 'typical', constructor: true },
          props: { role: 'body', text: 'x' },
        });
        j.tree.list.push({
          type: 'Sheet',
          props: { title: 'x' },
          slots: {
            body: [{ type: 'Text', props: { role: 'body', text: 'x' } }],
            actions: [{ type: 'Button', props: { label: 'Ok' } }],
          },
        });
      },
    );
    expect(() => checkModel(files)).not.toThrow();
  });

  test('status-role-scope: destructiveness and a class inside an attribute value do not count', () => {
    const add = (selector: string) =>
      editText(
        editJson(base, 'design/kit/ListItem.json', (j) => {
          j.tokens.push('color.danger');
        }),
        'design/kit/web/ListItem.css',
        (t) => `${t}\n${selector} { color: var(--color-danger); }\n`,
      );
    only(add('.list-item[data-variant="destructiveness"]'), 'status-role-scope');
    only(add('.list-item[title=".destructive"]'), 'status-role-scope');
    only(add('.list-item--destructiveness'), 'status-role-scope');
    only(add(`.list-item[title='[data-variant="destructive"]']`), 'status-role-scope');
    expect(run(add('.list-item[data-variant~="destructive"]'))).toEqual([]);
    expect(run(add('.list-item[data-variant="destructive"][title="a,b"]'))).toEqual([]);
    only(add('.list-item[title="x\\" .destructive"]'), 'status-role-scope');
  });

  test('asset: line breaks inside svg attribute values', () => {
    only(
      editText(base, 'design/icons/add.svg', (t) => t.replace(/fill="[^"]*"/, 'fill="\nred"')),
      'asset',
    );
    expect(
      run(
        editText(base, 'design/icons/add.svg', (t) =>
          t.replace('viewBox="0 0 24 24"', 'viewBox="\n0 0 24 24\n"'),
        ),
      ),
    ).toEqual([]);
  });
});

describe('adapt.as icon', () => {
  test('a missing icon in a replacement is unknown-ref at the prop', () => {
    const files = editJson(
      editJson(
        editJson(base, 'design/kit/Dialog.json', (j) => {
          j.props.icon = { type: 'string', required: false };
        }),
        'design/kit/Sheet.json',
        (j) => {
          j.props.icon = { type: 'icon', required: false };
        },
      ),
      P,
      (j) => {
        j.states[5].overlay.props.icon = 'missing-icon';
      },
    );
    const found = only(files, 'unknown-ref');
    at(found, P, { pointer: '/states/5/overlay/props/icon' });
  });
});

describe('stages (FND §4.4)', () => {
  const stage = (files: Record<string, string>, s: string) =>
    editJson(files, 'design/studio.json', (j) => {
      j.stage = s;
    });
  const badKit = editText(
    base,
    'design/kit/web/Button.css',
    (t) => `${t}\n.button { color: #fff; }\n`,
  );
  const badPage = editJson(base, E, (j) => {
    j.tree.actions.push({ type: 'Button', variant: { kind: 'primary' }, props: { label: 'Also' } });
  });

  test('kit checks start at the stage kit', () => {
    expect(run(stage(badKit, 'ia'))).toEqual([]);
    expect(run(stage(badKit, 'direction'))).toEqual([]);
    expect(run(stage(badKit, 'kit')).map((f) => f.check)).toEqual(['kit-literal']);
  });

  test('page checks read the sample page from the stage direction, every page at pages', () => {
    for (const s of ['ia', 'direction', 'kit', 'layout'])
      expect(run(stage(badPage, s))).toEqual([]);
    expect(new Set(run(stage(badPage, 'pages')).map((f) => f.check))).toEqual(
      new Set(['primary-action']),
    );
    const badSample = editJson(base, P, (j) => {
      j.tree.actions.push({
        type: 'Button',
        variant: { kind: 'primary' },
        props: { label: 'Also' },
      });
    });
    expect(new Set(run(stage(badSample, 'direction')).map((f) => f.check))).toEqual(
      new Set(['primary-action']),
    );
    expect(run(stage(badSample, 'ia'))).toEqual([]);
  });

  test('sample starts at direction; the layout is checked from layout', () => {
    const none = editJson(base, P, (j) => {
      delete j.sample;
    });
    expect(run(stage(none, 'ia'))).toEqual([]);
    expect(run(stage(none, 'direction')).map((f) => f.check)).toEqual(['sample']);
    const layout = editJson(base, 'design/layout/app.json', (j) => {
      j.zones.main.push({ type: 'Button', variant: { kind: 'primary' }, props: { label: 'A' } });
      j.zones.main.push({ type: 'Button', variant: { kind: 'primary' }, props: { label: 'B' } });
    });
    expect(run(stage(layout, 'ia'))).toEqual([]);
    const found = run(stage(layout, 'layout'));
    expect([...new Set(found.map((f) => f.check))]).toEqual(['primary-action']);
    // Once on the layout alone, once around each state of the sample page.
    expect(found.some((f) => f.file === 'design/layout/app.json' && f.page === undefined)).toBe(
      true,
    );
  });

  test('at ia, references hold between pages, entities and navigation only (a target once a state exists)', () => {
    const files = stage(
      editJson(base, 'design/layout/app.json', (j) => {
        j.navigation[0].to = 'NOWHERE';
        j.navigation[1].icon = 'nope';
      }),
      'ia',
    );
    const found = run(files);
    expect(found.map((f) => f.pointer)).toEqual(['/navigation/0/to', '/navigation/1/icon']);
  });
});

describe('skipped checks, run options, fatal', () => {
  test('a file that failed its schema skips what depends on it, one warning per check', () => {
    const files = editText(base, 'design/layers.json', () => '{ nope');
    const result = checkModel(files);
    const warnings = result.findings.filter((f) => f.severity === 'warning');
    expect(warnings.map((w) => w.check)).toEqual(
      expect.arrayContaining([
        'primary-action',
        'overlay-single',
        'overlay-dismiss',
        'unknown-ref',
      ]),
    );
    expect(new Set(warnings.map((w) => `${w.check}`)).size).toBe(warnings.length);
    expect(warnings.every((w) => w.file === 'design/layers.json')).toBe(true);
    expect(errors(result.findings).map((f) => f.check)).toEqual(['schema']);
  });

  test('a page that failed its schema is skipped by the checks that read it', () => {
    const files = editText(base, E, () => '[');
    const result = checkModel(files);
    expect(
      result.findings.some((f) => f.severity === 'warning' && f.check === 'states-required'),
    ).toBe(true);
  });

  test('an unsupported model is fatal and names the version it needs', () => {
    const files = editJson(base, 'design/studio.json', (j) => {
      j.model = 2;
    });
    const result = checkModel(files);
    expect(result.fatal?.code).toBe('unsupported-model');
    expect(result.fatal?.message).toContain('model 1');
  });

  test('a model without studio.json is fatal', () => {
    const files = { ...base };
    delete files['design/studio.json'];
    expect(checkModel(files).fatal?.code).toBe('no-studio');
  });

  test('pages narrow the page checks and the findings; an unknown page is fatal', () => {
    const broken = editJson(
      editJson(base, E, (j) => {
        j.tree.actions.push({
          type: 'Button',
          variant: { kind: 'primary' },
          props: { label: 'Also' },
        });
      }),
      P,
      (j) => {
        j.tree.list.push({ type: 'Text', props: { role: 'body', text: 'Groceries' } });
      },
    );
    expect(new Set(run(broken).map((f) => f.check))).toEqual(
      new Set(['primary-action', 'entity-text']),
    );
    expect(
      new Set(errors(checkModel(broken, { pages: ['note-edit'] }).findings).map((f) => f.check)),
    ).toEqual(new Set(['primary-action']));
    expect(
      new Set(errors(checkModel(broken, { pages: ['notes-list'] }).findings).map((f) => f.check)),
    ).toEqual(new Set(['entity-text']));
    expect(checkModel(broken, { pages: ['nope'] }).fatal?.code).toBe('unknown-page');
  });

  test('every finding parses against the finding schema', () => {
    const files = editJson(base, E, (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    for (const f of checkModel(files).findings)
      expect(findingSchema.safeParse(f).success).toBe(true);
  });
});
