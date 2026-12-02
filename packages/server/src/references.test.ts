import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError } from './arguments.js';
import { type downloadImage, MAX_IMAGE_BYTES } from './reference-download.js';
import { References } from './references.js';

const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
const jpeg = Buffer.from('ffd8ffe00000', 'hex');
const webp = Buffer.from('524946460800000057454250', 'hex');
const success = { ok: true, bytes: png, type: 'image/png' } as const;
const input = { title: 'Search', app: 'Example', sourceUrl: 'https://example.test/search' };
const withImage = { ...input, imageUrl: 'https://images.test/search.png' };
type DownloadResult = Awaited<ReturnType<typeof downloadImage>>;

let root: string;
let studioDir: string;
let referencesDir: string;
let opened: References[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'studio-references-'));
  studioDir = join(root, 'design', '.studio');
  referencesDir = join(studioDir, 'references');
  opened = [];
});

afterEach(async () => {
  await Promise.all(opened.map((refs) => refs.close()));
  rmSync(root, { force: true, recursive: true });
});

function open(options?: ConstructorParameters<typeof References>[1]): References {
  const refs = new References(studioDir, options);
  opened.push(refs);
  return refs;
}

function seed(id: string): void {
  const dir = join(referencesDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'set.json'),
    JSON.stringify({
      id,
      query: 'search',
      at: '2026-12-02T00:00:00.000Z',
      items: [{ ...input, id: 'i1', platform: null, image: null, error: 'no image' }],
    }),
  );
}

test('allocates increasing ids, persists failures and reads sets from memory', async () => {
  const download = vi
    .fn<typeof downloadImage>()
    .mockResolvedValue({ ok: false, error: 'http 404' });
  const refs = open({ download });
  expect(refs.create('search', [withImage, { ...input, platform: 'web' }])).toEqual({ id: 's1' });
  expect(refs.create('checkout', [input])).toEqual({ id: 's2' });
  await vi.waitFor(() => expect(refs.list().map(({ id }) => id)).toEqual(['s2', 's1']));
  await refs.close();

  const restarted = open();
  const stored = JSON.parse(readFileSync(join(referencesDir, 's1', 'set.json'), 'utf8'));
  expect(restarted.get('s1')).toEqual(stored);
  expect(stored).toEqual({
    id: 's1',
    query: 'search',
    at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    items: [
      { ...input, id: 'i1', platform: null, image: null, error: 'http 404' },
      { ...input, id: 'i2', platform: 'web', image: null, error: 'no image' },
    ],
  });
  rmSync(join(referencesDir, 's1', 'set.json'));
  expect(restarted.list().map(({ id }) => id)).toEqual(['s2', 's1']);
  expect(restarted.item('s1', 'i1')).toEqual(stored.items[0]);
  expect(restarted.create('search', [input])).toEqual({ id: 's3' });
});

test.each([
  ['0 items', 'search', []],
  ['13 items', 'search', Array.from({ length: 13 }, () => input)],
  ['an HTTP source', 'search', [{ ...input, sourceUrl: 'http://example.test' }]],
  ['an invalid source', 'search', [{ ...input, sourceUrl: 'example.test' }]],
  ['an invalid image URL after a valid item', 'search', [withImage, { ...input, imageUrl: './x' }]],
  ['an empty title', 'search', [{ ...input, title: '  ' }]],
  ['a long title', 'search', [{ ...input, title: 'x'.repeat(301) }]],
  ['a long app', 'search', [{ ...input, app: 'x'.repeat(201) }]],
  ['a long query', 'x'.repeat(501), [input]],
  ['a long image URL', 'search', [{ ...input, imageUrl: `https://x/${'x'.repeat(4096)}` }]],
  ['a long source URL', 'search', [{ ...input, sourceUrl: `https://x/${'x'.repeat(4096)}` }]],
])('refuses %s before reserving an id or writing anything', async (_, query, items) => {
  const download = vi.fn<typeof downloadImage>();
  const refs = open({ download });
  let failure: unknown;
  try {
    refs.create(query, items);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ code: 'invalid-argument' });
  expect(download).not.toHaveBeenCalled();
  expect(existsSync(referencesDir)).toBe(false);
  expect(refs.create('valid', [input])).toEqual({ id: 's1' });
  await vi.waitFor(() => expect(refs.get('s1')).toBeDefined());
  expect(readdirSync(referencesDir)).toEqual(['s1']);
});

