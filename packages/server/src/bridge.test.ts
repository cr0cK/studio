import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Snapshot } from './bridge.js';
import type { downloadImage } from './reference-download.js';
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

  test('updates the page even if the event log cannot be written', async () => {
    const root = repo();
    const studio = await start(root);
    mkdirSync(join(root, 'design', '.studio', 'events.jsonl'));
    const page = await sse(studio.port, '/api/stream', owner(studio));
    try {
      await page.wait((m) => m.event === 'snapshot');
      const response = await postJson(studio.port, '/agent/references', agent(studio), {
        query: 'search',
        items: [item],
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ set: 's1' });
      await page.wait(
        (m) => m.event === 'snapshot' && (m.data as Snapshot).references[0]?.id === 's1',
      );
      expect(studio.bridge.store.events).toEqual([]);
    } finally {
      page.close();
    }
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
    const studio = await start(repo(), { pingTimeoutMs: 60 });
    const stream = await sse(studio.port, '/agent/stream', agent(studio));
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    const first = await stream.wait((m) => m.event === 'event');
    const firstId = (first.data as { id: number }).id;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await state(studio.port, owner(studio))).delivery).toBe('failing');
    await postJson(studio.port, '/agent/hello', agent(studio), {});
    await stream.wait((m) => m.event === 'event' && (m.data as { id: number }).id !== firstId);
    await postJson(studio.port, '/agent/ack', agent(studio), { id: firstId });
    expect((await state(studio.port, owner(studio))).delivery).toBe('ok');
    stream.close();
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
