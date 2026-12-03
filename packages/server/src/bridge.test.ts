import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Bridge, type Snapshot } from './bridge.js';
import type { downloadImage } from './reference-download.js';
import { Store } from './store.js';
import {
  agent,
  cleanup,
  http,
  iterationRepo,
  owner,
  postJson,
  repo,
  sse,
  start,
} from './test-support.js';

vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, closeSync: vi.fn(fs.closeSync) };
});

afterEach(cleanup);

const state = async (port: number, headers: Record<string, string>): Promise<Snapshot> =>
  JSON.parse((await http(port, { path: '/api/state', headers })).body);

describe('reference delivery (MCP §1.2)', () => {
  const item = { title: 'Search', app: 'Example', sourceUrl: 'https://example.test/search' };

  test('returns ids during a download, then publishes to the agent and page during an iteration', async () => {
    const root = iterationRepo();
    const success = {
      ok: true,
      bytes: Buffer.from('89504e470d0a1a0a0000', 'hex'),
      type: 'image/png',
    } as const;
    let finish: (value: typeof success) => void = () => undefined;
    const pending = new Promise<typeof success>((resolve) => {
      finish = resolve;
    });
    const download = vi.fn<typeof downloadImage>().mockReturnValue(pending);
    const studio = await start(root, { referenceDownload: download });
    const { port } = studio;
    const plan = await postJson(port, '/agent/plan', agent(studio), {
      level: 'page',
      targets: ['home'],
      reason: 'Design search',
    });
    expect(plan.status).toBe(200);
    expect(JSON.parse(plan.body)).toEqual({ iteration: 1 });
    const stream = await sse(port, '/agent/stream', agent(studio));
    const page = await sse(port, '/api/stream', owner(studio));
    const studioDir = join(root, 'design', '.studio');
    const setFile = join(studioDir, 'references', 's1', 'set.json');
    try {
      await stream.wait((m) => m.event === 'mode');
      await page.wait((m) => m.event === 'snapshot');
      const first = await postJson(port, '/agent/references', agent(studio), {
        query: 'search',
        items: [{ ...item, imageUrl: 'https://images.test/search.png' }],
      });
      expect(first.status).toBe(200);
      expect(JSON.parse(first.body)).toEqual({ set: 's1' });
      expect(download).toHaveBeenCalledOnce();
      const second = await postJson(port, '/agent/references', agent(studio), {
        query: 'filters',
        items: [item],
      });
      expect(second.status).toBe(200);
      expect(JSON.parse(second.body)).toEqual({ set: 's2' });
      expect(existsSync(setFile)).toBe(false);
      expect((await state(port, owner(studio))).references).toEqual([]);
      expect(studio.bridge.store.events).toEqual([]);
      finish(success);

      const ready = await stream.wait((m) => m.event === 'event');
      expect(ready.data).toMatchObject({
        kind: 'references-ready',
        payload: { set: 's1', ok: 1, failed: 0 },
      });
      const snapshot = await page.wait(
        (m) => m.event === 'snapshot' && (m.data as Snapshot).references.length === 2,
      );
      expect(snapshot.data).toMatchObject({
        iteration: { id: 1, outcome: 'planned' },
        references: [
          { id: 's2', query: 'filters', items: [{ image: null, error: 'no image' }] },
          {
            id: 's1',
            query: 'search',
            items: [{ id: 'i1', image: '/api/references/s1/i1/image', error: null }],
          },
        ],
      });
      expect(JSON.parse(readFileSync(setFile, 'utf8'))).toMatchObject({
        id: 's1',
        items: [{ id: 'i1', image: 'i1.png' }],
      });
      const journal = readFileSync(join(studioDir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(journal).toContainEqual(ready.data);
    } finally {
      finish(success);
      page.close();
      stream.close();
    }
  });

  test('shows a readiness warning on an event log failure and clears it after delivery resumes', async () => {
    const root = repo();
    const studio = await start(root);
    const journal = join(root, 'design', '.studio', 'events.jsonl');
    mkdirSync(journal);
    const page = await sse(studio.port, '/api/stream', owner(studio));
    const create = (query: string) =>
      postJson(studio.port, '/agent/references', agent(studio), { query, items: [item] });
    const warning = expect.stringContaining('Cannot deliver references-ready:');
    try {
      await page.wait((m) => m.event === 'snapshot');
      const response = await create('search');
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ set: 's1' });
      const failed = await page.wait(
        (m) => m.event === 'snapshot' && (m.data as Snapshot).references[0]?.id === 's1',
      );
      expect((failed.data as Snapshot).warnings).toContainEqual(warning);
      expect(studio.bridge.store.events).toEqual([]);

      rmdirSync(journal);
      expect((await create('filters')).status).toBe(200);
      const recovered = await page.wait(
        (m) => m.event === 'snapshot' && (m.data as Snapshot).references[0]?.id === 's2',
      );
      expect((recovered.data as Snapshot).warnings).not.toContainEqual(warning);
      expect(studio.bridge.store.events).toMatchObject([
        { kind: 'references-ready', payload: { set: 's2' } },
      ]);
    } finally {
      page.close();
    }
  });
});

