import { expect, test } from 'vitest';
import { scanSources } from './scan.js';

test.each(['min < 2', 'min < max'])('keeps parameters after the default %s', (value) => {
  const { items, skipped } = scanSources({
    'widget.dart': `
      const min = 1;
      const max = 2;
      class Toggle extends StatelessWidget {
        const Toggle({
          bool a = ${value},
          Map<String, int> sizes = const <String, int>{},
          required String title,
        });
      }
    `,
  });

  expect(skipped).toEqual([]);
  expect(items.find((item) => item.name === 'Toggle')?.params).toEqual(['a', 'sizes', 'title']);
});

test('keeps unresolved color arguments from a theme copyWith', () => {
  const { items, skipped } = scanSources({
    'theme.dart': `
      class PaletteTokens extends ThemeExtension<PaletteTokens> {
        const PaletteTokens({required this.bg, required this.radius});
        final Color bg;
        final double radius;
        PaletteTokens copyWith({Color? bg, double? radius}) {
          return PaletteTokens(bg: bg ?? this.bg, radius: radius ?? this.radius);
        }
      }
    `,
  });

  expect(skipped).toEqual([]);
  expect(items).toEqual([
    {
      kind: 'color',
      name: 'PaletteTokens.copyWith.bg',
      raw: 'bg ?? this.bg',
      value: null,
      locations: ['theme.dart:7'],
    },
  ]);
});

test('keeps grouped color fields from the imported theme declaration', () => {
  const { items, skipped } = scanSources({
    'other.dart': `
      class PaletteTokens {
        const PaletteTokens({required this.bg, required this.edge, required this.radius});
        final double bg, edge;
        final Color radius;
      }
    `,
    'palette.dart': `
      class PaletteTokens {
        const PaletteTokens({required this.bg, required this.edge, required this.radius});
        final Color? bg, edge;
        final double radius;
      }
    `,
    'use.dart': `
      import 'palette.dart';
      void configure(Color? bg, Color? edge, double radius) {
        final palette = PaletteTokens(bg: bg, edge: edge, radius: radius);
      }
    `,
  });

  expect(skipped).toEqual([]);
  expect(items.map(({ name, value }) => [name, value])).toEqual([
    ['configure.palette.bg', null],
    ['configure.palette.edge', null],
  ]);
});

test('keeps unresolved colors from a re-exported theme declaration', () => {
  const { items, skipped } = scanSources({
    'other.dart': `
      class PaletteTokens {
        const PaletteTokens({required this.bg});
        final double bg;
      }
    `,
    'tokens.dart': `
      class PaletteTokens {
        const PaletteTokens({required this.bg});
        final Color bg;
      }
    `,
    'palette.dart': "export 'tokens.dart';",
    'use.dart': `
      import 'palette.dart';
      void configure(Color? bg, PaletteTokens original) {
        final palette = PaletteTokens(bg: bg ?? original.bg);
      }
    `,
  });

  expect(skipped).toEqual([]);
  expect(items).toEqual([
    {
      kind: 'color',
      name: 'configure.palette.bg',
      raw: 'bg ?? original.bg',
      value: null,
      locations: ['use.dart:4'],
    },
  ]);
});

test('keeps the names of parenthesized theme instances in the same function', () => {
  const { items, skipped } = scanSources({
    'theme.dart': `
      class PaletteTokens extends ThemeExtension<PaletteTokens> {
        const PaletteTokens.named({required this.bg});
        final Color bg;
      }
      void configure() {
        final light = ((const PaletteTokens.named(bg: Colors.white)));
        final dark = (PaletteTokens.named(bg: Colors.black));
      }
    `,
  });

  expect(skipped).toEqual([]);
  expect(items.map(({ name, value }) => [name, value])).toEqual([
    ['configure.light.bg', '#ffffffff'],
    ['configure.dark.bg', '#000000ff'],
  ]);
});

test.each([
  ['choose<String, int>()', 'choose<String, int>()'],
  ['a < b, c > d', 'a < b'],
])('keeps the unresolved fontFamily expression in %s', (args, fontFamily) => {
  const { items, skipped } = scanSources({
    'styles.dart': `final style = TextStyle(fontFamily: ${args}, fontSize: 13);`,
  });

  expect(skipped).toEqual([]);
  expect(items.find(({ kind }) => kind === 'text-style')).toMatchObject({
    value: 13,
    unresolved: { fontFamily },
  });
});

test('a plain style alias and its copyWith keep the original style properties', () => {
  const { items, skipped } = scanSources({
    'styles.dart': `
      abstract final class Styles {
        static const family = 'Inter';
        static const base = const TextStyle(fontSize: 13, fontFamily: family);
        static final withHeight = base.copyWith(height: 1 < 2 ? 1.4 : 1.5);
        static final alias = withHeight;
        static final unknown = readStyle();
        static final unreadable = unknown;
        static TextStyle readStyle() => const TextStyle();
      }
    `,
    'use.dart': `
      import 'styles.dart';
      const label = Styles.base;
      final emphasis = label.copyWith(fontWeight: FontWeight.w700);
      final tall = Styles.alias;
      var mutable = Styles.base;
      class Labels { final instance = Styles.base; }
      void use() { print(label); }
    `,
  });

  expect(skipped).toEqual([]);
  expect.soft(items.find(({ raw }) => raw === 'Styles.base')).toMatchObject({
    kind: 'text-style',
    name: 'label',
    value: 13,
    fontFamily: 'Inter',
    locations: ['use.dart:3'],
  });
  expect
    .soft(items.find(({ raw }) => raw === 'label.copyWith(fontWeight: FontWeight.w700)'))
    .toMatchObject({ kind: 'text-style', value: 13, fontFamily: 'Inter', fontWeight: 700 });
  expect(items.filter(({ name }) => name === 'Styles.alias' || name === 'tall')).toMatchObject([
    {
      kind: 'text-style',
      name: 'Styles.alias',
      value: 13,
      fontFamily: 'Inter',
      unresolved: { height: '1 < 2 ? 1.4 : 1.5' },
      locations: ['styles.dart:6'],
    },
    {
      kind: 'text-style',
      name: 'tall',
      value: 13,
      fontFamily: 'Inter',
      unresolved: { height: '1 < 2 ? 1.4 : 1.5' },
      locations: ['use.dart:5'],
    },
  ]);
  expect(items.filter(({ name }) => name).map(({ name }) => name)).toEqual([
    'Styles.family',
    'Styles.alias',
    'label',
    'tall',
  ]);
  expect(items.some(({ raw }) => raw === 'label')).toBe(false);
});

test.each([
  ['top-level getter', 'Map<String, Color> get palette => <String, Color>{"bg": Colors.white}', ''],
  ['class getter', 'class Theme { Color get background => Colors.white', '}'],
  ['class arrow method', 'class Theme { Color background() => Colors.white', '}'],
])('skips a file with a missing semicolon after a %s', (_kind, source, suffix) => {
  expect(scanSources({ 'theme.dart': `${source};${suffix}` }).skipped).toEqual([]);
  expect(scanSources({ 'theme.dart': source + suffix })).toEqual({
    items: [],
    skipped: [
      {
        file: 'theme.dart',
        reason: 'not parsable as Dart: ends in the middle of a declaration, at line 1',
      },
    ],
  });
});
