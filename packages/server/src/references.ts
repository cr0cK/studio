import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, posix } from 'node:path';
import { ApiError, fields, object, text } from './arguments.js';
import { downloadImage, imageType, MAX_IMAGE_BYTES, mapLimit } from './reference-download.js';

export const referenceSetId = /^s[1-9]\d*$/;
export const referenceItemId = /^i([1-9]|1[0-2])$/;
const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

type ReferenceInput = {
  title: string;
  app: string;
  platform: string | null;
  sourceUrl: string;
  imageUrl?: string;
};

export type ReferenceItem = Readonly<
  Omit<ReferenceInput, 'imageUrl'> & { id: string; image: string | null; error: string | null }
>;

export type ReferenceSet = Readonly<{
  id: string;
  query: string;
  at: string;
  items: readonly ReferenceItem[];
}>;

interface ReferencesOptions {
  download?: typeof downloadImage;
  concurrency?: number;
  onReady?: (ready: { set: string; ok: number; failed: number }) => void;
  protectedSets?: () => Set<string>;
}

function boundedString(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string') throw new ApiError('invalid-argument', `${name} must be a string`);
  if (value.length > max) throw new ApiError('invalid-argument', `${name} is too long`);
  return value;
}

function url(value: unknown, name: string, httpsOnly = false): string {
  const input = text(value, name, 4096);
  try {
    const parsed = new URL(input);
    if (!httpsOnly || parsed.protocol === 'https:') return input;
  } catch {
    // Both malformed URLs and disallowed protocols are API argument errors.
  }
  throw new ApiError('invalid-argument', `${name} must be ${httpsOnly ? 'an HTTPS' : 'a'} URL`);
}

function inputs(items: unknown): ReferenceInput[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > 12) {
    throw new ApiError('invalid-argument', 'references needs 1 to 12 items');
  }
  return Array.from(items, (value) => {
    const item = object(value, 'reference item');
    fields(item, ['title', 'app', 'platform', 'imageUrl', 'sourceUrl']);
    if (item.platform !== undefined && typeof item.platform !== 'string') {
      throw new ApiError('invalid-argument', 'platform must be a string');
    }
    return {
      title: text(item.title, 'title', 300),
      app: boundedString(item.app, 'app', 200),
      platform: item.platform ?? null,
      sourceUrl: url(item.sourceUrl, 'sourceUrl', true),
      ...(item.imageUrl === undefined ? {} : { imageUrl: url(item.imageUrl, 'imageUrl') }),
    };
  });
}

function statIfPresent(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function hasDirectory(path: string): boolean {
  const stats = statIfPresent(path);
  if (stats && !stats.isDirectory()) throw new Error(`${path} is not a real directory`);
  return stats !== undefined;
}

function readRegular(path: string, maxBytes?: number): Buffer | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ELOOP') return undefined;
    throw error;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) return undefined;
    if (maxBytes === undefined) return readFileSync(fd);
    if (stats.size > maxBytes) return undefined;

    // Bound the read even if another process grows the file after fstat.
    const data = Buffer.alloc(stats.size);
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) return undefined;
      offset += count;
    }
    return fstatSync(fd).size === data.length ? data : undefined;
  } finally {
    closeSync(fd);
  }
}

