import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Finding } from '@studio/core';
import { KitWorker } from '@studio/critic';
import { afterEach, expect, test, vi } from 'vitest';
import { Canvas, type DesignEvent } from './canvas.js';
import type { FindingsSnapshot } from './findings.js';
import * as iterationGit from './iteration-git.js';
import type { StartOptions } from './studio.js';
import {
  agent,
  cleanup,
  git,
  http,
  owner,
  postJson,
  type Reply,
  repo,
  type Sse,
  sse,
  start,
} from './test-support.js';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:";
const OVERVIEW = 'design/pages/home/overview.json';
const BUTTON = 'design/kit/web/Button.tsx';
const OVERVIEW_ITEMS = [
  'state:OVERVIEW',
  'state:OVERVIEW-EMPTY',
  'state:OVERVIEW-ERROR',
  'state:OVERVIEW-LOADING',
  'state:OVERVIEW-OFFLINE',
];

afterEach(cleanup);

function demo() {
  const root = repo();
  cpSync(new URL('../../core/fixtures/notes/design', import.meta.url), join(root, 'design'), {
    recursive: true,
  });
  return root;
}

async function open(root: string, options: Partial<StartOptions> = {}) {
  const studio = await start(root, {
    agent: false,
    ...(!options.entry && { checkRunner: async () => [] }),
    ...options,
  });
  const headers = owner(studio);
  return {
    studio,
    get: (path: string) => http(studio.port, { path, headers }),
    subscribe: async () => {
      const feed = await sse(studio.port, '/api/stream', headers);
      expect(await feed.wait(({ event }) => event === 'snapshot')).toBe(feed.messages[0]);
      return feed;
    },
  };
}

async function check(pending: Promise<Reply>, status: number) {
  const reply = await pending;
  expect(reply.status, reply.body.slice(0, 400)).toBe(status);
  expect(reply.headers['content-security-policy']).toBe(CSP);
  expect(reply.headers['x-frame-options']).toBe('SAMEORIGIN');
  return reply.body;
}

async function changed(feed: Sse, after = 0): Promise<DesignEvent> {
  const message = await feed.wait(
    ({ event, data }) => event === 'design' && (data as DesignEvent).version > after,
  );
  return message.data as DesignEvent;
}

test('the model and all drawing routes enforce GET, Host, cookie and the drawing CSP', async () => {
  const root = demo();
  const app = join(root, 'design/studio.json');
  let sample = readFileSync(app, 'utf8');
  sample = sample.replace('"viewports": {}', '"viewports": {"wide":{"width":1450,"height":920}}');
  writeFileSync(app, sample);
  const { get, studio } = await open(root);
  expect((await get('/')).headers['content-security-policy']).toContain("frame-src 'self'");
  const model = JSON.parse((await get('/api/model')).body);
  expect(model).toMatchObject({
    product: 'Notes',
    stage: 'pages',
    tree: {
      features: expect.arrayContaining([
        {
          name: 'home',
          pages: expect.arrayContaining([
            {
              id: 'overview',
              title: 'Overview',
              states: expect.arrayContaining([
                { id: 'OVERVIEW', label: 'Overview', viewports: [] },
              ]),
            },
          ]),
        },
      ]),
      kit: expect.arrayContaining([{ name: 'Button', hasExamples: false }]),
      entities: expect.arrayContaining([{ name: 'note', label: 'Note' }]),
      hasLayout: true,
    },
    viewports: { wide: { width: 1450, height: 920 } },
    errors: [],
  });
  const path = '/draw/state/OVERVIEW';
  await check(http(studio.port, { path }), 401);
  expect((await http(studio.port, { path: '/api/model' })).status).toBe(401);
  await check(
    http(studio.port, { path, headers: { ...owner(studio), host: 'elsewhere.test' } }),
    403,
  );
  await check(http(studio.port, { path, method: 'POST', headers: owner(studio) }), 405);
  expect(
    (await http(studio.port, { path: '/api/model', method: 'POST', headers: owner(studio) }))
      .status,
  ).toBe(405);
  const state = await check(get(`${path}?viewport=375&theme=dark`), 200);
  expect(state).toContain('data-studio-state="OVERVIEW"');
  expect(state).toContain('href="/draw/state/NOTES-LIST"');
  expect(state).toContain('studio-device');
  const layout = await check(get('/draw/layout?viewport=wide'), 200);
  expect(layout).toContain('href="/draw/state/NOTES-LIST"');
  expect(await check(get('/draw/kit/Dialog'), 200)).toContain('data-studio-component="Dialog"');
  expect(await check(get('/draw/entity/note'), 200)).toContain('Groceries-Groceries');
  expect(await check(get('/draw/entity/missing'), 404)).toContain('Nothing to draw');
  await check(get(`${path}?theme=purple`), 400);
});

