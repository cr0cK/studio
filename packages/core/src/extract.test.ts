import { describe, expect, test } from 'vitest';
import { alphaBlend, ciede2000, fromHex, type Lab, toHex } from './extract/color.js';
import { tokenizeDart } from './extract/dart-tokens.js';
import {
  computeDebt,
  type Inventory,
  type InventoryItem,
  inventorySchema,
  renderDebt,
  scanSources,
} from './index.js';

const raw = import.meta.glob('../fixtures/extract/**/*.{dart,css}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The test tree of Dart and CSS files, a map of paths under it to contents. */
function tree(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(raw)) {
    files[path.replace('../fixtures/extract/', '')] = text as string;
  }
  return files;
}

const inventory = scanSources(tree());

function find(match: Partial<InventoryItem> & { raw?: string }): InventoryItem {
  const found = inventory.items.filter((item) =>
    Object.entries(match).every(([key, value]) => item[key as keyof InventoryItem] === value),
  );
  expect(found, JSON.stringify(match)).toHaveLength(1);
  return found[0] as InventoryItem;
}

const lab = (l: number, a: number, b: number): Lab => ({ l, a, b });

describe('CIEDE2000', () => {
  // Sharma, Wu and Dalal (2005), supplementary test data.
  const pairs: [Lab, Lab, number][] = [
    [lab(50, 2.6772, -79.7751), lab(50, 0, -82.7485), 2.0425],
    [lab(50, 3.1571, -77.2803), lab(50, 0, -82.7485), 2.8615],
    [lab(50, 2.8361, -74.02), lab(50, 0, -82.7485), 3.4412],
    [lab(50, -1.3802, -84.2814), lab(50, 0, -82.7485), 1.0],
    [lab(50, -1.1848, -84.8006), lab(50, 0, -82.7485), 1.0],
    [lab(50, -0.9009, -85.5211), lab(50, 0, -82.7485), 1.0],
    [lab(50, 0, 0), lab(50, -1, 2), 2.3669],
    [lab(50, -1, 2), lab(50, 0, 0), 2.3669],
    [lab(50, 2.49, -0.001), lab(50, -2.49, 0.0009), 7.1792],
    [lab(50, 2.5, 0), lab(50, 0, -2.5), 4.3065],
    [lab(50, 2.5, 0), lab(73, 25, -18), 27.1492],
    [lab(50, 2.5, 0), lab(61, -5, 29), 22.8977],
    [lab(50, 2.5, 0), lab(56, -27, -3), 31.903],
    [lab(50, 2.5, 0), lab(58, 24, 15), 19.4535],
    [lab(50, 2.5, 0), lab(50, 3.1736, 0.5854), 1.0],
    [lab(50, 2.5, 0), lab(50, 3.2972, 0), 1.0],
  ];
  test.each(pairs)('%j and %j are %f apart', (a, b, expected) => {
    expect(ciede2000(a, b)).toBeCloseTo(expected, 3);
  });

  test('Flutter alphaBlend blends in floating point and rounds when read back', () => {
    const blend = (fg: string, bg: string) =>
      toHex(alphaBlend(fromHex(fg) as never, fromHex(bg) as never));
    // 15.55 is 16 (a truncation would give 15).
    expect(blend('#14b8a61c', '#0f151dff')).toBe('#10272cff');
    // A translucent background: alpha 128 over alpha 128.
    expect(blend('#ff000080', '#0000ff80')).toBe('#aa0055c0');
  });
});

