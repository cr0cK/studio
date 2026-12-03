import { once } from 'node:events';
import { createServer } from 'node:http';
import { beforeEach, describe, expect, test } from 'vitest';
import { runRenderChecks } from './checks.js';
import { demoFiles, edit, errorIds, load, renderChecks, replaceIn } from './test-support.js';
import { isolateTempDir } from './test-temp.js';

beforeEach(isolateTempDir);

const TIMEOUT = 60_000;

test(
  'blocks requests from kit CSS and reports them as render errors',
  async () => {
    const requests: (string | undefined)[] = [];
    await using server = createServer((request, response) => {
      requests.push(request.url);
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
    });
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('the server has no TCP address');
    const url = `http://127.0.0.1:${address.port}/x.svg`;
    const files = edit((f) => {
      f['design/kit/web/TextField.css'] += `\n.text-field { background-image: url("${url}"); }`;
    });

    const findings = await renderChecks(files, { pages: ['sign-in', 'settings'] });
    const errors = findings
      .filter((f) => f.severity === 'error')
      .sort(
        (a, b) => (a.state ?? '').localeCompare(b.state ?? '') || (a.width ?? 0) - (b.width ?? 0),
      );
    expect({ requests, errors }).toEqual({
      requests: [],
      errors: ['SIGN-IN', 'SIGN-IN-INVALID'].flatMap((state) =>
        [
          { theme: 'light', width: 360 },
          { theme: 'dark', width: 1280 },
        ].map((view) =>
          expect.objectContaining({
            check: 'render',
            severity: 'error',
            file: 'design/pages/account/sign-in.json',
            page: 'sign-in',
            state,
            ...view,
            message: `the state asks the network for ${url}`,
          }),
        ),
      ),
    });
  },
  TIMEOUT,
);

test(
  'the demo model renders with no error at every width, viewport and theme',
  async () => {
    const started = Date.now();
    const findings = await renderChecks(demoFiles());
    const seconds = (Date.now() - started) / 1000;
    console.info(`full render checks of the demo model: ${seconds.toFixed(1)} s`);
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(seconds).toBeLessThan(180);
  },
  TIMEOUT * 4,
);

test(
  'reports all timed-out jobs and skipped checks in one finding for the state',
  async () => {
    const files = edit((f) => {
      replaceIn(
        f,
        'design/kit/web/Chip.tsx',
        'export default function Chip({ state, props }: KitProps) {',
        'export default function Chip({ state, props }: KitProps) {\n  for (;;);',
      );
      replaceIn(f, 'design/kit/web/Switch.css', '.switch {', '.switch {\n  min-width: 2000px;');
      replaceIn(
        f,
        'design/studio.json',
        '"viewports": {}',
        '"viewports": {"landscape": {"width": 844, "height": 390}}',
      );
      replaceIn(
        f,
        'design/pages/notes/notes-list.json',
        '"id": "NOTES-LIST",',
        '"id": "NOTES-LIST", "viewports": ["landscape", "landscape"],',
      );
    });
    const model = load(files);
    const notes = model.pages.find((page) => page.id === 'notes-list');
    const settings = model.pages.find((page) => page.id === 'settings');
    if (!notes || !settings) throw new Error('the demo is missing pages for the render checks');
    const page = { ...notes, page: { ...notes.page, states: notes.page.states.slice(0, 1) } };
    const findings = await runRenderChecks({
      model,
      files,
      pages: [page, settings],
      layout: false,
      withLayout: true,
      renderTimeoutMs: 3000,
    });
    expect(findings).toContainEqual(
      expect.objectContaining({ check: 'overflow', state: 'SETTINGS' }),
    );
    // The four lanes submit one request each before the first timeout.
    expect(findings.filter((f) => f.state === 'NOTES-LIST')).toEqual([
      {
        check: 'render',
        severity: 'error',
        file: 'design/pages/notes/notes-list.json',
        page: 'notes-list',
        state: 'NOTES-LIST',
        message:
          'the state could not be drawn: a render exceeded 3000 ms (light 360, light 599, light 600, light 839). ' +
          'Not checked: light 840, light 1280 ' +
          '(off-scale-spacing, kit-margin, alignment, touch-target, overflow, truncation, line-length, heading-order, axe), ' +
          'dark 1280 (axe), light 360 (long), light 1280 (long), ' +
          'light 360 (many), light 1280 (many), light 360 (sparse), light 1280 (sparse), ' +
          'light 360 (i18n), light 1280 (i18n), light landscape ' +
          '(off-scale-spacing, kit-margin, alignment, touch-target, overflow, truncation, line-length, heading-order).',
      },
    ]);
  },
  TIMEOUT,
);