test('returns immediately and publishes once all items settle', async () => {
  let finish!: (result: DownloadResult) => void;
  const download = vi.fn<typeof downloadImage>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const onReady = vi.fn();
  const refs = open({ download, onReady });
  const metadata = join(referencesDir, 's1', 'set.json');
  expect(refs.create('search', [withImage, input])).toEqual({ id: 's1' });
  expect(readdirSync(referencesDir)).toEqual(['s1']);
  expect(download).not.toHaveBeenCalled();
  try {
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(existsSync(metadata)).toBe(false);
    expect(refs.list()).toEqual([]);
    expect(onReady).not.toHaveBeenCalled();
  } finally {
    finish?.(success);
  }
  await vi.waitFor(() => expect(onReady.mock.calls).toEqual([[{ set: 's1', ok: 1, failed: 1 }]]));
  await refs.close();
  expect(readdirSync(join(referencesDir, 's1')).sort()).toEqual(['i1.png', 'set.json']);
  expect(JSON.parse(readFileSync(metadata, 'utf8'))).toEqual(refs.get('s1'));
  expect(onReady).toHaveBeenCalledOnce();
});

test('preserves a reserved id across restart before background work starts', async () => {
  const download = vi.fn<typeof downloadImage>();
  const refs = open({ download });
  expect(refs.create('search', [withImage])).toEqual({ id: 's1' });
  await refs.close();
  expect(download).not.toHaveBeenCalled();
  expect(readdirSync(join(referencesDir, 's1'))).toEqual([]);

  const restarted = open();
  expect(restarted.list()).toEqual([]);
  expect(existsSync(join(referencesDir, 's1'))).toBe(false);
  expect(restarted.create('search', [input])).toEqual({ id: 's2' });
});

test('publishes when every image failed, including non-HTTPS images and thrown errors', async () => {
  const download = vi
    .fn<typeof downloadImage>()
    .mockResolvedValueOnce({ ok: false, error: 'not https' })
    .mockRejectedValueOnce(new Error('download interrupted'));
  const onReady = vi.fn();
  const refs = open({ download, onReady });
  const imageUrl = 'http://images.test/search.png';
  expect(refs.create('search', [{ ...withImage, imageUrl }, withImage, input])).toEqual({
    id: 's1',
  });
  await vi.waitFor(() => expect(onReady.mock.calls).toEqual([[{ set: 's1', ok: 0, failed: 3 }]]));
  expect(download).toHaveBeenNthCalledWith(1, imageUrl, { signal: expect.any(AbortSignal) });
  expect(refs.get('s1')?.items.map(({ image, error }) => [image, error])).toEqual([
    [null, 'not https'],
    [null, 'download interrupted'],
    [null, 'no image'],
  ]);
  expect(readdirSync(join(referencesDir, 's1'))).toEqual(['set.json']);
});

test('runs at most four downloads at once across overlapping calls', async () => {
  let active = 0;
  let peak = 0;
  const releases: (() => void)[] = [];
  const download = vi.fn<typeof downloadImage>().mockImplementation(async (_url, options) => {
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise<void>((done) => {
        releases.push(done);
        options?.signal?.addEventListener('abort', () => done(), { once: true });
      });
      return success;
    } finally {
      active--;
    }
  });
  const refs = open({ download });
  refs.create(
    'search',
    Array.from({ length: 12 }, () => withImage),
  );
  refs.create('another search', [withImage]);
  await vi.waitFor(() => expect(releases).toHaveLength(4));
  expect(peak).toBe(4);
  for (let index = 0; index < 13; index++) {
    await vi.waitFor(() => expect(releases[index]).toBeDefined());
    releases[index]?.();
  }
  await vi.waitFor(() => expect(refs.list()).toHaveLength(2));
  expect(peak).toBe(4);
  expect(refs.get('s1')?.items.map(({ id }) => id)).toEqual(
    Array.from({ length: 12 }, (_, index) => `i${index + 1}`),
  );
});

