import { loadModel } from '@studio/core';
import { expect, test } from 'vitest';
import { shellMeasures } from './css.js';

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
