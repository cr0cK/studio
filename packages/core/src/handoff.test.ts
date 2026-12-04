import { describe, expect, test } from 'vitest';
import {
  type Bundle,
  buildBundle,
  buildFlows,
  COMPARE_DEFAULT_MAX_DIFF,
  closureOf,
  generateTokenFiles,
  loadModel,
  referenceManifest,
  referencePlan,
  tokenMemberName,
} from './index.js';
import { demoFonts, editJson, type Json, notesModel, withDemoFontFiles } from './test-support.js';

declare function atob(data: string): string;
declare function btoa(data: string): string;

const load = (files: Record<string, string>) => loadModel(files).model;

const MEASURES = [
  { name: 'Page padding', compact: 'space.16 (16 px)', medium: 'a', expanded: 'b' },
] as const;

function bundleOf(
  files: Record<string, string>,
  options: { feature?: string; fonts?: Record<string, string> } = {},
) {
  // A bundle needs its font files (HOF §2): the demo's, unless the test says otherwise.
  const fonts = options.fonts;
  return buildBundle({
    model: load(fonts === undefined ? withDemoFontFiles(files) : files),
    fonts: fonts ?? demoFonts(),
    feature: options.feature ?? 'notes',
    studioVersion: '0.1.0',
    head: 'a'.repeat(40),
    dirty: false,
    measures: MEASURES,
  });
}

function textOf(files: Record<string, string>, feature = 'notes'): Bundle['text'] {
  const { bundle, findings } = bundleOf(files, { feature });
  expect(findings).toEqual([]);
  return (bundle as Bundle).text;
}

// ---- tokens -----------------------------------------------------------------------------------

const colorValue = (hex: string, alpha?: number) => {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  return {
    colorSpace: 'srgb',
    components: channels.map((c) => Math.round(c * 10000) / 10000),
    ...(alpha === undefined ? {} : { alpha }),
    hex,
  };
};
const color = (hex: string, alpha?: number) => ({ $type: 'color', $value: colorValue(hex, alpha) });
const dim = (value: number) => ({ value, unit: 'px' });
const shadow = (colorValue: unknown, y: number, blur: number, spread = 0) => ({
  color: colorValue,
  offsetX: dim(0),
  offsetY: dim(y),
  blur: dim(blur),
  spread: dim(spread),
});

/** The demo's tokens plus an alpha color, keyword names, a layered shadow and an aliased one. */
function goldenFiles() {
  let files = notesModel();
  for (const theme of ['light', 'dark']) {
    files = editJson(files, `design/tokens/color.${theme}.json`, (j: Json) => {
      j.color.scrim = color('#000000', 0.4);
      j.color.default = color(theme === 'light' ? '#ffffff' : '#000000');
      j.color.light = color('#fde68a');
    });
  }
  return editJson(files, 'design/tokens/elevation.json', (j: Json) => {
    j.elevation.layered = {
      $type: 'shadow',
      $value: [
        shadow(colorValue('#000000', 0.12), 2, 4),
        shadow(colorValue('#000000', 0.2), 8, 16, -2),
      ],
    };
    j.elevation.tinted = { $type: 'shadow', $value: shadow('{color.primary}', 4, 12) };
  });
}

