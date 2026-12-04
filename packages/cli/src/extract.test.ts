import { execFileSync, type SpawnSyncReturns, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Inventory,
  inventorySchema,
  renderDebt,
  scanSources,
  tokenizeDart,
} from '@studio/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { writeFilesReplacing } from './design-dir.js';
import { type Critic, main } from './index.js';
import { noBrowserReferences } from './test-support.js';

const TREE = fileURLToPath(new URL('../../core/fixtures/extract', import.meta.url));
const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const HERDR = fileURLToPath(
  new URL('../../../evals/herdr-nav/input/design_system', import.meta.url),
);
const made: string[] = [];

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    linkSync: vi.fn(fs.linkSync),
    lstatSync: vi.fn(fs.lstatSync),
    renameSync: vi.fn(fs.renameSync),
  };
});

afterEach(() => {
  vi.mocked(linkSync).mockReset();
  vi.mocked(lstatSync).mockReset();
  vi.mocked(renameSync).mockReset();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NO_BROWSER: Critic = {
  runRenderChecks: async () => [],
  renderPictures: async () => ({ written: [], findings: [] }),
  renderReferences: noBrowserReferences,
};

async function run(cwd: string, ...argv: string[]) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    cwd,
    critic: NO_BROWSER,
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

/** A git repository holding a copy of the test tree under `app/`. */
function product(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-extract-'));
  made.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  cpSync(TREE, join(dir, 'app'), { recursive: true });
  return dir;
}

function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out[relative(dir, full)] = readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

const inventoryOf = (dir: string): Inventory =>
  inventorySchema.parse(
    JSON.parse(readFileSync(join(dir, 'design/extract/inventory.json'), 'utf8')),
  );

describe('studio init --extract', () => {
  test('keeps the initialized model when another writer holds the extraction lock', async () => {
    const dir = product();
    const model = join(dir, 'design/studio.json');
    const output = join(dir, 'design/extract');
    const lock = join(output, '.lock');
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      fs.renameSync(from, to);
      if (to === model) {
        mkdirSync(output, { recursive: true });
        writeFileSync(lock, 'existing writer\n');
      }
    });

    expect(await run(dir, 'init', '--extract', 'app')).toMatchObject({
      code: 2,
      out: expect.stringContaining('wrote design/'),
      err: expect.stringContaining('another extraction is in progress'),
    });
    expect((await run(dir, 'check')).code).toBe(0);
    expect(readdirSync(output)).toEqual(['.lock']);
    expect(readFileSync(lock, 'utf8')).toBe('existing writer\n');
  });

  test('writes the model and the extraction of the paths, locations relative to the repository', async () => {
    const dir = product();
    const result = await run(dir, 'init', '--extract', 'app');
    expect(result.code).toBe(0);
    expect(result.out).toContain('skipped app/lib/broken.dart: not parsable as Dart');
    expect(result.out).toMatch(
      /extracted \d+ items from 6 files into design\/extract\/ \(3 skipped\)/,
    );
    const inventory = inventoryOf(dir);
    expect(inventory.items.find((i) => i.name === 'AppTokens.dark.bg')).toMatchObject({
      value: '#090d12ff',
      locations: ['app/lib/theme.dart:26'],
    });
    expect(inventory.skipped.map((s) => s.file)).toEqual([
      'app/lib/broken.dart',
      'app/lib/unterminated.dart',
      'app/web/broken.css',
    ]);
    expect(readFileSync(join(dir, 'design/extract/debt.md'), 'utf8')).toBe(renderDebt(inventory));
    // The model around it is the seed's, and checks clean with the extraction in it.
    expect(existsSync(join(dir, 'design/studio.json'))).toBe(true);
    expect((await run(dir, 'check')).code).toBe(0);
  });

  test('takes several paths, a file, and --extract=<path>', async () => {
    const dir = product();
    const result = await run(dir, 'init', '--extract', 'app/lib/theme.dart', 'app/web/tokens.css');
    expect(result.code).toBe(0);
    expect(result.out).toContain('from 2 files');
    const other = product();
    expect((await run(other, 'init', '--extract=app/web')).code).toBe(0);
    expect(inventoryOf(other).skipped.map((s) => s.file)).toEqual(['app/web/broken.css']);
  });

  test('a missing path exits 2 and writes nothing', async () => {
    const dir = product();
    const result = await run(dir, 'init', '--extract', 'app', 'nowhere');
    expect(result.code).toBe(2);
    expect(result.err).toContain('no such path: nowhere');
    expect(existsSync(join(dir, 'design'))).toBe(false);
  });

  test('still refuses an existing design/, and scans nothing', async () => {
    const dir = product();
    mkdirSync(join(dir, 'design'));
    const result = await run(dir, 'init', '--extract', 'app');
    expect(result.code).toBe(2);
    expect(readdirSync(join(dir, 'design'))).toEqual([]);
  });

  test('scanning the repository root reads neither .git, node_modules, build, nor a link', async () => {
    const dir = product();
    const bait = 'const x = Color(0xFF123456);\n';
    for (const sub of ['node_modules/p', 'build', 'app/.dart_tool', 'app/lib/build']) {
      mkdirSync(join(dir, sub), { recursive: true });
      writeFileSync(join(dir, sub, 'x.dart'), bait);
    }
    writeFileSync(join(dir, 'app/lib/m.g.dart'), bait);
    writeFileSync(join(dir, 'app/lib/m.freezed.dart'), bait);
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(dir, 'outside/o.dart'), 'const y = Color(0xFF765432);\n');
    symlinkSync(join(dir, 'outside'), join(dir, 'app/lib/link'));
    expect((await run(dir, 'init', '--extract', '.')).code).toBe(0);
    const values = inventoryOf(dir).items.map((i) => i.value);
    expect(values).not.toContain('#123456ff');
    // `outside/` is read as a directory of its own; the link under app/lib is not followed again.
    expect(inventoryOf(dir).items.filter((i) => i.value === '#765432ff')).toHaveLength(1);
  });
});