test('write, atomic save and deletion report the affected states, including removed ones', async () => {
  const root = demo();
  const file = join(root, OVERVIEW);
  const original = readFileSync(file, 'utf8');
  const { get, subscribe } = await open(root);
  const feed = await subscribe();
  try {
    let version = JSON.parse((await get('/api/model')).body).version;
    writeFileSync(file, original.replace('"Overview"', '"Home"'));
    let event = await changed(feed, version);
    expect(event).toMatchObject({ items: OVERVIEW_ITEMS, errors: [] });
    version = event.version;

    writeFileSync(`${file}.tmp`, original.replace('"Overview"', '"Start"'));
    renameSync(`${file}.tmp`, file);
    event = await changed(feed, version);
    expect(event).toMatchObject({ items: OVERVIEW_ITEMS, errors: [] });
    expect((await get('/api/model')).body).toContain('"title":"Start"');
    version = event.version;

    writeFileSync(join(root, 'design/DESIGN.md'), 'A documentation-only change');
    writeFileSync(join(root, 'design/README.md'), 'Also documentation');
    mkdirSync(join(root, 'design/.render'), { recursive: true });
    writeFileSync(join(root, 'design/.render/drawing.html'), 'ignored');
    await delay(240);
    expect(JSON.parse((await get('/api/model')).body).version).toBe(version);

    rmSync(file);
    expect(await changed(feed, version)).toMatchObject({ items: OVERVIEW_ITEMS, errors: [] });
    await check(get('/draw/state/OVERVIEW'), 404);
  } finally {
    feed.close();
  }
});

test('publishes schema errors after the snapshot, preserves the last good drawing, and recovers', async () => {
  const root = demo();
  const file = join(root, OVERVIEW);
  const original = readFileSync(file, 'utf8');
  const { get, subscribe } = await open(root);
  const feed = await subscribe();
  const path = '/draw/state/OVERVIEW';
  try {
    const first = await check(get(path), 200);
    writeFileSync(file, '{invalid');
    const invalid = await changed(feed);
    expect(invalid).toMatchObject({
      items: [],
      errors: [{ file: OVERVIEW, message: expect.any(String) }],
    });
    expect(JSON.parse((await get('/api/model')).body).errors).toEqual(invalid.errors);
    expect(await check(get(path), 200)).toBe(first);
    writeFileSync(file, original.replace('Storage used', 'Space remaining'));
    expect(await changed(feed, invalid.version)).toMatchObject({
      items: OVERVIEW_ITEMS,
      errors: [],
    });
    expect(await check(get(path), 200)).toContain('Space remaining');
  } finally {
    feed.close();
  }
  writeFileSync(file, '{invalid');
  const broken = await open(root);
  const initial = await broken.subscribe();
  try {
    expect(await changed(initial)).toMatchObject({ items: [], errors: [{ file: OVERVIEW }] });
    expect(JSON.parse((await broken.get('/api/model')).body).product).toBeNull();
    await check(broken.get(path), 409);
  } finally {
    initial.close();
  }
});