describe('the scanner on the test tree', () => {
  test('lists each Dart color with its raw expression, value and file:line', () => {
    expect(find({ raw: 'Color(0xFFE6EDF3)' })).toMatchObject({
      kind: 'color',
      value: '#e6edf3ff',
      locations: ['lib/theme.dart:24'],
    });
    expect(find({ raw: 'Color.fromARGB(255, 20, 184, 166)' }).value).toBe('#14b8a6ff');
    expect(find({ raw: 'Color.fromRGBO(1, 2, 3, 0.25)' }).value).toBe('#01020340');
    expect(find({ raw: 'Colors.white' }).value).toBe('#ffffffff');
    expect(find({ raw: 'Colors.black' }).value).toBe('#000000ff');
  });

  test('resolves a withValues, a withOpacity and an alphaBlend color', () => {
    expect(find({ raw: 'Color(0xFF14B8A6).withValues(alpha: 0.5)' }).value).toBe('#14b8a680');
    expect(find({ raw: 'Color(0xFF0F151D).withOpacity(0.25)' }).value).toBe('#0f151d40');
    expect(find({ raw: 'Color.alphaBlend(Color(0x1C14B8A6), Color(0xFF0F151D))' }).value).toBe(
      '#10272cff',
    );
  });

  test('lists the colors of each theme-tokens instance with the instance name', () => {
    expect(find({ name: 'AppTokens.dark.bg' })).toMatchObject({ value: '#090d12ff' });
    // `fg: fg` follows a local constant.
    expect(find({ name: 'AppTokens.dark.fg' })).toMatchObject({ raw: 'fg', value: '#e6edf3ff' });
    expect(find({ name: 'AppTokens.light.bg' }).value).toBe('#f2f4f7ff');
    expect(find({ name: 'AppTokens.light.accent' }).value).toBe('#14b8a680');
    // The same expression is not listed twice for being an argument.
    expect(inventory.items.filter((i) => i.raw === 'Color(0xFF090D12)').map((i) => i.name)).toEqual(
      ['AppTokens.dark.bg'],
    );
  });

  test('lists what it cannot resolve with a null value', () => {
    expect(find({ raw: 'foreground.withValues(alpha: 0.06)' }).value).toBeNull();
    expect(find({ raw: 'Colors.blueGrey' }).value).toBeNull();
    expect(find({ raw: 'Colors.red' }).value).toBeNull();
  });

  test('follows static constants, within a class and from another file', () => {
    expect(find({ name: 'Space.md' })).toMatchObject({
      kind: 'length',
      value: 12,
      raw: 'Space.xs * 3',
    });
    expect(find({ name: 'Palette.alias' }).value).toBe('#15b9a6ff');
    // `Space.md` in widgets.dart resolves through theme.dart.
    expect(find({ kind: 'length', raw: 'Space.md' })).toMatchObject({
      value: 12,
      locations: ['lib/widgets.dart:23'],
    });
    expect(find({ kind: 'length', raw: 'Space.sm' }).value).toBe(6);
    // A private constant is read, not listed.
    expect(inventory.items.some((i) => i.name === 'Space._private')).toBe(false);
  });

  test('lists a font family constant, and no other string', () => {
    expect(find({ name: 'Fonts.ui' })).toMatchObject({ kind: 'text-style', fontFamily: 'Inter' });
    expect(find({ name: 'Fonts.mono' }).fontFamily).toBe('JetBrains Mono');
    expect(inventory.items.some((i) => i.name === 'Routes.home')).toBe(false);
  });

  test('lists spacing, radii and text styles', () => {
    const lengths = inventory.items
      .filter(
        (i) => i.kind === 'length' && i.name === undefined && i.locations[0]?.startsWith('lib/'),
      )
      .map((i) => [i.raw, i.value]);
    expect(lengths).toEqual([
      ['Space.md', 12],
      ['6', 6],
      ['10', 10],
      ['8', 8],
      ['Space.sm', 6],
    ]);
    expect(find({ kind: 'radius', raw: '8' }).value).toBe(8);
    expect(find({ kind: 'radius', raw: 'Space.xs' }).value).toBe(4);
    expect(
      find({ raw: "TextStyle(fontSize: 14, fontWeight: FontWeight.w600, fontFamily: 'Inter')" }),
    ).toMatchObject({
      value: 14,
      fontWeight: 600,
      fontFamily: 'Inter',
    });
    expect(find({ raw: 'base.copyWith(fontSize: 13.5, letterSpacing: 0.4)' })).toMatchObject({
      value: 13.5,
      letterSpacing: 0.4,
    });
    expect(
      find({
        raw: 'TextStyle(fontFamily: Fonts.ui, fontSize: 14, fontWeight: FontWeight.w600, height: 1.4)',
      }),
    ).toMatchObject({
      fontFamily: 'Inter',
      height: 1.4,
    });
    // A text style whose size is a conditional keeps the expression.
    expect(find({ raw: 'TextStyle(fontSize: icon == null ? 11 : 12)' })).toMatchObject({
      value: null,
      unresolved: { fontSize: 'icon == null ? 11 : 12' },
    });
  });

  test('lists the widget classes with their constructor parameters', () => {
    const components = inventory.items.filter((i) => i.kind === 'component');
    expect(components.map((c) => [c.name, c.params])).toEqual([
      ['PrimaryButton', ['label', 'onPressed', 'icon']],
      ['SecondaryButton', ['label', 'onPressed', 'icon']],
      ['IconOnlyButton', ['onPressed', 'icon']],
      ['Counter', ['start', 'step', 'tags']],
      ['LabelOnly', ['label']],
    ]);
    expect(components[0]?.locations).toEqual(['lib/widgets.dart:12']);
  });

  test('reads CSS custom properties and literal values', () => {
    expect(find({ name: '--bg' })).toMatchObject({
      value: '#ffffffff',
      locations: ['web/tokens.css:3'],
    });
    expect(find({ name: '--fg' }).value).toBe('#111827ff');
    expect(find({ name: '--accent' }).value).toBe('#14b8a5ff');
    expect(find({ name: '--scrim' }).value).toBe('#00000080');
    expect(find({ name: '--space-2' })).toMatchObject({ value: 8, unit: 'px' });
    expect(find({ name: '--radius' })).toMatchObject({ value: 0.25, unit: 'rem' });
    expect(find({ name: '--font-ui' }).fontFamily).toBe('Inter');
    expect(find({ name: '--mix' }).value).toBeNull();
    expect(find({ kind: 'color', raw: '#111827' }).locations).toEqual(['web/tokens.css:16']);
    expect(find({ kind: 'radius', raw: '4px' }).value).toBe(4);
    expect(find({ kind: 'length', raw: '6px' }).value).toBe(6);
    expect(find({ kind: 'length', raw: '10px' }).locations).toEqual(['web/tokens.css:36']);
    expect(find({ kind: 'length', raw: '0' })).toMatchObject({ value: 0, unit: 'px' });
    expect(find({ kind: 'length', raw: 'calc(1px + var(--a))' }).value).toBeNull();
    expect(find({ kind: 'text-style', fontWeight: 700 })).toMatchObject({
      value: 1.5,
      unit: 'rem',
      fontFamily: 'Inter',
      height: 1.2,
      letterSpacing: 2,
    });
  });

  test('reads no comment, and nothing from @font-face', () => {
    expect(inventory.items.some((i) => i.raw === '#123456')).toBe(false);
    expect(inventory.items.some((i) => i.raw.includes('0xFF000000'))).toBe(false);
    expect(inventory.items.some((i) => i.raw.includes('inter.woff2'))).toBe(false);
  });

  test('lists an unparsable file under skipped, and reads the others', () => {
    expect(inventory.skipped).toEqual([
      { file: 'lib/broken.dart', reason: "not parsable as Dart: unclosed '{' at line 1" },
      {
        file: 'lib/unterminated.dart',
        reason: 'not parsable as Dart: unterminated string at line 1',
      },
      { file: 'web/broken.css', reason: "not parsable as CSS: unclosed '{' at line 1" },
    ]);
    // Nothing of a skipped file is in the inventory.
    expect(inventory.items.some((i) => i.locations.some((l) => l.startsWith('lib/broken')))).toBe(
      false,
    );
    expect(inventory.items.some((i) => i.locations.some((l) => l.startsWith('web/broken')))).toBe(
      false,
    );
  });

  test('skips ignored directories and generated files', () => {
    const bait = 'const x = Color(0xFF123456);\nclass Hidden extends StatelessWidget {}\n';
    const files = {
      ...tree(),
      'build/gen.dart': bait,
      'app/build/gen.dart': bait,
      'app/.dart_tool/gen.dart': bait,
      'node_modules/pkg/lib.dart': bait,
      'node_modules/pkg/style.css': ':root { --x: #123456; }',
      'lib/model.g.dart': bait,
      'lib/model.freezed.dart': bait,
      'lib/notes.txt': bait,
      // A name that only looks like an ignored directory is read.
      'builds/ok.dart': 'const y = Color(0xFF654321);\n',
    };
    const scanned = scanSources(files);
    expect(scanned.items.some((i) => i.raw.includes('123456'))).toBe(false);
    expect(scanned.items.some((i) => i.name === 'Hidden')).toBe(false);
    expect(scanned.items.some((i) => i.value === '#654321ff')).toBe(true);
    expect(scanned.skipped).toEqual(inventory.skipped);
  });

  test('is deterministic and matches its schema', () => {
    const again = scanSources(Object.fromEntries(Object.entries(tree()).reverse()));
    expect(JSON.stringify(again)).toBe(JSON.stringify(inventory));
    expect(inventorySchema.safeParse(inventory).success).toBe(true);
    expect(inventorySchema.safeParse({ items: [{ kind: 'nope' }], skipped: [] }).success).toBe(
      false,
    );
  });
});