describe('studio extract', () => {
  async function modelled(): Promise<string> {
    const dir = product();
    expect((await run(dir, 'init')).code).toBe(0);
    return dir;
  }

  test('writes only design/extract/', async () => {
    const dir = await modelled();
    const before = tree(join(dir, 'design'));
    const result = await run(dir, 'extract', 'app');
    expect(result.code).toBe(0);
    const after = tree(join(dir, 'design'));
    const changed = Object.keys(after).filter((f) => before[f] !== after[f]);
    expect(changed.sort()).toEqual(['extract/debt.md', 'extract/inventory.json']);
    expect(Object.keys(before).every((f) => f in after)).toBe(true);
  });

  test('runs again over a changed source, replacing both files', async () => {
    const dir = await modelled();
    expect((await run(dir, 'extract', 'app')).code).toBe(0);
    const first = tree(join(dir, 'design/extract'));
    writeFileSync(join(dir, 'app/lib/theme.dart'), 'const c = Color(0xFF010203);\n');
    expect((await run(dir, 'extract', 'app/lib/theme.dart')).code).toBe(0);
    const second = tree(join(dir, 'design/extract'));
    expect(second['inventory.json']).not.toBe(first['inventory.json']);
    // The report is rewritten with the inventory.
    expect(second['debt.md']).not.toBe(first['debt.md']);
    expect(second['debt.md']).toBe(renderDebt(inventoryOf(dir)));
    expect(inventoryOf(dir).items.map((i) => i.value)).toEqual(['#010203ff']);
    // The same scan twice is byte for byte the same.
    expect((await run(dir, 'extract', 'app/lib/theme.dart')).code).toBe(0);
    expect(tree(join(dir, 'design/extract'))).toEqual(second);
  });

  test.each(['extract', 'init --extract'])(
    'refuses a second extraction process while %s publishes its reports',
    async (command) => {
      const dir = command === 'extract' ? await modelled() : product();
      const output = join(dir, 'design/extract');
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
      let second: SpawnSyncReturns<string> | undefined;
      vi.mocked(renameSync).mockImplementation((from, to) => {
        fs.renameSync(from, to);
        if (dirname(to.toString()) === output && second === undefined) {
          second = spawnSync(process.execPath, [BIN, 'extract', 'app/web'], {
            cwd: dir,
            encoding: 'utf8',
            timeout: 10_000,
          });
        }
      });

      expect(await run(dir, ...command.split(' '), 'app')).toMatchObject({ code: 0 });
      expect(second?.error).toBeUndefined();
      expect.soft(second, 'the subprocess uses dist/bin.js built by pnpm typecheck').toMatchObject({
        status: 2,
        stderr: expect.stringContaining('another extraction is in progress'),
      });
      expect.soft(readFileSync(join(output, 'debt.md'), 'utf8')).toBe(renderDebt(inventoryOf(dir)));
      expect(existsSync(join(output, '.lock'))).toBe(false);
    },
  );

  test('from a subdirectory, locations stay relative to the repository', async () => {
    const dir = await modelled();
    expect((await run(join(dir, 'app'), 'extract', 'lib')).code).toBe(0);
    expect(inventoryOf(dir).items.some((i) => i.locations.includes('app/lib/theme.dart:26'))).toBe(
      true,
    );
  });

  test('does not read the model back into itself', async () => {
    const dir = await modelled();
    expect((await run(dir, 'extract', '.')).code).toBe(0);
    expect(
      inventoryOf(dir).items.every((i) => i.locations.every((l) => !l.startsWith('design/'))),
    ).toBe(true);
  });

  test('ignores export bundles without changing the inventory or debt report', async () => {
    const dir = await modelled();
    const manifest = {
      format: 1,
      feature: 'notes',
      studioVersion: '0.1.0',
      head: null,
      dirty: true,
    };
    mkdirSync(join(dir, 'app/assets'));
    writeFileSync(
      join(dir, 'app/assets/bundle.json'),
      JSON.stringify({ ...manifest, dirty: 'true' }),
    );
    writeFileSync(join(dir, 'app/assets/tokens.css'), ':root { --app-color: #123456; }\n');
    mkdirSync(join(dir, 'app/linked'));
    symlinkSync('../../handoff/bundle.json', join(dir, 'app/linked/bundle.json'));
    writeFileSync(join(dir, 'app/linked/tokens.css'), ':root { --linked-color: #234567; }\n');

    expect((await run(dir, 'extract', '.')).code).toBe(0);
    expect(inventoryOf(dir).items).toContainEqual(
      expect.objectContaining({ locations: ['app/assets/tokens.css:1'] }),
    );
    const before = tree(join(dir, 'design/extract'));

    for (const [bundle, color] of [
      ['handoff', '#fedcba'],
      ['design/.export/notes', '#abcdef'],
    ] as const) {
      mkdirSync(join(dir, bundle, 'tokens'), { recursive: true });
      writeFileSync(join(dir, bundle, 'bundle.json'), JSON.stringify(manifest));
      writeFileSync(
        join(dir, bundle, 'tokens/tokens.css'),
        `:root { --export-color: ${color}; }\n`,
      );
    }
    writeFileSync(join(dir, 'handoff/tokens/tokens.dart'), 'const c = Color(0xFF112233);\n');

    expect((await run(dir, 'extract', '.')).code).toBe(0);
    expect(
      inventoryOf(dir)
        .items.flatMap((item) => item.locations)
        .filter((l) => l.startsWith('handoff/') || l.startsWith('design/.export/')),
    ).toEqual([]);
    expect(tree(join(dir, 'design/extract'))).toEqual(before);

    expect((await run(dir, 'extract', 'handoff', 'handoff/tokens/tokens.css')).code).toBe(0);
    expect(inventoryOf(dir)).toEqual({
      items: [],
      skipped: [
        { file: 'handoff', reason: 'a studio export bundle' },
        { file: 'handoff/tokens/tokens.css', reason: 'a studio export bundle' },
      ],
    });
  });

  test('exits 2 without a model, without a path, with an option, or on a missing path', async () => {
    const bare = product();
    expect((await run(bare, 'extract', 'app')).err).toContain('no design/ found; run studio init');
    const dir = await modelled();
    expect((await run(dir, 'extract')).code).toBe(2);
    expect((await run(dir, 'extract', '--nope', 'app')).code).toBe(2);
    expect((await run(dir, 'extract', 'nowhere')).code).toBe(2);
    expect(existsSync(join(dir, 'design/extract'))).toBe(false);
  });

  test('names a file it was given that is not Dart or CSS', async () => {
    const dir = await modelled();
    writeFileSync(join(dir, 'app/readme.md'), '# x\n');
    const result = await run(dir, 'extract', 'app/readme.md', 'app/lib/theme.dart');
    expect(result.code).toBe(0);
    expect(inventoryOf(dir).skipped).toEqual([
      { file: 'app/readme.md', reason: 'not a Dart or CSS file' },
    ]);
  });

  test('never writes through a link at design/extract', async () => {
    const dir = await modelled();
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(dir, 'design/extract'));
    const result = await run(dir, 'extract', 'app');
    expect(result.code).toBe(2);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test('rechecks the output directory at write time', async () => {
    const dir = await modelled();
    const source = join(dir, 'colors.css');
    writeFileSync(source, ':root { --color: #010203; }\n');
    expect((await run(dir, 'extract', source)).code).toBe(0);
    const output = join(dir, 'design/extract');
    const before = tree(output);
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const link = join(dir, 'alias');
    symlinkSync('app', link);
    let checkedInventory = false;
    let reportedLink = false;
    vi.mocked(lstatSync).mockImplementation((path, options) => {
      if (path === join(output, 'inventory.json')) checkedInventory = true;
      // Simulate the changed directory metadata without redirecting any real writes.
      if (path === output && checkedInventory && !reportedLink) {
        reportedLink = true;
        return fs.lstatSync(link, options);
      }
      return fs.lstatSync(path, options);
    });

    writeFileSync(source, ':root { --color: #030201; }\n');
    const result = await run(dir, 'extract', source);
    expect.soft(result).toMatchObject({
      code: 2,
      err: expect.stringContaining('design/extract is a symbolic link'),
    });
    expect(tree(output)).toEqual(before);
  });
});

describe('the sources it is given', () => {
  async function modelled(): Promise<string> {
    const dir = product();
    expect((await run(dir, 'init')).code).toBe(0);
    return dir;
  }

  test('skips an explicit file under build/ in the repository', async () => {
    const dir = await modelled();
    mkdirSync(join(dir, 'build'));
    writeFileSync(join(dir, 'build/x.dart'), 'const c = Color(0xFF010203);\n');

    expect(await run(dir, 'extract', 'build/x.dart')).toMatchObject({ code: 0 });
    expect(inventoryOf(dir)).toEqual({
      items: [],
      skipped: [{ file: 'build/x.dart', reason: 'an ignored directory' }],
    });
  });

  test('skips an explicit symlink to a file', async () => {
    const dir = await modelled();
    symlinkSync('app/lib/theme.dart', join(dir, 'link.dart'));

    expect(await run(dir, 'extract', 'link.dart')).toMatchObject({ code: 0 });
    expect(inventoryOf(dir)).toEqual({
      items: [],
      skipped: [{ file: 'link.dart', reason: 'a symbolic link' }],
    });
  });

  test('skips an explicit file below a symlinked directory in the repository', async () => {
    const dir = await modelled();
    symlinkSync('app', join(dir, 'linked-app'), 'dir');

    expect(await run(dir, 'extract', 'linked-app/lib/theme.dart')).toMatchObject({ code: 0 });
    expect(inventoryOf(dir)).toEqual({
      items: [],
      skipped: [{ file: 'linked-app/lib/theme.dart', reason: 'a symbolic link' }],
    });
  });

  test('skips an explicit node_modules directory outside the repository', async () => {
    const dir = await modelled();
    const outside = mkdtempSync(join(tmpdir(), 'studio-outside-'));
    made.push(outside);
    const input = join(outside, 'node_modules');
    mkdirSync(input);
    writeFileSync(join(input, 'x.dart'), 'const c = Color(0xFF010203);\n');

    expect(await run(dir, 'extract', input)).toMatchObject({ code: 0 });
    expect(inventoryOf(dir)).toEqual({
      items: [],
      skipped: [{ file: input, reason: 'an ignored directory' }],
    });
  });

  test('reads a regular explicit file', async () => {
    const dir = await modelled();
    writeFileSync(join(dir, 'x.dart'), 'const c = Color(0xFF010203);\n');

    expect(await run(dir, 'extract', 'x.dart')).toMatchObject({ code: 0 });
    const { items, skipped } = inventoryOf(dir);
    expect(items).toMatchObject([{ value: '#010203ff', locations: ['x.dart:1'] }]);
    expect(skipped).toEqual([]);
  });

  test('reads an explicit file when the repository is reached through a symlinked parent', async () => {
    const dir = await modelled();
    const outside = mkdtempSync(join(tmpdir(), 'studio-outside-'));
    made.push(outside);
    const parent = join(outside, 'parent');
    symlinkSync(dirname(dir), parent, 'dir');
    writeFileSync(join(dir, 'x.dart'), 'const c = Color(0xFF010203);\n');

    expect(await run(join(parent, basename(dir)), 'extract', 'x.dart')).toMatchObject({ code: 0 });
    const { items, skipped } = inventoryOf(dir);
    expect(items).toMatchObject([{ value: '#010203ff', locations: ['x.dart:1'] }]);
    expect(skipped).toEqual([]);
  });

  test('two paths outside the repository with the same file name are both read', async () => {
    const dir = await modelled();
    const outside = mkdtempSync(join(tmpdir(), 'studio-outside-'));
    made.push(outside);
    mkdirSync(join(outside, 'one'));
    mkdirSync(join(outside, 'two'));
    writeFileSync(join(outside, 'one/colors.dart'), 'const a = Color(0xFF010203);\n');
    writeFileSync(join(outside, 'two/colors.dart'), 'const b = Color(0xFF030201);\n');
    expect(
      (
        await run(
          dir,
          'extract',
          join(outside, 'one/colors.dart'),
          join(outside, 'two/colors.dart'),
        )
      ).code,
    ).toBe(0);
    const items = inventoryOf(dir).items;
    expect(items.map((i) => [i.value, i.locations[0]])).toEqual([
      ['#010203ff', `${join(outside, 'one/colors.dart')}:1`],
      ['#030201ff', `${join(outside, 'two/colors.dart')}:1`],
    ]);
  });

  test('an ignored directory is skipped when named, and what lies above it is not judged', async () => {
    const dir = await modelled();
    const outside = mkdtempSync(join(tmpdir(), 'studio-outside-'));
    made.push(outside);
    mkdirSync(join(outside, 'build/nested'), { recursive: true });
    writeFileSync(join(outside, 'build/nested/colors.dart'), 'const a = Color(0xFF010203);\n');
    writeFileSync(join(outside, 'build/nested/m.g.dart'), 'const b = Color(0xFF030201);\n');
    // A generated file named on purpose is not read either, and is not counted.
    const result = await run(
      dir,
      'extract',
      join(outside, 'build'),
      join(outside, 'build/nested'),
      join(outside, 'build/nested/m.g.dart'),
    );
    expect(result.code).toBe(0);
    expect(result.out).toContain('from 1 file into');
    const inventory = inventoryOf(dir);
    expect(inventory.items.map((i) => i.value)).toEqual(['#010203ff']);
    expect(inventory.skipped.map((s) => s.reason)).toEqual([
      'an ignored directory',
      'a generated file',
    ]);
  });

  test('a file of the model itself, named or through a link, is not read back', async () => {
    const dir = await modelled();
    symlinkSync(join(dir, 'design'), join(dir, 'app/alias'));
    const result = await run(
      dir,
      'extract',
      'design/kit/web/Button.css',
      'app/alias/kit/web/Button.css',
      'app/web/tokens.css',
    );
    expect(result.code).toBe(0);
    const reason = 'inside design/, which is the model, not a source';
    expect(inventoryOf(dir).skipped).toEqual([
      { file: 'app/alias/kit/web/Button.css', reason },
      { file: 'design/kit/web/Button.css', reason },
    ]);
    expect(
      inventoryOf(dir).items.every((i) => i.locations.every((l) => l.startsWith('app/'))),
    ).toBe(true);
  });

  test('a target that is a directory exits 2 before anything is replaced', async () => {
    const dir = await modelled();
    expect((await run(dir, 'extract', 'app')).code).toBe(0);
    const before = tree(join(dir, 'design/extract'));
    rmSync(join(dir, 'design/extract/debt.md'));
    mkdirSync(join(dir, 'design/extract/debt.md'));
    writeFileSync(join(dir, 'app/lib/theme.dart'), 'const c = Color(0xFF010203);\n');
    const result = await run(dir, 'extract', 'app');
    expect(result.code).toBe(2);
    expect(result.err).toContain('design/extract/debt.md exists and is not a file');
    expect(readFileSync(join(dir, 'design/extract/inventory.json'), 'utf8')).toBe(
      before['inventory.json'],
    );
  });

  test('a staging name that is taken fails before any file is replaced', async () => {
    const dir = await modelled();
    expect((await run(dir, 'extract', 'app')).code).toBe(0);
    const before = tree(join(dir, 'design/extract'));
    writeFileSync(join(dir, 'app/lib/theme.dart'), 'const c = Color(0xFF010203);\n');
    // The second file's temporary name is already there: nothing may be replaced.
    writeFileSync(join(dir, `design/extract/debt.md.${process.pid}.tmp`), 'mine');
    await expect(run(dir, 'extract', 'app')).resolves.toMatchObject({ code: 2 });
    expect(tree(join(dir, 'design/extract'))).toEqual({
      ...before,
      [`debt.md.${process.pid}.tmp`]: 'mine',
    });
    expect(existsSync(join(dir, 'design/extract/.lock'))).toBe(false);
  });

  test.each(['existing reports', 'no reports', 'unsupported hard links'])(
    'rolls back a failed debt.md publish with %s',
    async (initial) => {
      const dir = await modelled();
      const output = join(dir, 'design/extract');
      const inventory = join(output, 'inventory.json');
      const source = 'app/lib/theme.dart';
      const existing = initial !== 'no reports';
      let before: Record<string, string> = {};
      if (existing) {
        writeFileSync(join(dir, source), 'const label = TextStyle(fontSize: 12);\n');
        expect((await run(dir, 'extract', source)).code).toBe(0);
        chmodSync(inventory, 0o640);
        before = tree(output);
      }
      if (initial === 'unsupported hard links') {
        vi.mocked(linkSync).mockImplementationOnce(() => {
          throw Object.assign(new Error('hard links unsupported'), { code: 'ENOTSUP' });
        });
      }
      writeFileSync(join(dir, source), 'const label = TextStyle(fontSize: 24);\n');
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
      vi.mocked(renameSync).mockImplementation((from, to) => {
        if (to === join(output, 'debt.md')) {
          throw Object.assign(new Error('EPERM publishing debt.md'), { code: 'EPERM' });
        }
        fs.renameSync(from, to);
      });

      expect(await run(dir, 'extract', source)).toMatchObject({
        code: 2,
        err: expect.stringContaining('EPERM publishing debt.md'),
      });
      expect(readdirSync(output).sort()).toEqual(Object.keys(before).sort());
      expect(tree(output)).toEqual(before);
      if (existing) expect(lstatSync(inventory).mode & 0o777).toBe(0o640);
    },
  );

  test('restores a symbolic link at a replaced target without following it', () => {
    const dir = product();
    const target = join(dir, 'inventory.json');
    const blocked = join(dir, 'debt.md');
    symlinkSync('missing.json', target);
    mkdirSync(blocked);
    writeFileSync(join(blocked, 'keep'), 'previous');

    expect(() =>
      writeFilesReplacing([
        [target, 'new'],
        [blocked, 'new'],
      ]),
    ).toThrow();
    expect(readlinkSync(target)).toBe('missing.json');
    expect(existsSync(join(dir, 'missing.json'))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['.git', 'app', 'debt.md', 'inventory.json']);
    expect(readFileSync(join(blocked, 'keep'), 'utf8')).toBe('previous');
  });

  test('reports a failed restore and keeps its backup while rolling back other files', async () => {
    const dir = product();
    const added = join(dir, 'added');
    const target = join(dir, 'inventory.json');
    const blocked = join(dir, 'debt.md');
    const backup = `${target}.${process.pid}.tmp.previous`;
    const writeError = new Error('EPERM publishing debt.md');
    const restoreError = new Error('EPERM restoring inventory.json');
    writeFileSync(target, 'previous');
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === blocked) throw writeError;
      if (from === backup) throw restoreError;
      fs.renameSync(from, to);
    });

    expect(() =>
      writeFilesReplacing([
        [added, 'new'],
        [target, 'new'],
        [blocked, 'new'],
      ]),
    ).toThrow(
      expect.objectContaining({
        message: expect.stringContaining(backup),
        errors: [writeError, expect.objectContaining({ cause: restoreError })],
      }),
    );
    expect(readFileSync(backup, 'utf8')).toBe('previous');
    expect(existsSync(added)).toBe(false);
    expect(existsSync(`${blocked}.${process.pid}.tmp`)).toBe(false);
  });

  test('keeps the write error when lock cleanup also fails', async () => {
    const dir = await modelled();
    const lock = join(dir, 'design/extract/.lock');
    mkdirSync(join(dir, 'design/extract/debt.md'), { recursive: true });
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(lstatSync).mockImplementation((path, options) => {
      if (path === lock) throw new Error('cannot inspect lock');
      return fs.lstatSync(path, options);
    });

    expect(await run(dir, 'extract', 'app')).toMatchObject({
      code: 2,
      err: expect.stringContaining('design/extract/debt.md exists and is not a file'),
    });
    expect(readFileSync(lock, 'utf8')).toBe(`${process.pid}\n`);
  });

  test('no cut of a real file throws: the scan lists it or reads it', () => {
    const files: Record<string, string> = {};
    for (const name of readdirSync(HERDR)) files[name] = readFileSync(join(HERDR, name), 'utf8');
    let scans = 0;
    for (const [name, text] of Object.entries(files)) {
      for (let cut = 1; cut < text.length; cut += Math.ceil(text.length / 60)) {
        const slice = text.slice(0, cut);
        const inventory = scanSources({ ...files, [name]: slice });
        inventorySchema.parse(inventory);
        // A file that ends other than with `;` or `}` was cut: it is listed, not read.
        let last: string | undefined;
        try {
          last = tokenizeDart(slice).at(-1)?.text;
        } catch {
          last = '(unparsable)';
        }
        const listed = inventory.skipped.some((s) => s.file === name);
        expect(listed, `${name} cut at ${cut}`).toBe(
          last !== undefined && last !== ';' && last !== '}',
        );
        scans++;
      }
    }
    expect(scans).toBeGreaterThan(500);
  });
});