test('reuses the worker for model and CSS edits, restarts for code, kit names and fonts, and recovers from a crash', async () => {
  const root = demo();
  const component = join(root, BUTTON);
  const source =
    'export default function Button(){ return <b data-kit={process.pid}>Original</b> }';
  writeFileSync(component, source);
  const { get, subscribe } = await open(root);
  const feed = await subscribe();
  const path = '/draw/kit/Button';
  const draw = async (label: string) => {
    const html = await check(get(path), 200);
    expect(html).toContain(label);
    const pid = Number(/data-kit="(\d+)"/.exec(html)?.[1]);
    expect(pid).toBeGreaterThan(0);
    return pid;
  };
  try {
    const initial = await draw('Original');
    const readVersion = async () => JSON.parse((await get('/api/model')).body).version;
    let version = await readVersion();
    const page = join(root, OVERVIEW);
    writeFileSync(page, readFileSync(page, 'utf8').replace('"Overview"', '"Home"'));
    version = (await changed(feed, version)).version;
    expect(await draw('Original')).toBe(initial);

    const css = join(root, 'design/kit/web/Button.css');
    writeFileSync(css, `${readFileSync(css, 'utf8')}\n.button { --edited: 1; }\n`);
    version = (await changed(feed, version)).version;
    expect(await check(get(path), 200)).toContain('--edited: 1');
    expect(await draw('Original')).toBe(initial);

    writeFileSync(component, source.replace('Original', 'Rebuilt'));
    version = (await changed(feed, version)).version;
    const rebuilt = await draw('Rebuilt');
    expect(rebuilt).not.toBe(initial);

    const label = join(root, 'design/kit/BadgeCopy.json');
    const entry = readFileSync(join(root, 'design/kit/Button.json'), 'utf8').replace(
      '"Button"',
      '"BadgeCopy"',
    );
    writeFileSync(label, entry);
    version = (await changed(feed, version)).version;
    const renamed = await draw('Rebuilt');
    expect(renamed).not.toBe(rebuilt);

    mkdirSync(join(root, 'design/fonts'), { recursive: true });
    const font = join(root, 'design/fonts/example.woff2');
    writeFileSync(font, 'fixture');
    version = (await changed(feed, version)).version;
    const withFont = await draw('Rebuilt');
    expect(withFont).not.toBe(renamed);
    const servedFont = await get('/api/design-font?path=example.woff2');
    expect(servedFont).toMatchObject({
      status: 200,
      body: 'fixture',
      headers: { 'content-type': 'font/woff2' },
    });

    writeFileSync(font, 'changed bytes');
    version = (await changed(feed, version)).version;
    expect(await draw('Rebuilt')).not.toBe(withFont);

    writeFileSync(component, 'export default function Button(){ process.exit(23) }');
    version = (await changed(feed, version)).version;
    const failure = await feed.wait(
      ({ event, data }) =>
        event === 'snapshot' &&
        (data as { findings: FindingsSnapshot }).findings.findings.some(
          ({ check, message }) => check === 'render' && message.includes('render worker'),
        ),
    );
    expect(JSON.parse((await get('/api/model')).body).errors).toEqual([]);
    expect(await check(get(path), 500)).toContain('render worker');
    writeFileSync(component, source);
    await changed(feed, version);
    await draw('Original');
    await feed.wait(
      (message) =>
        feed.messages.indexOf(message) > feed.messages.indexOf(failure) &&
        message.event === 'snapshot' &&
        (message.data as { findings: FindingsSnapshot }).findings.findings.every(
          ({ check }) => check !== 'render',
        ),
    );
  } finally {
    feed.close();
  }
});

test.each([1, 2])('a pending draw succeeds after %i kit worker restarts', async (restarts) => {
  const root = demo();
  const component = join(root, BUTTON);
  const marker = (attempt: number) => join(root, `render-entered-${attempt}`);
  // Keep each render in progress until the watcher retires that worker.
  const blocked = (attempt: number) => `export default function Button() {
    process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(marker(attempt))}, '');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    return <b>Retired worker</b>;
  }`;
  writeFileSync(component, blocked(1));
  const { get } = await open(root);
  const pending = get('/draw/kit/Button');
  for (let attempt = 1; attempt <= restarts; attempt++) {
    await expect.poll(() => existsSync(marker(attempt)), { timeout: 15_000 }).toBe(true);
    writeFileSync(
      component,
      attempt < restarts
        ? blocked(attempt + 1)
        : 'export default function Button() { return <b>Replacement worker</b> }',
    );
  }
  expect(await check(pending, 200)).toContain('Replacement worker');
});

