import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { runExport } from './export.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

test('HANDOFF.md describes two panes only for a feature that uses a list-detail archetype', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'studio-export-measures-'));
  try {
    const design = join(cwd, 'design');
    cpSync(new URL('../../core/fixtures/notes/design', import.meta.url), design, {
      recursive: true,
    });
    addDemoFonts(design);
    execFileSync('git', ['init', '-q'], { cwd });

    writeFileSync(
      join(design, 'archetypes/list.json'),
      JSON.stringify({
        name: 'list',
        slots: { list: { required: true, many: true } },
        rules: { primaryAction: 'at-most-one' },
        adapt: {},
        provenance: { source: 'hand' },
      }),
    );
    mkdirSync(join(design, 'pages/inbox'));
    writeFileSync(
      join(design, 'pages/inbox/inbox.json'),
      JSON.stringify({
        id: 'inbox',
        archetype: 'list',
        title: 'Inbox',
        route: '/inbox',
        data: {},
        tree: { list: [{ type: 'Text', props: { role: 'body', text: 'Messages' } }] },
        states: [{ id: 'INBOX', label: 'Inbox', data: {} }],
        intent: { summary: 'Browse messages.', patterns: [] },
        provenance: { source: 'hand' },
      }),
    );

    const handoff = async (feature: string) => {
      const output: string[] = [];
      const code = await runExport([feature], {
        cwd,
        stdout: (text) => output.push(text),
        stderr: (text) => output.push(text),
        critic: {
          runRenderChecks: async () => [],
          renderPictures: async () => ({ written: [], findings: [] }),
          renderReferences: noBrowserReferences,
        },
      });
      expect(code, output.join('')).toBe(0);
      return readFileSync(join(design, '.export', feature, 'HANDOFF.md'), 'utf8');
    };

    const paneRow = /^\| Panes of an archetype.*$/m;
    expect((await handoff('inbox')).match(paneRow)?.[0]).toBeUndefined();
    expect((await handoff('notes')).match(paneRow)?.[0]).toContain(
      '| one pane | one pane | two panes, list 1fr and detail 2fr,',
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
