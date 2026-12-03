import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { Snapshot } from './bridge.js';
import type { RunningStudio } from './studio.js';
import {
  agent,
  cleanup,
  git,
  http,
  iterationRepo,
  owner,
  postJson,
  sse,
  start,
} from './test-support.js';

afterEach(cleanup);

async function fixture() {
  const root = iterationRepo();
  return { root, studio: await start(root, { mode: 'inbox' }) };
}

function api(studio: RunningStudio) {
  const send = async (path: string, headers: Record<string, string>, body: unknown) => {
    const reply = await postJson(studio.port, path, headers, body);
    expect(reply.status, reply.body).toBe(200);
    return JSON.parse(reply.body);
  };
  return {
    worker: (tool: string, body: unknown = {}) => send(`/agent/${tool}`, agent(studio), body),
    page: (route: string, body: unknown) => send(`/api/${route}`, owner(studio), body),
    state: async (): Promise<Snapshot> =>
      JSON.parse((await http(studio.port, { path: '/api/state', headers: owner(studio) })).body),
  };
}

const plan = { level: 'entity', targets: ['order'], reason: 'Improve row layout' };
const referenceItem = { title: 'Search', app: 'Example', sourceUrl: 'https://example.test/search' };
const dirtyWarning = expect.stringContaining(
  'design/ has uncommitted changes: an iteration cannot start',
);

async function createReference(studio: RunningStudio) {
  const { set } = (await api(studio).worker('references', {
    query: 'search',
    items: [referenceItem],
  })) as { set: string };
  await vi.waitFor(() =>
    expect(studio.bridge.store.events).toContainEqual(
      expect.objectContaining({ kind: 'references-ready', payload: { set, ok: 0, failed: 1 } }),
    ),
  );
  return { set, item: 'i1' };
}

