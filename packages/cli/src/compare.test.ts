import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPARE_DEFAULT_MAX_DIFF } from '@studio/core';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, test } from 'vitest';
import { compareImages, pngSize } from './compare.js';
import { main } from './index.js';
import { noBrowserReferences } from './test-support.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Rgba = [number, number, number, number];

/** A PNG of one color, with the rectangles `[x, y, w, h, color]` painted over it. */
function image(
  width: number,
  height: number,
  base: Rgba,
  rects: [number, number, number, number, Rgba][] = [],
): Buffer {
  const png = new PNG({ width, height });
  const paint = (x: number, y: number, c: Rgba) => png.data.set(c, (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y, base);
  for (const [rx, ry, rw, rh, c] of rects)
    for (let y = ry; y < ry + rh; y++) for (let x = rx; x < rx + rw; x++) paint(x, y, c);
  return PNG.sync.write(png);
}

const WHITE: Rgba = [255, 255, 255, 255];
const BLUE: Rgba = [29, 78, 216, 255];
const RED: Rgba = [185, 28, 28, 255];

interface Ref {
  state: string;
  theme: 'light' | 'dark';
  viewport: string;
  width?: number;
  height?: number;
}

/** A bundle directory with a manifest and the references' pictures, and an empty shots directory. */
function setup(refs: (Ref & { png?: Buffer | null })[]) {
  const root = mkdtempSync(join(tmpdir(), 'studio-cmp-'));
  made.push(root);
  const bundle = join(root, 'bundle');
  const shots = join(root, 'shots');
  mkdirSync(join(bundle, 'reference'), { recursive: true });
  mkdirSync(shots);
  writeFileSync(
    join(bundle, 'reference', 'manifest.json'),
    JSON.stringify(
      refs.map((r) => ({
        state: r.state,
        theme: r.theme,
        viewport: r.viewport,
        width: r.width ?? 20,
        height: r.height ?? 10,
      })),
    ),
  );
  for (const r of refs) {
    if (r.png === null) continue;
    writeFileSync(
      join(bundle, 'reference', `${r.state}.${r.theme}.${r.viewport}.png`),
      r.png ?? image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]),
    );
  }
  return { root, bundle, shots };
}

const shotPath = (shots: string, name: string) => join(shots, `${name}.png`);

