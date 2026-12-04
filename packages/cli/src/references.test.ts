import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadModel, referencePlan } from '@studio/core';
import { renderReferences } from '@studio/critic';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { ExportRefusal } from './export.js';
import { type Io, main } from './index.js';
import { addDemoFonts, protoPage } from './test-support.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const TIMEOUT = 600_000;
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-ref-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  addDemoFonts(join(dir, 'design'));
  git(dir, 'init', '-q');
  return dir;
}

async function run(cwd: string, argv: string[]) {
  let out = '';
  let err = '';
  let refusal: ExportRefusal | undefined;
  const io: Io = {
    cwd,
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
    exportRefusal: (value) => {
      refusal = value;
    },
  };
  const code = await main(argv, io);
  return { code, out, err, refusal };
}

describe('references of the demo model, with a real browser (HOF-P2 acceptance)', () => {
  let dir = '';
  let bundle = '';
  let exported: { code: number; out: string; err: string };

  beforeAll(async () => {
    dir = project();
    bundle = join(dir, 'out');
    exported = await run(dir, ['export', 'notes', '--out', 'out']);
  }, TIMEOUT);

  test('export writes every state, in both themes, at the three viewports, with the sizes of §6', () => {
    expect(exported.err).toBe('');
    expect(exported.code).toBe(0);
    const manifest = JSON.parse(
      readFileSync(join(bundle, 'reference', 'manifest.json'), 'utf8'),
    ) as {
      state: string;
      theme: string;
      viewport: string;
      width: number;
      height: number;
    }[];
    const model = loadModel(
      Object.fromEntries(
        [...walk(join(dir, 'design'))].map((p) => [p.rel, readFileSync(p.full, 'utf8')]),
      ),
    ).model;
    const states = model.pages
      .filter((p) => p.feature === 'notes')
      .flatMap((p) => p.page.states.map((s) => s.id));
    expect(manifest).toHaveLength(states.length * 6);
    const size: Record<string, [number, number]> = {
      '375': [375, 812],
      '768': [768, 1024],
      '1280': [1280, 800],
    };
    for (const r of manifest) {
      expect([r.width, r.height]).toEqual(size[r.viewport]);
      const png = readFileSync(
        join(bundle, 'reference', `${r.state}.${r.theme}.${r.viewport}.png`),
      );
      // device scale factor 2: twice the logical size
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([r.width * 2, r.height * 2]);
      const html = readFileSync(
        join(bundle, 'reference', `${r.state}.${r.theme}.${r.viewport}.html`),
        'utf8',
      );
      expect(html).toContain(`data-studio-state="${r.state}"`);
    }
    // sorted by state, then theme, then viewport
    const key = (r: { state: string; theme: string; viewport: string }) =>
      JSON.stringify([r.state, r.theme, r.viewport]);
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const sorted = [...manifest].sort(
      (a, b) => cmp(a.state, b.state) || cmp(a.theme, b.theme) || cmp(a.viewport, b.viewport),
    );
    expect(manifest.map(key)).toEqual(sorted.map(key));
  });

  test(
    'compare of the references with themselves passes at 0 percent',
    async () => {
      const { code, out } = await run(dir, ['compare', 'out', 'out/reference', '--json']);
      const result = JSON.parse(out) as {
        results: { ratio: number; outcome: string }[];
        failed: number;
      };
      expect(code).toBe(0);
      expect(result.failed).toBe(0);
      expect(result.results.every((r) => r.ratio === 0 && r.outcome === 'pass')).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'two exports give the same files, but for the pictures',
    async () => {
      const second = await run(dir, ['export', 'notes', '--out', 'out2']);
      expect(second.code).toBe(0);
      const same = (path: string) =>
        readFileSync(join(dir, 'out', path), 'utf8') ===
        readFileSync(join(dir, 'out2', path), 'utf8');
      for (const path of [
        'HANDOFF.md',
        'reference/manifest.json',
        'reference/index.html',
        'reference/NOTES-LIST.light.375.html',
        'reference/NOTES-DELETE-CONFIRM.dark.1280.html',
        'flows.json',
      ]) {
        expect(same(path), path).toBe(true);
      }
    },
    TIMEOUT,
  );
});

test(
  'export rejects unnamed controls at the 768 reference even when studio check passes',
  async () => {
    const dir = project();
    const contractPath = join(dir, 'design/kit/IconButton.json');
    const contract = JSON.parse(readFileSync(contractPath, 'utf8'));
    // The gate measures medium widths but only the 768 reference runs axe at this size class.
    contract.variants = { name: ['named', 'unnamed'] };
    contract.adapt = { medium: { variant: { name: 'unnamed' } } };
    writeFileSync(contractPath, JSON.stringify(contract));

    const implPath = join(dir, 'design/kit/web/IconButton.tsx');
    const impl = readFileSync(implPath, 'utf8')
      .replace('{ state, props }', '{ variant, state, props }')
      .replace(
        'aria-label={String(props.label)}',
        'aria-label={variant.name === "unnamed" ? undefined : String(props.label)}',
      );
    writeFileSync(implPath, impl);

    const checked = await run(dir, ['check']);
    expect(checked.code, checked.err + checked.out).toBe(0);

    const exported = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(exported.code, exported.err + exported.out).toBe(1);
    expect(exported.err).toContain('the references of notes do not check');
    const errors = (exported.refusal?.findings ?? []).filter(
      (finding) => finding.severity === 'error',
    );
    expect(errors.length).toBeGreaterThan(0);
    for (const error of errors) {
      expect(error).toMatchObject({
        check: 'axe',
        component: 'IconButton',
        viewport: '768',
        theme: 'light',
        message: expect.stringMatching(/^(button-name|link-name): .* \(at 768\)$/),
      });
    }
  },
  TIMEOUT,
);

function* walk(root: string, rel = ''): Generator<{ rel: string; full: string }> {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const next = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) yield* walk(root, next);
    else if (/\.(json|md|css|tsx?|svg)$/.test(entry.name))
      yield { rel: `design/${next}`, full: join(root, next) };
  }
}

