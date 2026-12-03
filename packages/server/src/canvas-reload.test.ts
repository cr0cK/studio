import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { DesignEvent } from './canvas.js';
import { cleanup, http, owner, repo, sse, start } from './test-support.js';

afterEach(cleanup);

test('the demo drawing is ready within 1000 ms of a write, atomic save or delete', async () => {
  const root = repo();
  cpSync(new URL('../../core/fixtures/notes/design', import.meta.url), join(root, 'design'), {
    recursive: true,
  });
  const file = join(root, 'design/pages/home/overview.json');
  const original = readFileSync(file, 'utf8');
  const studio = await start(root, { agent: false, checkRunner: async () => [] });
  const headers = owner(studio);
  const get = (path: string) => http(studio.port, { path, headers });
  const drawPath = '/draw/state/OVERVIEW?viewport=1280&theme=light';

  // Open the drawing first so the server redraws it as a visible canvas item.
  const initial = await get(drawPath);
  expect(initial.status).toBe(200);
  expect(initial.body).toContain('Storage used');
  const model = await get('/api/model');
  expect(model.status).toBe(200);
  let { version } = JSON.parse(model.body) as { version: number };

  const feed = await sse(studio.port, '/api/stream', headers);
  try {
    await feed.wait(({ event }) => event === 'snapshot');

    async function reload(label: string, change: () => void): Promise<string> {
      const budgetMs = 1000;
      const started = performance.now();
      change();
      const { data } = await feed.wait(
        ({ event, data }) => event === 'design' && (data as DesignEvent).version > version,
        budgetMs,
      );
      const notified = performance.now() - started;
      // The design event can arrive before the refreshed drawing finishes rendering.
      const drawing = await get(drawPath);
      const elapsed = performance.now() - started;
      console.info(
        `Server reload (${label}): SSE ${Math.round(notified)} ms, drawing ${Math.round(elapsed)} ms`,
      );
      expect(elapsed, `server redraw after ${label}`).toBeLessThanOrEqual(budgetMs);
      expect(data).toMatchObject({
        items: expect.arrayContaining(['state:OVERVIEW']),
        errors: [],
      });
      version = (data as DesignEvent).version;
      expect(drawing.status).toBe(200);
      return drawing.body;
    }

    const written = await reload('write', () =>
      writeFileSync(file, original.replace('Storage used', 'Direct write label')),
    );
    expect(written).toContain('Direct write label');

    const saved = await reload('atomic save', () => {
      writeFileSync(`${file}.tmp`, original.replace('Storage used', 'Atomic save label'));
      renameSync(`${file}.tmp`, file);
    });
    expect(saved).toContain('Atomic save label');
    expect(saved).toContain('Groceries');

    const deleted = await reload('delete', () => rmSync(join(root, 'design/data/note.json')));
    expect(deleted).toContain('Atomic save label');
    expect(deleted).not.toContain('Groceries');
  } finally {
    feed.close();
  }
});
