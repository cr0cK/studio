import { describe, expect, test } from 'vitest';
import { alphaBlend, ciede2000, fromHex, type Lab } from './extract/color.js';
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

  test('Flutter alphaBlend keeps its integer arithmetic', () => {
    expect(alphaBlend(fromHex('#14b8a61c') as never, fromHex('#0f151dff') as never)).toEqual({
      r: 15,
      g: 38,
      b: 44,
      a: 255,
    });
    // A translucent background: alpha 128 over alpha 128.
    expect(alphaBlend({ r: 255, g: 0, b: 0, a: 128 }, { r: 0, g: 0, b: 255, a: 128 })).toEqual({
      r: 170,
      g: 0,
      b: 84,
      a: 191,
    });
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
      '#0f262cff',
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

  test('finds the redundant components', () => {
    expect(debt.sameParams).toEqual([['PrimaryButton', 'SecondaryButton']]);
    expect(debt.subsets).toEqual([
      { inner: 'IconOnlyButton', outer: 'PrimaryButton' },
      { inner: 'IconOnlyButton', outer: 'SecondaryButton' },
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
    expect(md.endsWith('\n')).toBe(true);
  });

  test('an empty inventory has an empty report', () => {
    const md = renderDebt({ items: [], skipped: [] });
    expect(md).toContain('## Text styles: 0 distinct');
    expect(md).toContain('## Expressions not resolved: 0');
  });
});