function referenceLog(root: string) {
  return readFileSync(join(root, 'design/.studio/references.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

function pin(root: string, record = 'order-1') {
  return {
    page: null,
    state: null,
    node: 'order-row',
    type: 'component',
    component: 'OrderRow',
    variant: { density: 'compact' },
    entity: 'order',
    record,
    fixture: 'long',
    width: 599,
    theme: 'dark',
    revision: { head: git(root, 'rev-parse', 'HEAD'), dirty: false },
    comment: 'Align the totals',
  };
}

test('persists exact pin payloads, shares the scope answer, and restores iteration membership', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const first = pin(root);
  const second = pin(root, 'order-2');
  expect(await page('annotate', first)).toEqual({ id: 1 });
  expect(await page('annotate', second)).toEqual({ id: 2 });
  expect(studio.bridge.store.events.map((event) => [event.kind, event.payload])).toEqual([
    ['annotation', { id: 1, ...first }],
    ['annotation', { id: 2, ...second }],
  ]);
  const log = readFileSync(join(root, 'design/.studio/annotations.jsonl'), 'utf8');
  expect(
    log
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toEqual([
    { id: 1, ...first, at: expect.any(String) },
    { id: 2, ...second, at: expect.any(String) },
  ]);

  const { id } = await worker('ask', {
    question: 'Which scope?',
    options: ['This element', 'Every row'],
    annotation: 1,
  });
  expect(await page('answer', { ask: id, answer: 'Every row' })).toEqual({ accepted: true });
  expect(await page('answer', { ask: id, answer: 'This element' })).toEqual({ accepted: false });
  expect((await state()).annotationAsks[1]).toMatchObject([
    { n: id, annotation: 1, options: ['This element', 'Every row'], answer: { text: 'Every row' } },
  ]);

  const { iteration } = await worker('plan', { ...plan, annotations: [1] });
  expect((await state()).annotations[0]?.iteration).toBeNull();
  expect(await worker('ready', { iteration, summary: 'Align the totals' })).toEqual({});
  const snapshot = (await state()).iteration?.snapshot;
  expect(await page('iteration/accept', { iteration, snapshot })).toEqual({ applied: true });
  await studio.close();

  const restarted = await start(root, { mode: 'inbox' });
  const result = await api(restarted).state();
  expect(result.annotationAsks[1]).toMatchObject([
    { n: id, annotation: 1, answer: { text: 'Every row' } },
  ]);
  expect(await api(restarted).page('answer', { ask: id, answer: 'This element' })).toEqual({
    accepted: false,
  });
  expect(result.annotations).toEqual([
    { id: 1, ...first, queued: false, iteration },
    { id: 2, ...second, queued: false, iteration: null },
  ]);
  expect(result.recentIterations).toMatchObject([
    { id: iteration, outcome: 'accepted', annotations: [1] },
  ]);
  expect(restarted.bridge.store.events.filter((event) => event.kind === 'annotation')).toHaveLength(
    2,
  );
  expect(await api(restarted).page('annotate', second)).toEqual({ id: 3 });
});

test.each(['accept', 'refuse', 'abandon'] as const)(
  'releases references and pins in order after %s while chat stays immediate',
  async (action) => {
    const { root, studio } = await fixture();
    const { page, worker, state } = api(studio);
    const selection = await createReference(studio);
    const { iteration } = await worker('plan', plan);
    await worker('activity', {
      iteration,
      worker: 'entity',
      file: 'design/keep.txt',
      state: 'running',
    });
    writeFileSync(join(root, 'design/keep.txt'), 'iteration changes\n');
    await worker('activity', {
      iteration,
      worker: 'entity',
      file: 'design/keep.txt',
      state: 'passed',
    });
    const working = await state();
    expect(working.iteration).toMatchObject({
      id: iteration,
      state: 'working',
      plan,
      activity: [{ worker: 'entity', file: 'design/keep.txt', state: 'passed' }],
    });
    expect(working.revision?.dirty).toBe(true);
    expect(working.warnings).not.toContainEqual(dirtyWarning);
    expect(await page('reference', { ...selection, comment: 'While working' })).toEqual({
      id: 1,
      queued: true,
    });
    expect((await state()).references[0]?.items[0]?.queued).toBe(true);
    expect(referenceLog(root)).toEqual([
      {
        type: 'queued',
        n: 1,
        at: expect.any(String),
        ...selection,
        ...referenceItem,
        platform: null,
        image: null,
        comment: 'While working',
      },
    ]);
    await worker('ready', { iteration, summary: 'Improve order' });
    const { iteration: ready, warnings } = await state();
    expect(ready?.snapshot).toMatch(/^[a-f0-9]{40,64}$/);
    expect(warnings).not.toContainEqual(dirtyWarning);
    await page('annotate', pin(root, 'order-1'));
    await page('chat', { text: 'While you work' });
    await page('annotate', pin(root, 'order-2'));
    expect(await page('reference', selection)).toEqual({ id: 2, queued: true });
    const queued = await state();
    expect(queued.annotations.map((pin) => pin.queued)).toEqual([true, true]);
    expect(queued.references[0]?.items[0]?.queued).toBe(true);
    expect(studio.bridge.store.events.map((event) => event.kind)).toEqual([
      'references-ready',
      'message',
    ]);
    expect(studio.bridge.store.events[1]?.iteration).toBe(iteration);
    if (action === 'accept') {
      writeFileSync(join(root, 'outside.txt'), 'outside staged\n');
      git(root, 'add', 'outside.txt');
    }
    studio.agentEnded();
    const decision =
      action === 'abandon' ? { iteration } : { iteration, snapshot: ready?.snapshot };
    expect(await page(`iteration/${action}`, decision)).toEqual({ applied: true });
    expect(await page(`iteration/${action}`, decision)).toEqual({ applied: false });
    expect(studio.bridge.store.events.map((event) => event.kind)).toEqual([
      'references-ready',
      'message',
      'iteration',
      'reference',
      'annotation',
      'annotation',
      'reference',
    ]);
    expect(studio.bridge.store.events[2]?.payload.outcome).toBe(
      { accept: 'accepted', refuse: 'refused', abandon: 'abandoned' }[action],
    );
    expect(studio.bridge.store.events.slice(4, 6).map((event) => event.payload.record)).toEqual([
      'order-1',
      'order-2',
    ]);
    expect(referenceLog(root).slice(2)).toEqual([
      { type: 'delivered', n: 1, at: expect.any(String) },
      { type: 'delivered', n: 2, at: expect.any(String) },
    ]);
    const released = await state();
    expect(released.annotations.map((pin) => pin.queued)).toEqual([false, false]);
    expect(released.references[0]?.items[0]?.queued).toBe(false);
    if (action === 'accept') {
      expect(git(root, 'show', '--format=%s', '--name-only', 'HEAD')).toBe(
        'design: Improve order\n\ndesign/keep.txt',
      );
      expect(git(root, 'diff', '--cached', '--name-only')).toBe('outside.txt');
    } else {
      expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('baseline\n');
    }
  },
);

test('plan reports dirty and busy, and baseline Commit and Discard use the dirty design list', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const path = join(root, 'design', 'new fixture.txt');
  writeFileSync(path, 'baseline candidate');
  const dirty = await postJson(studio.port, '/agent/plan', agent(studio), plan);
  expect(dirty.status).toBe(409);
  expect(JSON.parse(dirty.body).error.code).toBe('dirty');
  const blocked = await state();
  expect(blocked.warnings).toContainEqual(dirtyWarning);
  expect(blocked.dirtyDesign).toEqual({
    files: ['design/new fixture.txt'],
    canDiscard: true,
    iteration: null,
  });
  expect(await page('iteration/commit', { iteration: 27 })).toEqual({ applied: false });
  expect(await page('iteration/commit', { iteration: null })).toMatchObject({
    applied: true,
    commit: expect.any(String),
  });
  expect(git(root, 'log', '-1', '--format=%s')).toBe('design: baseline');
  const newPath = join(root, 'design', 'discard.txt');
  writeFileSync(newPath, 'discard');
  writeFileSync(path, 'discard edits');
  expect(await page('iteration/discard', { iteration: null })).toEqual({ applied: true });
  expect(existsSync(newPath)).toBe(false);
  expect(readFileSync(path, 'utf8')).toBe('baseline candidate');
  expect((await state()).dirtyDesign).toBeNull();
  expect(await worker('plan', plan)).toEqual({ iteration: 1 });
  const busy = await postJson(studio.port, '/agent/plan', agent(studio), plan);
  expect(busy.status).toBe(409);
  expect(JSON.parse(busy.body).error.code).toBe('busy');
  expect((await worker('hello')).iteration).toMatchObject({ id: 1, outcome: 'planned' });
});

test('the owner can Commit and Discard dirty design after the art director session ends', async () => {
  const { root, studio } = await fixture();
  const { page, state } = api(studio);
  studio.agentEnded();
  expect((await state()).agent.state).toBe('ended');

  const file = join(root, 'design/keep.txt');
  writeFileSync(file, 'new baseline\n');
  expect(await page('iteration/commit', { iteration: null })).toMatchObject({ applied: true });
  writeFileSync(file, 'draft\n');
  expect(await page('iteration/discard', { iteration: null })).toEqual({ applied: true });
  expect(readFileSync(file, 'utf8')).toBe('new baseline\n');
});

test('IA Accept commits and Direction Choose and Refuse retain the work and deliver answers', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  writeFileSync(join(root, '.git/info/exclude'), '/design/.render/\n');
  const ia = (await worker('plan', plan)).iteration;
  writeFileSync(join(root, 'design/IA.md'), '# Information architecture');
  const iaCard = (
    await worker('checkpoint', {
      iteration: ia,
      step: 'IA',
      artifacts: [{ label: 'IA', path: 'design/IA.md' }],
    })
  ).id;
  expect((await state()).chat).toMatchObject([
    { kind: 'checkpoint', checkpoint: { id: iaCard, active: true, step: 'IA' } },
  ]);
  const answer = { checkpoint: iaCard, action: 'accept', comment: 'Looks good' };
  expect(await page('checkpoint-answer', answer)).toEqual({ applied: true });
  expect(await page('checkpoint-answer', answer)).toEqual({ applied: false });
  expect(git(root, 'log', '-1', '--format=%s')).toBe('design: IA');

  const direction = (await worker('plan', plan)).iteration;
  const path = 'design/.render/direction-2/index.html';
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), '<title>Direction 2</title>');
  writeFileSync(join(root, 'design/keep.txt'), 'keep for revisions');
  const card = {
    iteration: direction,
    step: 'Direction',
    artifacts: [{ label: 'Direction 2', path }],
  };
  const id = (await worker('checkpoint', card)).id;
  const drawing = await http(studio.port, {
    path: `/draw/checkpoint/${id}/1`,
    headers: owner(studio),
  });
  expect(drawing.status).toBe(200);
  expect(drawing.body).toBe('<title>Direction 2</title>');
  expect(drawing.headers['content-security-policy']).toContain("default-src 'none'");
  expect(drawing.headers['content-security-policy']).toContain('sandbox');
  expect(await page('checkpoint-answer', { checkpoint: id, action: 'choose', choice: 2 })).toEqual({
    applied: true,
  });
  expect((await state()).iteration?.state).toBe('working');
  const revised = (await worker('checkpoint', card)).id;
  expect(
    await page('checkpoint-answer', {
      checkpoint: revised,
      action: 'refuse',
      comment: 'Make it lighter',
    }),
  ).toEqual({ applied: true });
  expect((await state()).iteration?.state).toBe('working');
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('keep for revisions');
  expect(
    studio.bridge.store.events
      .filter((event) => event.kind === 'checkpoint')
      .map((event) => event.payload),
  ).toMatchObject([
    { checkpoint: iaCard, step: 'IA', action: 'accept', comment: 'Looks good' },
    { checkpoint: id, step: 'Direction', action: 'choose', choice: 2 },
    { checkpoint: revised, step: 'Direction', action: 'refuse', comment: 'Make it lighter' },
  ]);
});

