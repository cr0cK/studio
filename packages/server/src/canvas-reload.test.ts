import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { DesignEvent } from './canvas.js';
import { cleanup, http, owner, repo, sse, start } from './test-support.js';

afterEach(cleanup);

test('the median demo redraw is within 1000 ms for each kind of file change', async () => {
  const budgetMs = 1000;
  const root = repo();
  cpSync(new URL('../../core/fixtures/notes/design', import.meta.url), join(root, 'design'), {
    recursive: true,
  });
  const file = join(root, 'design/pages/home/overview.json');
  const original = readFileSync(file, 'utf8');
  const noteFile = join(root, 'design/data/note.json');
  const originalNote = readFileSync(noteFile, 'utf8');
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

    async function reload(label: string, change: () => void) {
      const started = performance.now();
      change();
      const { data } = await feed.wait(
        ({ event, data }) => event === 'design' && (data as DesignEvent).version > version,
      );
      const notified = performance.now() - started;
      // The design event can arrive before the refreshed drawing finishes rendering.
      const drawing = await get(drawPath);
      const elapsed = performance.now() - started;
      console.info(
        `Server reload (${label}): SSE ${Math.round(notified)} ms, drawing ${Math.round(elapsed)} ms`,
      );
      expect(data).toMatchObject({
        items: expect.arrayContaining(['state:OVERVIEW']),
        errors: [],
      });
      version = (data as DesignEvent).version;
      expect(drawing.status).toBe(200);
      return { body: drawing.body, elapsed };
    }

    const timings: Record<'write' | 'atomic save' | 'delete', number[]> = {
      write: [],
      'atomic save': [],
      delete: [],
    };
    for (let sample = 1; sample <= 3; sample++) {
      if (sample > 1) {
        const restored = await reload('restore note data', () =>
          writeFileSync(noteFile, originalNote),
        );
        expect(restored.body).toContain('Groceries');
      }

      const writeLabel = `Direct write label ${sample}`;
      const written = await reload(`write ${sample}`, () =>
        writeFileSync(file, original.replace('Storage used', writeLabel)),
      );
      expect(written.body).toContain(writeLabel);
      timings.write.push(written.elapsed);

      const saveLabel = `Atomic save label ${sample}`;
      const saved = await reload(`atomic save ${sample}`, () => {
        writeFileSync(`${file}.tmp`, original.replace('Storage used', saveLabel));
        renameSync(`${file}.tmp`, file);
      });
      expect(saved.body).toContain(saveLabel);
      expect(saved.body).toContain('Groceries');
      timings['atomic save'].push(saved.elapsed);

      const deleted = await reload(`delete ${sample}`, () => rmSync(noteFile));
      expect(deleted.body).toContain(saveLabel);
      expect(deleted.body).not.toContain('Groceries');
      timings.delete.push(deleted.elapsed);
    }

    // Keep the first redraw in the sample and tolerate one scheduling outlier per operation.
    for (const [label, samples] of Object.entries(timings)) {
      const median = samples.sort((left, right) => left - right)[1];
      expect(median, `median server redraw after ${label}`).toBeLessThanOrEqual(budgetMs);
    }
  } finally {
    feed.close();
  }
});