describe('token files (HOF §4)', () => {
  const generated = generateTokenFiles(load(goldenFiles()));

  test('the golden files hold alpha, layers, an aliased shadow and keyword names', async () => {
    expect(generated.findings).toEqual([]);
    const files = generated.files as NonNullable<typeof generated.files>;
    await expect(files.css).toMatchFileSnapshot('../fixtures/handoff/tokens.css');
    await expect(files.dart).toMatchFileSnapshot('../fixtures/handoff/tokens.dart');
    await expect(files.swift).toMatchFileSnapshot('../fixtures/handoff/Tokens.swift');
  });

  test('a shadow that aliases a role takes the role of each theme', () => {
    const { css, dart } = generated.files as NonNullable<typeof generated.files>;
    // primary is #1d4ed8 in the light theme and another color in the dark one
    expect(css).toContain('--elevation-tinted: 0px 4px 12px 0px rgb(29 78 216 / 1);');
    const dark = css.slice(css.indexOf('[data-theme="dark"]'));
    expect(dark).toMatch(/--elevation-tinted: 0px 4px 12px 0px rgb\(\d+ \d+ \d+ \/ 1\);/);
    expect(dark).not.toContain('rgb(29 78 216 / 1);\n}');
    expect(dart).toContain('static const StudioElevation dark');
  });

  test('names: camel case, a digit takes the initial, keywords end with an underscore', () => {
    expect(tokenMemberName(['color', 'on-surface'])).toBe('onSurface');
    expect(tokenMemberName(['size', 'icon', 'md'])).toBe('iconMd');
    expect(tokenMemberName(['space', '4'])).toBe('s4');
    expect(tokenMemberName(['radius', '2'])).toBe('r2');
    expect(tokenMemberName(['elevation', '1'])).toBe('e1');
    expect(tokenMemberName(['color', 'default'])).toBe('default_');
    expect(tokenMemberName(['color', 'light'])).toBe('light_');
    expect(tokenMemberName(['color', 'dark'])).toBe('dark_');
    expect(tokenMemberName(['type', 'hashCode'.toLowerCase()])).toBe('hashcode');
    expect(tokenMemberName(['color', 'description'])).toBe('description_');
    expect(tokenMemberName(['color', 'in'])).toBe('in_');
  });

  test('two paths with the same name in one class are a token-name error', () => {
    const files = editJson(notesModel(), 'design/tokens/radius.json', (j: Json) => {
      j.radius['pill-x'] = { $type: 'dimension', $value: dim(20) };
      j.radius.pill = { x: { $type: 'dimension', $value: dim(24) } };
    });
    const { files: out, findings } = generateTokenFiles(load(files));
    expect(out).toBeUndefined();
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      check: 'token-name',
      severity: 'error',
      file: 'design/tokens/radius.json',
    });
    expect(findings[0]?.message).toContain('pillX');
    expect(bundleOf(files).bundle).toBeUndefined();
  });

  test('an inset shadow, and a weight that is not 100 to 900, are token-unsupported', () => {
    const inset = editJson(notesModel(), 'design/tokens/elevation.json', (j: Json) => {
      j.elevation.sm.$value.inset = true;
    });
    expect(generateTokenFiles(load(inset)).findings).toMatchObject([
      { check: 'token-unsupported', pointer: '/elevation/sm/$value/inset' },
    ]);
    const weight = editJson(notesModel(), 'design/tokens/type.json', (j: Json) => {
      j.type.weight.bold.$value = 450;
    });
    const found = generateTokenFiles(load(weight)).findings;
    expect(found.every((f) => f.check === 'token-unsupported')).toBe(true);
    expect(found.map((f) => f.pointer)).toContain('/type/weight/bold/$value');
  });

  test('Dart and Swift literals: exponent numbers and control characters stay valid', () => {
    const files = editJson(notesModel(), 'design/tokens/size.json', (j: Json) => {
      j.size.icon.extra = { $type: 'dimension', $value: { value: 1e21, unit: 'px' } };
    });
    const out = generateTokenFiles(load(files)).files;
    expect(out?.dart).toMatch(/iconExtra = 1e\+21;/);
    expect(out?.swift).toMatch(/iconExtra: Double = 1e\+21/);
    const family = editJson(notesModel(), 'design/tokens/type.json', (j: Json) => {
      j.type.family.sans.$value = ['In\nter $x', 'A\\B"C', 'sans-serif'];
    });
    const made = generateTokenFiles(load(family)).files;
    expect(made?.dart).toContain("'In\\u{a}ter \\$x'");
    expect(made?.swift).toContain('"In\\u{a}ter $x"');
    expect(made?.css).not.toMatch(/font-family: "In\nter/);
    expect(made?.css).toContain('"A\\\\B\\"C"');
  });

  test('a color rounds half up to 0-255, and the alpha keeps 3 decimals', () => {
    const files = editJson(notesModel(), 'design/tokens/color.light.json', (j: Json) => {
      // 0.5 * 255 = 127.5: half up gives 128; the alpha 0.12345 gives 0.123
      j.color.scrim = {
        $type: 'color',
        $value: { colorSpace: 'srgb', components: [0.5, 0.5, 0.5], alpha: 0.12345, hex: '#808080' },
      };
    });
    const dark = editJson(files, 'design/tokens/color.dark.json', (j: Json) => {
      j.color.scrim = color('#000000');
    });
    const out = generateTokenFiles(load(dark)).files as NonNullable<
      ReturnType<typeof generateTokenFiles>['files']
    >;
    expect(out.css).toContain('--color-scrim: rgb(128 128 128 / 0.123);');
    expect(out.dart).toContain('scrim: Color.fromARGB(31, 128, 128, 128)');
    expect(out.swift).toContain(
      'scrim: StudioRGBA(r: 128 / 255, g: 128 / 255, b: 128 / 255, a: 0.123)',
    );
  });
});

// ---- the closure ------------------------------------------------------------------------------