test('removes incomplete sets and preserves their ids across successive restarts', async () => {
  const incomplete = join(referencesDir, 's91');
  const corrupt = join(referencesDir, 's94');
  seed('s1');
  mkdirSync(incomplete);
  writeFileSync(join(incomplete, 'i1.png'), png);
  mkdirSync(corrupt);
  writeFileSync(join(corrupt, 'set.json'), 'garbage');
  const first = open({ protectedSets: () => new Set(['s94']) });
  expect(first.list().map(({ id }) => id)).toEqual(['s1']);
  expect(existsSync(incomplete)).toBe(false);
  expect(existsSync(corrupt)).toBe(false);
  await first.close();
  const again = open();
  expect(again.create('search', [input])).toEqual({ id: 's95' });
  await vi.waitFor(() => expect(again.get('s95')).toBeDefined());
});

test.each([{ protectedIds: [] }, { protectedIds: ['s1'] }])(
  'keeps the newest 20 sets by numeric id plus protected sets $protectedIds',
  ({ protectedIds }) => {
    for (let id = 1; id <= 22; id++) seed(`s${id}`);
    const unmatchedDir = join(referencesDir, 's00');
    mkdirSync(unmatchedDir);
    writeFileSync(join(referencesDir, 'notes'), 'keep me');
    const refs = open({ protectedSets: () => new Set(protectedIds) });
    const newest = Array.from({ length: 20 }, (_, index) => `s${22 - index}`);
    expect(refs.list().map(({ id }) => id)).toEqual([...newest, ...protectedIds]);
    expect(readdirSync(referencesDir).sort()).toEqual(
      [...newest, ...protectedIds, 's00', 'notes'].sort(),
    );
  },
);

test('ignores a symlinked set without following it, even when it occupies the next id', async () => {
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'marker'), 'keep me');
  mkdirSync(referencesDir, { recursive: true });
  symlinkSync(outside, join(referencesDir, 's1'));
  symlinkSync(outside, join(referencesDir, 's42'));
  const refs = open();
  expect(refs.list()).toEqual([]);
  expect(refs.create('search', [input])).toEqual({ id: 's2' });
  await vi.waitFor(() => expect(refs.get('s2')).toBeDefined());
  expect(lstatSync(join(referencesDir, 's1')).isSymbolicLink()).toBe(true);
  expect(lstatSync(join(referencesDir, 's42')).isSymbolicLink()).toBe(true);
  expect(readdirSync(outside)).toEqual(['marker']);
});

test('refuses a symlinked references directory', () => {
  const outside = join(root, 'outside');
  mkdirSync(join(outside, 's1'), { recursive: true });
  mkdirSync(studioDir, { recursive: true });
  symlinkSync(outside, referencesDir);
  expect(() => open()).toThrow('not a real directory');
  expect(readdirSync(outside)).toEqual(['s1']);
});

test('never writes through a set directory replaced by a symlink during a download', async () => {
  const outside = join(root, 'outside');
  mkdirSync(outside);
  const onReady = vi.fn();
  const refs = open({
    onReady,
    download: async () => {
      const dir = join(referencesDir, 's1');
      renameSync(dir, join(referencesDir, 'displaced'));
      symlinkSync(outside, dir);
      return success;
    },
  });
  refs.create('search', [withImage]);
  await vi.waitFor(() => expect(onReady.mock.calls).toEqual([[{ set: 's1', ok: 0, failed: 1 }]]));
  await refs.close();
  expect(lstatSync(join(referencesDir, 's1')).isSymbolicLink()).toBe(true);
  expect(refs.list()).toEqual([]);
  expect(onReady).toHaveBeenCalledOnce();
  expect(readdirSync(outside)).toEqual([]);
});

test('publishes the set with an item error when one image cannot be written', async () => {
  const onReady = vi.fn();
  const refs = open({ onReady, download: async () => success });
  refs.create('search', [withImage, withImage]);
  const dir = join(referencesDir, 's1');
  mkdirSync(join(dir, 'i1.png'));
  await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
  await refs.close();
  expect(onReady).toHaveBeenCalledWith({ set: 's1', ok: 1, failed: 1 });
  const saved = JSON.parse(readFileSync(join(dir, 'set.json'), 'utf8'));
  expect(saved).toMatchObject({
    id: 's1',
    items: [
      { id: 'i1', image: null, error: 'could not save image' },
      { id: 'i2', image: 'i2.png', error: null },
    ],
  });
  expect(refs.get('s1')).toEqual(saved);
  expect(open().get('s1')).toEqual(saved);
  expect(readFileSync(join(dir, 'i2.png'))).toEqual(png);
});

