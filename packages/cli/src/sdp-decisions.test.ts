import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';
import { cleanupSdp, connectSdp, expectCall, project } from './sdp-test-support.js';

afterEach(cleanupSdp);

test('lists FND decisions and filters by feature closure, including a partial closure', async () => {
  const root = project({ design: true });
  appendFileSync(
    join(root, 'design', 'DESIGN.md'),
    [
      '',
      '- **D5** (2026-12-02) Use the accent color. [page:settings] [token:accent]',
      '- **D6** (2026-12-02) (proposed) Preserve the list. [state:NOTES-LIST]',
      '- **D7** (2026-12-02) Show settings. [page:settings]',
      '- **D8** (2026-12-02) Keep navigation simple.',
      '- **D9** (yesterday) Skip malformed bullets.',
      '',
    ].join('\n'),
  );
  const common = { date: '2026-12-02', proposed: false, replaces: null, struck: false };
  const d1 = {
    ...common,
    id: 'D1',
    rule: 'Notes are listed by folder, one section per folder.',
    tags: ['entity:note'],
  };
  const d2 = {
    ...common,
    id: 'D2',
    proposed: true,
    rule: 'The delete confirmation is a Dialog on expanded and a Sheet on compact.',
    tags: ['component:Dialog'],
  };
  const d3 = {
    ...common,
    id: 'D3',
    struck: true,
    rule: 'The editor has a cancel button that dismisses.',
    tags: [],
  };
  const d4 = {
    ...common,
    id: 'D4',
    replaces: 'D3',
    rule: "The editor's cancel button navigates back to the list.",
    tags: ['page:note-edit'],
  };
  const d5 = {
    ...common,
    id: 'D5',
    rule: 'Use the accent color.',
    tags: ['page:settings', 'token:accent'],
  };
  const d6 = {
    ...common,
    id: 'D6',
    proposed: true,
    rule: 'Preserve the list.',
    tags: ['state:NOTES-LIST'],
  };
  const d7 = { ...common, id: 'D7', rule: 'Show settings.', tags: ['page:settings'] };
  const d8 = { ...common, id: 'D8', rule: 'Keep navigation simple.', tags: [] };
  const client = await connectSdp(root);
  await client.listTools();
  await expectCall(
    client,
    'decisions',
    {},
    { decisions: [d1, d2, d4, d5, d6, d7, d8], partial: false },
  );
  await expectCall(
    client,
    'decisions',
    { all: true },
    { decisions: [d1, d2, d3, d4, d5, d6, d7, d8], partial: false },
  );
  const notes = { feature: 'notes' };
  await expectCall(client, 'decisions', notes, {
    decisions: [d1, d2, d4, d5, d6, d8],
    partial: false,
  });
  const status = {
    running: false,
    url: null,
    agent: 'none',
    stage: 'pages',
    dirty: true,
    awaiting: null,
    active: null,
    queued: null,
    iteration: null,
    last: null,
    findings: null,
    pages: 2,
    states: 12,
    proposed: 2,
  };
  await expectCall(client, 'status', notes, status);
  const studio = join(root, 'design', 'studio.json');
  writeFileSync(studio, readFileSync(studio, 'utf8').replace('"pages"', '"ia"'));
  await expectCall(
    client,
    'decisions',
    { ...notes, all: true },
    { decisions: [d3, d4, d5, d6, d8], partial: true },
  );
  await expectCall(client, 'status', notes, { ...status, stage: 'ia', proposed: 1 });
  await expectCall(
    client,
    'decisions',
    {},
    { decisions: [d1, d2, d4, d5, d6, d7, d8], partial: false },
  );
});