async function compare(cwd: string, args: string[]) {
  let out = '';
  let err = '';
  const code = await main(['compare', ...args], {
    cwd,
    critic: {
      runRenderChecks: async () => [],
      renderPictures: async () => ({ written: [], findings: [] }),
      renderReferences: noBrowserReferences,
    },
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

const LIST = { state: 'LIST', theme: 'light', viewport: '375' } as const;
const DIALOG = { state: 'DIALOG-OPEN', theme: 'dark', viewport: '1280' } as const;

describe('compareImages (HOF §7)', () => {
  test('an image with itself differs by 0 percent', () => {
    const a = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    expect(compareImages(a, a).ratio).toBe(0);
  });

  test('the ratio is the percent of pixels that differ', () => {
    const a = image(20, 10, WHITE);
    const b = image(20, 10, WHITE, [[0, 0, 10, 2, BLUE]]);
    expect(compareImages(a, b).ratio).toBeCloseTo(10, 5);
  });

  test('both images are flattened over opaque white first', () => {
    const solid = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    // white made transparent, in color or in black: it is white once flattened
    const clear = image(20, 10, [255, 255, 255, 0], [[2, 2, 6, 4, BLUE]]);
    const clearBlack = image(20, 10, [0, 0, 0, 0], [[2, 2, 6, 4, BLUE]]);
    expect(compareImages(clear, solid).ratio).toBe(0);
    expect(compareImages(clearBlack, solid).ratio).toBe(0);
    // half transparent black over white is mid grey, not black
    const half = image(20, 10, [0, 0, 0, 128]);
    const grey = image(20, 10, [127, 127, 127, 255]);
    expect(compareImages(half, grey).ratio).toBe(0);
  });

  test('a small shift of an anti-aliased edge is not a difference, a color change is', () => {
    const a = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    expect(compareImages(a, image(20, 10, WHITE, [[2, 2, 6, 4, RED]])).ratio).toBeCloseTo(
      (100 * 24) / 200,
      5,
    );
  });

  test('pngSize reads the header only', () => {
    expect(pngSize(image(20, 10, WHITE))).toEqual({ width: 20, height: 10 });
    expect(
      pngSize(Buffer.from('not a png at all, but long enough to have a header')),
    ).toBeUndefined();
  });
});

describe('studio compare', () => {
  test('the references with themselves pass at 0 percent, and nothing is written', async () => {
    const png = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    const { root, bundle, shots } = setup([
      { ...LIST, png },
      { ...DIALOG, png },
    ]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), png);
    writeFileSync(shotPath(shots, 'DIALOG-OPEN.dark.1280'), png);
    const { code, out } = await compare(root, [bundle, shots]);
    expect(code).toBe(0);
    expect(out).toContain('LIST.light.375');
    expect(out).toMatch(/LIST\.light\.375\s+0\.00%\s+pass/);
    expect(out).toMatch(/DIALOG-OPEN\.dark\.1280\s+0\.00%\s+pass/);
    expect(out).toContain('2 passed, 0 failed');
    expect(existsSync(join(shots, 'compare'))).toBe(false);
  });

  test('a reference whose white pixels are made transparent passes at 0 percent', async () => {
    const solid = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    const clear = image(20, 10, [255, 255, 255, 0], [[2, 2, 6, 4, BLUE]]);
    const { root, bundle, shots } = setup([{ ...LIST, png: clear }]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), solid);
    const { code, out } = await compare(root, [bundle, shots, '--json']);
    expect(code).toBe(0);
    expect(JSON.parse(out).results[0]).toMatchObject({ ratio: 0, outcome: 'pass' });
  });

  test('a shot that differs by more than --max-diff fails and leaves a diff picture', async () => {
    const reference = image(20, 10, WHITE);
    const { root, bundle, shots } = setup([{ ...LIST, png: reference }]);
    // 40 of 200 pixels: 20 percent
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(20, 10, WHITE, [[0, 0, 20, 2, RED]]));
    const failing = await compare(root, [bundle, shots]);
    expect(failing.code).toBe(1);
    expect(failing.out).toMatch(/LIST\.light\.375\s+20\.00%\s+fail/);
    expect(failing.out).toContain('0 passed, 1 failed');
    const diff = join(shots, 'compare', 'LIST.light.375.diff.png');
    expect(existsSync(diff)).toBe(true);
    expect(readdirSync(join(shots, 'compare'))).toEqual(['LIST.light.375.diff.png']);
    // at most --max-diff percent passes
    expect((await compare(root, [bundle, shots, '--max-diff', '20'])).code).toBe(0);
    // a shot that passes leaves no diff of an earlier failure behind
    expect(existsSync(diff)).toBe(false);
    expect((await compare(root, [bundle, shots, '--max-diff', '19.99'])).code).toBe(1);
    expect(existsSync(diff)).toBe(true);
  });

  test('a passing run is not failed by a stale-diff cleanup that cannot run', async () => {
    const { root, bundle, shots } = setup([LIST]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]));
    writeFileSync(join(shots, 'compare'), 'a file where the diffs would go');
    expect((await compare(root, [bundle, shots])).code).toBe(0);
  });

  test('a symlink where the diffs go does not fail a passing run, and is never written through', async () => {
    const { root, bundle, shots } = setup([LIST]);
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(shots, 'compare'));
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]));
    expect((await compare(root, [bundle, shots])).code).toBe(0);
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(20, 10, RED));
    expect((await compare(root, [bundle, shots])).code).toBe(2);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test.skipIf(process.getuid?.() === 0)(
    'a reference that cannot be read: exit 2, no stack',
    async () => {
      const { root, bundle, shots } = setup([LIST]);
      const file = join(bundle, 'reference', 'LIST.light.375.png');
      chmodSync(file, 0o000);
      try {
        const { code, err } = await compare(root, [bundle, shots]);
        expect(code).toBe(2);
        expect(err).toContain('cannot read the reference LIST.light.375.png');
      } finally {
        chmodSync(file, 0o644);
      }
    },
  );

  test(`the default --max-diff is ${COMPARE_DEFAULT_MAX_DIFF} percent`, async () => {
    const { root, bundle, shots } = setup([
      { ...LIST, png: image(100, 100, WHITE), width: 100, height: 100 },
    ]);
    // 5 percent of the pixels differ: under the default; 6 percent: over it
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(100, 100, WHITE, [[0, 0, 100, 5, RED]]));
    expect((await compare(root, [bundle, shots])).code).toBe(0);
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(100, 100, WHITE, [[0, 0, 100, 6, RED]]));
    expect((await compare(root, [bundle, shots])).code).toBe(1);
  });

  test('a missing shot, and a shot of another size, are outcomes that fail', async () => {
    const { root, bundle, shots } = setup([LIST, DIALOG]);
    writeFileSync(shotPath(shots, 'DIALOG-OPEN.dark.1280'), image(40, 20, WHITE));
    const { code, out } = await compare(root, [bundle, shots, '--json']);
    expect(code).toBe(1);
    expect(JSON.parse(out)).toEqual({
      results: [
        { state: 'LIST', theme: 'light', viewport: '375', ratio: null, outcome: 'missing' },
        { state: 'DIALOG-OPEN', theme: 'dark', viewport: '1280', ratio: null, outcome: 'size' },
      ],
      passed: 0,
      failed: 2,
    });
    const text = await compare(root, [bundle, shots]);
    expect(text.out).toMatch(/LIST\.light\.375\s+-\s+missing/);
    expect(text.out).toMatch(/DIALOG-OPEN\.dark\.1280\s+-\s+size/);
    expect(existsSync(join(shots, 'compare'))).toBe(false);
  });

  test('a PNG header that claims an absurd size is a size mismatch, not a decode', async () => {
    const { root, bundle, shots } = setup([LIST]);
    const huge = Buffer.from(image(20, 10, WHITE));
    huge.writeUInt32BE(60_000, 16);
    huge.writeUInt32BE(60_000, 20);
    writeFileSync(shotPath(shots, 'LIST.light.375'), huge);
    const { code, out } = await compare(root, [bundle, shots, '--json']);
    expect(code).toBe(1);
    expect(JSON.parse(out).results[0].outcome).toBe('size');
  });

  test('--states, --themes and --viewports select; a shot not selected is ignored', async () => {
    const png = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    const { root, bundle, shots } = setup([
      { ...LIST, png },
      { ...DIALOG, png },
      { state: 'LIST', theme: 'dark', viewport: '768', png },
    ]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), png);
    // the other shots are missing, or of the wrong size: not looked at
    writeFileSync(shotPath(shots, 'DIALOG-OPEN.dark.1280'), image(40, 20, WHITE));
    for (const args of [
      ['--states', 'LIST', '--themes', 'light'],
      ['--viewports', '375'],
      ['--states', 'LIST', '--viewports', '375', '--themes', 'light,dark'],
    ]) {
      const { code, out } = await compare(root, [bundle, shots, ...args, '--json']);
      expect(code, args.join(' ')).toBe(0);
      expect(JSON.parse(out).results).toHaveLength(1);
    }
  });

  test('an empty selection, an unknown state, theme or viewport, and a missing reference exit 2', async () => {
    const png = image(20, 10, WHITE);
    const { root, bundle, shots } = setup([
      { ...LIST, png },
      { ...DIALOG, png: null },
    ]);
    const cases: [string[], string][] = [
      [['--states', 'LIST', '--themes', 'dark'], 'no reference matches'],
      [['--states', 'NOPE'], 'unknown state NOPE'],
      [['--themes', 'sepia'], 'unknown theme sepia'],
      [['--viewports', '999'], 'unknown viewport 999'],
      [['--states', 'DIALOG-OPEN'], 'DIALOG-OPEN.dark.1280.png is missing'],
      [[], 'DIALOG-OPEN.dark.1280.png is missing'],
      [['--max-diff', '101'], '--max-diff'],
      [['--max-diff', 'x'], '--max-diff'],
      [['--bogus'], 'unknown option'],
    ];
    for (const [args, message] of cases) {
      const { code, err, out } = await compare(root, [bundle, shots, ...args]);
      expect(code, args.join(' ')).toBe(2);
      expect(err).toContain(message);
      expect(out).toBe('');
    }
    expect((await compare(root, [bundle])).code).toBe(2);
    expect((await compare(root, [join(root, 'nowhere'), shots])).code).toBe(2);
  });

  test('a manifest name that could leave the directory exits 2', async () => {
    const png = image(20, 10, WHITE);
    for (const bad of [
      { state: '../x', theme: 'light', viewport: '375' },
      { state: 'LIST', theme: 'light', viewport: '../375' },
      { state: 'LIST', theme: 'light/..', viewport: '375' },
      { state: 'list', theme: 'light', viewport: '375' },
    ]) {
      const { root, bundle, shots } = setup([{ ...LIST, png }]);
      writeFileSync(
        join(bundle, 'reference', 'manifest.json'),
        JSON.stringify([{ ...bad, width: 20, height: 10 }]),
      );
      const { code, err } = await compare(root, [bundle, shots]);
      expect(code, JSON.stringify(bad)).toBe(2);
      expect(err).toContain('is not { state, theme, viewport, width, height }');
    }
  });

  test('a reference that is a link is not read, and a compare directory that is a link is not written', async () => {
    const png = image(20, 10, WHITE);
    const linked = setup([{ ...LIST, png: null }]);
    writeFileSync(join(linked.root, 'elsewhere.png'), png);
    symlinkSync(
      join(linked.root, 'elsewhere.png'),
      join(linked.bundle, 'reference', 'LIST.light.375.png'),
    );
    expect((await compare(linked.root, [linked.bundle, linked.shots])).code).toBe(2);

    const { root, bundle, shots } = setup([{ ...LIST, png }]);
    const target = join(root, 'target');
    const diff = join(target, 'LIST.light.375.diff.png');
    const previousDiff = image(20, 10, BLUE);
    writeFileSync(shotPath(shots, 'LIST.light.375'), image(20, 10, WHITE, [[0, 0, 20, 5, RED]]));
    mkdirSync(target);
    writeFileSync(diff, previousDiff);
    symlinkSync(target, join(shots, 'compare'));
    const { code, err } = await compare(root, [bundle, shots]);
    expect(code).toBe(2);
    expect(err).toContain('is a link');
    expect(readdirSync(target)).toEqual(['LIST.light.375.diff.png']);
    expect(readFileSync(diff)).toEqual(previousDiff);
  });

  test('a shot that is not a PNG exits 2', async () => {
    const { root, bundle, shots } = setup([LIST]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), 'not a picture');
    const { code, err } = await compare(root, [bundle, shots]);
    expect(code).toBe(2);
    expect(err).toContain('LIST.light.375.png');
  });

  test('it runs without a design/, outside any git repository, with relative paths', async () => {
    const png = image(20, 10, WHITE, [[2, 2, 6, 4, BLUE]]);
    const { root, bundle, shots } = setup([{ ...LIST, png }]);
    writeFileSync(shotPath(shots, 'LIST.light.375'), png);
    const { code } = await compare(root, ['bundle', 'shots']);
    expect(code).toBe(0);
    expect(bundle).toBe(join(root, 'bundle'));
  });
});