test('never writes through a symlink at the metadata staging path', async () => {
  const outside = join(root, 'outside');
  writeFileSync(outside, 'keep me');
  const onReady = vi.fn();
  const download = vi.fn<typeof downloadImage>().mockImplementation(async () => {
    symlinkSync(outside, join(referencesDir, 's1', 'set.json.tmp'));
    return success;
  });
  const refs = open({ download, onReady });
  refs.create('search', [withImage]);
  await vi.waitFor(() => expect(onReady.mock.calls).toEqual([[{ set: 's1', ok: 0, failed: 1 }]]));
  await refs.close();
  expect(existsSync(join(referencesDir, 's1', 'i1.png'))).toBe(true);
  expect(existsSync(join(referencesDir, 's1', 'set.json'))).toBe(false);
  expect(onReady).toHaveBeenCalledOnce();
  expect(refs.list()).toEqual([]);
  expect(readFileSync(outside, 'utf8')).toBe('keep me');
});

test('close aborts active downloads, waits for them and leaves no published set', async () => {
  let signal: AbortSignal | undefined;
  let aborts = 0;
  let finish!: (result: DownloadResult) => void;
  const download = vi.fn<typeof downloadImage>().mockImplementation((_url, options) => {
    signal = options?.signal;
    return new Promise((resolve) => {
      finish = resolve;
      signal?.addEventListener('abort', () => aborts++, { once: true });
    });
  });
  const onReady = vi.fn();
  const refs = open({ download, onReady, concurrency: 1 });
  refs.create('search', [withImage, withImage]);
  let closed = false;
  let closing: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    closing = refs.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(signal?.aborted).toBe(true);
    expect(aborts).toBe(1);
    expect(closed).toBe(false);
  } finally {
    finish?.(success);
  }
  await closing;
  const interrupted = join(referencesDir, 's1');
  expect(download).toHaveBeenCalledOnce();
  expect(readdirSync(interrupted)).toEqual([]);
  expect(onReady).not.toHaveBeenCalled();
  expect(refs.list()).toEqual([]);
  const restarted = open();
  expect(restarted.list()).toEqual([]);
  expect(existsSync(interrupted)).toBe(false);
});

test('serves image bytes by signature and returns a repo-relative image path', async () => {
  const download = vi
    .fn<typeof downloadImage>()
    .mockResolvedValueOnce(success)
    .mockResolvedValueOnce({ ok: true, bytes: jpeg, type: 'image/png' })
    .mockResolvedValueOnce({ ok: true, bytes: webp, type: 'image/webp' });
  const refs = open({ download });
  refs.create('search', [withImage, withImage, withImage, input]);
  await vi.waitFor(() => expect(refs.get('s1')).toBeDefined());
  expect(refs.image('s1', 'i1')).toEqual({ data: png, type: 'image/png' });
  expect(refs.image('s1', 'i2')).toEqual({ data: jpeg, type: 'image/jpeg' });
  expect(refs.image('s1', 'i3')).toEqual({ data: webp, type: 'image/webp' });
  expect(refs.imagePath('s1', 'i2')).toBe('design/.studio/references/s1/i2.jpg');
  const image = join(referencesDir, 's1', 'i1.png');
  writeFileSync(image, jpeg);
  expect(refs.image('s1', 'i1')).toEqual({ data: jpeg, type: 'image/jpeg' });
  for (const [set, id] of [
    ['s2', 'i1'],
    ['s1', 'i13'],
    ['s1', 'i4'],
    ['../x', 'i1'],
    ['s1/../s2', 'i1'],
    ['s1', '../x'],
  ] as const) {
    expect(refs.image(set, id)).toBeUndefined();
    expect(refs.imagePath(set, id)).toBeUndefined();
  }
  truncateSync(image, MAX_IMAGE_BYTES + 1);
  expect(refs.image('s1', 'i1')).toBeUndefined();
  rmSync(image);
  symlinkSync(join(referencesDir, 's1', 'i2.jpg'), image);
  expect(refs.image('s1', 'i1')).toBeUndefined();
  expect(refs.imagePath('s1', 'i1')).toBeUndefined();
});
