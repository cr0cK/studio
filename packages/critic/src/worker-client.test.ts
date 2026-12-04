import { spawnSync } from 'node:child_process';
import { beforeEach, expect, test } from 'vitest';
import { demoFiles } from './test-support.js';
import { isolateTempDir } from './test-temp.js';
import { KitWorker, RenderError, type RenderJob } from './worker-client.js';

beforeEach(isolateTempDir);

test('a kit component logging to stdout reaches the parent stderr', () => {
  const files = demoFiles();
  const marker = 'kit component logged';
  files['design/kit/web/Button.tsx'] = `export default function Button() {
    console.log(${JSON.stringify(marker)});
    return <span>Rendered kit</span>;
  }`;
  const worker = new URL('../dist/worker-client.js', import.meta.url).href;
  const script = `
    import { readFileSync } from 'node:fs';
    import { KitWorker } from ${JSON.stringify(worker)};
    const worker = new KitWorker(JSON.parse(readFileSync(0, 'utf8')), {}, 10_000);
    try {
      const { html } = await worker.render({
        pageId: '@kit:Button', stateIndex: 0,
        viewport: { id: '1280', width: 1280, height: 800 },
        theme: 'light', withLayout: false, hrefs: {},
      });
      if (!html.includes('Rendered kit')) throw new Error('kit component did not render');
    } finally {
      worker.close();
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    encoding: 'utf8',
    input: JSON.stringify(files),
    timeout: 20_000,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain(marker);
});

test('reload is serialized, retains the built kit, clears stress data, and survives a restart', async () => {
  const files = demoFiles();
  const component = 'design/kit/web/Button.tsx';
  files[component] = `export default function Button() {
    return <span data-kit={process.pid} data-heap={process.execArgv.join(',')}>first kit</span>
  }`;
  const worker = new KitWorker(files, {}, 10_000);
  const options = {
    stateIndex: 0,
    viewport: { id: '1280', width: 1280, height: 800 },
    theme: 'light',
    withLayout: false,
    hrefs: {},
  } satisfies Omit<RenderJob, 'pageId'>;
  const drawKit = () => worker.render({ ...options, pageId: '@kit:Button' });
  const drawEntity = () => worker.render({ ...options, pageId: '@entity:note' });
  const drawStress = () => worker.render({ ...options, pageId: 'notes-list', fixture: 'long' });
  try {
    const { html } = await drawKit();
    const pid = Number(/data-kit="(\d+)"/.exec(html)?.[1]);
    expect(pid).toBeGreaterThan(0);
    expect(html).toContain('data-heap="--max-old-space-size=1024"');
    const before = drawStress();
    const reload = worker.reload({
      ...files,
      [component]: files[component].replace('first kit', 'second kit'),
      'design/data/note.json': (files['design/data/note.json'] ?? '').replaceAll(
        'Groceries',
        'Papayas',
      ),
    });
    const after = drawStress();
    expect((await before).html).toContain('Groceries-Groceries');
    await reload;
    expect((await after).html).toContain('Papayas-Papayas');
    expect((await drawEntity()).html).toContain('Papayas-Papayas');
    expect((await drawKit()).html).toContain(`data-kit="${pid}"`);
    expect((await drawKit()).html).toContain('first kit');

    process.kill(pid, 'SIGKILL');
    await expect(drawKit()).rejects.toBeInstanceOf(RenderError);
    expect((await drawKit()).html).toContain('second kit');
    expect((await drawEntity()).html).toContain('Papayas-Papayas');
  } finally {
    worker.close();
  }
});

test('bundles plain JS helpers (.js, .mjs, .cjs) imported by a kit component', async () => {
  const files = demoFiles();
  files['design/kit/web/leaf.cjs'] =
    "const React = require('react'); exports.suffix = 'cjs'; exports.el = () => React.createElement('i', null, 'react-cjs');\n";
  files['design/kit/web/mid.mjs'] = 'export const tag = "mjs";\n';
  files['design/kit/web/fmt.js'] =
    "import { tag } from './mid.mjs'; import leaf from './leaf.cjs'; export const fmt = () => tag + '-' + leaf.suffix; export const el = leaf.el;\n";
  files['design/kit/web/Button.tsx'] =
    "import { el, fmt } from './fmt.js'; export default function Button() { return <span>{fmt()}-{el()}</span>; }\n";
  const worker = new KitWorker(files, {}, 10_000);
  try {
    const { html } = await worker.render({
      pageId: '@kit:Button',
      stateIndex: 0,
      viewport: { id: '1280', width: 1280, height: 800 },
      theme: 'light',
      withLayout: false,
      hrefs: {},
    });
    expect(html).toContain('mjs-cjs');
    expect(html).toContain('react-cjs');
  } finally {
    worker.close();
  }
});