describe('the closure of a feature (HOF §2)', () => {
  const base = () => closureOf(load(notesModel()), 'notes');

  test('holds what the feature draws, and leaves out an unused component', () => {
    const c = base();
    expect(c.components).toEqual([
      'AppBar',
      'Button',
      'Chip',
      'Dialog',
      'IconButton',
      'ListItem',
      'Menu',
      'NavBar',
      'Sheet',
      'Status',
      'TextField',
    ]);
    for (const absent of ['Banner', 'Card', 'Progress', 'Switch', 'Toast']) {
      expect(c.components).not.toContain(absent);
    }
    expect(c.entities).toEqual(['folder', 'note']);
    expect(c.pages.map((p) => p.id)).toEqual(['note-edit', 'notes-list']);
    expect(c.patterns).not.toContain('switch.md');
    expect(c.patterns).toContain('overlays.md');
    expect(c.kitFiles).toContain('design/kit/web/types.ts');
    expect(c.kitFiles).not.toContain('design/kit/web/Switch.tsx');
  });

  test('closure includes plain JS helpers (.js, .mjs, .cjs) imported by a component', () => {
    const files: Record<string, string> = {
      ...notesModel(),
      'design/kit/web/leaf.cjs': 'module.exports = { v: 1 };\n',
      'design/kit/web/mid.mjs': "export * from './leaf.cjs';\n",
      'design/kit/web/fmt.js': "export { v } from './mid.mjs';\n",
    };
    files['design/kit/web/Button.tsx'] =
      `import './fmt.js';\n${files['design/kit/web/Button.tsx']}`;
    const c = closureOf(load(files), 'notes');
    expect(c.kitFiles).toContain('design/kit/web/fmt.js');
    expect(c.kitFiles).toContain('design/kit/web/mid.mjs');
    expect(c.kitFiles).toContain('design/kit/web/leaf.cjs');
  });

  test('a component used only in an overlay', () => {
    const files = editJson(notesModel(), 'design/pages/notes/note-edit.json', (j: Json) => {
      j.states[0].overlay = { type: 'Toast', props: { label: 'Saved', icon: 'check' } };
    });
    const c = closureOf(load(files), 'notes');
    expect(c.components).toContain('Toast');
    expect(c.kitFiles).toContain('design/kit/web/Toast.css');
    expect(c.patterns).toContain('toast.md');
  });

  test('a component reached only through adapt.as', () => {
    const files = editJson(notesModel(), 'design/kit/Status.json', (j: Json) => {
      j.adapt = { compact: { as: 'Banner' } };
    });
    const c = closureOf(load(files), 'notes');
    expect(c.components).toContain('Banner');
  });

  test('a component reached only through overflow', () => {
    // Without the AppBar's overflow and the menu state, nothing draws a Menu.
    let files = editJson(notesModel(), 'design/kit/AppBar.json', (j: Json) => {
      j.adapt = {};
    });
    files = editJson(files, 'design/pages/notes/note-edit.json', (j: Json) => {
      j.states = j.states.filter((s: Json) => s.id !== 'NOTE-EDIT-MENU');
    });
    expect(closureOf(load(files), 'notes').components).not.toContain('Menu');
    files = editJson(files, 'design/kit/NavBar.json', (j: Json) => {
      j.adapt = { expanded: { overflow: { slot: 'items', keep: 1, into: 'Menu' } } };
    });
    expect(closureOf(load(files), 'notes').components).toContain('Menu');
  });

  test('a navigation icon', () => {
    expect(base().icons).not.toContain('settings');
    const files = editJson(notesModel(), 'design/layout/app.json', (j: Json) => {
      j.navigation.push({ label: 'Settings', icon: 'settings', to: 'SETTINGS' });
    });
    expect(closureOf(load(files), 'notes').icons).toContain('settings');
  });

  test('a nested entity view, and a groupBy target', () => {
    // The folder is bound by no page: only note's groupBy reaches it.
    const c = base();
    expect(c.entities).toContain('folder');
    expect(c.icons).toContain('folder');
    const files = editJson(notesModel(), 'design/entities.json', (j: Json) => {
      j.folder.views.header.push({ type: 'Progress', props: { label: 'Loading' } });
    });
    expect(closureOf(load(files), 'notes').components).toContain('Progress');
  });

  test('the fixture sets are typical and each set a state names', () => {
    const files = editJson(notesModel(), 'design/pages/notes/notes-list.json', (j: Json) => {
      j.states[0].data.notes = 'long';
    });
    const c = closureOf(load(files), 'notes');
    expect([...(c.sets.note ?? [])].sort()).toEqual(['empty', 'long', 'typical']);
    expect(c.sets.folder).toEqual(['typical']);
    const data = JSON.parse(textOf(files)['data/note.json'] as string);
    // the data file's own order, not the order the states name them in
    expect(Object.keys(data)).toEqual(['typical', 'empty', 'long']);
  });

  test('a binding read only by a `when` brings its custom set into the bundle', () => {
    const archived = [{ id: 'tag-archived', name: 'Archived' }];
    let files = editJson(notesModel(), 'design/entities.json', (j: Json) => {
      j.tag = JSON.parse(JSON.stringify(j.folder));
    });
    files = {
      ...files,
      'design/data/tag.json': files['design/data/folder.json'] as string,
    };
    files = editJson(files, 'design/data/tag.json', (j: Json) => {
      j.archived = archived;
    });
    files = editJson(files, 'design/pages/notes/notes-list.json', (j: Json) => {
      j.data.tags = { entity: 'tag', cardinality: 'many', local: true };
      j.tree.list.push({
        type: 'Text',
        when: { '@tags': 'archived' },
        props: { role: 'body', text: 'Archived tags' },
      });
      for (const state of j.states) state.data.tags = 'typical';
      j.states[0].data.tags = 'archived';
    });
    const data = JSON.parse(textOf(files)['data/tag.json'] as string);
    expect(data.archived).toEqual(archived);
    const c = closureOf(load(files), 'notes');
    expect(c.entities).toContain('tag');
    expect(c.sets.tag).toEqual(['typical', 'archived']);
  });

  test('a custom set of a grouped collection brings the same set of the entity it groups by', () => {
    let files = editJson(notesModel(), 'design/data/note.json', (j: Json) => {
      j.shelved = JSON.parse(JSON.stringify(j.typical));
    });
    files = editJson(files, 'design/data/folder.json', (j: Json) => {
      j.shelved = JSON.parse(JSON.stringify(j.typical));
    });
    files = editJson(files, 'design/pages/notes/notes-list.json', (j: Json) => {
      j.states[0].data.notes = 'shelved';
    });
    const c = closureOf(load(files), 'notes');
    expect([...(c.sets.folder ?? [])].sort()).toEqual(['shelved', 'typical']);
    const data = JSON.parse(textOf(files)['data/folder.json'] as string);
    expect(Object.keys(data)).toContain('shelved');
  });

  test('a set a state names that the entity lacks is a fixture error', () => {
    const files = editJson(notesModel(), 'design/pages/notes/notes-list.json', (j: Json) => {
      j.states[0].data.notes = 'shelved';
    });
    const { bundle, findings } = bundleOf(files);
    expect(bundle).toBeUndefined();
    expect(findings).toMatchObject([
      { check: 'fixture', file: 'design/data/note.json', state: 'NOTES-LIST' },
    ]);
  });
});

