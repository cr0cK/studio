import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import type { DesignEvent } from './canvas.js';
import { cleanup, http, owner, type Reply, repo, type Sse, sse, start } from './test-support.js';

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

async function open(root: string) {
  const studio = await start(root, { agent: false });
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
    expect(await check(get(path), 500)).toContain('render worker');
    writeFileSync(component, source);
    await changed(feed, version);
    await draw('Original');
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
