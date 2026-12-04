import { describe, expect, test } from 'vitest';
import {
  composeState,
  impactOf,
  impactOfFiles,
  loadModel,
  STRESS_SETS,
  usesTypicalSet,
  withStressSet,
} from './index.js';
import { notesModel } from './test-support.js';

const load = (files = notesModel()) => loadModel(files).model;
const ALL = ['note-edit', 'notes-list', 'overview', 'settings', 'sign-in'];

describe('studio impact', () => {
  const model = load();

  test('a component reaches the pages that draw it, at any size class and state', () => {
    expect(impactOf(model, 'Dialog')).toEqual({ kinds: ['component'], pages: ['notes-list'] });
    // Dialog is drawn as Sheet at compact: the replacement is reached too
    expect(impactOf(model, 'Sheet').pages).toContain('notes-list');
    expect(impactOf(model, 'Switch').pages).toEqual(['settings']);
  });

  test('a layout component reaches every page', () => {
    expect(impactOf(model, 'AppBar').pages).toEqual(ALL);
    expect(impactOf(model, 'NavBar').pages).toEqual(ALL);
    expect(impactOf(model, 'layout').pages).toEqual(ALL);
  });

  test('a token: color, space, size and type reach every page, elevation its layers', () => {
    expect(impactOf(model, 'color.primary')).toEqual({ kinds: ['token'], pages: ALL });
    expect(impactOf(model, 'space.8').pages).toEqual(ALL);
    // elevation.lg lifts the modal and drawer layers, drawn by the delete confirmation only
    expect(impactOf(model, 'elevation.lg').pages).toEqual(['notes-list']);
  });

  test('a pattern reaches the pages of its component; a family table none', () => {
    expect(impactOf(model, 'switch').pages).toEqual(['settings']);
    expect(impactOf(model, 'overlays').pages).toEqual([]);
  });

  test('an entity, an archetype, a file', () => {
    expect(impactOf(model, 'note').pages).toEqual(['note-edit', 'notes-list', 'overview']);
    expect(impactOf(model, 'form').pages).toEqual(['note-edit']);
    expect(impactOf(model, 'design/pages/settings/settings.json').pages).toEqual(['settings']);
    expect(impactOf(model, 'design/icons/filter.svg').pages).toEqual(['notes-list']);
    expect(impactOf(model, 'design/studio.json').pages).toEqual(ALL);
    expect(impactOf(model, 'design/DESIGN.md').pages).toEqual([]);
  });

  test('a file a component imports reaches that component, and its pages', () => {
    expect(impactOf(model, 'design/kit/web/Switch.css').pages).toEqual(['settings']);
    const files = notesModel();
    files['design/kit/web/helper.ts'] = 'export const h = 1;\n';
    files['design/kit/web/Switch.tsx'] =
      `import { h } from './helper';\nvoid h;\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/helper.ts').pages).toEqual(['settings']);
    // a PascalCase helper with no contract, imported with the .js extension the bundler maps back
    files['design/kit/web/Shared.tsx'] = 'export const s = 1;\n';
    files['design/kit/web/Switch.tsx'] =
      `import { s } from './Shared.js';\nvoid s;\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/Shared.tsx').pages).toEqual(['settings']);
    // a contracted component imported by another reaches the importer's pages too
    files['design/kit/web/Switch.tsx'] =
      `import './Chip.js';\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/Chip.tsx').pages).toContain('settings');
  });

  test('a JavaScript helper takes precedence over a directory index', () => {
    const files = notesModel();
    const js = 'design/kit/web/theme.js';
    const index = 'design/kit/web/theme/index.tsx';
    const nested = 'design/kit/web/nested.ts';
    files['design/kit/web/Switch.tsx'] = `import './theme';\n${files['design/kit/web/Switch.tsx']}`;
    files[js] = "import './nested';";
    files[index] = 'export {};';
    files[nested] = 'export {};';
    const model = load(files);
    expect(impactOf(model, js).pages).toEqual(['settings']);
    expect(impactOf(model, nested).pages).toEqual(['settings']);
    expect(impactOf(model, index).pages).toEqual([]);
  });

  test('a stylesheet import uses the stylesheet alongside a JavaScript helper', () => {
    const files = notesModel();
    const css = 'design/kit/web/theme.css';
    const js = 'design/kit/web/theme.js';
    files['design/kit/web/Switch.css'] = '@import "./theme";';
    files[css] = '.theme {}';
    files[js] = 'export {};';
    const model = load(files);
    expect(impactOf(model, css).pages).toEqual(['settings']);
    expect(impactOf(model, js).pages).toEqual([]);
  });

  test('an unknown target is no kind', () => {
    expect(impactOf(model, 'nothing')).toEqual({ kinds: [], pages: [] });
  });

  test('files: a deleted file is read on the model that had it', () => {
    expect(impactOfFiles(model, ['design/kit/Dialog.json', 'design/kit/Switch.json'])).toEqual([
      'notes-list',
      'settings',
    ]);
  });
});

describe('stress sets', () => {
  const model = load();
  const list = model.pages.find((p) => p.id === 'notes-list');

  test('a state that reads typical is drawn with each stress set', () => {
    expect(STRESS_SETS).toEqual(['long', 'many', 'sparse', 'i18n']);
    const states = list?.page.states ?? [];
    expect(
      usesTypicalSet(
        list?.page as never,
        states.findIndex((s) => s.id === 'NOTES-LIST'),
      ),
    ).toBe(true);
    expect(
      usesTypicalSet(
        list?.page as never,
        states.findIndex((s) => s.id === 'NOTES-EMPTY'),
      ),
    ).toBe(false);
  });

  test('typical holds the stress records, and a record binding follows the index', () => {
    const many = withStressSet(model, 'many');
    expect(many.data.note?.sets.typical).toHaveLength(500);
    const entry = many.pages.find((p) => p.id === 'notes-list');
    const selected = entry?.page.states.find((s) => s.id === 'NOTES-SELECTED');
    // typical/<first id> becomes the first record of `many`, whose ids are suffixed
    expect(selected?.data.selected).toMatch(/^typical\/.+-1$/);
    // the source model is untouched
    expect(model.data.note?.sets.typical).toHaveLength(4);
  });

  test('the composed tree draws the stress records', () => {
    const many = withStressSet(model, 'many');
    const entry = many.pages.find((p) => p.id === 'notes-list');
    const index = entry?.page.states.findIndex((s) => s.id === 'NOTES-LIST') ?? 0;
    const composed = composeState(many, entry, index, 'expanded', false, { perRecord: true });
    let records = 0;
    const visit = (nodes: typeof composed.base) => {
      for (const n of nodes) {
        if (n.type === '@record' && n.record?.entity === 'note') records++;
        for (const l of Object.values(n.slots)) visit(l);
        visit(n.children);
      }
    };
    visit(composed.base);
    expect(records).toBe(500);
    // the group headings still join to the original typical records
    expect(JSON.stringify(composed.base)).toContain('"@group"');
    const headers = (JSON.stringify(composed.base).match(/"type":"@group"/g) ?? []).length;
    expect(headers).toBeGreaterThan(0);
    expect(JSON.stringify(composed.base)).toContain('"header":[');
  });
});

describe('per-record composition', () => {
  const model = load();
  const entry = model.pages.find((p) => p.id === 'notes-list');
  const index = entry?.page.states.findIndex((s) => s.id === 'NOTES-LIST') ?? 0;

  test('a Collection groups by its ref, titled with the target header view', () => {
    const composed = composeState(model, entry, index, 'expanded', false, { perRecord: true });
    const groups: string[] = [];
    const visit = (nodes: typeof composed.base) => {
      for (const n of nodes) {
        if (n.type === '@group')
          groups.push(`${n.props.key}:${n.slots.header?.length ?? 0}:${n.children.length}`);
        for (const l of Object.values(n.slots)) visit(l);
        visit(n.children);
      }
    };
    visit(composed.base);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.every((g) => g.split(':')[1] === '1')).toBe(true);
  });

  test('the default composition still draws each view once', () => {
    const once = composeState(model, entry, index, 'expanded', false);
    const text = JSON.stringify(once.base);
    expect(text).not.toContain('@record');
  });
});

describe('stress sets and open flags', () => {
  test('only a collection whose binding is substituted has its open record remapped', () => {
    const files = notesModel();
    const file = 'design/pages/notes/notes-list.json';
    const page = JSON.parse(files[file] as string);
    const visit = (n: { type?: string; props?: Record<string, unknown>; [k: string]: unknown }) => {
      if (n.type === 'Collection' && n.props?.bind === 'notes') n.props.open = 'which';
      for (const v of Object.values(n)) {
        const list = Array.isArray(v) ? v : [v];
        for (const c of list) if (c && typeof c === 'object') visit(c as never);
      }
    };
    visit(page);
    for (const state of page.states) {
      if (state.id === 'NOTES-LIST' || state.id === 'NOTES-EMPTY')
        state.flags = { which: 'note-1' };
    }
    files[file] = JSON.stringify(page, null, 2);
    const many = withStressSet(load(files), 'many');
    const states = many.pages.find((p) => p.id === 'notes-list')?.page.states ?? [];
    // typical: remapped to the stress record; empty: not substituted, left alone
    expect(states.find((s) => s.id === 'NOTES-LIST')?.flags?.which).toMatch(/-1$/);
    expect(states.find((s) => s.id === 'NOTES-LIST')?.flags?.which).not.toBe('note-1');
    expect(states.find((s) => s.id === 'NOTES-EMPTY')?.flags?.which).toBe('note-1');
  });

  test('an icon bound to a record field reaches the pages of its entity', () => {
    const files = notesModel();
    files['design/entities.json'] = (files['design/entities.json'] as string).replace(
      '"icon": "folder"\n          }',
      '"icon": {\n              "bind": "name"\n            }\n          }',
    );
    expect(impactOf(load(files), 'design/icons/Home.svg').pages).toContain('overview');
    // no record holds this icon name: it reaches nothing
    expect(impactOf(load(files), 'design/icons/Nope.svg').pages).not.toContain('overview');
  });

  test('a shared open flag follows the first collection that reads typical', () => {
    const files = notesModel();
    const file = 'design/pages/notes/notes-list.json';
    const page = JSON.parse(files[file] as string);
    page.data.other = { entity: 'note', cardinality: 'many' };
    let found = false;
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        const at = value.findIndex(
          (n) => n && typeof n === 'object' && n.type === 'Collection' && n.props?.bind === 'notes',
        );
        if (at >= 0 && !found) {
          found = true;
          value[at].props.open = 'which';
          value.push({ type: 'Collection', props: { bind: 'other', open: 'which' } });
        }
        for (const v of value) visit(v);
      } else if (value && typeof value === 'object') {
        for (const v of Object.values(value)) visit(v);
      }
    };
    visit(page);
    expect(found).toBe(true);
    for (const state of page.states) {
      state.data.other = 'empty';
      if (state.id === 'NOTES-LIST') state.flags = { which: 'note-1' };
    }
    files[file] = JSON.stringify(page, null, 2);
    const many = withStressSet(load(files), 'many');
    const states = many.pages.find((p) => p.id === 'notes-list')?.page.states ?? [];
    const flags = states.find((x) => x.id === 'NOTES-LIST')?.flags;
    expect(flags?.which).toMatch(/-1$/);
    expect(flags?.which).not.toBe('note-1');
  });

  test('each way to name a module is a reference: require, backticks, dynamic import', () => {
    for (const ref of ['require(`./only.js`)', "import('./only.js')", "require('./only.js')"]) {
      const files = notesModel();
      files['design/kit/web/only.ts'] = 'export const x = 1;\n';
      files['design/kit/web/Switch.tsx'] =
        `const h = ${ref};\nvoid h;\n${files['design/kit/web/Switch.tsx']}`;
      expect(impactOf(load(files), 'design/kit/web/only.ts').pages, ref).toContain('settings');
    }
  });

  test('a shared open flag follows the reader whose records hold the open id', () => {
    const files = notesModel();
    const file = 'design/pages/notes/notes-list.json';
    const page = JSON.parse(files[file] as string);
    page.data.other = { entity: 'folder', cardinality: 'many' };
    const visit = (value: unknown): boolean => {
      if (Array.isArray(value)) {
        const at = value.findIndex(
          (n) => n && typeof n === 'object' && n.type === 'Collection' && n.props?.bind === 'notes',
        );
        if (at >= 0) {
          value[at].props.open = 'which';
          // a folder collection reading typical comes first; the flag names a note
          value.splice(at, 0, { type: 'Collection', props: { bind: 'other', open: 'which' } });
          return true;
        }
        return value.some(visit);
      }
      return !!value && typeof value === 'object' && Object.values(value).some(visit);
    };
    expect(visit(page)).toBe(true);
    for (const state of page.states) {
      state.data.other = 'typical';
      if (state.id === 'NOTES-LIST') state.flags = { which: 'note-1' };
    }
    files[file] = JSON.stringify(page, null, 2);
    const states =
      withStressSet(load(files), 'many').pages.find((p) => p.id === 'notes-list')?.page.states ??
      [];
    expect(states.find((x) => x.id === 'NOTES-LIST')?.flags?.which).toMatch(/-1$/);
    expect(states.find((x) => x.id === 'NOTES-LIST')?.flags?.which).not.toBe('note-1');
  });

  test('an import with a comment before the specifier is still an import', () => {
    const files = notesModel();
    files['design/kit/web/helper.ts'] = 'export const label = "x";\n';
    files['design/kit/web/Switch.tsx'] =
      `import { label } from /* c */ './helper.js';\nvoid label;\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/helper.ts').pages).toEqual(['settings']);
    files['design/kit/web/Switch.tsx'] =
      `const h = require(/* c */ './helper.js');\nvoid h;\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/helper.ts').pages).toContain('settings');
  });
});

describe('import forms in helpers', () => {
  test('a TypeScript assertion does not hide a later re-export; a css import may carry a comment', () => {
    const files = notesModel();
    files['design/kit/web/deep.ts'] = 'export const d = 1;\n';
    files['design/kit/web/helper2.ts'] =
      "export const n = <number>1;\nexport * from './deep.js';\n";
    files['design/kit/web/Switch.tsx'] =
      `import './helper2.js';\n${files['design/kit/web/Switch.tsx']}`;
    expect(impactOf(load(files), 'design/kit/web/deep.ts').pages).toContain('settings');
    files['design/kit/web/shared.css'] = '.s { color: red; }\n';
    files['design/kit/web/Switch.css'] =
      `@import /* t */ "./shared.css";\n${files['design/kit/web/Switch.css']}`;
    expect(impactOf(load(files), 'design/kit/web/shared.css').pages).toContain('settings');
  });

  test('plain JS helpers (.js, .jsx, .mjs, .cjs) are followed in kitImportGraph and impactOf', () => {
    const files = notesModel();
    files['design/kit/web/leaf.cjs'] = 'module.exports = { label: "ok" };\n';
    files['design/kit/web/mid.mjs'] = "export * from './leaf.cjs';\n";
    files['design/kit/web/fmt.js'] = "export { label } from './mid.mjs';\n";
    files['design/kit/web/badge.jsx'] = 'export const Badge = () => null;\n';
    files['design/kit/web/Switch.tsx'] =
      `import './fmt.js';\nimport './badge.jsx';\n${files['design/kit/web/Switch.tsx']}`;
    const model = load(files);
    for (const helper of [
      'design/kit/web/fmt.js',
      'design/kit/web/badge.jsx',
      'design/kit/web/mid.mjs',
      'design/kit/web/leaf.cjs',
    ]) {
      expect(impactOf(model, helper).pages, helper).toContain('settings');
    }
  });

  test('a record the substituted collections never held stays closed under stress', () => {
    const files = notesModel();
    const file = 'design/pages/notes/notes-list.json';
    const page = JSON.parse(files[file] as string);
    const visit = (value: unknown): boolean => {
      if (Array.isArray(value)) {
        const c = value.find((n) => n?.type === 'Collection' && n.props?.bind === 'notes');
        if (c) {
          c.props.open = 'which';
          return true;
        }
        return value.some(visit);
      }
      return !!value && typeof value === 'object' && Object.values(value).some(visit);
    };
    expect(visit(page)).toBe(true);
    for (const s of page.states) if (s.id === 'NOTES-LIST') s.flags = { which: 'note-1-1' };
    files[file] = JSON.stringify(page, null, 2);
    const states =
      withStressSet(load(files), 'many').pages.find((p) => p.id === 'notes-list')?.page.states ??
      [];
    expect(states.find((x) => x.id === 'NOTES-LIST')?.flags?.which).not.toBe('note-1-1');
  });
});

test('a css import by url() with a comment, and a commented-out import', () => {
  const files = notesModel();
  files['design/kit/web/shared.css'] = '.s { color: red; }\n';
  files['design/kit/web/Switch.css'] =
    `@import /* t */ url(./shared.css);\n${files['design/kit/web/Switch.css']}`;
  expect(impactOf(load(files), 'design/kit/web/shared.css').pages).toContain('settings');
  files['design/kit/web/Switch.css'] =
    `/* @import './shared.css'; */\n${(files['design/kit/web/Switch.css'] as string).replace(/@import[^\n]*\n/, '')}`;
  expect(impactOf(load(files), 'design/kit/web/shared.css').pages).not.toContain('settings');
});

test('a css import path with a space is still an import', () => {
  const files = notesModel();
  files['design/kit/web/shared theme.css'] = '.s { color: red; }\n';
  files['design/kit/web/Switch.css'] =
    `@import "./shared theme.css";\n${files['design/kit/web/Switch.css']}`;
  expect(impactOf(load(files), 'design/kit/web/shared theme.css').pages).toContain('settings');
});

test('a flag naming no record is left as it was, unless the stress set generates that id', () => {
  const files = notesModel();
  const file = 'design/pages/notes/notes-list.json';
  const page = JSON.parse(files[file] as string);
  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) {
      const c = value.find((n) => n?.type === 'Collection' && n.props?.bind === 'notes');
      if (c) {
        c.props.open = 'which';
        return true;
      }
      return value.some(visit);
    }
    return !!value && typeof value === 'object' && Object.values(value).some(visit);
  };
  expect(visit(page)).toBe(true);
  for (const s of page.states) if (s.id === 'NOTES-LIST') s.flags = { which: 'nowhere' };
  files[file] = JSON.stringify(page, null, 2);
  const flags = withStressSet(load(files), 'many')
    .pages.find((p) => p.id === 'notes-list')
    ?.page.states.find((x) => x.id === 'NOTES-LIST')?.flags;
  expect(flags?.which).toBe('nowhere');
});