// ---- the bundle -------------------------------------------------------------------------------

describe('the bundle', () => {
  test('holds the files of §2, and nothing about an unused component', () => {
    const text = textOf(notesModel());
    const paths = Object.keys(text);
    for (const path of [
      'HANDOFF.md',
      'bundle.json',
      'model.json',
      'tokens/source/color.light.json',
      'tokens/tokens.css',
      'tokens/tokens.dart',
      'tokens/Tokens.swift',
      'icons/note.svg',
      'kit/Button.json',
      'kit/web/Button.tsx',
      'kit/web/Button.css',
      'patterns/button.md',
      'patterns/overlays.md',
      'archetypes/list-detail.json',
      'archetypes/form.json',
      'layers.json',
      'entities.json',
      'layout/app.json',
      'data/note.json',
      'data/folder.json',
      'pages/notes-list.json',
      'pages/notes-list.md',
      'pages/note-edit.md',
      'flows.json',
      'DESIGN.md',
    ]) {
      expect(paths).toContain(path);
    }
    expect(paths).not.toContain('kit/Switch.json');
    expect(paths).not.toContain('archetypes/dashboard.json');
    // The pictures come from the renderer; the manifest and the contact sheet are the bundle's own.
    expect(paths.filter((p) => p.startsWith('reference/'))).toEqual([
      'reference/manifest.json',
      'reference/index.html',
    ]);
    expect(JSON.parse(text['bundle.json'] as string)).toEqual({
      format: 1,
      feature: 'notes',
      studioVersion: '0.1.0',
      head: 'a'.repeat(40),
      dirty: false,
    });
    expect(JSON.parse(text['model.json'] as string)).toEqual({
      model: 1,
      product: 'Notes',
      locale: 'en',
      minTarget: 44,
      viewports: {},
      copy: { more: 'More' },
    });
  });

  test('slot accepts lists are narrowed to the names the bundle holds', () => {
    const text = textOf(notesModel());
    const nav = JSON.parse(text['kit/NavBar.json'] as string);
    expect(nav.slots.items.accepts).toEqual(['IconButton']);
    const appBar = JSON.parse(text['kit/AppBar.json'] as string);
    const held = new Set(
      Object.keys(text).flatMap((p) => /^kit\/([^/]+)\.json$/.exec(p)?.[1] ?? []),
    );
    for (const slot of Object.values(appBar.slots) as { accepts: string[] }[]) {
      for (const name of slot.accepts) expect(held.has(name)).toBe(true);
    }
    // A component the feature does not draw is not named by any contract it holds.
    const files = editJson(notesModel(), 'design/kit/NavBar.json', (j: Json) => {
      j.slots.items.accepts = ['IconButton', 'Switch', 'Stack'];
    });
    const narrowed = JSON.parse(textOf(files)['kit/NavBar.json'] as string);
    expect(narrowed.slots.items.accepts).toEqual(['IconButton', 'Stack']);
  });

  test('two builds are byte-identical', () => {
    const a = bundleOf(notesModel()).bundle as Bundle;
    const b = bundleOf(notesModel()).bundle as Bundle;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(Object.keys(a.text)).toEqual(Object.keys(b.text));
  });

  test('entities.json holds the entities of the closure only', () => {
    const files = editJson(notesModel(), 'design/entities.json', (j: Json) => {
      j.tag = { ...j.folder, label: 'Tag' };
    });
    const out = JSON.parse(textOf(files)['entities.json'] as string);
    expect(Object.keys(out)).toEqual(['folder', 'note']);
  });

  test('fonts: the weights the type roles use, with their licenses, rewritten in the source', () => {
    const files = editJson(notesModel(), 'design/tokens/type.json', (j: Json) => {
      j.type.family.sans.$extensions = {
        studio: {
          fontFiles: {
            '400': 'Inter/Inter-Regular.ttf',
            '700': 'Inter/Inter-Bold.ttf',
            '900': 'Inter/Inter-Black.ttf',
          },
        },
      };
      j.type.family.mono.$extensions = { studio: { fontFiles: { '400': 'Inter/Mono.otf' } } };
    });
    const demo = demoFonts();
    const fonts = {
      'Inter/Inter-Regular.ttf': demo['Sans-400.ttf'] as string,
      'Inter/Inter-Bold.ttf': demo['Sans-700.ttf'] as string,
      'Inter/Inter-Black.ttf': demo['Sans-700.ttf'] as string,
      'Inter/Mono.otf': demo['Mono-400.ttf'] as string,
      'Inter/OFL.txt': 'T0ZM',
      'Inter/LICENSE-extra.md': 'TElD',
      'Inter/notes.txt': 'Tk9U',
      'Other/OFL.txt': 'T1RI',
    };
    const { bundle, findings } = bundleOf(files, { fonts });
    expect(findings).toEqual([]);
    const out = bundle as Bundle;
    expect(Object.keys(out.binary).sort()).toEqual([
      'tokens/fonts/Inter/Inter-Bold.ttf',
      'tokens/fonts/Inter/Inter-Regular.ttf',
      'tokens/fonts/Inter/LICENSE-extra.md',
      'tokens/fonts/Inter/Mono.otf',
      'tokens/fonts/Inter/OFL.txt',
    ]);
    const source = JSON.parse(out.text['tokens/source/type.json'] as string);
    expect(source.type.family.sans.$extensions.studio.fontFiles).toEqual({
      '400': 'tokens/fonts/Inter/Inter-Regular.ttf',
      '700': 'tokens/fonts/Inter/Inter-Bold.ttf',
    });
    expect(out.text['HANDOFF.md']).toContain('`tokens/fonts/Inter/Inter-Bold.ttf`');
  });

  describe('font asset validation (HOF §2)', () => {
    const asset = (files: Record<string, string>, fonts = demoFonts()) => {
      const { bundle, findings } = bundleOf(files, { fonts });
      expect(bundle).toBeUndefined();
      expect(findings.every((f) => f.check === 'asset' && f.severity === 'error')).toBe(true);
      return findings.map((f) => f.message);
    };
    const fontFiles = (edit: (families: Json) => void) =>
      editJson(notesModel(), 'design/tokens/type.json', (j: Json) => edit(j.type.family));

    test('a family with no fontFiles', () => {
      const messages = asset(notesModel());
      expect(messages.join('\n')).toContain(
        'the family Inter is used by a type role and has no fontFiles',
      );
      expect(messages.join('\n')).toContain('JetBrains Mono');
    });

    test('a weight with no file', () => {
      const files = fontFiles((f) => {
        f.sans.$extensions = { studio: { fontFiles: { 400: 'Sans-400.ttf' } } };
        f.mono.$extensions = { studio: { fontFiles: { 400: 'Mono-400.ttf' } } };
      });
      expect(asset(files)).toEqual([
        'the weight 700 of the family Inter is used by a type role and has no file in fontFiles',
      ]);
    });

    test('a missing file', () => {
      const files = withDemoFontFiles(notesModel());
      const fonts = demoFonts();
      delete fonts['Sans-700.ttf'];
      expect(asset(files, fonts)).toEqual(['Sans-700.ttf is missing from design/fonts/']);
    });

    test('a file that is neither .ttf nor .otf', () => {
      const files = fontFiles((f) => {
        f.sans.$extensions = {
          studio: { fontFiles: { 400: 'Sans-400.ttf', 700: 'Sans-700.woff2' } },
        };
        f.mono.$extensions = { studio: { fontFiles: { 400: 'Mono-400.ttf' } } };
      });
      const fonts = { ...demoFonts(), 'Sans-700.woff2': 'd29mZjI=' };
      expect(asset(files, fonts)).toEqual(['Sans-700.woff2 is neither a .ttf nor an .otf file']);
    });

    test('a .ttf that is not a font: empty, or any other bytes', () => {
      const files = withDemoFontFiles(notesModel());
      expect(asset(files, { ...demoFonts(), 'Sans-700.ttf': '' })).toEqual([
        'Sans-700.ttf is not a TrueType or OpenType font',
      ]);
      expect(
        asset(files, { ...demoFonts(), 'Sans-700.ttf': 'PGh0bWw+bm90IGEgZm9udDwvaHRtbD4=' }),
      ).toEqual(['Sans-700.ttf is not a TrueType or OpenType font']);
    });

    test.each(['directory', 'final table'])('a .ttf truncated inside its %s', (part) => {
      const files = withDemoFontFiles(notesModel());
      const fonts = demoFonts();
      const font = atob(fonts['Sans-700.ttf'] as string);
      const numTables = (font.charCodeAt(4) << 8) | font.charCodeAt(5);
      const length = part === 'directory' ? 12 + 16 * numTables : font.length;
      fonts['Sans-700.ttf'] = btoa(font.slice(0, length - 1));
      const { bundle, findings } = bundleOf(files, { fonts });
      expect(findings).toMatchObject([
        {
          check: 'asset',
          severity: 'error',
          message: 'Sans-700.ttf is not a TrueType or OpenType font',
        },
      ]);
      expect(bundle).toBeUndefined();
    });

    test('a font collection checks the tables of every member', () => {
      const files = withDemoFontFiles(notesModel());
      const fonts = demoFonts();
      // Two member directories, one table each. Their table offsets are relative to the file.
      const collection = new DataView(new ArrayBuffer(84));
      collection.setUint32(0, 0x74746366); // 'ttcf'
      collection.setUint32(4, 0x00010000);
      collection.setUint32(8, 2);
      for (const [i, start] of [20, 48].entries()) {
        collection.setUint32(12 + i * 4, start);
        collection.setUint32(start, 0x00010000);
        collection.setUint16(start + 4, 1);
        collection.setUint32(start + 12, 0x6e616d65); // 'name'
        collection.setUint32(start + 20, 76 + i * 4);
        collection.setUint32(start + 24, 4);
      }
      const data = String.fromCharCode(...new Uint8Array(collection.buffer));
      fonts['Sans-700.ttf'] = btoa(data);
      expect(bundleOf(files, { fonts }).findings).toEqual([]);
      fonts['Sans-700.ttf'] = btoa(data.slice(0, -1));
      expect(asset(files, fonts)).toEqual(['Sans-700.ttf is not a TrueType or OpenType font']);
    });
  });
});