describe('reference selection (MCP §1.3)', () => {
  const item = { title: 'Search', app: 'Example', sourceUrl: 'https://example.test/search' };

  test('sends two idle selections immediately in order with stored metadata and a repo path', async () => {
    const studio = await start(iterationRepo(), {
      referenceDownload: async () => ({
        ok: true,
        bytes: Buffer.from('89504e470d0a1a0a0000', 'hex'),
        type: 'image/png',
      }),
    });
    const { port } = studio;
    const stream = await sse(port, '/agent/stream', agent(studio));
    try {
      await stream.wait((m) => m.event === 'mode');
      await postJson(port, '/agent/references', agent(studio), {
        query: 'search',
        items: [
          { ...item, imageUrl: 'https://images.test/search.png' },
          { ...item, title: 'Filters', platform: 'web' },
        ],
      });
      await stream.wait((m) => m.event === 'event');
      const input = { set: 's1', item: 'i1', comment: 'Use the filters' };
      const first = await postJson(port, '/api/reference', owner(studio), input);
      const second = await postJson(port, '/api/reference', owner(studio), {
        set: 's1',
        item: 'i2',
        comment: '',
      });
      expect([first.status, second.status]).toEqual([200, 200]);
      expect([JSON.parse(first.body), JSON.parse(second.body)]).toEqual([{ id: 1 }, { id: 2 }]);
      const last = await stream.wait(
        (m) => m.event === 'event' && (m.data as { id: number }).id === 3,
      );
      expect(last.data).toEqual({
        id: 3,
        at: expect.any(String),
        kind: 'reference',
        payload: { ...item, set: 's1', item: 'i2', title: 'Filters', platform: 'web', image: null },
      });
      expect(stream.messages.find((m) => (m.data as { id: number }).id === 2)?.data).toEqual({
        id: 2,
        at: expect.any(String),
        kind: 'reference',
        payload: {
          ...item,
          ...input,
          platform: null,
          image: 'design/.studio/references/s1/i1.png',
        },
      });
      expect((await state(port, owner(studio))).references[0]?.items.map((i) => i.queued)).toEqual([
        false,
        false,
      ]);
    } finally {
      stream.close();
    }
  });

  test('keeps an unacknowledged reference image through retention and replays its event', async () => {
    const root = iterationRepo();
    const bytes = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const studio = await start(root, {
      referenceDownload: async () => ({ ok: true, bytes, type: 'image/png' }),
    });
    await postJson(studio.port, '/agent/references', agent(studio), {
      query: 'search',
      items: [{ ...item, imageUrl: 'https://images.test/search.png' }],
    });
    await vi.waitFor(() => expect(studio.bridge.store.events).toHaveLength(1));
    expect(await studio.bridge.reference({ set: 's1', item: 'i1' })).toEqual({ id: 1 });
    const path = 'design/.studio/references/s1/i1.png';
    const event = studio.bridge.store.pending().find(({ kind }) => kind === 'reference');
    expect(event).toMatchObject({ payload: { set: 's1', image: path } });
    await studio.close();

    const dir = join(root, 'design/.studio/references');
    const original = JSON.parse(readFileSync(join(dir, 's1', 'set.json'), 'utf8'));
    const withoutImage = { ...original.items[0], image: null, error: 'no image' };
    for (let n = 2; n <= 21; n++) {
      const id = `s${n}`;
      mkdirSync(join(dir, id));
      writeFileSync(
        join(dir, id, 'set.json'),
        JSON.stringify({ ...original, id, items: [withoutImage] }),
      );
    }

    const restarted = await start(root);
    const stream = await sse(restarted.port, '/agent/stream', agent(restarted));
    try {
      const replayed = await stream.wait(
        (message) =>
          message.event === 'event' && (message.data as { kind: string }).kind === 'reference',
      );
      expect(replayed.data).toEqual(event);
      const snapshot = await state(restarted.port, owner(restarted));
      expect(snapshot.references).toHaveLength(21);
      expect(snapshot.references.at(-1)).toMatchObject({ id: 's1', items: [{ queued: false }] });
      expect(readFileSync(join(root, path))).toEqual(bytes);
    } finally {
      stream.close();
    }
  });

  test('keeps an unwritable event queued and releases it before the next selection', async () => {
    const root = iterationRepo();
    const studio = await start(root);
    await postJson(studio.port, '/agent/references', agent(studio), {
      query: 'search',
      items: [item],
    });
    await vi.waitFor(() => expect(studio.bridge.store.events).toHaveLength(1));
    const events = join(root, 'design/.studio/events.jsonl');
    const backup = `${events}.backup`;
    renameSync(events, backup);
    mkdirSync(events);
    const select = (comment: string) =>
      postJson(studio.port, '/api/reference', owner(studio), { set: 's1', item: 'i1', comment });
    const first = await select('first');
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ id: 1, queued: true });
    const before = await state(studio.port, owner(studio));
    expect(before.references[0]?.items[0]?.queued).toBe(true);
    expect(before.warnings).toContainEqual(expect.stringContaining('Cannot deliver references:'));
    expect(studio.bridge.store.events).toHaveLength(1);

    rmdirSync(events);
    renameSync(backup, events);
    const second = await select('second');
    expect(second.status).toBe(200);
    expect(JSON.parse(second.body)).toEqual({ id: 2 });
    expect(studio.bridge.store.events.slice(1).map((e) => e.payload.comment)).toEqual([
      'first',
      'second',
    ]);
    const after = await state(studio.port, owner(studio));
    expect(after.references[0]?.items[0]?.queued).toBe(false);
    expect(after.warnings).not.toContainEqual(
      expect.stringContaining('Cannot deliver references:'),
    );
  });

  test('repairs a missing delivery marker on restart without creating another event', async () => {
    const root = iterationRepo();
    const studio = await start(root);
    await postJson(studio.port, '/agent/references', agent(studio), {
      query: 'search',
      items: [item],
    });
    const store = studio.bridge.store;
    await vi.waitFor(() => expect(store.events).toHaveLength(1));
    const queue = join(root, 'design/.studio/references.jsonl');
    const backup = `${queue}.backup`;
    const addEvent = store.addEvent.bind(store);
    vi.spyOn(store, 'addEvent').mockImplementationOnce((...args) => {
      const event = addEvent(...args);
      renameSync(queue, backup);
      mkdirSync(queue);
      return event;
    });
    const result = await postJson(studio.port, '/api/reference', owner(studio), {
      set: 's1',
      item: 'i1',
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ id: 1 });
    await studio.close();
    rmdirSync(queue);
    renameSync(backup, queue);

    const restarted = await start(root);
    expect((await state(restarted.port, owner(restarted))).references[0]?.items[0]?.queued).toBe(
      false,
    );
    expect(restarted.bridge.store.events.filter((event) => event.kind === 'reference')).toEqual([
      store.events[1],
    ]);
    const lines = readFileSync(queue, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toMatchObject([
      { type: 'queued', n: 1 },
      { type: 'delivered', n: 1 },
    ]);
  });

  test('continues numbering references from the event log after losing the queue file', async () => {
    const root = iterationRepo();
    const studio = await start(root);
    await postJson(studio.port, '/agent/references', agent(studio), {
      query: 'search',
      items: [item],
    });
    await vi.waitFor(() => expect(studio.bridge.store.events).toHaveLength(1));
    const select = (current: typeof studio, comment: string) =>
      postJson(current.port, '/api/reference', owner(current), { set: 's1', item: 'i1', comment });
    expect(JSON.parse((await select(studio, 'before')).body)).toEqual({ id: 1 });
    await studio.close();
    unlinkSync(join(root, 'design', '.studio', 'references.jsonl'));

    const restarted = await start(root);
    expect(JSON.parse((await select(restarted, 'after')).body)).toEqual({ id: 2 });
    expect(
      restarted.bridge.store.events.filter((event) => event.kind === 'reference'),
    ).toMatchObject([{ payload: { comment: 'before' } }, { payload: { comment: 'after' } }]);
  });
});

