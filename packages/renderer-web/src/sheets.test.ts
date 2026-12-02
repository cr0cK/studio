/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { loadModel } from '@studio/core';
import { expect, test } from 'vitest';
import { renderDocument } from './document.js';
import { entityPage, entitySheetModel, kitSheetPage } from './sheets.js';

function fixture(...names: string[]) {
  names.unshift('studio.json');
  return Object.fromEntries(
    names.map((name) => [
      `design/${name}`,
      readFileSync(new URL(`../../core/fixtures/notes/design/${name}`, import.meta.url), 'utf8'),
    ]),
  );
}

test('kit sheets use the examples and their component inputs when supplied', () => {
  const files = fixture('kit/Dialog.json');
  const dialog = JSON.parse(files['design/kit/Dialog.json'] ?? '');
  const example = {
    label: 'Confirm removal',
    state: 'default',
    variant: {},
    props: { title: 'Remove note?' },
    slots: { body: [{ type: 'Text', props: { text: 'It will be deleted.' } }] },
  };
  files['design/kit/Dialog.json'] = JSON.stringify({ ...dialog, examples: [example] });
  const { model } = loadModel(files);
  expect(kitSheetPage(model, 'Dialog')?.page).toMatchObject({
    archetype: 'settings',
    tree: {
      groups: [
        {
          type: 'Section',
          props: { title: example.label },
          children: [
            {
              type: 'Dialog',
              variant: example.variant,
              state: example.state,
              props: example.props,
              slots: example.slots,
            },
          ],
        },
      ],
    },
  });
  expect(kitSheetPage(model, 'Missing')).toBeUndefined();
});

test('default kit sheets cross variants and states and populate icons, strings and required slots', () => {
  const files = fixture('kit/Button.json', 'kit/Dialog.json', 'icons/index.json');
  const button = JSON.parse(files['design/kit/Button.json'] ?? '');
  button.variants.density = ['tight', 'loose'];
  files['design/kit/Button.json'] = JSON.stringify(button);
  const { model } = loadModel(files);
  const groups = kitSheetPage(model, 'Button')?.page.tree.groups;
  expect(groups).toHaveLength(24);
  expect(groups?.[0]).toMatchObject({
    props: { title: 'kind=primary / density=tight / default' },
    children: [{ props: { label: 'label', icon: Object.keys(model.icons ?? {})[0] } }],
  });
  expect(groups?.at(-1)?.children?.[0]).toMatchObject({
    variant: { kind: 'destructive', density: 'loose' },
    state: 'disabled',
  });
  expect(kitSheetPage(model, 'Dialog')?.page.tree.groups?.[0]?.children?.[0]?.slots).toEqual({
    body: [{ type: 'Text', props: { text: 'body' } }],
    actions: [{ type: 'Text', props: { text: 'actions' } }],
  });
});

test('entity sheets bind three typical records and one long record for each view', () => {
  const files = fixture('entities.json', 'data/note.json');
  const { model } = loadModel(files);
  const page = entityPage(model, 'note')?.page;
  expect(page?.states[0]?.data).toEqual({
    typical1: 'typical/note-1',
    typical2: 'typical/note-2',
    typical3: 'typical/note-3',
    long: 'long',
  });
  expect(page?.tree.groups).toEqual(
    ['ref', 'row', 'card', 'header'].map((view) => ({
      type: 'Section',
      props: { title: view },
      children: ['typical1', 'typical2', 'typical3', 'long'].map((bind) => ({
        type: 'Entity',
        props: { bind, view },
      })),
    })),
  );
  expect(entitySheetModel(model, 'note')).toBe(model);
  const data = JSON.parse(files['design/data/note.json'] ?? '');
  delete data.long;
  files['design/data/note.json'] = JSON.stringify(data);
  const missingLong = loadModel(files).model;
  expect(entityPage(missingLong, 'note')?.page.states[0]?.data).toEqual(page?.states[0]?.data);
  expect(entitySheetModel(missingLong, 'note').data.note?.sets.long?.[0]).toMatchObject({
    id: 'note-1',
    title: 'Groceries-Groceries-Groceries-Groceries-Groceries',
  });
  expect(missingLong.data.note?.sets.long).toBeUndefined();
  expect(entityPage(model, 'missing')).toBeUndefined();
});

test('entity sheets mark the records and fixture sets used by annotation pins', () => {
  const { model } = loadModel(fixture('entities.json', 'data/note.json', 'kit/ListItem.json'));
  const page = entityPage(model, 'note');
  if (!page) throw new Error('missing entity sheet');
  const { html } = renderDocument({
    model: entitySheetModel(model, 'note'),
    page,
    stateIndex: 0,
    viewport: { id: '375', width: 375, height: 812 },
    theme: 'light',
    kit: {},
    withLayout: false,
  });
  const rows = [...html.matchAll(/<div class="studio-entity"[^>]+>/g)].map(([tag]) => tag);
  expect(rows).toHaveLength(16);
  for (const [index, record, fixtureSet] of [
    [4, 'note-1', 'typical'],
    [5, 'note-2', 'typical'],
    [7, 'note-1', 'long'],
  ] as const) {
    expect(rows[index]).toContain('data-studio-node="@entity:note/');
    expect(rows[index]).toContain('data-studio-type="Entity"');
    expect(rows[index]).toContain(`data-studio-record="${record}"`);
    expect(rows[index]).toContain(`data-studio-fixture="${fixtureSet}"`);
  }
});