test.each(['ts', 'mjs'])(
  'rebuilds the worker when an imported .%s file outside kit/web changes',
  async (extension) => {
    const root = demo();
    const shared = join(root, 'design/shared');
    mkdirSync(shared);
    const name = `label.${extension}`;
    const file = join(shared, name);
    writeFileSync(file, 'export const label = "Original helper"');
    writeFileSync(
      join(root, BUTTON),
      `import { label } from '../../shared/${name}';
     export default function Button() { return <b>{label}</b> }`,
    );
    const { get, subscribe } = await open(root);
    const feed = await subscribe();
    const path = '/draw/kit/Button';
    try {
      expect(await check(get(path), 200)).toContain('Original helper');
      writeFileSync(file, 'export const label = "Updated helper"');
      expect((await changed(feed)).errors).toEqual([]);
      expect(await check(get(path), 200)).toContain('Updated helper');
    } finally {
      feed.close();
    }
  },
);

test('an empty model draws its layout if present and closes its real watcher and connections', async () => {
  const root = demo();
  rmSync(join(root, 'design/pages'), { recursive: true });
  const count = () =>
    process.getActiveResourcesInfo().filter((type) => type === 'FSEventWrap').length;
  const before = count();
  const { get, studio, subscribe } = await open(root);
  expect(count()).toBeGreaterThan(before);
  const feed = await subscribe();
  expect(JSON.parse((await get('/api/model')).body).tree.features).toEqual([]);
  await check(get('/draw/layout'), 200);
  await check(get('/draw/state/OVERVIEW'), 404);
  rmSync(join(root, 'design/layout'), { recursive: true });
  const file = join(root, 'design/studio.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"pages"', '"ia"'));
  await changed(feed);
  expect(JSON.parse((await get('/api/model')).body)).toMatchObject({
    stage: 'ia',
    tree: { hasLayout: false },
    errors: [],
  });
  await check(get('/draw/layout'), 404);
  writeFileSync(file, '{invalid');
  await studio.close();
  await feed.closed;
  await expect.poll(count).toBe(before);
});

function committedDemo(): string {
  const root = demo();
  writeFileSync(join(root, 'design/.gitignore'), '/.studio/\n/.render/\n');
  git(root, 'add', 'design');
  git(root, 'commit', '-qm', 'demo');
  return root;
}

test('reports a file-system refresh failure as a render finding and clears it on recovery', async () => {
  const root = committedDemo();
  const { get } = await open(root);
  const path = '/draw/state/OVERVIEW';
  const original = await check(get(path), 200);
  const fonts = join(root, 'design/fonts');
  writeFileSync(fonts, 'a file where the renderer expects a directory');
  const findings = async () => JSON.parse((await get('/api/state')).body).findings.findings;
  await expect.poll(findings).toEqual([
    expect.objectContaining({
      check: 'render',
      severity: 'error',
      message: expect.stringContaining('ENOTDIR'),
    }),
  ]);
  expect(JSON.parse((await get('/api/model')).body).errors).toEqual([]);
  expect(await check(get(path), 200)).toBe(original);
  rmSync(fonts);
  await expect.poll(findings).toEqual([]);
});

function diagnostic(finding: Finding): string {
  const query = new URLSearchParams();
  for (const key of ['page', 'state', 'width', 'viewport', 'theme', 'fixture'] as const) {
    if (finding[key] !== undefined) query.set(key, String(finding[key]));
  }
  for (const node of finding.nodes ?? []) query.append('node', node);
  return `/draw/diagnostic?${query}`;
}