describe('compare tells the regressions of the prototype page from the page itself', () => {
  // The pictures are the studio renderer's own, at 375, light, without the layout, as the prototype's.
  async function shot(change: (files: Record<string, string>) => void = () => {}) {
    const files: Record<string, string> = {};
    for (const p of walk(FIXTURE)) files[p.rel] = readFileSync(p.full, 'utf8');
    files['design/pages/proto/inbox.json'] = protoPage();
    change(files);
    const model = loadModel(files).model;
    const fonts = Object.fromEntries(
      ['Sans-400.ttf', 'Sans-700.ttf', 'Mono-400.ttf'].map((f) => [
        f,
        readFileSync(
          fileURLToPath(new URL(`../../core/fixtures/fonts/${f}`, import.meta.url)),
        ).toString('base64'),
      ]),
    );
    const plan = referencePlan(model, 'proto').filter(
      (r) => r.state === 'INBOX-LIST' && r.theme === 'light' && r.viewport === '375',
    );
    const out = await renderReferences({ model, files, fonts, plan, withLayout: false });
    return {
      png: (out.references[0] as { png: Buffer }).png,
      errors: out.findings.filter((f) => f.severity === 'error'),
    };
  }

  const withFonts = (files: Record<string, string>) => {
    const type = JSON.parse(files['design/tokens/type.json'] as string);
    type.type.family.sans.$extensions = {
      studio: { fontFiles: { 400: 'Sans-400.ttf', 700: 'Sans-700.ttf' } },
    };
    type.type.family.mono.$extensions = { studio: { fontFiles: { 400: 'Mono-400.ttf' } } };
    files['design/tokens/type.json'] = JSON.stringify(type);
  };

  test(
    'the page passes against itself, the three regressions fail',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'studio-reg-'));
      made.push(root);
      const baseline = await shot(withFonts);
      // the 20-row page runs below the viewport: the clipping is not a finding
      expect(baseline.errors).toEqual([]);
      const reference = baseline.png;
      mkdirSync(join(root, 'bundle', 'reference'), { recursive: true });
      writeFileSync(join(root, 'bundle', 'reference', 'INBOX-LIST.light.375.png'), reference);
      writeFileSync(
        join(root, 'bundle', 'reference', 'manifest.json'),
        JSON.stringify([
          { state: 'INBOX-LIST', theme: 'light', viewport: '375', width: 375, height: 812 },
        ]),
      );
      const check = async (name: string, png: Buffer) => {
        const dirName = `shots-${name}`;
        mkdirSync(join(root, dirName));
        writeFileSync(join(root, dirName, 'INBOX-LIST.light.375.png'), png);
        return run(root, ['compare', 'bundle', dirName, '--json']);
      };
      const same = await check('same', reference);
      expect(same.code).toBe(0);
      expect(JSON.parse(same.out).results[0]).toMatchObject({ ratio: 0, outcome: 'pass' });

      const regressions: Record<string, { png: Buffer }> = {
        // row 3 missing
        row: await shot((f) => {
          withFonts(f);
          f['design/pages/proto/inbox.json'] = protoPage({ skip: 2 });
        }),
        // primary swapped with danger
        swap: await shot((f) => {
          withFonts(f);
          const colors = JSON.parse(f['design/tokens/color.light.json'] as string).color;
          for (const [a, b] of [
            ['primary', 'danger'],
            ['on-primary', 'on-danger'],
          ] as const) {
            [colors[a].$value, colors[b].$value] = [colors[b].$value, colors[a].$value];
          }
          f['design/tokens/color.light.json'] = JSON.stringify({ color: colors });
        }),
        // the list shifted down by 8 px
        shift: await shot((f) => {
          withFonts(f);
          f['design/kit/web/ListItem.css'] +=
            '\n.studio-stack > .list-item:first-child { margin-top: 8px; }\n';
        }),
      };
      for (const [name, { png }] of Object.entries(regressions)) {
        const { code, out } = await check(name, png);
        const ratio = JSON.parse(out).results[0].ratio as number;
        expect(code, `${name}: ${ratio}%`).toBe(1);
        expect(ratio, name).toBeGreaterThan(5.1);
      }
    },
    TIMEOUT,
  );
});
