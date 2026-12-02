import { expect, test } from 'vitest';
import { demoFiles } from './test-support.js';
import { KitWorker, RenderError, type RenderJob } from './worker-client.js';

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