test('checkpoint selections deliver in order and leave the unanswered card in working', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const selection = await createReference(studio);
  const { iteration } = await worker('plan', plan);
  await page('annotate', pin(root));
  writeFileSync(join(root, 'design/IA.md'), '# Information architecture');
  const { id } = await worker('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path: 'design/IA.md' }],
  });
  expect((await state()).iteration?.outcome).toBe('ready');
  const requests = ['first', 'second'].map((comment) =>
    studio.bridge.reference({ ...selection, comment }),
  );
  expect(await Promise.all(requests)).toEqual([{ id: 1 }, { id: 2 }]);
  const revised = await state();
  expect(revised.iteration).toMatchObject({
    id: iteration,
    outcome: 'working',
    checkpoint: { id },
  });
  expect(revised.chat).toMatchObject([
    {
      kind: 'checkpoint',
      checkpoint: { id, step: 'IA', active: false, artifacts: [{ label: 'IA' }] },
    },
  ]);
  expect(revised.chat[0]).not.toHaveProperty('checkpoint.answer');
  expect(revised.annotations[0]?.queued).toBe(true);
  expect(revised.references[0]?.items[0]?.queued).toBe(false);
  expect(studio.bridge.store.events.map((event) => event.kind)).toEqual([
    'references-ready',
    'reference',
    'reference',
  ]);
  expect(studio.bridge.store.events.slice(1)).toMatchObject([
    { iteration, payload: { comment: 'first' } },
    { iteration, payload: { comment: 'second' } },
  ]);
});