test('draws a 1280 diagnostic with the nodes reported by the real background quick check', async () => {
  const root = committedDemo();
  const css = join(root, 'design/kit/web/Progress.css');
  writeFileSync(
    css,
    `${readFileSync(css, 'utf8')}
@media (min-width: 1000px) { .progress { width: 1800px !important; min-width: 1800px; } }
`,
  );
  const entry = fileURLToPath(new URL('../../cli/dist/bin.js', import.meta.url));
  const { get, subscribe } = await open(root, { entry });
  const feed = await subscribe();
  try {
    const { data } = await feed.wait(
      ({ event, data }) =>
        event === 'snapshot' && (data as { findings: FindingsSnapshot }).findings.snapshot !== null,
      45_000,
    );
    const result = (data as { findings: FindingsSnapshot }).findings;
    expect(result.error).toBeUndefined();
    expect(result.outdated).toBe(false);
    const finding = result.findings.find(
      ({ check, page, state, width, nodes }) =>
        check === 'overflow' && page && state && width === 1280 && nodes?.length,
    );
    expect(finding, JSON.stringify(result.findings)).toBeDefined();
    if (!finding) throw new Error('Expected the desktop overflow');
    const html = await check(get(diagnostic(finding)), 200);
    expect(html).toContain(`<title>${finding.state}</title>`);
    expect(html).toMatch(/\[data-studio-node="[^"]+"\] \{ outline: 2px solid/);
    expect(html).not.toContain('<div class="studio-device-page">');
  } finally {
    feed.close();
  }
});

test('draws an injected 599 diagnostic with the long fixture, theme, critic height and outline', async () => {
  const root = committedDemo();
  writeFileSync(join(root, 'design/IA.md'), '# Work in progress');
  const finding: Finding = {
    check: 'overflow',
    severity: 'error',
    file: 'design/pages/notes/notes-list.json',
    message: 'Injected long text issue',
    page: 'notes-list',
    state: 'NOTES-LIST',
    width: 599,
    theme: 'dark',
    fixture: 'long',
    nodes: ['page'],
  };
  const { get, studio } = await open(root, { checkRunner: async () => [finding] });
  await expect
    .poll(async () => JSON.parse((await get('/api/state')).body).findings)
    .toMatchObject({ outdated: false, findings: [finding] });
  const path = diagnostic(finding);
  await check(http(studio.port, { path }), 401);
  await check(get(`${path}&theme=light`), 400);
  await check(get(`${path}&anything=1`), 400);
  await check(get(`${path}&viewport=1280`), 400);
  await check(get(path.replace('fixture=long', 'fixture=bad')), 400);
  await check(get(path.replace('NOTES-LIST', 'OVERVIEW')), 404);
  const html = await check(get(path), 200);
  expect(html).toContain('data-studio-theme="dark"');
  expect(html).toContain('Groceries-Groceries-Groceries-Groceries-Groceries');
  expect(html).toContain('[data-studio-node="page"] { outline:');
  expect(html).toMatch(/<[^>]+data-studio-node="page"/);
  expect(html).not.toContain('<div class="studio-device-page">');
  expect(html).toContain('min-height:812px');
});

test('checkpoint links serve IA as text and the FND direction sample in a sandbox', async () => {
  const root = committedDemo();
  const { studio, get } = await open(root, { agent: true });
  const call = async (tool: string, body: unknown) => {
    const result = await postJson(studio.port, `/agent/${tool}`, agent(studio), body);
    expect(result.status, result.body).toBe(200);
    return JSON.parse(result.body);
  };
  const { iteration } = await call('plan', {
    level: 'page',
    targets: ['notes-list'],
    reason: 'Checkpoint',
  });
  const markdown = '# IA\n<script>alert(1)</script>';
  writeFileSync(join(root, 'design/IA.md'), markdown);
  const { id } = await call('checkpoint', {
    iteration,
    step: 'IA',
    artifacts: [{ label: 'IA', path: 'design/IA.md' }],
  });
  const ia = await get(`/draw/checkpoint/${id}/1`);
  expect(ia).toMatchObject({
    status: 200,
    body: markdown,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
  const accepted = await postJson(studio.port, '/api/checkpoint-answer', owner(studio), {
    checkpoint: id,
    action: 'accept',
  });
  expect(accepted.status, accepted.body).toBe(200);
  const directionPlan = await call('plan', {
    level: 'page',
    targets: ['notes-list'],
    reason: 'Direction checkpoint',
  });
  const dir = join(root, 'design/.render/direction-2');
  mkdirSync(dir, { recursive: true });
  const sheet = 'design/.render/direction-2/index.html';
  writeFileSync(join(root, sheet), '<title>Contact sheet</title>');
  const sample = join(dir, 'NOTES-LIST.light.1280.html');
  writeFileSync(sample, '<title>Sample</title><style>:root{--accent:#123456}</style>');
  await call('checkpoint', {
    iteration: directionPlan.iteration,
    step: 'Direction',
    artifacts: [{ label: 'Blue', path: sheet }],
  });
  const snapshot = JSON.parse((await get('/api/state')).body);
  expect(snapshot.chat).toContainEqual(
    expect.objectContaining({
      checkpoint: expect.objectContaining({
        artifacts: [{ label: 'Blue', path: sheet, choice: 2, href: '/draw/direction/2' }],
      }),
    }),
  );
  const direction = await get('/draw/direction/2');
  expect(direction.status).toBe(200);
  expect(direction.body).toContain('--accent:#123456');
  expect(direction.headers['content-security-policy']).toContain("default-src 'none'");
  expect(direction.headers['content-security-policy']).toContain('sandbox allow-same-origin');
  expect((await get('/draw/direction/2?other=1')).status).toBe(400);
  rmSync(sample);
  symlinkSync(join(root, 'design/IA.md'), sample);
  expect((await get('/draw/direction/2')).status).toBe(404);
});

test('iteration drawings carry the immutable before and after trees for the current review', async () => {
  const root = demo();
  git(root, 'add', '--', 'design');
  git(root, 'commit', '-qm', 'initial');
  const baseline = git(root, 'rev-parse', 'HEAD:design');
  const { get, studio } = await open(root, { agent: true, mode: 'inbox' });
  const plan = await postJson(studio.port, '/agent/plan', agent(studio), {
    level: 'page',
    targets: ['overview'],
    reason: 'Update the overview',
  });
  expect(plan.status, plan.body).toBe(200);
  const { iteration } = JSON.parse(plan.body);
  const file = join(root, OVERVIEW);
  const original = readFileSync(file, 'utf8');
  writeFileSync(file, original.replace('Storage used', 'Space remaining'));
  const done = await postJson(studio.port, '/agent/ready', agent(studio), {
    iteration,
    summary: 'Updated overview',
  });
  expect(done.status, done.body).toBe(200);
  const { snapshot } = JSON.parse((await get('/api/state')).body).iteration;
  expect(snapshot).not.toBe(baseline);
  const query = new URLSearchParams({ iteration: String(iteration), snapshot });
  const manifest = await get(`/api/iteration/review?${query}`);
  expect(manifest.status, manifest.body).toBe(200);
  expect(JSON.parse(manifest.body)).toMatchObject({
    snapshot,
    states: expect.arrayContaining([{ id: 'OVERVIEW', label: 'Overview' }]),
  });

  const draw = (side: string, hash = snapshot) =>
    get(`/draw/iteration/${iteration}/${side}/state%3AOVERVIEW?snapshot=${hash}&viewport=375`);
  const [before, after] = await Promise.all([
    check(draw('before'), 200),
    check(draw('after'), 200),
  ]);
  expect(before).toContain(`<meta name="studio-snapshot" content="${baseline}">`);
  expect(before).toContain('Storage used');
  expect(after).toContain(`<meta name="studio-snapshot" content="${snapshot}">`);
  expect(after).toContain('Space remaining');
  await check(draw('after', baseline), 409);
  expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  expect(readFileSync(file, 'utf8')).toContain('Space remaining');
  await studio.close();
  expect(readFileSync(file, 'utf8')).toContain('Space remaining');
});

async function openReview() {
  const root = committedDemo();
  const { get, studio } = await open(root, { agent: true, mode: 'inbox' });
  const plan = await postJson(studio.port, '/agent/plan', agent(studio), {
    level: 'page',
    targets: ['overview'],
    reason: 'Update the overview',
  });
  expect(plan.status, plan.body).toBe(200);
  const { iteration } = JSON.parse(plan.body);
  const file = join(root, OVERVIEW);
  writeFileSync(file, readFileSync(file, 'utf8').replace('Storage used', 'Space remaining'));
  mkdirSync(join(root, 'design/fonts'));
  writeFileSync(join(root, 'design/fonts/review.woff2'), 'review font bytes');
  const done = await postJson(studio.port, '/agent/ready', agent(studio), {
    iteration,
    summary: 'Updated overview',
  });
  expect(done.status, done.body).toBe(200);
  const { snapshot } = JSON.parse((await get('/api/state')).body).iteration;
  const draw = (side: string) =>
    get(`/draw/iteration/${iteration}/${side}/state%3AOVERVIEW?snapshot=${snapshot}`);
  return { get, studio, iteration, snapshot, draw };
}

test('returns 409 when a review is retired while its designs are loading', async () => {
  const { studio, iteration, snapshot, draw } = await openReview();
  let resume: () => void = () => undefined;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const extract = iterationGit.extractDesign;
  const load = vi.spyOn(iterationGit, 'extractDesign').mockImplementation(async (...args) => {
    await paused;
    return extract(...args);
  });
  const pending = draw('after');
  try {
    await expect.poll(() => load.mock.calls.length).toBe(2);
    const result = await postJson(studio.port, '/api/iteration/accept', owner(studio), {
      iteration,
      snapshot,
    });
    expect(result.status, result.body).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ applied: true });
    resume();
    expect(await check(pending, 409)).toContain('The review changed');
  } finally {
    resume();
    await pending.catch(() => undefined);
    load.mockRestore();
  }
});

test.each(['resolves', 'rejects'])(
  'returns 409 for the review manifest and font when a retired load %s',
  async (loadOutcome) => {
    const { get, studio, iteration, snapshot } = await openReview();
    const query = new URLSearchParams({ iteration: String(iteration), snapshot });
    const paths = [
      `/api/iteration/review?${query}`,
      `/api/design-font?${query}&side=after&path=review.woff2`,
    ];
    let resume: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const extract = iterationGit.extractDesign;
    const load = vi.spyOn(iterationGit, 'extractDesign').mockImplementation(async (...args) => {
      await paused;
      const [root, source, destination, options] = args;
      // Simulate extraction completing even after the caller has aborted it.
      return extract(root, source, destination, loadOutcome === 'resolves' ? {} : options);
    });
    const states = vi.spyOn(Canvas.prototype, 'reviewStates');
    const font = vi.spyOn(Canvas.prototype, 'reviewFont');
    const pending = Promise.all(paths.map(get));
    try {
      await expect
        .poll(() => [load.mock.calls.length, states.mock.calls.length, font.mock.calls.length])
        .toEqual([2, 1, 1]);
      const result = await postJson(studio.port, '/api/iteration/accept', owner(studio), {
        iteration,
        snapshot,
      });
      expect(result.status, result.body).toBe(200);
      expect(JSON.parse(result.body)).toEqual({ applied: true });
      resume();
      const inFlight = await pending;
      const late = await Promise.all(paths.map(get));
      const responses = [...inFlight, ...late].map(({ status, body }) => ({ status, body }));
      expect(responses).toEqual(
        Array.from({ length: 4 }, () => ({
          status: 409,
          body: JSON.stringify({
            error: { code: 'changed-since-review', message: 'The review changed' },
          }),
        })),
      );
    } finally {
      resume();
      await pending.catch(() => undefined);
      font.mockRestore();
      states.mockRestore();
      load.mockRestore();
    }
  },
);

test('returns 500 for a render failure while the review stays current', async () => {
  const { draw } = await openReview();
  const render = vi.spyOn(KitWorker.prototype, 'render');
  try {
    render.mockRejectedValueOnce(new Error('injected render failure'));
    expect(await check(draw('after'), 500)).toContain('Could not draw: injected render failure');
    await check(draw('after'), 200);
  } finally {
    render.mockRestore();
  }
});

test('returns 409 for review requests after the canvas closes', async () => {
  const canvas = new Canvas(repo(), () => undefined);
  await canvas.close();
  const record = {
    id: 1,
    request: 'New design',
    annotations: [],
    branch: null,
    baseline: null,
    feature: null,
    started: '2026-01-01T00:00:00Z',
    ready: '2026-01-01T00:00:01Z',
    summary: 'New design',
    snapshot: null,
    outcome: 'ready' as const,
    ended: null,
  };
  const drawing = await canvas.drawReview(
    record,
    'before',
    'empty',
    new URL('http://localhost/draw/iteration/1/before/empty?snapshot='),
  );
  expect(drawing).toEqual({ status: 409, html: 'The review changed' });
  const retired = { status: 409, code: 'changed-since-review', message: 'The review changed' };
  await expect(canvas.reviewStates(record)).rejects.toMatchObject(retired);
  await expect(canvas.reviewFont(record, 'before', 'review.woff2')).rejects.toMatchObject(retired);
});

test('discards a successful render that resolves after its review is retired', async () => {
  const { get, studio, iteration, snapshot, draw } = await openReview();
  let resume: () => void = () => undefined;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const render = vi.spyOn(KitWorker.prototype, 'render').mockImplementationOnce(async () => {
    await paused;
    return { html: '<head></head><p>Retired drawing</p>', failures: [], origins: {} };
  });
  const close = vi.spyOn(KitWorker.prototype, 'close');
  const pending = draw('after');
  try {
    await expect.poll(() => render.mock.calls.length).toBe(1);
    const result = await postJson(studio.port, '/api/iteration/refuse', owner(studio), {
      iteration,
      snapshot,
    });
    expect(result.status, result.body).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ applied: true });
    expect(close.mock.contexts).toContain(render.mock.contexts[0]);
    const retiredState = JSON.parse((await get('/api/state')).body);
    expect(studio.bridge.reviewIteration()).toBeUndefined();
    resume();
    expect(await check(pending, 409)).toContain('The review changed');
    await check(draw('after'), 409);
    expect(render).toHaveBeenCalledTimes(1);
    const state = JSON.parse((await get('/api/state')).body);
    expect(state.iteration).toEqual(retiredState.iteration);
    expect(state.recentIterations).toEqual(retiredState.recentIterations);
    expect(state.findings.findings).toEqual(retiredState.findings.findings);
  } finally {
    resume();
    await pending.catch(() => undefined);
    close.mockRestore();
    render.mockRestore();
  }
});