describe("herdr-anywhere's design system", () => {
  let savedDebt = '';
  async function scanHerdr(): Promise<Inventory> {
    const dir = mkdtempSync(join(tmpdir(), 'studio-herdr-'));
    made.push(dir);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    cpSync(HERDR, join(dir, 'design_system'), { recursive: true });
    expect((await run(dir, 'init', '--extract', 'design_system')).code).toBe(0);
    savedDebt = readFileSync(join(dir, 'design/extract/debt.md'), 'utf8');
    return inventoryOf(dir);
  }

  test("the inventory holds HerdrSpacing's constants, the two font families and both themes", async () => {
    const inventory = await scanHerdr();
    expect(inventory.skipped).toEqual([]);
    const named = (name: string) => inventory.items.find((i) => i.name === name);
    const spacing = [2, 4, 6, 8, 10, 12, 14, 16, 20];
    for (const n of spacing) {
      expect(named(`HerdrSpacing.space${n}`), `space${n}`).toMatchObject({
        kind: 'length',
        value: n,
        locations: [expect.stringMatching(/herdr_theme\.dart:\d+$/)],
      });
    }
    expect(named('HerdrTypography.uiFamily')).toMatchObject({ fontFamily: 'Inter' });
    expect(named('HerdrTypography.monoFamily')).toMatchObject({ fontFamily: 'JetBrains Mono' });
    const dark = {
      bg: '#090d12ff',
      surface: '#0f151dff',
      surfaceElevated: '#161f2bff',
      fg: '#e6edf3ff',
      muted: '#9fb0c3ff',
      border: '#243040ff',
      borderStrong: '#3a4f66ff',
      accent: '#14b8a6ff',
      accentFg: '#042f2eff',
      accBg: '#14b8a61c',
      ok: '#22c55eff',
      okBg: '#22c55e1c',
      warn: '#f59e0bff',
      warnBg: '#f59e0b1c',
      danger: '#f87171ff',
      dangerFg: '#140505ff',
      dangerBg: '#f052521f',
      neutralBg: '#64748b20',
      selBg: '#14b8a620',
    };
    const light = {
      bg: '#f2f4f7ff',
      surface: '#ffffffff',
      surfaceElevated: '#f6f8faff',
      fg: '#111827ff',
      muted: '#4b5563ff',
      border: '#cbd5e1ff',
      borderStrong: '#94a3b8ff',
      accent: '#115e59ff',
      accentFg: '#ffffffff',
      accBg: '#0f766e16',
      ok: '#14532dff',
      okBg: '#16a34a18',
      warn: '#92400eff',
      warnBg: '#d9770618',
      danger: '#b91c1cff',
      dangerFg: '#ffffffff',
      dangerBg: '#dc262618',
      neutralBg: '#64748b18',
      selBg: '#0f766e16',
    };
    for (const [theme, colors] of [
      ['dark', dark],
      ['light', light],
    ] as const) {
      const found = Object.fromEntries(
        inventory.items
          .filter((i) => i.name?.startsWith(`HerdrThemeTokens.${theme}.`))
          .map((i) => [(i.name as string).split('.').pop(), i.value]),
      );
      expect(found).toEqual(colors);
    }
  });

  test('lists the 42 widget classes and reads the debt of the real files', async () => {
    const inventory = await scanHerdr();
    const components = inventory.items.filter((i) => i.kind === 'component');
    expect(components).toHaveLength(42);
    expect(components.find((c) => c.name === 'HerdrChip')?.params).toContain('label');
    // `Color.alphaBlend(selBg, surface)` names instance fields: listed, not resolved.
    expect(
      inventory.items.find((i) => i.raw === 'Color.alphaBlend(selBg, surface)')?.value,
    ).toBeNull();
    // The off-grid spacings the NAV rebuild has to remove are in the report.
    expect(savedDebt).toBe(renderDebt(inventory));
    const md = savedDebt;
    expect(md).toMatch(/\| 6px \| \d+ \| OFF \|/);
    expect(md).toContain('| 8px |');
  });
});