describe('HANDOFF.md and the page intents (HOF §3)', () => {
  const text = textOf(notesModel());
  const handoff = text['HANDOFF.md'] as string;

  test('holds its sections in order, references and acceptance included', () => {
    const headings = [...handoff.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([
      'How to read the bundle',
      'Implementation order',
      'Primitives and layers',
      'Tokens',
      'Measures of the studio renderer',
      'Naming',
      'Size classes, viewports and adaptation',
      'State values',
      'References',
      'Acceptance',
      'Pages and states',
    ]);
    expect(handoff).not.toContain('not produced yet');
    expect(handoff).toContain('[Notes](pages/notes-list.md)');
    expect(handoff).toContain('`NOTES-DELETE-CONFIRM`');
  });

  test('maps every primitive and every layer, and gives the measures', () => {
    for (const primitive of [
      'Stack',
      'Inline',
      'Grid',
      'Section',
      'Text',
      'Icon',
      'Entity',
      'Slot',
    ]) {
      expect(handoff).toContain(`\`${primitive}\``);
    }
    for (const layer of ['base', 'sticky', 'popover', 'drawer', 'modal', 'toast', 'tooltip']) {
      expect(handoff).toMatch(new RegExp(`\\| \`${layer}\` \\|`));
    }
    expect(handoff).toContain('| Page padding | space.16 (16 px) | a | b |');
    expect(handoff).toContain('`lineSpacing`');
    expect(handoff).toContain('`leadingDistribution: even`');
  });

  test('a page intent holds its decisions: the page, its states, its components, not struck', () => {
    const list = text['pages/notes-list.md'] as string;
    expect(list).toContain('Route `/notes`, archetype `list-detail`');
    expect(list).toContain('| `NOTES-DELETE-CONFIRM` | Delete confirmation |');
    expect(list).toContain('**D2**'); // [component:Dialog], and the page draws a Dialog
    expect(list).not.toContain('**D1**'); // an entity tag
    expect(list).not.toContain('D3'); // struck through
    const edit = text['pages/note-edit.md'] as string;
    expect(edit).toContain('**D4**');
    expect(edit).not.toContain('~~');
    expect(edit).not.toContain('**D2**'); // note-edit draws no Dialog
  });
});

// ---- flows ------------------------------------------------------------------------------------

describe('flows.json (HOF §5)', () => {
  const flows = buildFlows(load(notesModel()), 'notes');

  test('lists the states sorted, and the edges sorted', () => {
    expect(flows.states).toEqual([...flows.states].sort());
    expect(flows.states).toContain('NOTES-LIST');
    expect(flows.states).not.toContain('SETTINGS');
    const keys = flows.edges.map((e) => [e.from, e.via, e.kind, e.to ?? ''].join('\u0000'));
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('an action drawn gives one edge, a confirm gives one more, to the confirm state', () => {
    const from = flows.edges.filter((e) => e.from === 'NOTES-SELECTED');
    expect(from).toContainEqual({
      from: 'NOTES-SELECTED',
      to: null,
      via: 'detail.1',
      kind: 'destructive',
    });
    expect(from).toContainEqual({
      from: 'NOTES-SELECTED',
      to: 'NOTES-DELETE-CONFIRM',
      via: 'detail.1',
      kind: 'confirm',
    });
  });

  test('inside an entity view the node is the Entity or Collection, #record, then the path', () => {
    expect(flows.edges).toContainEqual({
      from: 'NOTES-LIST',
      to: 'NOTE-EDIT',
      via: 'list.0#note-1.0',
      kind: 'navigate',
    });
  });

  test('slots named children and slots keep distinct paths on a page and in a record view', () => {
    const control = {
      type: 'IconButton',
      props: { icon: 'filter', label: 'Filter', onPress: { kind: 'custom' } },
    };
    const parent = {
      type: 'ListItem',
      props: { title: 'Slots' },
      slots: { children: [control], slots: [control] },
    };
    let files = editJson(notesModel(), 'design/kit/ListItem.json', (j: Json) => {
      j.slots.children = j.slots.trailing;
      j.slots.slots = j.slots.trailing;
    });
    files = editJson(files, 'design/pages/notes/notes-list.json', (j: Json) => {
      j.tree.list = [j.tree.list[0], parent];
    });
    files = editJson(files, 'design/entities.json', (j: Json) => {
      j.note.views.row = [parent];
    });

    const paths = buildFlows(load(files), 'notes')
      .edges.filter(
        (e) =>
          e.from === 'NOTES-LIST' &&
          e.kind === 'custom' &&
          (e.via.startsWith('list.0#note-1.') || e.via.startsWith('list.1.')),
      )
      .map((e) => e.via);
    expect(paths).toEqual([
      'list.0#note-1.0.children.0',
      'list.0#note-1.0.slots.0',
      'list.1.children.0',
      'list.1.slots.0',
    ]);
  });

  test('a group header and row with the same record id and control path keep distinct edges', () => {
    let files = editJson(notesModel(), 'design/data/folder.json', (j: Json) => {
      j.typical.push({ id: 'a', name: 'Group A' });
    });
    files = editJson(files, 'design/data/note.json', (j: Json) => {
      j.typical.push({ ...j.typical[0], id: 'a', folderId: 'a' });
    });
    files = editJson(files, 'design/entities.json', (j: Json) => {
      j.folder.views.header = [
        {
          type: 'ListItem',
          props: { title: { bind: 'name' }, onPress: j.note.views.row[0].props.onPress },
        },
      ];
    });

    const paths = buildFlows(load(files), 'notes')
      .edges.filter(
        (e) => e.from === 'NOTES-LIST' && e.to === 'NOTE-EDIT' && e.via.startsWith('list.0#a.'),
      )
      .map((e) => e.via);
    expect(paths).toEqual(['list.0#a.0', 'list.0#a.0.@header']);
  });

  test('two controls with the same id keep their own edges: via is the path', () => {
    const count = (model: ReturnType<typeof load>) =>
      buildFlows(model, 'notes').edges.filter(
        (e) => e.from === 'NOTES-LIST' && e.to === 'NOTE-EDIT' && e.kind !== 'navigate-layout',
      ).length;
    const before = count(load(notesModel()));
    expect(before).toBeGreaterThan(1);
    const name = (n: Json) => {
      if (n?.props?.label === 'New note' && n.props.onPress) n.id = 'new-note';
      for (const v of Object.values(n ?? {})) if (typeof v === 'object') name(v);
    };
    let files = editJson(notesModel(), 'design/layout/app.json', (j: Json) => name(j.zones));
    files = editJson(files, 'design/pages/notes/notes-list.json', (j: Json) => name(j.tree));
    expect(count(load(files))).toBe(before);
  });

  test('the layout adds one navigate edge per entry, in every state', () => {
    for (const state of flows.states) {
      expect(flows.edges).toContainEqual({
        from: state,
        to: 'NOTES-LIST',
        via: 'layout.navigation.0',
        kind: 'navigate',
      });
    }
  });

  test('overlay actions are drawn from the overlay state', () => {
    expect(
      flows.edges.some((e) => e.from === 'NOTES-DELETE-CONFIRM' && e.via.startsWith('overlay')),
    ).toBe(true);
  });

  test('a target outside the feature is written <page>#<STATE>', () => {
    const files = editJson(notesModel(), 'design/pages/notes/note-edit.json', (j: Json) => {
      j.tree.actions[1].props.onPress.to = 'SETTINGS';
    });
    const out = buildFlows(load(files), 'notes');
    expect(out.edges).toContainEqual({
      from: 'NOTE-EDIT',
      to: 'settings#SETTINGS',
      via: 'actions.1',
      kind: 'navigate',
    });
  });
});

describe('references (HOF §6)', () => {
  const withTablet = () => {
    const files = editJson(notesModel(), 'design/studio.json', (j: Json) => {
      j.viewports = { tablet: { width: 900, height: 1200 }, unused: { width: 500, height: 500 } };
    });
    return editJson(files, 'design/pages/notes/notes-list.json', (j: Json) => {
      j.states[0].viewports = ['tablet'];
    });
  };

  test('every state of the feature, in both themes, at the three viewports', () => {
    const plan = referencePlan(load(notesModel()), 'notes');
    const states = new Set(plan.map((r) => r.state));
    expect([...states].sort()).toEqual(
      [
        'NOTES-DELETE-CONFIRM',
        'NOTES-EMPTY',
        'NOTES-ERROR',
        'NOTES-LIST',
        'NOTES-LOADING',
        'NOTES-SELECTED',
        'NOTES-SORT',
        'NOTE-EDIT',
        'NOTE-EDIT-ERROR',
        'NOTE-EDIT-INVALID',
        'NOTE-EDIT-LOADING',
        'NOTE-EDIT-MENU',
      ].sort(),
    );
    expect(plan).toHaveLength(states.size * 6);
    const sizes = Object.fromEntries(plan.map((r) => [r.viewport, [r.width, r.height]]));
    expect(sizes).toEqual({ '375': [375, 812], '768': [768, 1024], '1280': [1280, 800] });
    expect(new Set(plan.map((r) => r.theme))).toEqual(new Set(['light', 'dark']));
    // another feature's states are not in it
    expect(referencePlan(load(notesModel()), 'settings').map((r) => r.state)).not.toContain(
      'NOTES-LIST',
    );
  });

  test('sorted by state, theme and viewport, as the manifest lists them', () => {
    const plan = referencePlan(load(withTablet()), 'notes');
    const key = (r: { state: string; theme: string; viewport: string }) => [
      r.state,
      r.theme,
      r.viewport,
    ];
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const sorted = [...plan].sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      return (
        cmp(x[0] as string, y[0] as string) ||
        cmp(x[1] as string, y[1] as string) ||
        cmp(x[2] as string, y[2] as string)
      );
    });
    expect(plan.map(key)).toEqual(sorted.map(key));
    const manifest = JSON.parse(referenceManifest(plan));
    expect(manifest).toHaveLength(plan.length);
    expect(manifest[0]).toEqual({
      state: 'NOTE-EDIT',
      theme: 'dark',
      viewport: '1280',
      width: 1280,
      height: 800,
    });
    expect(Object.keys(manifest[0])).toEqual(['state', 'theme', 'viewport', 'width', 'height']);
  });

  test('a state adds the extra viewports it lists, and only those', () => {
    const plan = referencePlan(load(withTablet()), 'notes');
    const tablet = plan.filter((r) => r.viewport === 'tablet');
    expect(tablet.map((r) => `${r.state}.${r.theme}`)).toEqual([
      'NOTES-LIST.dark',
      'NOTES-LIST.light',
    ]);
    expect(tablet.every((r) => r.width === 900 && r.height === 1200)).toBe(true);
    expect(plan.some((r) => r.viewport === 'unused')).toBe(false);
  });

  test('the bundle lists them: the manifest, the contact sheet, and links in HANDOFF.md', () => {
    const text = textOf(withTablet());
    const manifest = JSON.parse(text['reference/manifest.json'] as string) as {
      state: string;
      theme: string;
      viewport: string;
    }[];
    expect(manifest.length).toBe(12 * 6 + 2);
    const sheet = text['reference/index.html'] as string;
    expect(sheet).toContain('<html lang="en">');
    expect(sheet).toContain('<img src="NOTES-LIST.light.tablet.png"');
    expect(sheet).toContain('<a href="NOTE-EDIT.dark.1280.html">');
    expect(sheet).toContain('NOTES-DELETE-CONFIRM <small>Delete confirmation</small>');
    const handoff = text['HANDOFF.md'] as string;
    expect(handoff).toContain('[light tablet](reference/NOTES-LIST.light.tablet.png)');
    expect(handoff).toContain('`tablet` 900 by 1200');
    // an extra viewport is drawn only for the state that lists it
    expect(handoff).not.toContain('NOTES-EMPTY.light.tablet');
  });

  test('HANDOFF.md states the capture conditions, a snippet for each platform and the compare command', () => {
    const handoff = textOf(notesModel())['HANDOFF.md'] as string;
    for (const needle of [
      'the viewport only, scrolled to the top, with no device frame',
      'the device scale factor is 2',
      'in the locale `en`',
      '2026-01-01T12:00:00Z',
      'anchored to the viewport',
      'tester.view.devicePixelRatio = 2',
      'toImage(pixelRatio: 2)',
      'FontLoader',
      'ImageRenderer',
      'renderer.scale = 2',
      'deviceScaleFactor: 2',
      "animations: 'disabled'",
      'studio compare <bundle> <shots>',
      `at most ${COMPARE_DEFAULT_MAX_DIFF} percent`,
      '`<shots>/compare/<STATE>.<theme>.<viewport id>.diff.png`',
    ]) {
      expect(handoff, needle).toContain(needle);
    }
    // the section order of the spec: references, then the acceptance, then the pages
    expect(handoff.indexOf('## References')).toBeLessThan(handoff.indexOf('## Acceptance'));
    expect(handoff.indexOf('## Acceptance')).toBeLessThan(handoff.indexOf('## Pages and states'));
  });
});