test('answering a restored checkpoint removes Abandon while the session is active', async () => {
  const { root, studio } = await fixture();
  const { worker } = api(studio);
  const { iteration } = await worker('plan', plan);
  const path = 'design/IA.md';
  writeFileSync(join(root, path), '# Information architecture');
  const { id } = await worker('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path }],
  });
  await studio.close();

  const restarted = await start(root, { mode: 'inbox' });
  const { page, state } = api(restarted);
  expect((await state()).iteration).toMatchObject({
    id: iteration,
    state: 'ready',
    restored: true,
  });
  expect(
    await page('checkpoint-answer', { checkpoint: id, action: 'refuse', comment: 'Revise the IA' }),
  ).toEqual({ applied: true });
  const revised = (await state()).iteration;
  expect(revised).toMatchObject({ id: iteration, state: 'working' });
  expect(revised).not.toHaveProperty('restored');
  expect(await page('iteration/abandon', { iteration })).toEqual({ applied: false });
  expect(readFileSync(join(root, path), 'utf8')).toBe('# Information architecture');
});

test('delivers the reference when a changed checkpoint returns to working', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const selection = await createReference(studio);
  const { iteration } = await worker('plan', plan);
  const written = vi.spyOn(studio.bridge, 'designWritten');
  writeFileSync(join(root, 'design/IA.md'), '# Information architecture');
  // The watcher reports the write after its debounce. Landing after the branch move, it would
  // see the change first and put the iteration back to working, so the reference would queue.
  await vi.waitFor(() => expect(written).toHaveBeenCalled());
  await worker('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path: 'design/IA.md' }],
  });
  git(root, 'switch', '-qc', 'moved');
  const response = await postJson(studio.port, '/api/reference', owner(studio), selection);
  expect(response.status).toBe(200);
  expect(JSON.parse(response.body)).toEqual({ id: 1 });
  expect(studio.bridge.store.events).toMatchObject([
    { kind: 'references-ready' },
    { kind: 'iteration', payload: { outcome: 'changed-since-review' } },
    { kind: 'reference', iteration, payload: selection },
  ]);
  const snapshot = await state();
  expect(snapshot.iteration?.outcome).toBe('working');
  expect(snapshot.references[0]?.items[0]?.queued).toBe(false);
  expect(await page('iteration/abandon', { iteration })).toEqual({ applied: true });
  expect(studio.bridge.store.events.filter((event) => event.kind === 'reference')).toHaveLength(1);
});

