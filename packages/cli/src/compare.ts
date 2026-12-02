import { lstatSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { COMPARE_DEFAULT_MAX_DIFF, THEMES } from '@studio/core';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { EXIT, type Io } from './commands.js';
import { writeFileReplacing } from './design-dir.js';

/** The outcomes of one reference (HOF §7). */
export type Outcome = 'pass' | 'fail' | 'missing' | 'size';

interface Entry {
  state: string;
  theme: (typeof THEMES)[number];
  viewport: string;
  width: number;
  height: number;
}

export interface CompareResult {
  state: string;
  theme: string;
  viewport: string;
  /** Percent of the pixels that differ; null when the images were not compared. */
  ratio: number | null;
  outcome: Outcome;
}

/** Thrown for what stops `compare` from running (exit 2). */
class CannotCompare extends Error {}

const STATE = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)*$/;
const VIEWPORT = /^[a-z0-9-]+$/;
/** A reference or a shot larger than this is not decoded: a header can claim any size. */
const MAX_PIXELS = 100_000_000;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The size an image's PNG header claims, or undefined when it is not a PNG. */
export function pngSize(data: Buffer): { width: number; height: number } | undefined {
  if (data.length < 24 || !data.subarray(0, 8).equals(SIGNATURE)) return undefined;
  if (data.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

/** An image's pixels over opaque white, as RGBA bytes. */
function flattened(png: PNG): Uint8Array {
  const out = new Uint8Array(png.data.length);
  for (let i = 0; i < out.length; i += 4) {
    const a = (png.data[i + 3] as number) / 255;
    for (let c = 0; c < 3; c++) {
      out[i + c] = Math.round((png.data[i + c] as number) * a + 255 * (1 - a));
    }
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Compares two PNGs of the same size (HOF §7): both flattened over opaque white, then pixelmatch
 * with threshold 0.1 and anti-aliased pixels ignored. The ratio is the percent of pixels that
 * differ; `diff` is the picture of them.
 */
export function compareImages(reference: Buffer, shot: Buffer): { ratio: number; diff: Buffer } {
  const a = PNG.sync.read(reference);
  const b = PNG.sync.read(shot);
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error('the images differ in size');
  }
  const diff = new PNG({ width: a.width, height: a.height });
  const differing = pixelmatch(flattened(a), flattened(b), diff.data, a.width, a.height, {
    threshold: 0.1,
    includeAA: false,
  });
  return { ratio: (100 * differing) / (a.width * a.height), diff: PNG.sync.write(diff) };
}

interface Parsed {
  bundle: string;
  shots: string;
  states: string[] | undefined;
  themes: string[] | undefined;
  viewports: string[] | undefined;
  maxDiff: number;
  json: boolean;
}

function parseArgs(args: string[]): Parsed {
  const positional: string[] = [];
  const list = (value: string) => value.split(',').filter((v) => v !== '');
  const parsed: Omit<Parsed, 'bundle' | 'shots'> = {
    states: undefined,
    themes: undefined,
    viewports: undefined,
    maxDiff: COMPARE_DEFAULT_MAX_DIFF,
    json: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--json') parsed.json = true;
    else if (['--states', '--themes', '--viewports', '--max-diff'].includes(arg)) {
      const value = args[++i];
      if (value === undefined || value === '') throw new CannotCompare(`${arg} needs a value`);
      if (arg === '--states') parsed.states = list(value);
      else if (arg === '--themes') parsed.themes = list(value);
      else if (arg === '--viewports') parsed.viewports = list(value);
      else {
        const n = Number(value);
        if (!/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(n) || n > 100) {
          throw new CannotCompare('--max-diff is a percent from 0 to 100');
        }
        parsed.maxDiff = n;
      }
    } else if (arg.startsWith('-')) throw new CannotCompare(`unknown option ${arg}`);
    else positional.push(arg);
  }
  if (positional.length !== 2)
    throw new CannotCompare('compare takes a bundle and a shots directory');
  return { bundle: positional[0] as string, shots: positional[1] as string, ...parsed };
}

/** The references of `<bundle>/reference/manifest.json`, checked: their names become file names. */
function readManifest(bundle: string): Entry[] {
  const file = join(bundle, 'reference', 'manifest.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new CannotCompare(`cannot read ${file}: ${(error as Error).message}`);
  }
  if (!Array.isArray(raw)) throw new CannotCompare(`${file} is not a list of references`);
  return raw.map((item: unknown, index) => {
    const e = item as Record<string, unknown> | null;
    if (
      typeof e !== 'object' ||
      e === null ||
      typeof e.state !== 'string' ||
      !STATE.test(e.state) ||
      !(THEMES as readonly unknown[]).includes(e.theme) ||
      typeof e.viewport !== 'string' ||
      !VIEWPORT.test(e.viewport) ||
      !Number.isInteger(e.width) ||
      !Number.isInteger(e.height)
    ) {
      throw new CannotCompare(
        `${file}: reference ${index} is not { state, theme, viewport, width, height }`,
      );
    }
    return e as unknown as Entry;
  });
}

/** `<STATE>.<theme>.<viewport id>`: the files' name without extension. */
const nameOf = (e: { state: string; theme: string; viewport: string }) =>
  `${e.state}.${e.theme}.${e.viewport}`;

/** The references a filter keeps; an unknown name, or nothing left, cannot run. */
function select(manifest: Entry[], p: Parsed): Entry[] {
  const known = {
    state: new Set(manifest.map((e) => e.state)),
    theme: new Set<string>(THEMES),
    viewport: new Set(manifest.map((e) => e.viewport)),
  };
  for (const [kind, wanted] of [
    ['state', p.states],
    ['theme', p.themes],
    ['viewport', p.viewports],
  ] as const) {
    for (const name of wanted ?? []) {
      if (!known[kind].has(name)) throw new CannotCompare(`unknown ${kind} ${name}`);
    }
  }
  const selected = manifest.filter(
    (e) =>
      (p.states === undefined || p.states.includes(e.state)) &&
      (p.themes === undefined || p.themes.includes(e.theme)) &&
      (p.viewports === undefined || p.viewports.includes(e.viewport)),
  );
  if (selected.length === 0) throw new CannotCompare('no reference matches the filters');
  return selected;
}

/** A regular file's content, or undefined when there is none. */
function readRegular(path: string): Buffer | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

/** `studio compare <bundle> <shots> [filters] [--max-diff <percent>] [--json]` (HOF §7). */
export function runCompare(args: string[], io: Io): number {
  try {
    const p = parseArgs(args);
    const bundle = resolve(io.cwd, p.bundle);
    const shots = resolve(io.cwd, p.shots);
    const selected = select(readManifest(bundle), p);
    // Every reference file is read before anything is compared: a missing one stops the run.
    const references = selected.map((entry) => {
      const file = join(bundle, 'reference', `${nameOf(entry)}.png`);
      // A reference is a regular file of the bundle: a link could point anywhere.
      let regular = false;
      try {
        regular = lstatSync(file).isFile();
      } catch {
        // missing
      }
      let data: Buffer | undefined;
      try {
        data = regular ? readFileSync(file) : undefined;
      } catch (error) {
        throw new CannotCompare(
          `cannot read the reference ${nameOf(entry)}.png: ${(error as Error).message}`,
        );
      }
      const size = data ? pngSize(data) : undefined;
      if (!data || !size) {
        throw new CannotCompare(`the reference ${nameOf(entry)}.png is missing from ${bundle}`);
      }
      if (size.width * size.height > MAX_PIXELS) {
        throw new CannotCompare(`the reference ${nameOf(entry)}.png is too large`);
      }
      return { entry, data, size };
    });

    const results: CompareResult[] = [];
    const writes: { name: string; diff: Buffer }[] = [];
    /** Passing shots: a diff an earlier run left for them is stale. */
    const stale: string[] = [];
    for (const { entry, data, size } of references) {
      const name = nameOf(entry);
      const base = { state: entry.state, theme: entry.theme, viewport: entry.viewport };
      const shot = readRegular(join(shots, `${name}.png`));
      if (shot === undefined) {
        results.push({ ...base, ratio: null, outcome: 'missing' });
        continue;
      }
      const shotSize = pngSize(shot);
      if (!shotSize) throw new CannotCompare(`${name}.png in ${shots} is not a PNG file`);
      if (shotSize.width !== size.width || shotSize.height !== size.height) {
        results.push({ ...base, ratio: null, outcome: 'size' });
        continue;
      }
      let compared: ReturnType<typeof compareImages>;
      try {
        compared = compareImages(data, shot);
      } catch (error) {
        throw new CannotCompare(`cannot read ${name}.png: ${(error as Error).message}`);
      }
      const pass = compared.ratio <= p.maxDiff;
      results.push({ ...base, ratio: compared.ratio, outcome: pass ? 'pass' : 'fail' });
      if (pass) stale.push(name);
      else writes.push({ name, diff: compared.diff });
    }

    if (writes.length > 0 || stale.length > 0) {
      const dir = join(shots, 'compare');
      let linked = false;
      try {
        linked = lstatSync(dir).isSymbolicLink();
      } catch {
        // not there yet
      }
      // Diffs are never written through a link; with none to write, a link is just left alone.
      if (linked && writes.length > 0) throw new CannotCompare(`${dir} is a link`);
      try {
        for (const name of linked ? [] : stale) {
          try {
            rmSync(join(dir, `${name}.diff.png`), { force: true });
          } catch {
            // best effort: a stale diff is not worth failing a comparison that passed
          }
        }
        if (writes.length > 0) mkdirSync(dir, { recursive: true });
        for (const { name, diff } of writes) {
          writeFileReplacing(join(dir, `${name}.diff.png`), diff);
        }
      } catch (error) {
        throw new CannotCompare(`cannot write the diffs to ${dir}: ${(error as Error).message}`);
      }
    }

    const passed = results.filter((r) => r.outcome === 'pass').length;
    const failed = results.length - passed;
    const round = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
    if (p.json) {
      io.stdout(
        `${JSON.stringify({ results: results.map((r) => ({ ...r, ratio: round(r.ratio) })), passed, failed }, null, 2)}\n`,
      );
    } else {
      for (const r of results) {
        const percent = r.ratio === null ? '-' : `${(round(r.ratio) as number).toFixed(2)}%`;
        io.stdout(`${nameOf(r).padEnd(40)} ${percent.padStart(8)}  ${r.outcome}\n`);
      }
      io.stdout(`${passed} passed, ${failed} failed\n`);
    }
    return failed === 0 ? EXIT.ok : EXIT.errors;
  } catch (error) {
    if (!(error instanceof CannotCompare)) throw error;
    io.stderr(`studio: ${error.message}\n`);
    return EXIT.cannotRun;
  }
}
