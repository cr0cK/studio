import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findingSchema } from '@studio/core';
import { readDesignFiles } from '@studio/server';
import { afterEach, describe, expect, test } from 'vitest';
import { readHeadFiles, readSeedFiles } from './design-dir.js';
import { type Critic, HELP, main } from './index.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const made: string[] = [];

/** A git repository holding a copy of the demo model. */
function project(git = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-cli-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  addDemoFonts(join(dir, 'design'));
  if (git) execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

/** An empty git repository, in a directory named `name`. */
function emptyRepo(name = 'acme', git = true): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'studio-cli-')), name);
  made.push(dir.slice(0, dir.length - name.length - 1));
  mkdirSync(dir);
  if (git) execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

/** Every file under a directory, as a map of relative paths to contents. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[relative(dir, full)] = readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A critic that draws nothing: the commands are tested here, Chromium in the critic's tests. */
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

// biome-ignore lint/suspicious/noExplicitAny: tests edit JSON files freely
type Json = any;

const edit = (dir: string, path: string, fn: (json: Json) => void) => {
  const file = join(dir, path);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  fn(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
};

describe('studio font-install', () => {
  const sources = fileURLToPath(new URL('../../core/fixtures/fonts', import.meta.url));
  const font = join(sources, 'Sans-400.ttf');

  test.each([
    { destination: 'Brief Font.ttf', args: [] },
    { destination: 'direction-2/Brief Font.ttf', args: ['--direction', '2'] },
  ])('installs the font for type.json at $destination', async ({ destination, args }) => {
    const root = project();
    const brief = join(root, 'brief');
    mkdirSync(brief);
    rmSync(join(root, 'design/fonts'), { recursive: true });
    cpSync(font, join(brief, 'Brief Font.ttf'));
    const installed = await run(brief, 'font-install', 'Brief Font.ttf', ...args);
    expect(installed).toEqual({ code: 0, out: `design/fonts/${destination}\n`, err: '' });
    const installedFont = join(root, 'design/fonts', destination);
    expect(readFileSync(installedFont)).toEqual(readFileSync(font));
    writeFileSync(installedFont, 'previous font');
    expect(await run(brief, 'font-install', 'Brief Font.ttf', ...args)).toEqual(installed);
    expect(readFileSync(installedFont)).toEqual(readFileSync(font));

    const license = join(root, 'OFL.txt');
    const licenseBytes = Buffer.from('Copyright © Studio\r\n', 'latin1');
    writeFileSync(license, licenseBytes);
    expect((await run(root, 'font-install', license, ...args)).code).toBe(0);
    expect(
      readFileSync(join(root, 'design/fonts', destination.replace('Brief Font.ttf', 'OFL.txt'))),
    ).toEqual(licenseBytes);
    for (const file of ['Sans-700.ttf', 'Mono-400.ttf']) {
      expect((await run(root, 'font-install', join(sources, file), ...args)).code).toBe(0);
    }
    edit(root, 'design/tokens/type.json', (j) => {
      j.type.family.sans.$extensions.studio.fontFiles = {
        400: destination,
        700: destination.replace('Brief Font.ttf', 'Sans-700.ttf'),
      };
      j.type.family.mono.$extensions.studio.fontFiles = {
        400: destination.replace('Brief Font.ttf', 'Mono-400.ttf'),
      };
    });
    expect(await run(root, 'check', '--quick')).toMatchObject({ code: 0, out: 'no findings\n' });
  });

  test('refuses traversal, unsupported file types, and a symlink source', async () => {
    const root = project();
    rmSync(join(root, 'design/fonts'), { recursive: true });
    cpSync(font, join(root, 'unsupported.bin'));
    writeFileSync(join(root, 'fake.ttf'), 'not a font');
    symlinkSync(font, join(root, 'linked.ttf'));
    for (const [args, error] of [
      [[font, '--direction', '../escape'], /positive integer/],
      [[font, '--direction', '01'], /positive integer/],
      [['unsupported.bin'], /font extension/],
      [['fake.ttf'], /font signature/],
      [['linked.ttf'], /symbolic link|ELOOP/],
    ] as const) {
      expect(await run(root, 'font-install', ...args)).toMatchObject({ code: 2, err: error });
    }
    expect(existsSync(join(root, 'design/fonts'))).toBe(false);
  });

  test('preserves a directory at the destination filename', async () => {
    const root = project();
    const target = join(root, 'design/fonts/direction-2/Sans-400.ttf');
    mkdirSync(target, { recursive: true });
    const contents = join(target, 'untouched');
    writeFileSync(contents, 'keep');

    expect(await run(root, 'font-install', font, '--direction', '2')).toMatchObject({
      code: 2,
      err: /not a regular file/,
    });
    expect(readFileSync(contents, 'utf8')).toBe('keep');
  });

  test.each(['fonts', 'fonts/direction-2', 'fonts/direction-2/Sans-400.ttf'])(
    'refuses a symbolic link at design/%s',
    async (link) => {
      const root = project();
      const outside = emptyRepo('outside', false);
      const target = join(root, 'design', link);
      const isFile = link.endsWith('.ttf');
      const external = join(outside, 'untouched');
      writeFileSync(external, 'keep');
      if (isFile) mkdirSync(join(root, 'design/fonts/direction-2'));
      rmSync(target, { recursive: true, force: true });
      symlinkSync(isFile ? external : outside, target);

      expect(await run(root, 'font-install', font, '--direction', '2')).toMatchObject({
        code: 2,
        err: /symbolic link/,
      });
      expect(lstatSync(target).isSymbolicLink()).toBe(true);
      expect(readdirSync(outside)).toEqual(['untouched']);
      expect(readFileSync(external, 'utf8')).toBe('keep');
    },
  );
});

describe('studio check', () => {
  test('exits 0 on a clean model', async () => {
    const { code, out } = await run(project(), 'check');
    expect(code).toBe(0);
    expect(out).toBe('no findings\n');
  });

  test('exits 1 on an error, and says where', async () => {
    const dir = project();
    edit(dir, 'design/pages/notes/note-edit.json', (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    const { code, out } = await run(dir, 'check');
    expect(code).toBe(1);
    expect(out).toContain('primary-action');
    expect(out).toContain('design/pages/notes/note-edit.json#/states/0');
    expect(out).toMatch(/1 error|\d+ errors/);
  });

  test('a warning alone does not fail the run', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design/layers.json'), '{ nope');
    const { code } = await run(dir, 'check');
    expect(code).toBe(1); // the malformed file itself is an error
    // A skipped check is a warning: it never raises the code by itself.
    const warnings = (await run(dir, 'check', '--json')).out;
    expect(JSON.parse(warnings).some((f: { severity: string }) => f.severity === 'warning')).toBe(
      true,
    );
  });

  test('--json prints one array that parses against the finding schema', async () => {
    const dir = project();
    edit(dir, 'design/tokens/color.light.json', (j) => {
      j.color['on-primary'].$value = {
        colorSpace: 'srgb',
        components: [0.2314, 0.5098, 0.9647],
        hex: '#3b82f6',
      };
    });
    const { code, out } = await run(dir, 'check', '--json');
    expect(code).toBe(1);
    const findings = JSON.parse(out) as unknown[];
    expect(Array.isArray(findings)).toBe(true);
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(findingSchema.safeParse(f).success).toBe(true);
    expect(findings).toContainEqual(
      expect.objectContaining({
        check: 'token-contrast',
        file: 'design/tokens/color.light.json',
        pointer: '/color/on-primary',
      }),
    );
  });

  test('--json prints an empty array for a clean model', async () => {
    const { code, out } = await run(project(), 'check', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual([]);
  });

  test('malformed JSON gives its line', async () => {
    const dir = project();
    const file = join(dir, 'design/entities.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"icon": "folder",', '"icon": ,'));
    const line =
      readFileSync(file, 'utf8')
        .split('\n')
        .findIndex((l) => l.includes('"icon": ,')) + 1;
    const { code, out } = await run(dir, 'check', '--json');
    expect(code).toBe(1);
    expect(JSON.parse(out)).toContainEqual(
      expect.objectContaining({ check: 'schema', file: 'design/entities.json', line }),
    );
  });

  test('finds design/ in a parent directory', async () => {
    const dir = project();
    mkdirSync(join(dir, 'app/src'), { recursive: true });
    expect((await run(join(dir, 'app/src'), 'check')).code).toBe(0);
  });

  test('checks only the pages it is given', async () => {
    const dir = project();
    edit(dir, 'design/pages/notes/note-edit.json', (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    expect((await run(dir, 'check', 'notes-list')).code).toBe(0);
    expect((await run(dir, 'check', 'note-edit')).code).toBe(1);
    const unknown = await run(dir, 'check', 'nope');
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('no such page: nope');
  });

  test('exits 2 when it could not run', async () => {
    const noDesign = mkdtempSync(join(tmpdir(), 'studio-cli-'));
    made.push(noDesign);
    const a = await run(noDesign, 'check');
    expect(a.code).toBe(2);
    expect(a.err).toContain('no design/ found; run studio init');
    const b = await run(project(false), 'check');
    expect(b.code).toBe(2);
    expect(b.err).toContain('not a git repository');
    expect((await run(project(), 'check', '--bogus')).code).toBe(2);
  });

  test('exits 2 on an unsupported model, naming the version it needs', async () => {
    const dir = project();
    edit(dir, 'design/studio.json', (j) => {
      j.model = 2;
    });
    const { code, err, out } = await run(dir, 'check', '--json');
    expect(code).toBe(2);
    expect(err).toContain('model 1');
    expect(out).toBe('');
  });
});

describe('studio ia', () => {
  test('writes design/IA.md, the same twice', async () => {
    const dir = project();
    const first = await run(dir, 'ia');
    expect(first.code).toBe(0);
    const ia = readFileSync(join(dir, 'design/IA.md'), 'utf8');
    expect(ia).toContain('### note');
    expect(ia).toContain('| folderId | string | key, ref folder |');
    expect(ia).toContain(
      '| notes/notes-list | `/notes` | list-detail | notes: note[], selected: note (local) |',
    );
    expect(ia).toContain('| Notes | note | NOTES-LIST |');
    expect((await run(dir, 'ia')).code).toBe(0);
    expect(readFileSync(join(dir, 'design/IA.md'), 'utf8')).toBe(ia);
    expect((await run(dir, 'check')).code).toBe(0);
  });

  test('replaces a symbolic link at design/IA.md instead of following it', async () => {
    const dir = project();
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'keep');
    symlinkSync(outside, join(dir, 'design/IA.md'));
    expect((await run(dir, 'ia')).code).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(readFileSync(join(dir, 'design/IA.md'), 'utf8')).toContain('# Information architecture');
    expect(lstatSync(join(dir, 'design/IA.md')).isSymbolicLink()).toBe(false);
  });

  test('keeps the mode of a regular IA.md despite the umask, gives a link the default', async () => {
    const dir = project();
    expect((await run(dir, 'ia')).code).toBe(0);
    chmodSync(join(dir, 'design/IA.md'), 0o664);
    const umask = process.umask(0o077);
    try {
      expect((await run(dir, 'ia')).code).toBe(0);
    } finally {
      process.umask(umask);
    }
    expect(statSync(join(dir, 'design/IA.md')).mode & 0o777).toBe(0o664);
  });

  test('a stale temp file of the same name is neither removed nor followed', async () => {
    const dir = project();
    const temp = join(dir, `design/IA.md.${process.pid}.tmp`);
    writeFileSync(temp, 'stale');
    await expect(run(dir, 'ia')).rejects.toThrow(/EEXIST/);
    expect(readFileSync(temp, 'utf8')).toBe('stale');
  });

  test('does not write when the model does not load, and exits 2 outside a model', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design/entities.json'), '{');
    const bad = await run(dir, 'ia');
    expect(bad.code).toBe(1);
    expect(() => readFileSync(join(dir, 'design/IA.md'))).toThrow();
    edit(project(), 'design/studio.json', () => {});
    expect((await run(project(false), 'ia')).code).toBe(2);
  });
});

describe('design/ discovery', () => {
  test('stops at the root of the git work tree: an enclosing repository is never used', async () => {
    const outer = project();
    const inner = join(outer, 'vendor');
    mkdirSync(inner);
    execFileSync('git', ['init', '-q'], { cwd: inner });
    for (const command of ['check', 'ia', 'fixtures']) {
      expect([command, (await run(inner, command)).code]).toEqual([command, 2]);
    }
    expect(existsSync(join(outer, 'design/IA.md'))).toBe(false);
    // From a subdirectory of the same work tree the model is still found.
    mkdirSync(join(outer, 'a/b'), { recursive: true });
    expect((await run(join(outer, 'a/b'), 'check')).code).toBe(0);
  });
});

describe('inside the .git of a nested repository', () => {
  test('no enclosing design/ is used', async () => {
    const outer = project();
    const inner = join(outer, 'vendor');
    mkdirSync(inner);
    execFileSync('git', ['init', '-q'], { cwd: inner });
    for (const command of ['check', 'ia', 'fixtures']) {
      const result = await run(join(inner, '.git'), command);
      expect([command, result.code, result.err]).toEqual([
        command,
        2,
        'studio: not a git repository\n',
      ]);
    }
    expect(existsSync(join(outer, 'design/IA.md'))).toBe(false);
  });
});

describe('a symbolic link named design', () => {
  test('is not followed: no design/ is found, so nothing is written through it', async () => {
    const dir = emptyRepo();
    const elsewhere = project();
    symlinkSync(join(elsewhere, 'design'), join(dir, 'design'));
    const before = tree(join(elsewhere, 'design'));
    for (const command of ['check', 'ia', 'fixtures']) {
      const result = await run(dir, command);
      expect([command, result.code, result.err]).toEqual([
        command,
        2,
        'studio: no design/ found; run studio init\n',
      ]);
    }
    expect(tree(join(elsewhere, 'design'))).toEqual(before);
  });
});

describe('studio init', () => {
  const seedFontWarnings = ['display', 'code'].map((role) =>
    expect.objectContaining({
      check: 'asset',
      severity: 'warning',
      file: 'design/tokens/type.json',
      pointer: `/type/${role}/$value/fontFamily`,
    }),
  );

  test('names the product after the main checkout from a linked worktree', async () => {
    const dir = emptyRepo();
    const worktree = join(dir, '.claude', 'worktrees', 'feature');
    execFileSync('git', ['worktree', 'add', '--orphan', '-b', 'feature', worktree], { cwd: dir });

    expect((await run(worktree, 'init')).code).toBe(0);
    const title = readFileSync(join(worktree, 'design/DESIGN.md'), 'utf8').split('\n')[0];
    expect(title).toBe('# acme design');
    const studio = JSON.parse(readFileSync(join(worktree, 'design/studio.json'), 'utf8'));
    expect(studio.product).toBe('acme');
  });

  test('in an empty git repository writes a model that passes studio check at stage ia', async () => {
    const dir = emptyRepo();
    const result = await run(dir, 'init');
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/^wrote design\/ \(\d+ files, stage ia\)\n$/);
    const studio = JSON.parse(readFileSync(join(dir, 'design/studio.json'), 'utf8'));
    expect(studio).toEqual({
      model: 1,
      product: 'acme',
      locale: 'en',
      stage: 'ia',
      minTarget: 44,
      viewports: {},
      copy: { more: 'More' },
      provenance: { source: 'seed' },
    });
    expect(readFileSync(join(dir, 'design/.gitignore'), 'utf8')).toBe(
      '/.studio/\n/.render/\n/.export/\n',
    );
    expect(readFileSync(join(dir, 'design/DESIGN.md'), 'utf8')).toBe(
      '# acme design\n\n## Intent\n\n## Decisions\n',
    );
    const check = await run(dir, 'check');
    expect(check.out).toMatch(/^warning\s+asset\s+/);
    expect(check.code).toBe(0);
    expect(JSON.parse((await run(dir, 'check', '--json')).out)).toEqual(seedFontWarnings);
  });

  test('writes the seed catalog as it is, and nothing outside design/', async () => {
    const dir = emptyRepo();
    expect((await run(dir, 'init')).code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(['.git', 'design']);
    const written = tree(join(dir, 'design'));
    const seed = readSeedFiles();
    for (const [path, text] of Object.entries(seed)) expect(written[path], path).toBe(text);
    const own = ['studio.json', '.gitignore', 'DESIGN.md', 'entities.json'];
    expect(Object.keys(written).sort()).toEqual([...Object.keys(seed), ...own].sort());
    const kit = Object.keys(written).filter((p) => /^kit\/[A-Z][A-Za-z]*\.json$/.test(p));
    expect(kit).toHaveLength(16);
  });

  test('a model at stage ia can move up to the kit stage with the seed kit clean', async () => {
    const dir = emptyRepo();
    expect((await run(dir, 'init')).code).toBe(0);
    edit(dir, 'design/studio.json', (j) => {
      j.stage = 'kit';
    });
    const found = JSON.parse((await run(dir, 'check', '--json')).out);
    // The sample page is still needed at this stage.
    expect(found).toEqual([
      ...seedFontWarnings,
      expect.objectContaining({ check: 'sample', severity: 'error' }),
    ]);
  });

  test('is the same bytes twice, and in two repositories of the same name', async () => {
    const a = emptyRepo();
    const b = emptyRepo();
    expect((await run(a, 'init')).code).toBe(0);
    expect((await run(b, 'init')).code).toBe(0);
    expect(tree(join(a, 'design'))).toEqual(tree(join(b, 'design')));
  });

  test('refuses an existing design/ and leaves it as it is', async () => {
    const dir = project();
    const before = tree(join(dir, 'design'));
    const result = await run(dir, 'init');
    expect(result.code).toBe(2);
    expect(result.err).toContain('design/ already exists');
    expect(tree(join(dir, 'design'))).toEqual(before);
  });

  test('refuses an empty design/, a file or a link named design, and never writes through a link', async () => {
    const empty = emptyRepo();
    mkdirSync(join(empty, 'design'));
    expect((await run(empty, 'init')).code).toBe(2);
    expect(readdirSync(join(empty, 'design'))).toEqual([]);

    const file = emptyRepo();
    writeFileSync(join(file, 'design'), 'x');
    expect((await run(file, 'init')).code).toBe(2);
    expect(readFileSync(join(file, 'design'), 'utf8')).toBe('x');

    const link = emptyRepo();
    const outside = join(link, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(link, 'design'));
    expect((await run(link, 'init')).code).toBe(2);
    expect(readdirSync(outside)).toEqual([]);

    const dangling = emptyRepo();
    symlinkSync(join(dangling, 'nowhere'), join(dangling, 'design'));
    expect((await run(dangling, 'init')).code).toBe(2);
    expect(existsSync(join(dangling, 'nowhere'))).toBe(false);
  });

  test('exits 2 outside a git repository, and writes nothing', async () => {
    const dir = emptyRepo('acme', false);
    const result = await run(dir, 'init');
    expect(result.code).toBe(2);
    expect(result.err).toBe('studio: not a git repository\n');
    expect(readdirSync(dir)).toEqual([]);
  });

  test('exits 2 inside .git, which is not a work tree', async () => {
    const dir = emptyRepo();
    const result = await run(join(dir, '.git'), 'init');
    expect(result.code).toBe(2);
    expect(result.err).toBe('studio: not a git repository\n');
    expect(existsSync(join(dir, '.git/design'))).toBe(false);
  });

  test('exits 2 on an unknown option or a stray argument, and writes nothing', async () => {
    const dir = emptyRepo();
    expect((await run(dir, 'init', '--nope')).code).toBe(2);
    expect((await run(dir, 'init', 'extra')).code).toBe(2);
    expect((await run(dir, 'init', '--extract')).code).toBe(2);
    expect((await run(dir, 'init', '--extract=')).code).toBe(2);
    expect(readdirSync(dir)).toEqual(['.git']);
  });

  test('refuses when a parent of the work tree already has a model, which it would shadow', async () => {
    const dir = project();
    const child = join(dir, 'app');
    mkdirSync(child);
    const result = await run(child, 'init');
    expect(result.code).toBe(2);
    expect(result.err).toContain('../design/ already exists');
    expect(existsSync(join(child, 'design'))).toBe(false);
  });

  test('puts design/ in a subdirectory and names the product after the checkout', async () => {
    const dir = emptyRepo();
    const child = join(dir, 'app');
    mkdirSync(child);
    expect((await run(child, 'init')).code).toBe(0);
    expect(JSON.parse(readFileSync(join(child, 'design/studio.json'), 'utf8')).product).toBe(
      'acme',
    );
    expect(existsSync(join(dir, 'design'))).toBe(false);
  });

  test('an unreadable seed exits 2 and leaves no design/', async () => {
    const dir = emptyRepo();
    let err = '';
    const code = await main(['init'], {
      cwd: dir,
      seedDir: join(dir, 'no-such-seed'),
      stdout: () => {},
      stderr: (t) => {
        err += t;
      },
    });
    expect(code).toBe(2);
    expect(err).toContain('cannot read the seed catalog');
    expect(readdirSync(dir)).toEqual(['.git']);
  });

  test('a product name with a newline or a trailing space gives a model that checks clean', async () => {
    for (const name of ['Acme\n## Extra', 'Product ']) {
      const dir = emptyRepo(name);
      expect((await run(dir, 'init')).code).toBe(0);
      expect(JSON.parse(readFileSync(join(dir, 'design/studio.json'), 'utf8')).product).toBe(name);
      const check = await run(dir, 'check', '--json');
      expect(check.code).toBe(0);
      expect(JSON.parse(check.out)).toEqual(seedFontWarnings);
    }
  });
});

describe('studio fixtures', () => {
  const notes = (dir: string) => join(dir, 'design/data/note.json');

  test('rewrites the derived sets byte for byte the same, twice, and touches no other file', async () => {
    const dir = project();
    const before = tree(join(dir, 'design'));
    const first = await run(dir, 'fixtures');
    expect(first.code).toBe(0);
    expect(first.out).toBe('rewrote 2 fixture files\n');
    const afterOnce = tree(join(dir, 'design'));
    expect((await run(dir, 'fixtures')).code).toBe(0);
    expect(tree(join(dir, 'design'))).toEqual(afterOnce);
    // The demo model ships its derived sets, so a run changes nothing.
    expect(afterOnce).toEqual(before);
  });

  test('rebuilds the derived sets from typical, and the model still checks clean', async () => {
    const dir = project();
    edit(dir, 'design/data/note.json', (j) => {
      j.typical[0].title = 'Groceries and more';
      delete j.many;
      j.empty = [j.typical[0]];
    });
    expect((await run(dir, 'fixtures')).code).toBe(0);
    const file = JSON.parse(readFileSync(notes(dir), 'utf8'));
    expect(Object.keys(file)).toEqual(['typical', 'empty', 'long', 'many', 'sparse', 'i18n']);
    expect(file.empty).toEqual([]);
    expect(file.many).toHaveLength(500);
    expect(file.many[0].title).toBe('Groceries and more');
    expect(file.i18n[0].title).toBe('Groceries and more àéîõü');
    const check = await run(dir, 'check');
    expect([check.code, check.out]).toEqual([0, 'no findings\n']);
  });

  test('keeps a set it does not derive, after the derived ones', async () => {
    const dir = project();
    edit(dir, 'design/data/folder.json', (j) => {
      j.mine = [j.typical[0]];
    });
    expect((await run(dir, 'fixtures')).code).toBe(0);
    const file = JSON.parse(readFileSync(join(dir, 'design/data/folder.json'), 'utf8'));
    expect(Object.keys(file)).toEqual([
      'typical',
      'empty',
      'long',
      'many',
      'sparse',
      'i18n',
      'mine',
    ]);
    expect(file.mine).toEqual([file.typical[0]]);
  });

  test('never writes through a symbolic link: a linked data file is not read, so it is refused', async () => {
    const dir = project();
    const outside = join(dir, 'outside.json');
    writeFileSync(outside, readFileSync(notes(dir), 'utf8'));
    rmSync(notes(dir));
    symlinkSync(outside, notes(dir));
    const before = readFileSync(outside, 'utf8');
    const result = await run(dir, 'fixtures');
    expect(result.code).toBe(1);
    expect(result.out).toContain('entity note has no design/data/note.json');
    expect(readFileSync(outside, 'utf8')).toBe(before);
    expect(lstatSync(notes(dir)).isSymbolicLink()).toBe(true);
  });

  test('writes nothing when a later entity has no typical set, or no data file', async () => {
    const noTypical = project();
    edit(noTypical, 'design/data/folder.json', (j) => {
      j.typical[0].name = 'Changed';
    });
    edit(noTypical, 'design/data/note.json', (j) => {
      delete j.typical;
    });
    const folders = join(noTypical, 'design/data/folder.json');
    const before = readFileSync(folders, 'utf8');
    const a = await run(noTypical, 'fixtures');
    expect(a.code).toBe(1);
    expect(a.out).toContain('the typical set has at least 3 records');
    expect(readFileSync(folders, 'utf8')).toBe(before);

    const noFile = project();
    edit(noFile, 'design/data/folder.json', (j) => {
      j.typical[0].name = 'Changed';
    });
    const folderBytes = readFileSync(join(noFile, 'design/data/folder.json'), 'utf8');
    rmSync(join(noFile, 'design/data/note.json'));
    const b = await run(noFile, 'fixtures');
    expect(b.code).toBe(1);
    expect(b.out).toContain('entity note has no design/data/note.json');
    expect(readFileSync(join(noFile, 'design/data/folder.json'), 'utf8')).toBe(folderBytes);
  });

  test('refuses a typical set that fails the fixture check, and writes nothing', async () => {
    const dir = project();
    edit(dir, 'design/data/folder.json', (j) => {
      j.typical[0].name = 'Changed';
    });
    for (const [mutate, message] of [
      [(j: Json) => j.typical.splice(2), 'at least 3 records'],
      [(j: Json) => (j.typical[1].updated = '2026-02-30'), 'expected a date'],
      [(j: Json) => (j.typical[1].folderId = 'folder-9'), 'names no folder'],
      [(j: Json) => (j.typical[1].id = j.typical[0].id), 'is unique'],
    ] as [(j: Json) => unknown, string][]) {
      const bad = project();
      edit(bad, 'design/data/note.json', mutate);
      const folders = readFileSync(join(bad, 'design/data/folder.json'), 'utf8');
      edit(bad, 'design/data/folder.json', (j) => {
        j.typical[0].name = 'Changed';
      });
      const changed = readFileSync(join(bad, 'design/data/folder.json'), 'utf8');
      expect(changed).not.toBe(folders);
      const result = await run(bad, 'fixtures');
      expect([result.code, result.out.includes(message)]).toEqual([1, true]);
      expect(readFileSync(join(bad, 'design/data/folder.json'), 'utf8')).toBe(changed);
    }
  });

  test('refuses a ref to an entity that does not exist, and a field named constructor works', async () => {
    const dir = project();
    edit(dir, 'design/entities.json', (j) => {
      j.note.fields.folderId.ref = 'ghost';
    });
    const bad = await run(dir, 'fixtures');
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('unknown-ref');
    edit(dir, 'design/entities.json', (j) => {
      j.note.fields.folderId.ref = 'constructor';
    });
    expect((await run(dir, 'fixtures')).code).toBe(1);

    // An unrelated unknown-ref (an icon) does not block regenerating the sets.
    const icon = project();
    edit(icon, 'design/entities.json', (j) => {
      j.note.icon = 'nope';
    });
    expect((await run(icon, 'fixtures')).code).toBe(0);

    const odd = project();
    edit(odd, 'design/entities.json', (j) => {
      j.note.fields.constructor = { type: 'string', optional: true };
    });
    expect((await run(odd, 'fixtures')).code).toBe(0);
    expect((await run(odd, 'check')).code).toBe(0);
  });

  test('replaces a derived set that is itself invalid', async () => {
    const dir = project();
    const before = readFileSync(notes(dir), 'utf8');
    edit(dir, 'design/data/note.json', (j) => {
      j.long = [{ title: null }];
      j.many = 'nope';
    });
    expect((await run(dir, 'fixtures')).code).toBe(0);
    expect(readFileSync(notes(dir), 'utf8')).toBe(before);
  });

  test('refuses a unique value the many set cannot extend, naming its field', async () => {
    const dir = project();
    edit(dir, 'design/entities.json', (j) => {
      j.note.fields.rank = { type: 'number', unique: true };
    });
    edit(dir, 'design/data/note.json', (j) => {
      j.typical.forEach((r: Json, i: number) => {
        r.rank = 9007199254740900 + i;
      });
    });
    const result = await run(dir, 'fixtures');
    expect(result.code).toBe(1);
    expect(result.err).toContain('design/data/note.json: unique number "rank"');
  });

  test('exits 1 when the model does not load, 2 when it cannot run', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design/entities.json'), '{');
    expect((await run(dir, 'fixtures')).code).toBe(1);
    expect((await run(project(false), 'fixtures')).code).toBe(2);
    expect((await run(project(), 'fixtures', 'now')).code).toBe(2);
    const noDesign = mkdtempSync(join(tmpdir(), 'studio-cli-'));
    made.push(noDesign);
    expect((await run(noDesign, 'fixtures')).code).toBe(2);
  });

  test('has nothing to derive in a fresh model', async () => {
    const dir = emptyRepo();
    expect((await run(dir, 'init')).code).toBe(0);
    const result = await run(dir, 'fixtures');
    expect(result.code).toBe(0);
    expect(result.out).toBe('rewrote 0 fixture files\n');
  });
});

test('help lists the commands; an unknown command exits 2', async () => {
  expect(HELP).toContain('check');
  expect(HELP).toContain('init');
  expect(HELP).toContain('fixtures');
  expect(HELP).toContain('ia');
  expect((await run(tmpdir(), 'nope')).code).toBe(2);
  expect((await run(tmpdir())).code).toBe(0);
});

test('readHeadFiles reads the same text extensions (.js, .jsx, .mjs, .cjs) as readDesignFiles', () => {
  const dir = project();
  for (const [file, content] of [
    ['design/kit/web/a.js', 'export const a = 1;\n'],
    ['design/kit/web/b.jsx', 'export const B = () => <span />;\n'],
    ['design/kit/web/c.mjs', 'export const c = 3;\n'],
    ['design/kit/web/d.cjs', 'module.exports = { d: 4 };\n'],
  ] as const) {
    writeFileSync(join(dir, file), content);
  }
  execFileSync('git', ['add', 'design'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'design: add js helpers'], {
    cwd: dir,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  expect(readHeadFiles(dir)).toEqual(readDesignFiles(dir));
});
