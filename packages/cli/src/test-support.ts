import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { referenceName } from '@studio/core';
import type { Critic } from './index.js';

/** A one-pixel PNG: the stand-in of a reference when a test does not start Chromium. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

/** `renderReferences` without a browser: a placeholder document and picture for each reference. */
export const noBrowserReferences: Critic['renderReferences'] = async ({ plan }) => ({
  references: plan.map((r) => ({
    name: referenceName(r),
    html: `<!doctype html>\n<title>${referenceName(r)}</title>\n`,
    png: PIXEL,
  })),
  findings: [],
});

const FONTS = fileURLToPath(new URL('../../core/fixtures/fonts', import.meta.url));

/**
 * The demo model's fonts: a subset of Liberation Sans and Liberation Mono (SIL OFL) under
 * `<design>/fonts/`, named by `fontFiles` in `type.json`, as an export needs (HOF §6).
 */
export function addDemoFonts(design: string): void {
  mkdirSync(join(design, 'fonts'), { recursive: true });
  for (const file of readdirSync(FONTS))
    copyFileSync(join(FONTS, file), join(design, 'fonts', file));
  const path = join(design, 'tokens', 'type.json');
  const json = JSON.parse(readFileSync(path, 'utf8'));
  const files = {
    sans: { 400: 'Sans-400.ttf', 700: 'Sans-700.ttf' },
    mono: { 400: 'Mono-400.ttf' },
  };
  for (const [name, fontFiles] of Object.entries(files)) {
    json.type.family[name].$extensions = { studio: { fontFiles } };
  }
  writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
}

/**
 * The page of HOF-P2's prototype (`evals/hof-prototype.md`): two type roles, an icon, a primary
 * button and a list of 20 rows with a status each, and a second state with a dialog open over it.
 * `skip` leaves one row out.
 */
export function protoPage(options: { skip?: number } = {}): string {
  const kinds = ['info', 'success', 'warning', 'danger'] as const;
  const icons = { info: 'info', success: 'check', warning: 'warning', danger: 'error' };
  const rows = Array.from({ length: 20 }, (_, i) => {
    const kind = kinds[i % 4] as (typeof kinds)[number];
    return {
      type: 'ListItem',
      props: { title: `Message ${i + 1}`, subtitle: 'From the team' },
      slots: {
        trailing: [
          {
            type: 'Status',
            variant: { kind },
            props: { label: kind[0]?.toUpperCase() + kind.slice(1), icon: icons[kind] },
          },
        ],
      },
    };
  }).filter((_, i) => i !== options.skip);
  const page = {
    id: 'inbox',
    archetype: 'settings',
    title: 'Inbox',
    route: '/inbox',
    data: {},
    states: [
      { id: 'INBOX-LIST', label: 'Inbox', data: {} },
      {
        id: 'INBOX-DIALOG',
        label: 'Dialog',
        data: {},
        overlay: {
          type: 'Dialog',
          props: { title: 'Archive all?' },
          slots: {
            body: [{ type: 'Text', props: { role: 'body', text: 'Twenty messages will move.' } }],
            actions: [
              {
                type: 'Button',
                variant: { kind: 'secondary' },
                props: { label: 'Cancel', onPress: { kind: 'dismiss' } },
              },
              {
                type: 'Button',
                variant: { kind: 'destructive' },
                props: { label: 'Archive', onPress: { kind: 'destructive' } },
              },
            ],
          },
        },
      },
    ],
    tree: {
      groups: [
        {
          type: 'Stack',
          props: { gap: 'space.12' },
          children: [
            { type: 'Text', props: { role: 'title', text: 'Inbox' } },
            { type: 'Text', props: { role: 'body', text: '20 messages waiting' } },
            { type: 'Icon', props: { name: 'notifications' } },
            {
              type: 'Button',
              variant: { kind: 'primary' },
              props: { label: 'Compose', onPress: { kind: 'custom' } },
            },
          ],
        },
        { type: 'Stack', props: { gap: 'space.0' }, children: rows },
      ],
    },
    intent: { summary: 'The page of the prototype.', patterns: [] },
    sample: true,
    provenance: { source: 'hand' },
  };
  return `${JSON.stringify(page, null, 2)}\n`;
}
