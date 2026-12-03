/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { loadModel } from '@studio/core';
import { createElement } from 'react';
import { expect, test } from 'vitest';
import { renderDocument } from './document.js';

test('kit instances recovered after a full render fails keep their annotation metadata', () => {
  const files = [
    'studio.json',
    'entities.json',
    'data/note.json',
    'kit/Button.json',
    'kit/ListItem.json',
    'pages/notes/notes-list.json',
  ];
  const { model } = loadModel(
    Object.fromEntries(
      files.map((name) => [
        `design/${name}`,
        readFileSync(new URL(`../../core/fixtures/notes/design/${name}`, import.meta.url), 'utf8'),
      ]),
    ),
  );
  const page = model.pages.find((entry) => entry.id === 'notes-list');
  if (!page) throw new Error('missing notes-list fixture');
  let buttonRenders = 0;
  const { failures, html } = renderDocument({
    model,
    page,
    stateIndex: 0,
    viewport: { id: '375', width: 375, height: 812 },
    theme: 'light',
    withLayout: false,
    kit: {
      Button: {
        component: ({ props }) => {
          // Pass the isolated pre-check, fail the full drawing, then recover in the fallback.
          if (++buttonRenders === 2) throw new Error('full drawing failed');
          return createElement('button', { type: 'button' }, String(props.label));
        },
      },
      ListItem: { component: ({ props }) => createElement('div', null, String(props.title)) },
    },
  });

  expect(failures).toEqual([{ message: 'the page failed to render: full drawing failed' }]);
  const button = /<button\b[^>]*>New note<\/button>/.exec(html)?.[0] ?? '';
  const row = /<div\b[^>]*>Groceries<\/div>/.exec(html)?.[0] ?? '';
  for (const tag of [button, row]) {
    expect(tag).toContain('data-studio-page="notes-list"');
    expect(tag).toContain('data-studio-state="NOTES-LIST"');
  }
  expect(button).toContain('data-studio-node="actions.0"');
  expect(button).toContain('data-studio-type="Button"');
  expect(button).toContain('data-studio-component="Button"');
  expect(button).toContain('data-studio-variant="kind=primary"');
  expect(row).toContain('data-studio-node="entity.note.row.0"');
  expect(row).toContain('data-studio-type="ListItem"');
  expect(row).toContain('data-studio-component="ListItem"');
  expect(row).toContain('data-studio-entity="note"');
  expect(row).toContain('data-studio-record="note-1"');
});