describe('Dart reading', () => {
  const scan = (src: string): Inventory => scanSources({ 'a.dart': src });
  const values = (src: string) => scan(src).items.map((i) => [i.raw, i.value]);

  test.each([
    ['top-level final number', 'final double gap = 12;'],
    ['top-level const number', 'const double gap = 12;'],
    ['top-level final font string', "final String fontFamily = 'Inter';"],
    ['top-level const font string', "const String fontFamily = 'Inter';"],
    ['static final number', 'class Theme { static final double gap = 12; }'],
    ['static final font string', "class Theme { static final String fontFamily = 'Inter'; }"],
    ['instance final fields', "class Theme { final gap = 12; final fontFamily = 'Inter'; }"],
    ['instance const fields', "class Theme { const gap = 12; const fontFamily = 'Inter'; }"],
  ])('does not list a declaration item for %s', (_label, src) => {
    expect(scan(src)).toEqual({ items: [], skipped: [] });
  });

  test('lists public static const length and font declarations', () => {
    expect(
      scan(
        "class Theme { static const double gap = 12; static const String fontFamily = 'Inter'; }",
      ).items,
    ).toMatchObject([
      { kind: 'length', name: 'Theme.gap', value: 12, unit: 'px' },
      { kind: 'text-style', name: 'Theme.fontFamily', fontFamily: 'Inter' },
    ]);
  });

  test('resolves top-level constants and final declarations at their uses', () => {
    const { items } = scan(`
      const double gap = 12;
      final double extra = 4;
      class Theme { static final String fontFamily = 'Inter'; }
      final box = SizedBox(width: gap + extra);
      final label = TextStyle(fontFamily: Theme.fontFamily);
    `);
    expect(items.filter((i) => i.name === undefined)).toMatchObject([
      { kind: 'length', raw: 'gap + extra', value: 16, unit: 'px' },
      { kind: 'text-style', raw: 'TextStyle(fontFamily: Theme.fontFamily)', fontFamily: 'Inter' },
    ]);
  });

  test('does not read inside comments or strings', () => {
    const items = scan(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Dart source
      "// Color(0xFF111111)\n/* nested /* Color(0xFF222222) */ still */\nconst s = 'Color(0xFF333333) ${Color(0xFF444444)}';\nconst r = r'Color(0xFF555555)';\nconst c = Color(0xFF666666);\n",
    ).items;
    expect(items.map((i) => i.value)).toEqual(['#666666ff']);
  });

  test('evaluates arithmetic, parentheses and unary minus in constants', () => {
    expect(
      scan(
        'abstract final class S {\n  static const double a = 4;\n  static const double b = (a + 2) * 3 - -1;\n  static const double c = 18 / 9.5;\n}\n',
      ).items.map((i) => [i.name, i.value]),
    ).toEqual([
      ['S.a', 4],
      ['S.b', 19],
      ['S.c', 18 / 9.5],
    ]);
  });

  test('does not follow a constant into a loop', () => {
    const items = scan('const a = b;\nconst b = a;\nconst c = Color(0xFF000000);\n').items;
    expect(items.map((i) => i.value)).toEqual(['#000000ff']);
  });

  test('resolves a color through a local variable and ignores a shadowing name elsewhere', () => {
    const items = scan(
      'class T extends ThemeExtension<T> {\n  T.make() {\n    final tone = Color(0xFF010203);\n    T(bg: tone);\n  }\n}\n',
    ).items;
    expect(items.find((i) => i.name === 'T.make.bg')).toMatchObject({
      raw: 'tone',
      value: '#010203ff',
    });
  });

  test('a withValues with a non-literal alpha stays unresolved', () => {
    expect(values('final c = Color(0xFF000000).withValues(alpha: a);\n')).toEqual([
      ['Color(0xFF000000).withValues(alpha: a)', null],
    ]);
  });

  test('Color.alphaBlend of an unresolved color is unresolved', () => {
    expect(values('final c = Color.alphaBlend(Color(0x80000000), x);\n')).toEqual([
      ['Color.alphaBlend(Color(0x80000000), x)', null],
    ]);
  });

  test('reads EdgeInsets forms and SizedBox sizes', () => {
    const items = scan(
      'final a = EdgeInsets.fromLTRB(1, 2, 3, 4);\nfinal b = EdgeInsetsDirectional.only(start: 5, end: 7);\nfinal c = const SizedBox(width: 9, height: 11, child: x);\n',
    ).items;
    expect(items.map((i) => i.value)).toEqual([1, 2, 3, 4, 5, 7, 9, 11]);
  });

  test('a file with a stray bracket or comment is skipped, with its reason', () => {
    expect(scanSources({ 'a.dart': 'final a = (1;\n' }).skipped[0]?.reason).toContain(
      "unclosed '('",
    );
    expect(scanSources({ 'a.dart': 'final a = 1);\n' }).skipped[0]?.reason).toContain(
      "unbalanced ')'",
    );
    expect(scanSources({ 'a.dart': '/* open\n' }).skipped[0]?.reason).toContain(
      'unterminated comment',
    );
    expect(scanSources({ 'a.css': '/* open\n' }).skipped[0]?.reason).toContain(
      'unterminated comment',
    );
    expect(scanSources({ 'a.css': 'a { b: "x }\n' }).skipped[0]?.reason).toContain(
      'not parsable as CSS',
    );
  });

  test('tokenizes interpolation and triple-quoted strings across lines', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Dart source
    const tokens = tokenizeDart("final a = '''x\n${'}'}\ny''';\nfinal b = 1;\n");
    expect(tokens.filter((t) => t.type === 'string').map((t) => t.value)).toEqual([null]);
    expect(tokens.find((t) => t.text === 'b')?.line).toBe(4);
  });
});