function writeNewFile(path: string, bytes: Buffer | string): void {
  // Exclusive creation refuses existing entries, including links and non-regular files.
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

function isImageName(id: string, name: unknown): name is string {
  return Object.values(extension).some((ext) => name === `${id}.${ext}`);
}

function isStoredItem(value: unknown, index: number): value is ReferenceItem {
  if (!value || typeof value !== 'object') return false;
  const { id, title, app, platform, sourceUrl, image, error } = value as Partial<ReferenceItem>;
  return (
    id === `i${index + 1}` &&
    typeof title === 'string' &&
    typeof app === 'string' &&
    (platform === null || typeof platform === 'string') &&
    typeof sourceUrl === 'string' &&
    (image === null || isImageName(id, image)) &&
    (error === null || typeof error === 'string')
  );
}

function readSet(dir: string, id: string): ReferenceSet | undefined {
  const bytes = readRegular(join(dir, 'set.json'));
  if (!bytes) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const set = value as Partial<ReferenceSet>;
  if (
    set.id === id &&
    typeof set.query === 'string' &&
    typeof set.at === 'string' &&
    Array.isArray(set.items) &&
    set.items.length <= 12 &&
    set.items.every(isStoredItem)
  ) {
    return { id, query: set.query, at: set.at, items: set.items };
  }
}

function newestFirst(a: string, b: string): number {
  // The canonical decimal spelling lets us compare even ids beyond Number.MAX_SAFE_INTEGER.
  return b.length - a.length || b.localeCompare(a);
}

export class References {
  private readonly dir: string;
  private readonly download: typeof downloadImage;
  private readonly concurrency: number;
  private readonly stop = new AbortController();
  private readonly pending = new Set<string>();
  private readonly occupied = new Set<string>();
  private sets = new Map<string, ReferenceSet>();
  private highest = 0n;
  private work = Promise.resolve();

  constructor(
    private readonly studioDir: string,
    private readonly options: ReferencesOptions = {},
  ) {
    this.dir = join(studioDir, 'references');
    this.download = options.download ?? downloadImage;
    const concurrency = options.concurrency ?? 4;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new RangeError('invalid concurrency limit');
    }
    this.concurrency = Math.min(concurrency, 4);
    this.cleanup();
  }

  cleanup(): void {
    const protectedSets = this.options.protectedSets?.();
    this.occupied.clear();
    if (!hasDirectory(this.studioDir)) {
      this.sets.clear();
      return;
    }
    const ids = hasDirectory(this.dir) ? readdirSync(this.dir) : [];
    const sequenceFile = join(this.studioDir, 'references.sequence');
    const remembered = readRegular(sequenceFile)?.toString('utf8');
    if (remembered !== undefined && !referenceSetId.test(remembered)) {
      throw new Error('invalid reference set sequence');
    }
    const sets = new Map<string, ReferenceSet>();
    const remove: string[] = [];
    let highest = remembered ?? 's0';
    for (const id of ids) {
      if (!referenceSetId.test(id)) continue;
      const dir = join(this.dir, id);
      const stats = statIfPresent(dir);
      if (!stats) continue;
      if (!stats.isDirectory()) {
        this.occupied.add(id);
        continue;
      }
      if (newestFirst(id, highest) < 0) highest = id;
      const set = readSet(dir, id);
      if (set) sets.set(id, set);
      else if (!this.pending.has(id)) remove.push(id);
    }
    for (const id of [...sets.keys()].sort(newestFirst).slice(20)) {
      if (protectedSets?.has(id)) continue;
      sets.delete(id);
      remove.push(id);
    }
    // The highest directory can be interrupted. Remember its id before removing it,
    // even if the studio exits again without creating a set.
    if (highest !== remembered && remove.includes(highest)) {
      const temp = `${sequenceFile}.${randomUUID()}.tmp`;
      writeNewFile(temp, highest);
      renameSync(temp, sequenceFile);
    }
    const observed = BigInt(highest.slice(1));
    if (observed > this.highest) this.highest = observed;
    for (const id of remove) {
      const dir = join(this.dir, id);
      if (statIfPresent(dir)?.isDirectory()) rmSync(dir, { recursive: true, force: true });
    }
    this.sets = sets;
  }

  create(query: unknown, items: unknown): { id: string } {
    if (this.stop.signal.aborted) throw new Error('references are closed');
    const validatedQuery = boundedString(query, 'query', 500);
    const validatedItems = inputs(items);
    let id: string;
    do {
      id = `s${++this.highest}`;
    } while (this.occupied.has(id));

    const dir = join(this.dir, id);
    try {
      if (!hasDirectory(this.studioDir))
        mkdirSync(this.studioDir, { recursive: true, mode: 0o700 });
      if (!hasDirectory(this.dir)) mkdirSync(this.dir, { mode: 0o700 });
      // Startup sees this reservation even if the process exits before the downloads start.
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      throw new ApiError('log', `cannot reserve reference set: ${String(error)}`, 500);
    }

    const at = new Date().toISOString();
    this.pending.add(id);
    // One queue per store shares the download limit across overlapping create calls.
    this.work = this.work
      .then(async () => {
        const ok = await this.save(dir, id, validatedQuery, at, validatedItems).catch(() => 0);
        if (!this.stop.signal.aborted) {
          this.options.onReady?.({ set: id, ok, failed: validatedItems.length - ok });
        }
      })
      .finally(() => {
        this.pending.delete(id);
      });
    return { id };
  }

  private async save(
    dir: string,
    id: string,
    query: string,
    at: string,
    inputs: ReferenceInput[],
  ): Promise<number> {
    const signal = this.stop.signal;
    if (signal.aborted) return 0;
    const items = await mapLimit(inputs, this.concurrency, async ({ imageUrl, ...item }, index) => {
      const id = `i${index + 1}`;
      let bytes: Buffer;
      let image: string;
      try {
        signal.throwIfAborted();
        if (imageUrl === undefined) return { ...item, id, image: null, error: 'no image' };
        const result = await this.download(imageUrl, { signal });
        signal.throwIfAborted();
        if (!result.ok) return { ...item, id, image: null, error: result.error };
        bytes = result.bytes;
        if (bytes.length > MAX_IMAGE_BYTES) throw new Error('too large');
        image = `${id}.${extension[imageType(bytes)]}`;
      } catch (error) {
        return {
          ...item,
          id,
          image: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      try {
        this.assertSetDirectory(dir);
        writeNewFile(join(dir, image), bytes);
        return { ...item, id, image, error: null };
      } catch {
        // Let the other downloads settle before reporting a failed set.
        return undefined;
      }
    });
    if (signal.aborted || !items.every((item) => item !== undefined)) return 0;
    this.assertSetDirectory(dir);
    const set = { id, query, at, items };
    const temp = join(dir, 'set.json.tmp');
    writeNewFile(temp, `${JSON.stringify(set)}\n`);
    renameSync(temp, join(dir, 'set.json'));
    this.sets.set(id, set);
    return items.filter((item) => item.image !== null).length;
  }

  private assertSetDirectory(dir: string): void {
    if (!hasDirectory(this.studioDir) || !hasDirectory(this.dir) || !hasDirectory(dir)) {
      throw new Error('reference set directory is missing');
    }
  }

  close(): Promise<void> {
    this.stop.abort();
    return this.work;
  }

  list(): ReferenceSet[] {
    return [...this.sets.values()].sort((a, b) => newestFirst(a.id, b.id));
  }

  get(set: string): ReferenceSet | undefined {
    return referenceSetId.test(set) ? this.sets.get(set) : undefined;
  }

  item(set: string, id: string): ReferenceItem | undefined {
    return referenceItemId.test(id)
      ? this.get(set)?.items.find((item) => item.id === id)
      : undefined;
  }

  private imageFile(set: string, id: string): { path: string; name: string } | undefined {
    const name = this.item(set, id)?.image;
    if (!isImageName(id, name)) return undefined;
    const dir = join(this.dir, set);
    this.assertSetDirectory(dir);
    return { path: join(dir, name), name };
  }

  image(set: string, id: string): { data: Buffer; type: ReturnType<typeof imageType> } | undefined {
    try {
      const file = this.imageFile(set, id);
      const data = file && readRegular(file.path, MAX_IMAGE_BYTES);
      if (data) return { data, type: imageType(data) };
    } catch {
      // The image may have been removed or replaced since the set was loaded.
    }
  }

  imagePath(set: string, id: string): string | undefined {
    try {
      const file = this.imageFile(set, id);
      if (file && statIfPresent(file.path)?.isFile()) {
        return posix.join('design', '.studio', 'references', set, file.name);
      }
    } catch {
      // The set can no longer be read safely.
    }
  }
}