test('keeps the reference queued when a failed revision leaves the checkpoint ready', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const selection = await createReference(studio);
  const { iteration } = await worker('plan', plan);
  writeFileSync(join(root, 'design/IA.md'), '# Information architecture');
  await worker('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path: 'design/IA.md' }],
  });
  const log = join(root, 'design/.studio/iterations.jsonl');
  const backup = `${log}.backup`;
  renameSync(log, backup);
  mkdirSync(log);
  try {
    expect(await page('reference', selection)).toEqual({ id: 1, queued: true });
    const snapshot = await state();
    expect(snapshot.iteration?.outcome).toBe('ready');
    expect(snapshot.references[0]?.items[0]?.queued).toBe(true);
    expect(referenceLog(root)).toMatchObject([{ ...selection, type: 'queued', n: 1 }]);
    expect(studio.bridge.store.events.map((event) => event.kind)).toEqual(['references-ready']);
  } finally {
    rmdirSync(log);
    renameSync(backup, log);
  }
});

test('accepts a queued reference when another answer revised the checkpoint first', async () => {
  const { root, studio } = await fixture();
  const { worker, state } = api(studio);
  const selection = await createReference(studio);
  const { iteration } = await worker('plan', plan);
  writeFileSync(join(root, 'design/IA.md'), '# Information architecture');
  const { id } = await worker('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path: 'design/IA.md' }],
  });
  const answer = studio.bridge.checkpointAnswer({
    checkpoint: id,
    action: 'refuse',
    comment: 'Revise the navigation',
  });
  const reference = studio.bridge.reference(selection);
  expect(await answer).toEqual({ applied: true });
  expect(await reference).toEqual({ id: 1, queued: true });
  expect((await state()).references[0]?.items[0]?.queued).toBe(true);
  expect(studio.bridge.store.events.map((event) => event.kind)).toEqual([
    'references-ready',
    'checkpoint',
  ]);
});