describe('files that are cut short or odd', () => {
  const scan = (files: Record<string, string>) => scanSources(files);

  test('a file that ends in the middle of a declaration is skipped, the others are read', () => {
    const result = scan({
      'a.dart': 'class Incomplete extends',
      'b.dart': 'class Cut extends StatelessWidget {\n  const Cut({this.a,\n',
      'c.dart': 'const ok = Color(0xFF010203);\n',
    });
    expect(result.skipped.map((s) => [s.file, s.reason])).toEqual([
      ['a.dart', 'not parsable as Dart: ends in the middle of a declaration, at line 1'],
      ['b.dart', "not parsable as Dart: unclosed '{' at line 2"],
    ]);
    // A declaration cut before its `;` does not resolve for the others.
    const cut = scan({
      'cut.dart': 'abstract final class S {\n  static const double pad = 12',
      'use.dart': 'final a = EdgeInsets.all(S.pad);\n',
    });
    expect(cut.items.map((i) => i.value)).toEqual([null]);
    expect(result.items.map((i) => i.value)).toEqual(['#010203ff']);
  });

  test('a theme-tokens instance built by a named constructor is listed with its name', () => {
    const items = scan({
      'a.dart':
        'class T extends ThemeExtension<T> {\n  T.named({this.bg});\n  static const night = T.named(bg: Color(0xFF030201));\n}\n',
    }).items;
    expect(items.find((i) => i.name === 'T.night.bg')).toMatchObject({ value: '#030201ff' });
  });

  test('a widget with only a named constructor, or a generic parameter, keeps its parameters', () => {
    const items = scan({
      'a.dart':
        'class Chip extends StatelessWidget {\n  const Chip.named(this.caption, {this.size = 1});\n}\nclass Bag extends StatelessWidget {\n  const Bag({Map<String, int> values = const {}, required this.title});\n}\n',
    }).items.filter((i) => i.kind === 'component');
    expect(items.map((i) => [i.name, i.params])).toEqual([
      ['Chip', ['caption', 'size']],
      ['Bag', ['values', 'title']],
    ]);
  });

  test('a constant resolves in the file that imports it, whatever the other declarations', () => {
    const result = scan({
      'a.dart': 'abstract final class Scale {\n  static const double pad = 4;\n}\n',
      'lib/b.dart': 'abstract final class Scale {\n  static const double pad = 12;\n}\n',
      'lib/c.dart': "import 'b.dart';\nfinal a = EdgeInsets.all(Scale.pad);\n",
      'lib/d.dart':
        "import 'package:app/b.dart' as palette;\nfinal a = EdgeInsets.all(palette.Scale.pad);\n",
    });
    expect(result.items.filter((i) => i.raw === 'Scale.pad').map((i) => i.value)).toEqual([12]);
    expect(result.items.filter((i) => i.raw === 'palette.Scale.pad').map((i) => i.value)).toEqual([
      12,
    ]);
    // Both declarations are listed.
    expect(result.items.filter((i) => i.name === 'Scale.pad').map((i) => i.value)).toEqual([4, 12]);
  });

  test('an import prefix names the file it was given to', () => {
    const result = scan({
      'a.dart': 'abstract final class Scale {\n  static const double pad = 4;\n}\n',
      'b.dart': 'abstract final class Scale {\n  static const double pad = 12;\n}\n',
      'c.dart':
        "import 'a.dart' as a;\nimport 'b.dart' as b;\nfinal x = EdgeInsets.all(a.Scale.pad);\nfinal y = EdgeInsets.all(b.Scale.pad);\n",
    });
    expect(
      result.items
        .filter((i) => i.raw.endsWith('Scale.pad') && i.name === undefined)
        .map((i) => [i.raw, i.value]),
    ).toEqual([
      ['a.Scale.pad', 4],
      ['b.Scale.pad', 12],
    ]);
  });

  test('an import prefix resolves a static constant through a barrel export', () => {
    const result = scan({
      'lib/design_system.dart': "export 'spacing.dart';\n",
      'lib/spacing.dart': 'class HerdrSpacing { static const double space4 = 4; }\n',
      'lib/use.dart': `
        import 'package:app/design_system.dart' as ds;
        final box = SizedBox(width: ds.HerdrSpacing.space4);
      `,
    });
    expect(result.items.find((i) => i.raw === 'ds.HerdrSpacing.space4')?.value).toBe(4);
  });

  test('a prefix follows transitive exports across a cycle and skips import-only libraries', () => {
    const result = scan({
      'lib/design_system.dart': "export 'barrel.dart';\nimport 'internal.dart';\n",
      'lib/barrel.dart': "export 'design_system.dart';\nexport 'spacing.dart';\n",
      'lib/spacing.dart': 'const double space4 = 4;\n',
      'lib/internal.dart': 'const double internalGap = 12;\n',
      'lib/use.dart': `
        import 'package:app/design_system.dart' as ds;
        final box = SizedBox(width: ds.space4, height: ds.internalGap);
      `,
    });
    expect(result.items.find((i) => i.raw === 'ds.space4')?.value).toBe(4);
    expect(result.items.find((i) => i.raw === 'ds.internalGap')?.value).toBeNull();
  });

  test('a bare prefixed name resolves to a top-level constant', () => {
    const result = scan({
      'lib/design_system.dart': `
        const double pad = 4;
        class Panel {
          static const double pad = 12;
          static const double gap = 16;
        }
      `,
      'lib/use.dart': `
        import 'package:app/design_system.dart' as ds;
        class Panel {
          static const double pad = 8;
          final box = SizedBox(width: ds.pad, height: pad);
          final gapBox = SizedBox(width: ds.gap);
        }
      `,
    });
    expect(
      ['ds.pad', 'pad', 'ds.gap'].map((raw) => result.items.find((i) => i.raw === raw)?.value),
    ).toEqual([4, 8, null]);
  });

  test('a parameter or a variable that shadows a constant is not that constant', () => {
    const items = scan({
      'a.dart':
        'const base = Colors.white;\nColor f(Color base) => base.withOpacity(0.5);\nColor g(bool dark) {\n  var base = Colors.black;\n  if (dark) base = Colors.transparent;\n  return base.withOpacity(0.5);\n}\nColor h() => base.withOpacity(0.5);\n',
    }).items.filter((i) => i.raw.includes('withOpacity'));
    expect(items.map((i) => i.value)).toEqual([null, '#ffffff80']);
  });

  test('a copyWith starts from the local or constant style it is called on', () => {
    const items = scan({
      'a.dart':
        "const label = TextStyle(fontSize: 11, fontFamily: 'Inter');\nTextStyle f() {\n  final local = TextStyle(fontSize: 13);\n  return local.copyWith(fontWeight: FontWeight.w700, fontSize: null);\n}\nfinal b = label.copyWith(fontWeight: FontWeight.w700);\n",
    }).items.filter((i) => i.raw.includes('copyWith'));
    expect(items.map((i) => [i.value, i.fontFamily, i.fontWeight])).toEqual([
      [13, undefined, 700],
      [11, 'Inter', 700],
    ]);
  });

  test('copyWith leaves the size unresolved when a parameter shadows the receiver class', () => {
    const items = scan({
      'a.dart': `
        class Scale {
          static const compact = TextStyle(fontSize: 13, fontFamily: 'Inter');
        }
        class Theme {
          const Theme(this.compact);
          final TextStyle compact;
        }
        TextStyle label(Theme Scale) => Scale.compact.copyWith(fontWeight: FontWeight.w700);
      `,
    }).items;
    const style = items.find((i) => i.raw.startsWith('Scale.compact.copyWith'));
    expect(style).toMatchObject({ kind: 'text-style', value: null, fontWeight: 700 });
    expect(style?.fontFamily).toBeUndefined();
  });

  test.each(['(null)', '((null))'])('copyWith keeps the size with fontSize: %s', (size) => {
    const items = scan({
      'a.dart': `
        const label = TextStyle(fontSize: 13);
        final copy = label.copyWith(fontSize: ${size}, fontWeight: FontWeight.w700);
      `,
    }).items;
    const style = items.find((i) => i.raw.startsWith('label.copyWith'));
    expect(style).toMatchObject({ kind: 'text-style', value: 13, fontWeight: 700 });
    expect(style?.unresolved).toBeUndefined();
  });

  test('instances built in one function are told apart by their variable', () => {
    const items = scan({
      'a.dart':
        'class T extends ThemeExtension<T> {\n  T.named({this.bg});\n}\nvoid configure() {\n  final light = T.named(bg: Colors.white);\n  final dark = T.named(bg: Colors.black);\n}\n',
    }).items.filter((i) => i.name);
    expect(items.map((i) => [i.name, i.value])).toEqual([
      ['configure.light.bg', '#ffffffff'],
      ['configure.dark.bg', '#000000ff'],
    ]);
  });

  test('a withValues alpha keeps its fraction through a blend', () => {
    const items = scan({
      'a.dart': 'final c = Color.alphaBlend(Colors.black.withValues(alpha: 0.5), Colors.white);\n',
    }).items;
    expect(items[0]?.value).toBe('#808080ff');
  });

  test('a default value with its own generic does not split a parameter', () => {
    const items = scan({
      'a.dart':
        'class W extends StatelessWidget {\n  const W({Map<String, int> values = const <String, int>{}, required this.title});\n}\n',
    }).items;
    expect(items[0]?.params).toEqual(['values', 'title']);
  });

  test('a local with differing possible values is unresolved', () => {
    const items = scan({
      'a.dart':
        'Color f(bool dark) {\n  var base = Colors.white;\n  if (dark) base = Colors.black;\n  return base.withOpacity(0.5);\n}\nColor g() {\n  final c = Colors.white;\n  return c.withOpacity(0.5);\n}\n',
    }).items.filter((i) => i.raw.includes('withOpacity'));
    expect(items.map((i) => i.value)).toEqual([null, '#ffffff80']);
  });

  test.each([
    ['a bare block', '{ base = Colors.black; }', '#00000080'],
    [
      'branches that agree',
      'if (dark) { base = Colors.black; } else { base = Color(0xff000000); }',
      '#00000080',
    ],
    [
      'branches that disagree',
      'if (dark) { base = Colors.black; } else { base = Colors.transparent; }',
      null,
    ],
    ['a conditional write', 'if (dark) { base = Colors.black; }', null],
    [
      'a conditional write that agrees with the incoming value',
      'if (dark) base = Colors.white;',
      '#ffffff80',
    ],
    [
      'a nested declaration that shadows the local',
      '{ base = Colors.black; { var base = Colors.transparent; base = Colors.white; } }',
      '#00000080',
    ],
    [
      'branches whose local aliases agree',
      `if (dark) {
        const shade = Colors.black;
        base = shade;
      } else {
        const shade = Color(0xff000000);
        base = shade;
      }`,
      '#00000080',
    ],
    [
      'branches with distinct shadowed aliases',
      `if (dark) {
        const shade = Colors.black;
        base = shade;
      } else {
        const shade = Colors.white;
        base = shade;
      }`,
      null,
    ],
    [
      'a loop that might overwrite the value',
      '{ base = Colors.black; } while (dark) { base = Colors.white; break; }',
      null,
    ],
    [
      'a closure that might overwrite the value',
      '{ base = Colors.black; } call(() { base = Colors.white; });',
      null,
    ],
    [
      'a write that reads a lazy initializer',
      'late final shade = base; { base = Colors.black; } { base = shade; }',
      null,
    ],
  ])('resolves a reassigned local after %s only if it has one value', (_label, block, expected) => {
    const items = scan({
      'a.dart': `
        Color f(bool dark) {
          var base = Colors.white;
          ${block}
          return base.withOpacity(0.5);
        }
      `,
    }).items.filter((item) => item.raw.startsWith('base.withOpacity'));
    expect(items.map((item) => [item.raw, item.value])).toEqual([
      ['base.withOpacity(0.5)', expected],
    ]);
  });

  test('follows nested assignments to a local declared without an initializer', () => {
    const items = scan({
      'a.dart': `
        Color f(bool dark) {
          Color base;
          if (dark) { { base = Colors.black; } } else { base = Colors.black; }
          return base.withOpacity(0.5);
        }
      `,
    }).items.filter((item) => item.raw.startsWith('base.withOpacity'));
    expect(items.map((item) => item.value)).toEqual(['#00000080']);
  });

  test.each(['core.double? gap;', 'core.double? gap, other;', 'core.double? other = 1.0, gap;'])(
    'a reassigned name can be shadowed by %s',
    (declaration) => {
      const items = scan({
        'a.dart': `
        import 'dart:core' as core;
        void draw() {
          var gap = 4.0;
          { gap = 8.0; }
          {
            ${declaration}
            SizedBox(width: gap);
          }
          SizedBox(width: gap);
        }
      `,
      }).items;
      expect(items.map((item) => [item.raw, item.value])).toEqual([
        ['gap', null],
        ['gap', 8],
      ]);
    },
  );

  test('round 3: prefixed names, shadowing, qualified receivers, defaults, cuts', () => {
    const only = (files: Record<string, string>, needle: string) =>
      scan(files).items.filter((i) => i.raw.includes(needle) && i.name === undefined);
    // A prefix whose file is not scanned does not fall back on another file's constant.
    expect(
      only(
        {
          'a.dart': 'abstract final class Scale {\n  static const double pad = 4;\n}\n',
          'c.dart': "import 'b.dart' as b;\nfinal y = EdgeInsets.all(b.Scale.pad);\n",
        },
        'b.Scale.pad',
      ).map((i) => i.value),
    ).toEqual([null]);
    // A local named like the prefixed constant does not stand for it.
    expect(
      only(
        {
          'a.dart': 'const pad = 4.0;\n',
          'c.dart':
            "import 'a.dart' as a;\ndouble f() {\n  final pad = 24.0;\n  return EdgeInsets.all(a.pad);\n}\n",
        },
        'a.pad',
      ).map((i) => i.value),
    ).toEqual([4]);
    // A parameter named `key` shadows too.
    expect(
      scan({ 'a.dart': 'const key = Colors.white;\nColor f(Color key) => key.withOpacity(0.5);\n' })
        .items.filter((i) => i.raw.includes('withOpacity'))
        .map((i) => i.value),
    ).toEqual([null]);
    // `Type.name.copyWith` starts from the style `Type.name` holds.
    expect(
      scan({
        'a.dart':
          "abstract final class Type {\n  static const compact = TextStyle(fontSize: 13, fontFamily: 'Inter');\n}\nfinal x = Type.compact.copyWith(fontWeight: FontWeight.w700);\n",
      }).items.find((i) => i.raw.startsWith('Type.compact.copyWith')),
    ).toMatchObject({ value: 13, fontFamily: 'Inter', fontWeight: 700 });
    // Defaults with a comparison or a deep generic do not swallow the next parameter.
    expect(
      scan({
        'a.dart':
          'class W extends StatelessWidget {\n  const W({bool a = 1 < 2, Object d = const <String, Map<String, List<int>>>{}, required this.title});\n}\n',
      }).items[0]?.params,
    ).toEqual(['a', 'd', 'title']);
    // A declaration cut before its `;` is not read, even when a `}` ends the file.
    const cut = scan({ 'a.dart': 'const c = Colors.white; const x = <String, int>{}' });
    expect(cut.items).toEqual([]);
    expect(cut.skipped).toHaveLength(1);
  });

  test('round 3: CSS !important and an unresolved shorthand', () => {
    const style = (css: string) =>
      scan({ 'a.css': css }).items.find((i) => i.kind === 'text-style');
    expect(style('.x { font-weight: 900 !important; font: 14px / 1.2 Inter; }')).toMatchObject({
      value: 14,
      fontWeight: 900,
    });
    expect(style('.x { font: 14px Inter !important; font-size: 16px; }')).toMatchObject({
      value: 14,
      fontFamily: 'Inter',
    });
    expect(style('.x { font: 14px Inter; font: var(--app-font); }')).toMatchObject({
      value: null,
    });
    expect(style('.x { font: 14px Inter; font: var(--app-font); }')?.fontFamily).toBeUndefined();
    expect(style('.x { font: 14px Inter; font: var(--app-font); }')?.unresolved).toEqual({
      fontSize: 'var(--app-font)',
      fontWeight: 'var(--app-font)',
      fontFamily: 'var(--app-font)',
    });
  });

  test('a copyWith overrides what the style before it set', () => {
    const items = scan({
      'a.dart':
        'final a = TextStyle(fontSize: 12, fontWeight: FontWeight.w500).copyWith(fontSize: 18);\nfinal b = base.copyWith(fontWeight: FontWeight.w700);\n',
    }).items;
    expect(items[0]).toMatchObject({ value: 18, fontWeight: 500 });
    expect(items[1]).toMatchObject({ value: null, fontWeight: 700 });
    const debt = computeDebt({ items, skipped: [] });
    // A style that sets a weight and no size is a style of an inherited size.
    expect(debt.textStyles.map((s) => [s.size, s.sizeNote, s.weight])).toEqual([
      [18, null, 500],
      [null, 'inherited', 700],
    ]);
  });

  test('Dart digit separators are read', () => {
    expect(
      scan({
        'a.dart': 'final c = Color(0xFF_11_22_33);\nfinal d = EdgeInsets.all(1_000);\n',
      }).items.map((i) => i.value),
    ).toEqual(['#112233ff', 1000]);
  });

  test('CSS: named colors, any case, more units, sizes and the font shorthand', () => {
    const items = scan({
      'a.css':
        '.x { color: red; background: RGB(255 0 0); padding: 6vw; width: 23px; font: bold 14px/1.2 "Inter", sans-serif; }\n',
    }).items;
    const by = (kind: string) => items.filter((i) => i.kind === kind).map((i) => [i.raw, i.value]);
    expect(by('color')).toEqual([
      ['red', null],
      ['RGB(255 0 0)', '#ff0000ff'],
    ]);
    expect(items.filter((i) => i.kind === 'length').map((i) => [i.raw, i.value, i.unit])).toEqual([
      ['6vw', 6, 'vw'],
      ['width: 23px', 23, 'px'],
    ]);
    expect(items.find((i) => i.kind === 'text-style')).toMatchObject({
      value: 14,
      fontWeight: 700,
      fontFamily: 'Inter',
      height: 1.2,
    });
  });

  test('CSS: a font shorthand resets the weight, and a later longhand replaces it', () => {
    const style = (css: string) =>
      scan({ 'a.css': css }).items.find((i) => i.kind === 'text-style');
    expect(style('.x { font-weight: 900; font: 14px / 1.2 Inter; }')).toMatchObject({
      value: 14,
      fontWeight: 400,
      height: 1.2,
      fontFamily: 'Inter',
    });
    expect(style('.x { font: 14px Inter; font-weight: 600; font-size: 16px; }')).toMatchObject({
      value: 16,
      fontWeight: 600,
    });
  });

  test.each([
    [
      'font-style: oblique; line-height: 2; font: 600 16px/calc(1em + 4px) Inter, sans-serif;',
      'calc(1em + 4px)',
      undefined,
    ],
    [
      'font: italic 600 16px / clamp(1em, calc((2em + 4px) / 2), 2em) "Inter", sans-serif;',
      'clamp(1em, calc((2em + 4px) / 2), 2em)',
      'italic',
    ],
    [
      'font: oblique 25deg 600 16px/var(--height, 1.2)"Inter" !important; line-height: 2;',
      'var(--height, 1.2)',
      'oblique 25deg',
    ],
  ])('CSS: keeps the literal font properties in %s', (declarations, height, style) => {
    const item = scan({ 'a.css': `.x { ${declarations} }` }).items.find(
      (item) => item.kind === 'text-style',
    );
    expect(item).toMatchObject({ value: 16, unit: 'px', fontFamily: 'Inter', fontWeight: 600 });
    expect(item?.raw.split('; ').find((part) => part.startsWith('font-style: '))).toBe(
      style === undefined ? undefined : `font-style: ${style}`,
    );
    expect(item?.height).toBeUndefined();
    expect(item?.unresolved).toEqual({ height });
  });
});

