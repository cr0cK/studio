import { initFiles, loadModel } from '@studio/core';
import { expect, test } from 'vitest';
import { fontFaceCss, shellMeasures } from './css.js';

test('a font file key that is not a weight does not supply a 400 face', () => {
  const files = initFiles(
    {
      'tokens/color.light.json': '{"color":{}}',
      'tokens/color.dark.json': '{"color":{}}',
      'tokens/space.json': '{"space":{}}',
      'tokens/size.json': '{"size":{}}',
      'tokens/radius.json': '{"radius":{}}',
      'tokens/elevation.json': '{"elevation":{}}',
      'tokens/size-class.json': '{"size-class":{}}',
      'tokens/type.json': JSON.stringify({
        type: {
          family: {
            sans: {
              $type: 'fontFamily',
              $value: 'Inter',
              $extensions: { studio: { fontFiles: { book: 'Inter-Book.ttf' } } },
            },
          },
          body: {
            $type: 'typography',
            $value: {
              fontFamily: '{type.family.sans}',
              fontSize: { value: 16, unit: 'px' },
              fontWeight: 400,
              lineHeight: 1.5,
              letterSpacing: { value: 0, unit: 'px' },
            },
          },
        },
      }),
    },
    'Test',
  );
  const { model } = loadModel(files);
  expect(model.tokens?.light.get('type.body')?.value).toMatchObject({ fontWeight: 400 });
  expect(fontFaceCss(model, { 'Inter-Book.ttf': 'AA==' })).toBe('');
});

const archetype = (name: string, panes: number) =>
  JSON.stringify({
    name,
    slots: { list: { required: true, many: true }, detail: { required: false, many: true } },
    rules: { primaryAction: 'at-most-one' },
    adapt: { expanded: { panes } },
    provenance: { source: 'hand' },
  });

test('pane widths come from the selected archetypes', () => {
  const { model } = loadModel({
    'design/studio.json': JSON.stringify({
      model: 1,
      product: 'Test',
      locale: 'en',
      stage: 'pages',
      minTarget: 44,
      viewports: {},
      copy: { more: 'More' },
      provenance: { source: 'hand' },
    }),
    'design/archetypes/single-pane.json': archetype('single-pane', 1),
    'design/archetypes/list-detail.json': archetype('list-detail', 2),
  });

  const paneRow = (archetypes?: readonly string[]) =>
    shellMeasures(model, archetypes).find(({ name }) => name.startsWith('Panes of an archetype'));

  expect(paneRow(['single-pane'])).toMatchObject({
    compact: 'one pane',
    medium: 'one pane',
    expanded: 'one pane',
  });
  expect(paneRow([])).toBeUndefined();
  expect(paneRow()?.expanded).toContain('two panes, list 1fr and detail 2fr');
});