test.each(['accept', 'refuse', 'abandon'])(
  'closes both review workers and returns 409 for a pending drawing after %s',
  async (action) => {
    const { get, studio, iteration, snapshot, draw } = await openReview();

    const render = vi.spyOn(KitWorker.prototype, 'render');
    const close = vi.spyOn(KitWorker.prototype, 'close');
    const startWorker = KitWorker.prototype.start;
    const startRender = vi.spyOn(KitWorker.prototype, 'start');
    let resume: () => void = () => undefined;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let pending: Promise<Reply> | undefined;
    try {
      await Promise.all([check(draw('before'), 200), check(draw('after'), 200)]);
      const workers = [...new Set(render.mock.contexts)];
      expect(workers).toHaveLength(2);
      const closedWorkers = () => workers.filter((worker) => close.mock.contexts.includes(worker));
      expect(closedWorkers()).toHaveLength(0);

      startRender.mockClear().mockImplementationOnce(async function (this: KitWorker) {
        await paused;
        return startWorker.call(this);
      });
      pending = draw('after');
      await expect.poll(() => startRender.mock.calls.length).toBe(1);
      if (action === 'abandon') studio.agentEnded();
      const result = await postJson(studio.port, `/api/iteration/${action}`, owner(studio), {
        iteration,
        ...(action !== 'abandon' && { snapshot }),
      });
      expect(result.status, result.body).toBe(200);
      expect(JSON.parse(result.body)).toEqual({ applied: true });
      await expect.poll(() => closedWorkers().length).toBe(2);
      resume();
      expect(await check(pending, 409)).toContain('The review changed');
      expect((await get('/api/state')).status).toBe(200);
    } finally {
      resume();
      await pending?.catch(() => undefined);
      startRender.mockRestore();
      render.mockRestore();
      close.mockRestore();
    }
  },
);