describe('the debt report', () => {
  const debt = computeDebt(inventory);

  test('counts the distinct text styles by size, weight and family', () => {
    const style = (size: number | null) => debt.textStyles.filter((s) => s.size === size);
    // `label` and the inline style are the same (14, 600, Inter): one style, two uses.
    expect(style(14)).toMatchObject([{ weight: 600, family: 'Inter', uses: 2 }]);
    expect(style(13.5)).toHaveLength(1);
    // The conditional size and the CSS var() are one style whose size is unknown.
    expect(style(null)).toMatchObject([{ uses: 2 }]);
    // A declared family or constant is not a use.
    expect(debt.textStyles.every((s) => s.uses > 0)).toBe(true);
  });

  test('marks the spacing values off the 4 px grid', () => {
    const grid = Object.fromEntries(debt.spacing.map((s) => [`${s.value}${s.unit}`, s.onGrid]));
    expect(grid).toMatchObject({
      '6px': false,
      '10px': false,
      '8px': true,
      '12px': true,
      '0px': true,
    });
    // 6 is used by a literal, by Space.sm and in the CSS: one value, three uses.
    expect(debt.spacing.find((s) => s.value === 6 && s.unit === 'px')?.uses).toBe(3);
    // Declarations are not uses: Space.xs is declared as 4 and only used as a radius.
    expect(debt.spacing.some((s) => s.value === 4 && s.unit === 'px')).toBe(false);
  });

  test('keeps non-spacing CSS lengths in the inventory without counting them as spacing', () => {
    const scanned = scanSources({
      'a.css': `.box {
        width: 8px;
        height: 23px;
        min-width: 24px;
        max-width: 45px;
        min-height: 26px;
        max-height: 47px;
        top: 4px;
        inset-inline-start: 5px;
        border-top-width: 1px;
        outline-width: var(--outline-size);
        padding-inline: 8px;
        margin-top: 6px;
        row-gap: 12px;
      }`,
    });
    const saved = inventorySchema.parse(JSON.parse(JSON.stringify(scanned)));
    expect(saved.items.filter((item) => item.kind === 'length').map((item) => item.value)).toEqual(
      expect.arrayContaining([8, 23, 24, 45, 26, 47]),
    );
    const report = computeDebt(saved);
    expect(report.spacing).toEqual([
      { value: 6, unit: 'px', uses: 1, onGrid: false },
      { value: 8, unit: 'px', uses: 1, onGrid: true },
      { value: 12, unit: 'px', uses: 1, onGrid: true },
    ]);
    expect(saved.items.filter((item) => item.kind === 'length').map((item) => item.raw)).toEqual(
      expect.arrayContaining(['top: 4px', 'inset-inline-start: 5px', 'border-top-width: 1px']),
    );
    expect(report.unresolved).toMatchObject([
      { kind: 'length', raw: 'outline-width: var(--outline-size)' },
    ]);
  });

  test('groups the near-duplicate colors, and keeps a color with another alpha apart', () => {
    const group = debt.colorGroups.find((g) => g.colors.some((c) => c.value === '#14b8a6ff'));
    // The CSS --accent (#14b8a5) is a third near-duplicate.
    expect(group?.colors.map((c) => c.value).sort()).toEqual([
      '#14b8a5ff',
      '#14b8a6ff',
      '#15b9a6ff',
    ]);
    expect(debt.colorGroups.flatMap((g) => g.colors.map((c) => c.value))).not.toContain(
      '#14b8a680',
    );
    // Far colors are in no group.
    expect(debt.colorGroups.flatMap((g) => g.colors.map((c) => c.value))).not.toContain(
      '#090d12ff',
    );
  });

  test('keeps a chain of near colors in one group', () => {
    const color = (value: string): InventoryItem => ({
      kind: 'color',
      raw: value,
      value,
      locations: ['a.css:1'],
    });
    // 80 and 8a are near, 8a and 94 are near, 80 and 94 are not: all three are one group.
    const items = ['#00000080', '#0000008a', '#00000094'].map(color);
    expect(computeDebt({ items, skipped: [] }).colorGroups).toEqual([
      {
        colors: [
          { value: '#00000080', uses: 1 },
          { value: '#0000008a', uses: 1 },
          { value: '#00000094', uses: 1 },
        ],
      },
    ]);
  });

  test('finds the redundant components', () => {
    expect(debt.sameParams).toEqual([['PrimaryButton', 'SecondaryButton']]);
    // One shared parameter is a subset too.
    expect(debt.subsets).toEqual([
      { inner: 'IconOnlyButton', outer: 'PrimaryButton' },
      { inner: 'IconOnlyButton', outer: 'SecondaryButton' },
      { inner: 'LabelOnly', outer: 'PrimaryButton' },
      { inner: 'LabelOnly', outer: 'SecondaryButton' },
    ]);
  });

  test('lists the expressions it could not resolve', () => {
    const raws = debt.unresolved.map((u) => u.raw);
    expect(raws).toContain('foreground.withValues(alpha: 0.06)');
    expect(raws).toContain('Colors.blueGrey');
    expect(raws).toContain('icon == null ? 11 : 12');
    expect(raws).toContain('var(--fs)');
    expect(raws).toContain('calc(1px + var(--a))');
  });

  test('renders to Markdown, byte for byte the same each time', () => {
    const md = renderDebt(inventory);
    expect(renderDebt(inventory)).toBe(md);
    expect(md).toContain('## Spacing: 5 distinct values, 2 off the 4 px grid');
    expect(md).toContain('| 6px | 3 | OFF |');
    expect(md).toContain('`#14b8a6ff`');
    expect(md).toContain('- same parameters: `PrimaryButton`, `SecondaryButton`');
    expect(md).toContain('`IconOnlyButton` is a subset of `PrimaryButton`');
    expect(md).toContain('`LabelOnly` is a subset of `SecondaryButton`');
    expect(md.endsWith('\n')).toBe(true);
  });

  test('an empty inventory has an empty report', () => {
    const md = renderDebt({ items: [], skipped: [] });
    expect(md).toContain('## Text styles: 0 distinct');
    expect(md).toContain('## Expressions not resolved: 0');
  });
});