describe('the bridge (LIV §4)', () => {
  test('a chat message becomes an event, delivered on the stream as a JSON envelope', async () => {
    const studio = await start(repo());
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await stream.wait((m) => m.event === 'mode');
    expect(stream.messages[0]?.data).toEqual({ mode: 'channel' });
    const sent = await postJson(studio.port, '/api/chat', owner(studio), {
      text: 'Make "Save" bigger\nplease </channel>',
    });
    expect(JSON.parse(sent.body)).toEqual({ id: 1 });
    const message = await stream.wait((m) => m.event === 'event');
    expect(message.data).toMatchObject({
      id: 1,
      kind: 'message',
      payload: { text: 'Make "Save" bigger\nplease </channel>' },
    });
    expect(typeof (message.data as { at: string }).at).toBe('string');
    stream.close();
  });

  test('delivery is at least once: an event comes again after each reconnection until it is acknowledged', async () => {
    const studio = await start(repo());
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'one' });
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'two' });
    const ids = (s: { messages: { event: string; data: unknown }[] }) =>
      s.messages.filter((m) => m.event === 'event').map((m) => (m.data as { id: number }).id);

    const first = await sse(studio.port, '/agent/stream', agent(studio));
    await first.wait((m) => m.event === 'event' && (m.data as { id: number }).id === 2);
    expect(ids(first)).toEqual([1, 2]);
    first.close();
    await first.closed;

    // Nothing was acknowledged: both come again, in id order.
    const second = await sse(studio.port, '/agent/stream', agent(studio));
    await second.wait((m) => m.event === 'event' && (m.data as { id: number }).id === 2);
    expect(ids(second)).toEqual([1, 2]);
    expect((await postJson(studio.port, '/agent/ack', agent(studio), { id: 1 })).status).toBe(200);
    second.close();
    await second.closed;

    const third = await sse(studio.port, '/agent/stream', agent(studio));
    await third.wait((m) => m.event === 'event');
    expect(ids(third)).toEqual([2]);
    await postJson(studio.port, '/agent/ack', agent(studio), { id: 2 });
    third.close();
    await third.closed;

    const fourth = await sse(studio.port, '/agent/stream', agent(studio));
    await fourth.wait((m) => m.event === 'mode');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ids(fourth)).toEqual([]);
    fourth.close();
  });

  test('events and acknowledgements survive a restart, and the events file is kept whole', async () => {
    const root = repo();
    const first = await start(root);
    await postJson(first.port, '/api/chat', owner(first), { text: 'one' });
    await postJson(first.port, '/api/chat', owner(first), { text: 'two' });
    await postJson(first.port, '/agent/ack', agent(first), { id: 1 });
    await first.close();
    const second = await start(root);
    expect(second.bridge.store.pending().map((e) => e.id)).toEqual([2]);
    await postJson(second.port, '/api/chat', owner(second), { text: 'three' });
    const lines = readFileSync(join(root, 'design', '.studio', 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((e) => [e.id, e.kind, e.payload.text])).toEqual([
      [1, 'message', 'one'],
      [2, 'message', 'two'],
      [3, 'message', 'three'],
    ]);
    const chat = (await state(second.port, owner(second))).chat;
    expect(chat.map((c) => c.text)).toEqual(['one', 'two', 'three']);
  });

  test('ack: an unknown id is a failure, a repeated one is fine', async () => {
    const studio = await start(repo());
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'one' });
    const unknown = await postJson(studio.port, '/agent/ack', agent(studio), { id: 99 });
    expect(unknown.status).toBe(400);
    expect(JSON.parse(unknown.body).error.code).toBe('unknown-event');
    expect((await postJson(studio.port, '/agent/ack', agent(studio), { id: 1 })).status).toBe(200);
    expect((await postJson(studio.port, '/agent/ack', agent(studio), { id: 1 })).status).toBe(200);
    expect((await postJson(studio.port, '/agent/ack', agent(studio), { id: 'x' })).status).toBe(
      400,
    );
  });

  test('reply and ask appear in the chat, in order, with their time', async () => {
    const studio = await start(repo());
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'hi' });
    expect(
      (await postJson(studio.port, '/agent/reply', agent(studio), { text: 'Hello' })).status,
    ).toBe(200);
    const ask = await postJson(studio.port, '/agent/ask', agent(studio), {
      question: 'Which one?',
      options: ['A', 'B'],
    });
    expect(JSON.parse(ask.body)).toEqual({ id: 3 });
    const chat = (await state(studio.port, owner(studio))).chat;
    expect(chat.map((c) => [c.from, c.kind, c.text])).toEqual([
      ['owner', 'message', 'hi'],
      ['agent', 'reply', 'Hello'],
      ['agent', 'ask', 'Which one?'],
    ]);
    expect(chat[2]?.options).toEqual(['A', 'B']);
    expect(chat.every((c) => !Number.isNaN(Date.parse(c.at)))).toBe(true);
  });

  test('a bad call fails with { code, message }', async () => {
    const studio = await start(repo());
    const reply = await postJson(studio.port, '/agent/reply', agent(studio), { text: '' });
    expect(reply.status).toBe(400);
    expect(JSON.parse(reply.body)).toEqual({
      error: { code: 'invalid-argument', message: 'text must be a non-empty string' },
    });
    const ask = await postJson(studio.port, '/agent/ask', agent(studio), {
      question: 'q',
      options: [1],
    });
    expect(JSON.parse(ask.body).error.code).toBe('invalid-argument');
    const blank = await postJson(studio.port, '/agent/ask', agent(studio), {
      question: 'q',
      options: [' '],
    });
    expect(JSON.parse(blank.body).error.code).toBe('invalid-argument');
  });

  test('the first answer counts; the answer is an event naming the question', async () => {
    const studio = await start(repo());
    await postJson(studio.port, '/agent/ask', agent(studio), {
      question: 'Which?',
      options: ['A', 'B'],
    });
    const first = await postJson(studio.port, '/api/answer', owner(studio), {
      ask: 1,
      answer: 'B',
    });
    expect(JSON.parse(first.body)).toEqual({ accepted: true });
    const second = await postJson(studio.port, '/api/answer', owner(studio), {
      ask: 1,
      answer: 'A',
    });
    expect(JSON.parse(second.body)).toEqual({ accepted: false });
    const events = studio.bridge.store.events.filter((e) => e.kind === 'answer');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toEqual({ ask: 1, question: 'Which?', answer: 'B' });
    expect((await state(studio.port, owner(studio))).chat[0]?.answer?.text).toBe('B');
    const unknown = await postJson(studio.port, '/api/answer', owner(studio), {
      ask: 7,
      answer: 'A',
    });
    expect(unknown.status).toBe(404);
  });

  test('retrying after a chat-log failure records one answer event', async () => {
    const root = repo();
    const studio = await start(root);
    const { port } = studio;
    expect((await postJson(port, '/agent/ask', agent(studio), { question: 'Which?' })).status).toBe(
      200,
    );
    const dir = join(root, 'design', '.studio');
    const chat = join(dir, 'chat.jsonl');
    const backup = join(dir, 'chat-backup.jsonl');
    const answer = () => postJson(port, '/api/answer', owner(studio), { ask: 1, answer: 'B' });
    renameSync(chat, backup);
    mkdirSync(chat);
    try {
      expect((await answer()).status).toBe(500);
      expect((await state(port, owner(studio))).chat[0]?.answer).toBeUndefined();
    } finally {
      rmdirSync(chat);
      renameSync(backup, chat);
    }

    const retried = await answer();
    expect(retried.status).toBe(200);
    expect(JSON.parse(retried.body)).toEqual({ accepted: true });
    expect((await state(port, owner(studio))).chat[0]?.answer?.text).toBe('B');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.kind === 'answer')).toMatchObject([
      { payload: { ask: 1, question: 'Which?', answer: 'B' } },
    ]);
  });

  test('a journal failure rolls back the chat answer and leaves the question open', async () => {
    const root = repo();
    const studio = await start(root);
    const { port } = studio;
    expect((await postJson(port, '/agent/ask', agent(studio), { question: 'Which?' })).status).toBe(
      200,
    );
    const dir = join(root, 'design', '.studio');
    const chat = join(dir, 'chat.jsonl');
    const originalChat = readFileSync(chat, 'utf8');
    const journal = join(dir, 'events.jsonl');
    const answer = (text: string) =>
      postJson(port, '/api/answer', owner(studio), { ask: 1, answer: text });
    mkdirSync(journal);
    try {
      expect((await answer('A')).status).toBe(500);
      expect(readFileSync(chat, 'utf8')).toBe(originalChat);
      expect((await state(port, owner(studio))).chat[0]?.answer).toBeUndefined();
    } finally {
      rmdirSync(journal);
    }

    expect(JSON.parse((await answer('B')).body)).toEqual({ accepted: true });
    await studio.close();
    const restarted = await start(root);
    expect((await state(restarted.port, owner(restarted))).chat[0]?.answer?.text).toBe('B');
    expect(restarted.bridge.store.events).toMatchObject([
      { kind: 'answer', payload: { ask: 1, question: 'Which?', answer: 'B' } },
    ]);
  });

  test.each(['chat.jsonl', 'events.jsonl'])(
    'a close error on %s after a complete append keeps the answer accepted',
    async (file) => {
      const root = repo();
      const studio = await start(root);
      const { port } = studio;
      expect(
        (await postJson(port, '/agent/ask', agent(studio), { question: 'Which?' })).status,
      ).toBe(200);
      const logPath = join(root, 'design', '.studio', file);
      if (!existsSync(logPath)) writeFileSync(logPath, '');
      const log = statSync(logPath);
      const close = vi.mocked(closeSync);
      const { closeSync: originalClose } =
        await vi.importActual<typeof import('node:fs')>('node:fs');
      const closeError = vi.fn(() => {
        throw new Error('injected log close failure');
      });
      close.mockImplementation((fd) => {
        const { dev, ino } = fstatSync(fd);
        originalClose(fd);
        if (dev === log.dev && ino === log.ino) closeError();
      });
      const answer = () => postJson(port, '/api/answer', owner(studio), { ask: 1, answer: 'B' });
      const first = await answer().finally(() => close.mockReset());

      expect(closeError).toHaveBeenCalledOnce();
      expect(first.status).toBe(200);
      expect(JSON.parse(first.body)).toEqual({ accepted: true });
      expect(JSON.parse((await answer()).body)).toEqual({ accepted: false });
      expect(studio.bridge.store.events).toHaveLength(1);
      const journal = join(root, 'design', '.studio', 'events.jsonl');
      expect(readFileSync(journal, 'utf8')).toBe(
        `${JSON.stringify(studio.bridge.store.events[0])}\n`,
      );
    },
  );

  test('on restart only journaled answers count', async () => {
    const root = repo();
    const studio = await start(root);
    const ask = (question: string) =>
      postJson(studio.port, '/agent/ask', agent(studio), { question });
    expect(JSON.parse((await ask('Chat write only?')).body)).toEqual({ id: 1 });
    expect(JSON.parse((await ask('Journal write only?')).body)).toEqual({ id: 2 });
    expect(JSON.parse((await ask('Legacy duplicate?')).body)).toEqual({ id: 3 });
    await studio.close();
    const dir = join(root, 'design', '.studio');
    const at = new Date().toISOString();
    const append = (file: string, record: object) =>
      writeFileSync(join(dir, file), `${JSON.stringify(record)}\n`, { flag: 'a' });
    append('chat.jsonl', { type: 'answer', n: 1, text: 'A', at });
    const record = (id: number, ask: number, question: string, answer: string) =>
      append('events.jsonl', { id, kind: 'answer', at, payload: { ask, question, answer } });
    record(1, 2, 'Journal write only?', 'B');
    record(2, 3, 'Legacy duplicate?', 'C');
    record(3, 3, 'Legacy duplicate?', 'D');
    append('chat.jsonl', { type: 'answer', n: 3, text: 'D', at });

    const restarted = await start(root);
    const chat = (await state(restarted.port, owner(restarted))).chat;
    expect(chat[0]?.answer).toBeUndefined();
    expect(chat[1]?.answer).toEqual({ text: 'B', at });
    expect(chat[2]?.answer).toEqual({ text: 'D', at });
    const retry = (id: number) =>
      postJson(restarted.port, '/api/answer', owner(restarted), { ask: id, answer: 'C' });
    expect(JSON.parse((await retry(1)).body)).toEqual({ accepted: true });
    expect(JSON.parse((await retry(2)).body)).toEqual({ accepted: false });
    expect(restarted.bridge.store.events.map((event) => event.payload.answer)).toEqual([
      'B',
      'C',
      'D',
      'C',
    ]);
  });

  test('hello: the mode, the events not acknowledged, no open iteration', async () => {
    const studio = await start(repo());
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'one' });
    const hello = JSON.parse((await postJson(studio.port, '/agent/hello', agent(studio), {})).body);
    expect(hello).toEqual({ mode: 'channel', pending: [1], iteration: null });
  });

  test('in channel mode a hello is followed by a ping, and an ack of it keeps the banner away', async () => {
    const studio = await start(repo(), { pingTimeoutMs: 150 });
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    const ping = await stream.wait(
      (m) => m.event === 'event' && (m.data as { kind: string }).kind === 'ping',
    );
    await postJson(studio.port, '/agent/ack', agent(studio), {
      id: (ping.data as { id: number }).id,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await state(studio.port, owner(studio))).delivery).toBe('ok');
    stream.close();
  });

  test('a ping nobody acknowledges raises the banner; a later ack removes it', async () => {
    const studio = await start(repo(), { pingTimeoutMs: 100 });
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    const ping = await stream.wait(
      (m) => m.event === 'event' && (m.data as { kind: string }).kind === 'ping',
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    // The server stays usable.
    expect((await state(studio.port, owner(studio))).delivery).toBe('failing');
    expect(
      (await postJson(studio.port, '/api/chat', owner(studio), { text: 'still works' })).status,
    ).toBe(200);
    await postJson(studio.port, '/agent/ack', agent(studio), {
      id: (ping.data as { id: number }).id,
    });
    expect((await state(studio.port, owner(studio))).delivery).toBe('ok');
    stream.close();
  });

  test('inbox mode: no ping, no event on the stream, the first event not acknowledged is served again until acknowledged', async () => {
    const studio = await start(repo(), { mode: 'inbox', pingTimeoutMs: 50 });
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await stream.wait((m) => m.event === 'mode');
    expect(stream.messages[0]?.data).toEqual({ mode: 'inbox' });
    const hello = JSON.parse((await postJson(studio.port, '/agent/hello', agent(studio), {})).body);
    expect(hello.mode).toBe('inbox');
    const none = await http(studio.port, { path: '/agent/next?wait=0', headers: agent(studio) });
    expect(none.status).toBe(204);
    // A long poll is answered as soon as an event comes.
    const waiting = http(studio.port, { path: '/agent/next?wait=5', headers: agent(studio) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'one' });
    await postJson(studio.port, '/api/chat', owner(studio), { text: 'two' });
    const got = await waiting;
    expect(JSON.parse(got.body)).toMatchObject({
      id: 1,
      kind: 'message',
      payload: { text: 'one' },
    });
    const again = await http(studio.port, { path: '/agent/next?wait=0', headers: agent(studio) });
    expect(JSON.parse(again.body).id).toBe(1);
    await postJson(studio.port, '/agent/ack', agent(studio), { id: 1 });
    const next = await http(studio.port, { path: '/agent/next?wait=0', headers: agent(studio) });
    expect(JSON.parse(next.body).id).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await state(studio.port, owner(studio))).delivery).toBe('ok');
    expect(stream.messages.filter((m) => m.event === 'event')).toEqual([]);
    stream.close();
  });

  test('the page stream sends a snapshot on connection and after each change', async () => {
    const root = repo();
    const studio = await start(root);
    const page = await sse(studio.port, '/api/stream', owner(studio));
    const first = await page.wait((m) => m.event === 'snapshot');
    expect(first.data).toMatchObject({
      product: 'Acme',
      agent: { state: 'waiting', mode: 'channel' },
    });
    await postJson(studio.port, '/agent/reply', agent(studio), { text: 'Hello' });
    await page.wait((m) => m.event === 'snapshot' && (m.data as Snapshot).chat.length === 1);
    const agentStream = await sse(studio.port, '/agent/stream', agent(studio));
    await page.wait(
      (m) => m.event === 'snapshot' && (m.data as Snapshot).agent.state === 'connected',
    );
    studio.agentEnded();
    await page.wait((m) => m.event === 'snapshot' && (m.data as Snapshot).agent.state === 'ended');
    // With the session ended chat is refused, the rest works.
    const chat = await postJson(studio.port, '/api/chat', owner(studio), { text: 'anyone?' });
    expect(chat.status).toBe(409);
    expect(JSON.parse(chat.body).error.code).toBe('no-agent');
    expect((await http(studio.port, { path: '/api/state', headers: owner(studio) })).status).toBe(
      200,
    );
    agentStream.close();
    page.close();
  });

  test('a rejected page refresh warns on the last good snapshot and recovers', async () => {
    const root = repo();
    const product = vi.fn(() => 'Acme');
    const bridge = new Bridge(new Store(join(root, 'design', '.studio')), {
      root,
      product,
      mode: 'channel',
      agent: true,
    });
    const response = new ServerResponse(new IncomingMessage(new Socket()));
    const write = vi.spyOn(response, 'write').mockReturnValue(true);
    const warning = 'Cannot refresh page snapshot: Error: refresh failed';
    try {
      await bridge.attachPage(response);
      const snapshotAt = (index: number): Snapshot =>
        JSON.parse(String(write.mock.calls[index]?.[0]).slice('event: snapshot\ndata: '.length));
      const initial = snapshotAt(0);

      product.mockImplementationOnce(() => {
        bridge.findingsChanged();
        throw new Error('refresh failed');
      });
      bridge.reply({ text: 'Hello' });
      await expect.poll(() => write.mock.calls.length).toBe(3);

      expect(snapshotAt(1)).toEqual({ ...initial, warnings: [...initial.warnings, warning] });
      expect(snapshotAt(2).chat).toMatchObject([{ text: 'Hello' }]);
      expect(snapshotAt(2).warnings).not.toContain(warning);
    } finally {
      await bridge.close();
    }
  });

  test('with no art director, chat is refused and the page says so', async () => {
    const studio = await start(repo(), { agent: false });
    expect((await state(studio.port, owner(studio))).agent.state).toBe('none');
    expect((await postJson(studio.port, '/api/chat', owner(studio), { text: 'hi' })).status).toBe(
      409,
    );
  });

  test('the snapshot names the product and the branch, and warns on a detached HEAD or a dirty design/', async () => {
    const root = repo();
    const { execFileSync } = await import('node:child_process');
    const { writeFileSync } = await import('node:fs');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=n', ...args], {
        cwd: root,
        stdio: 'ignore',
      });
    writeFileSync(join(root, 'design', '.gitignore'), '/.studio/\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const studio = await start(root);
    const clean = await state(studio.port, owner(studio));
    expect(clean.product).toBe('Acme');
    expect(clean.branch).toMatch(/^(main|master)$/);
    expect(clean.warnings).toEqual([]);
    writeFileSync(join(root, 'design', 'x.json'), '{}');
    expect((await state(studio.port, owner(studio))).warnings[0]).toContain('uncommitted');
    git('checkout', '-q', '--detach');
    const detached = await state(studio.port, owner(studio));
    expect(detached.branch).toBeNull();
    expect(detached.warnings.join(' ')).toContain('detached');
  });

  test('an acknowledgement of a late ping removes the banner, whichever ping it was', async () => {
    const pingDelayMs = 20;
    const pingTimeoutMs = 60;
    const studio = await start(repo(), { pingDelayMs, pingTimeoutMs });
    const pendingPingId = () =>
      studio.bridge.store.pending().findLast((event) => event.kind === 'ping')?.id;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await postJson(studio.port, '/agent/hello', agent(studio), {});
      vi.advanceTimersByTime(pingDelayMs + pingTimeoutMs);
      const firstId = pendingPingId();
      expect(firstId).toBeDefined();

      await postJson(studio.port, '/agent/hello', agent(studio), {});
      vi.advanceTimersByTime(pingDelayMs);
      const secondId = pendingPingId();
      expect(secondId).toBeDefined();
      expect(secondId).not.toBe(firstId);
      expect((await state(studio.port, owner(studio))).delivery).toBe('failing');

      const ack = await postJson(studio.port, '/agent/ack', agent(studio), { id: firstId });
      expect(ack.status).toBe(200);
      expect((await state(studio.port, owner(studio))).delivery).toBe('ok');

      // The second ping can still raise the banner when its own deadline passes.
      vi.advanceTimersByTime(pingTimeoutMs);
      expect((await state(studio.port, owner(studio))).delivery).toBe('failing');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a record cut short by a crash does not swallow the next event nor reuse an id', async () => {
    const root = repo();
    const { writeFileSync } = await import('node:fs');
    const dir = join(root, 'design', '.studio');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'events.jsonl'),
      `${JSON.stringify({ id: 1, kind: 'message', at: 'x', payload: { text: 'one' } })}\n{"id":2,"kind":"mess`,
    );
    const first = await start(root);
    await postJson(first.port, '/api/chat', owner(first), { text: 'two' });
    await first.close();
    const second = await start(root);
    await postJson(second.port, '/api/chat', owner(second), { text: 'three' });
    expect(second.bridge.store.events.map((e) => [e.id, e.payload.text])).toEqual([
      [1, 'one'],
      [2, 'two'],
      [3, 'three'],
    ]);
  });

  test('a repeated acknowledgement of an earlier ping does not hide the warning of the next', async () => {
    const studio = await start(repo(), { pingTimeoutMs: 80 });
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    const first = await stream.wait((m) => m.event === 'event');
    const firstId = (first.data as { id: number }).id;
    await postJson(studio.port, '/agent/ack', agent(studio), { id: firstId });
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    await stream.wait((m) => m.event === 'event' && (m.data as { id: number }).id !== firstId);
    await postJson(studio.port, '/agent/ack', agent(studio), { id: firstId });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await state(studio.port, owner(studio))).delivery).toBe('failing');
    stream.close();
  });
});