test('replays queued references after restart, protects old sets, and keeps missing items deliverable', async () => {
  const { root, studio } = await fixture();
  const { page, worker } = api(studio);
  const kept = await createReference(studio);
  const removed = await createReference(studio);
  const { iteration } = await worker('plan', plan);
  await page('reference', kept);
  await page('reference', removed);
  await page('annotate', pin(root, 'legacy'));
  await page('annotate', pin(root, 'timestamp tie'));
  await studio.close();

  const dir = join(root, 'design/.studio');
  const references = join(dir, 'references');
  const saved = JSON.parse(readFileSync(join(references, kept.set, 'set.json'), 'utf8'));
  for (let n = 3; n <= 22; n++) {
    const id = `s${n}`;
    mkdirSync(join(references, id));
    writeFileSync(join(references, id, 'set.json'), JSON.stringify({ ...saved, id }));
  }
  rmSync(join(references, removed.set), { recursive: true });
  const annotations = join(dir, 'annotations.jsonl');
  const [legacy, tied] = readFileSync(annotations, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  delete legacy.at;
  tied.at = referenceLog(root)[0].at;
  writeFileSync(annotations, `${JSON.stringify(legacy)}\n${JSON.stringify(tied)}\n`);

  const restarted = await start(root, { mode: 'inbox' });
  const resumed = api(restarted);
  const before = await resumed.state();
  expect(before.references).toHaveLength(21);
  expect(before.references.at(-1)).toMatchObject({ id: kept.set, items: [{ queued: true }] });
  expect(before.references.some(({ id }) => id === removed.set)).toBe(false);
  expect(before.iteration).toMatchObject({
    id: iteration,
    outcome: 'failed',
    summary: 'interrupted',
  });
  expect(restarted.bridge.store.events.at(-1)).toMatchObject({
    kind: 'resume',
    iteration,
    payload: { iteration, state: 'failed' },
  });
  const releaseFrom = restarted.bridge.store.events.length;
  expect(await resumed.page('iteration/abandon', { iteration })).toEqual({ applied: true });
  const released = restarted.bridge.store.events.slice(releaseFrom);
  expect(released.map(({ kind, payload }) => [kind, payload.record ?? payload.set])).toEqual([
    ['iteration', undefined],
    ['annotation', 'legacy'],
    ['annotation', 'timestamp tie'],
    ['reference', kept.set],
    ['reference', removed.set],
  ]);
  expect(released.at(-1)?.payload).toEqual({
    ...removed,
    ...referenceItem,
    platform: null,
    image: null,
  });
  expect((await resumed.state()).references.at(-1)?.items[0]?.queued).toBe(false);
});

test.each(['inbox', 'channel'] as const)(
  'sends one resume in %s, supersedes earlier resumes, and skips ended iterations',
  async (mode) => {
    const { root, studio } = await fixture();
    const { worker } = api(studio);
    const { iteration } = await worker('plan', plan);
    await worker('ready', { iteration, summary: 'Ready to review' });
    const old = studio.bridge.store.addEvent('resume', { iteration, state: 'ready' }, iteration);
    await studio.close();

    const restarted = await start(root, { mode });
    const resumed = api(restarted);
    const event = {
      id: old.id + 1,
      kind: 'resume',
      iteration,
      payload: { iteration, state: 'ready' },
    };
    if (mode === 'channel') {
      const stream = await sse(restarted.port, '/agent/stream', agent(restarted));
      try {
        await stream.wait((message) => message.event === 'event');
        expect(stream.messages.filter((message) => message.event === 'event')).toMatchObject([
          { data: event },
        ]);
      } finally {
        stream.close();
      }
    } else {
      const reply = await http(restarted.port, {
        path: '/agent/next?wait=0',
        headers: agent(restarted),
      });
      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toMatchObject(event);
      expect(await resumed.worker('hello')).toMatchObject({ pending: [event.id] });
    }
    expect(restarted.bridge.store.isAcked(old.id)).toBe(true);
    expect(restarted.bridge.store.events).toHaveLength(2);
    expect((await resumed.state()).iteration).toMatchObject({ id: iteration, restored: true });
    expect(await resumed.page('iteration/abandon', { iteration })).toEqual({ applied: true });
    await restarted.close();

    const ended = await start(root, { mode: 'inbox' });
    expect(await api(ended).worker('hello')).toMatchObject({ iteration: null });
    expect(ended.bridge.store.isAcked(event.id)).toBe(true);
    expect(ended.bridge.store.events.map(({ kind }) => kind)).toEqual([
      'resume',
      'resume',
      'iteration',
    ]);
  },
);

test('watcher advances a plan without a redraw and a state request detects a branch move', async () => {
  const { root, studio } = await fixture();
  const { page, worker, state } = api(studio);
  const stream = await sse(studio.port, '/api/stream', owner(studio));
  await stream.wait((message) => message.event === 'snapshot');
  const { iteration } = await worker('plan', plan);
  writeFileSync(join(root, 'design/keep.txt'), 'no redraw required');
  await stream.wait(
    (message) =>
      message.event === 'snapshot' && (message.data as Snapshot).iteration?.state === 'working',
  );
  await worker('ready', { iteration, summary: 'Review text' });
  git(root, 'switch', '-qc', 'another-branch');
  expect((await state()).iteration).toMatchObject({ state: 'working', baselineMoved: true });
  expect(studio.bridge.store.events).toContainEqual(
    expect.objectContaining({
      kind: 'iteration',
      iteration,
      payload: expect.objectContaining({ outcome: 'changed-since-review' }),
    }),
  );
  expect(await page('iteration/abandon', { iteration })).toEqual({ applied: true });
  expect(readFileSync(join(root, 'design/keep.txt'), 'utf8')).toBe('no redraw required');
  stream.close();
});

test('blocks every new owner POST without cookie or Origin, and agent POSTs without a bearer', async () => {
  const { studio } = await fixture();
  const { cookie, origin, ...json } = owner(studio);
  for (const route of [
    'annotate',
    'checkpoint-answer',
    ...['accept', 'refuse', 'retry', 'abandon', 'commit', 'discard'].map(
      (action) => `iteration/${action}`,
    ),
  ]) {
    expect((await postJson(studio.port, `/api/${route}`, { ...json, origin }, {})).status).toBe(
      401,
    );
    expect((await postJson(studio.port, `/api/${route}`, { ...json, cookie }, {})).status).toBe(
      403,
    );
    expect(
      (
        await postJson(
          studio.port,
          `/api/${route}`,
          { ...json, cookie, origin: 'https://other.invalid' },
          {},
        )
      ).status,
    ).toBe(403);
    expect((await postJson(studio.port, `/api/${route}`, agent(studio), {})).status).toBe(401);
  }
  for (const route of ['plan', 'ready', 'failed', 'activity', 'checkpoint']) {
    expect((await postJson(studio.port, `/agent/${route}`, owner(studio), {})).status).toBe(401);
    const invalid = await postJson(studio.port, `/agent/${route}`, agent(studio), {
      ignored: true,
    });
    expect(invalid.status).toBe(400);
    expect(JSON.parse(invalid.body).error.code).toBe('invalid-argument');
  }
});

test('rejects malformed pins and symlink artifacts, and rechecks artifacts before serving', async () => {
  const { root, studio } = await fixture();
  const { worker, state } = api(studio);
  for (const malformed of [
    { ...pin(root), extra: true },
    { ...pin(root), variant: ['wrong'] },
    { ...pin(root), width: 0 },
    { ...pin(root), revision: { head: 'not an object id', dirty: false } },
  ]) {
    expect((await postJson(studio.port, '/api/annotate', owner(studio), malformed)).status).toBe(
      400,
    );
  }
  const { iteration } = await worker('plan', plan);
  const path = join(root, 'design', 'IA.md');
  symlinkSync('../outside.txt', path);
  const offer = { iteration, step: 'IA', artifacts: [{ label: 'IA', path: 'design/IA.md' }] };
  const rejected = await postJson(studio.port, '/agent/checkpoint', agent(studio), offer);
  expect(rejected.status).toBe(400);
  expect(JSON.parse(rejected.body).error.code).toBe('invalid-artifact');
  renameSync(path, join(root, 'design', 'old-link'));
  writeFileSync(path, 'IA.md');
  const { id } = await worker('checkpoint', offer);
  renameSync(path, join(root, 'design', 'former-IA.md'));
  symlinkSync('../outside.txt', path);
  expect(
    (await http(studio.port, { path: `/draw/checkpoint/${id}/1`, headers: owner(studio) })).status,
  ).toBe(404);
  expect((await state()).chat).toMatchObject([{ checkpoint: { artifacts: [{ label: 'IA' }] } }]);
});

test('a failed events log leaves a durable queue and startup replays it exactly once', async () => {
  const { root, studio } = await fixture();
  const { page, worker } = api(studio);
  const { iteration } = await worker('plan', plan);
  await worker('ready', { iteration, summary: 'No Git mutation needed' });
  const snapshot = (await api(studio).state()).iteration?.snapshot;
  await page('annotate', pin(root));
  const events = join(root, 'design/.studio/events.jsonl');
  mkdirSync(events);
  const accept = await postJson(studio.port, '/api/iteration/accept', owner(studio), {
    iteration,
    snapshot,
  });
  expect(accept.status).toBe(500);
  expect(JSON.parse(accept.body).error.code).toBe('log');
  await studio.close();
  rmdirSync(events);
  const restarted = await start(root, { mode: 'inbox' });
  expect((await api(restarted).state()).annotations).toMatchObject([{ id: 1, queued: false }]);
  expect(restarted.bridge.store.events.map((event) => event.kind)).toEqual([
    'iteration',
    'annotation',
  ]);
});
