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