describe('one variant per render check raises exactly that finding', () => {
  const variants: Record<string, { files: () => Record<string, string>; pages?: string[] }> = {
    'off-scale-spacing': {
      files: () =>
        edit((f) =>
          replaceIn(
            f,
            'design/kit/web/Button.css',
            'padding: var(--space-8) var(--space-16);',
            'padding: 6px var(--space-16);',
          ),
        ),
      pages: ['notes-list'],
    },
    'kit-margin': {
      files: () =>
        edit((f) =>
          replaceIn(f, 'design/kit/web/Button.css', '  margin: 0;', '  margin: 0 var(--space-4);'),
        ),
      pages: ['notes-list'],
    },
    alignment: {
      files: () =>
        edit((f) => {
          replaceIn(
            f,
            'design/kit/web/Chip.css',
            '.chip {',
            '.chip {\n  position: relative;\n  left: 2px;',
          );
          replaceIn(
            f,
            'design/pages/notes/notes-list.json',
            '"list": [',
            '"list": [{"type":"Stack","props":{"align":"start"},"children":[{"type":"Text","props":{"role":"body","text":"Filters"}},{"type":"Chip","props":{"label":"Odd","onPress":{"kind":"custom"}}}]},',
          );
        }),
      pages: ['notes-list'],
    },
    'touch-target': {
      files: () =>
        edit((f) => {
          replaceIn(
            f,
            'design/kit/web/Button.css',
            'min-height: var(--size-control-md);',
            'min-height: var(--size-icon-md);',
          );
          replaceIn(
            f,
            'design/kit/web/Button.css',
            'padding: var(--space-8) var(--space-16);',
            'padding: 0 var(--space-16);',
          );
        }),
      pages: ['notes-list'],
    },
    overflow: {
      files: () =>
        edit((f) =>
          replaceIn(
            f,
            'design/kit/web/Button.css',
            'min-width: var(--size-control-md);',
            'min-width: 2000px;',
          ),
        ),
      pages: ['notes-list'],
    },
    truncation: {
      files: () =>
        edit((f) =>
          replaceIn(
            f,
            'design/kit/web/Button.css',
            '.button {',
            '.button {\n  max-width: 90px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;',
          ),
        ),
      pages: ['notes-list'],
    },
    'heading-order': {
      files: () =>
        edit((f) => {
          replaceIn(
            f,
            'design/kit/web/Sheet.tsx',
            'h2 className="sheet__title"',
            'h4 className="sheet__title"',
          );
          replaceIn(f, 'design/kit/web/Sheet.tsx', '</h2>', '</h4>');
        }),
      pages: ['notes-list'],
    },
    axe: {
      files: () =>
        edit((f) =>
          replaceIn(f, 'design/kit/web/IconButton.tsx', 'aria-label={String(props.label)}', ''),
        ),
      pages: ['notes-list'],
    },
    render: {
      files: () =>
        edit((f) => {
          f['design/kit/web/Chip.tsx'] = (f['design/kit/web/Chip.tsx'] as string).replace(
            'export default function Chip({ state, props }: KitProps) {',
            "export default function Chip({ state, props }: KitProps) {\n  if (props.label === 'Pinned') throw new Error('boom');",
          );
        }),
      pages: ['notes-list'],
    },
  };
  for (const [check, variant] of Object.entries(variants)) {
    test(
      check,
      async () => {
        const findings = await renderChecks(
          variant.files(),
          variant.pages ? { pages: variant.pages } : {},
        );
        const errors = findings.filter((f) => f.severity === 'error');
        expect(errorIds(findings), JSON.stringify(errors.slice(0, 3))).toEqual([check]);
        const first = errors.find((f) => f.check === check);
        expect(first?.file).toBeTruthy();
      },
      TIMEOUT,
    );
  }
});
