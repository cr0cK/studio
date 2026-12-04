import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserUnavailable } from '@studio/critic';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { acquireLock } from './bundle-dir.js';
import { safeEntryPath } from './design-dir.js';
import { type Critic, type Io, main } from './index.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync) };
});

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const DIST = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const SUPPORT = fileURLToPath(new URL('../dist/test-support.js', import.meta.url));
const made: string[] = [];

afterEach(() => {
  vi.mocked(writeFileSync).mockReset();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NO_BROWSER: Critic = {
  runRenderChecks: async () => [],
  renderPictures: async () => ({ written: [], findings: [] }),
  renderReferences: noBrowserReferences,
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A git repository holding the demo model, committed. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-xp-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  addDemoFonts(join(dir, 'design'));
  writeFileSync(join(dir, 'design', '.gitignore'), '/.render/\n/.export/\n');
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 'a@b.c');
  git(dir, 'config', 'user.name', 'a');
  commit(dir);
  return dir;
}

function commit(dir: string) {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'x');
}

/** Every file under a directory, as a map of relative paths to contents (base64 for binary). */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[relative(dir, full)] = readFileSync(full).toString('base64');
    }
  };
  walk(dir);
  return out;
}

async function run(cwd: string, argv: string[], extra: Partial<Io> = {}) {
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
    ...extra,
  });
  return { code, out, err };
}

// biome-ignore lint/suspicious/noExplicitAny: tests edit JSON files freely
const edit = (dir: string, path: string, fn: (json: any) => void) => {
  const file = join(dir, path);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  fn(json);
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
};

/** What an export leaves next to `<dir>`: its lock and its two siblings. */
const leftovers = (dir: string, name = 'out') =>
  readdirSync(dir).filter((n) => n.startsWith(`${name}.`));

describe('studio export', () => {
  test('writes the bundle of a feature into design/.export/<feature>/, and ignores it', async () => {
    const dir = project();
    const { code, out } = await run(dir, ['export', 'notes']);
    expect(code).toBe(0);
    const dest = join(dir, 'design', '.export', 'notes');
    expect(out).toContain(`exported notes to ${dest}`);
    const files = Object.keys(tree(dest));
    expect(files).toContain('HANDOFF.md');
    expect(files).toContain('flows.json');
    expect(files).toContain('pages/notes-list.md');
    // the references of every state, in both themes, and their manifest and contact sheet
    expect(files).toContain('reference/manifest.json');
    expect(files).toContain('reference/index.html');
    expect(files).toContain('reference/NOTES-LIST.light.375.png');
    expect(files).toContain('reference/NOTES-DELETE-CONFIRM.dark.1280.html');
    const bundle = JSON.parse(readFileSync(join(dest, 'bundle.json'), 'utf8'));
    expect(bundle).toEqual({
      format: 1,
      feature: 'notes',
      studioVersion: '0.1.0',
      head: git(dir, 'rev-parse', 'HEAD'),
      dirty: false,
    });
    // `/.export/` was already listed: the file is unchanged and git sees a clean tree.
    expect(git(dir, 'status', '--porcelain')).toBe('');
    // Nothing is left beside the bundle.
    expect(readdirSync(join(dest, '..'))).toEqual(['notes']);
  });

  test('warnings of the check are counted, not listed', async () => {
    const dir = project();
    const critic: Critic = {
      ...NO_BROWSER,
      runRenderChecks: async () => [
        { check: 'axe', severity: 'warning', file: 'design/layout/app.json', message: 'x' },
        { check: 'axe', severity: 'warning', file: 'design/layout/app.json', message: 'y' },
      ],
    };
    const { code, out } = await run(dir, ['export', 'notes', '--out', 'out'], { critic });
    expect(code).toBe(0);
    expect(out).toContain('2 warnings (studio check note-edit notes-list lists them)');
    expect(out).not.toContain('axe');
  });

  test('adds /.export/ to design/.gitignore when it is missing', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design', '.gitignore'), '/.render/');
    commit(dir);
    expect((await run(dir, ['export', 'notes'])).code).toBe(0);
    expect(readFileSync(join(dir, 'design', '.gitignore'), 'utf8')).toBe('/.render/\n/.export/\n');
    // A second export keeps the one line.
    expect((await run(dir, ['export', 'notes'])).code).toBe(0);
    expect(readFileSync(join(dir, 'design', '.gitignore'), 'utf8')).toBe('/.render/\n/.export/\n');
  });

  test('two exports of the same inputs are byte-identical', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'one'])).code).toBe(0);
    expect((await run(dir, ['export', 'notes', '--out', 'two'])).code).toBe(0);
    expect(tree(join(dir, 'one'))).toEqual(tree(join(dir, 'two')));
  });

  test('dirty is recorded: design/ differing from HEAD', async () => {
    const dir = project();
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'All notes';
    });
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const bundle = JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8'));
    expect(bundle.dirty).toBe(true);
    expect(readFileSync(join(dir, 'out', 'pages', 'notes-list.md'), 'utf8')).toContain(
      '# All notes',
    );
  });

  test.each([false, true])(
    'compares a file removed from the index to HEAD for export (ignored: %s)',
    async (ignored) => {
      const dir = project();
      const file = 'design/pages/notes/notes-list.json';
      const original = readFileSync(join(dir, file), 'utf8');
      if (ignored) {
        writeFileSync(join(dir, '.gitignore'), `/${file}\n`);
        commit(dir);
      }
      git(dir, 'rm', '--cached', '--', file);
      expect(readFileSync(join(dir, file), 'utf8')).toBe(original);
      const dirty = () => JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8')).dirty;
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(dirty()).toBe(false);

      writeFileSync(join(dir, file), `${original}\n`);
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(dirty()).toBe(true);
    },
  );

  test.each(['--assume-unchanged', '--skip-worktree'])(
    'detects tracked edits hidden by %s',
    async (flag) => {
      const dir = project();
      const page = 'design/pages/notes/notes-list.json';
      const head = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'config', 'diff.autoRefreshIndex', 'false');
      git(dir, 'update-index', flag, '--', page);
      const entry = git(dir, 'ls-files', '-v', '--', page);
      const bundle = () => JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8'));

      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(bundle()).toMatchObject({ head, dirty: false });

      edit(dir, page, (j) => {
        j.title = 'Hidden edit';
      });
      expect(git(dir, 'status', '--porcelain', '--', 'design')).toBe('');
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(readFileSync(join(dir, 'out', 'pages', 'notes-list.md'), 'utf8')).toContain(
        '# Hidden edit',
      );
      expect(git(dir, 'ls-files', '-v', '--', page)).toBe(entry);
      expect(bundle()).toMatchObject({ head, dirty: true });
    },
  );

  test('in a repository with no commit, head is null and dirty is true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-xp-'));
    made.push(dir);
    cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
    addDemoFonts(join(dir, 'design'));
    git(dir, 'init', '-q');
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const bundle = JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8'));
    expect(bundle.head).toBeNull();
    expect(bundle.dirty).toBe(true);
  });

  test('--commit exports a commit while the work tree differs, and leaves design/ untouched', async () => {
    const dir = project();
    const first = git(dir, 'rev-parse', 'HEAD');
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'Changed later';
    });
    commit(dir);
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'Not committed';
    });
    writeFileSync(join(dir, 'design', 'stray.txt'), 'x');
    const before = tree(join(dir, 'design'));
    const temps = readdirSync(tmpdir()).filter((n) => n.startsWith('studio-export-'));
    const { code } = await run(dir, [
      'export',
      'notes',
      '--commit',
      first.slice(0, 10),
      '--out',
      'out',
    ]);
    expect(code).toBe(0);
    const bundle = JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8'));
    expect(bundle).toMatchObject({ head: first, dirty: false });
    expect(readFileSync(join(dir, 'out', 'pages', 'notes-list.md'), 'utf8')).toContain('# Notes\n');
    expect(tree(join(dir, 'design'))).toEqual(before);
    // The temporary directory is gone.
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith('studio-export-'))).toEqual(temps);
  });

  test('--commit removes its temporary directory on SIGINT', () => {
    const dir = project();
    const temps = readdirSync(tmpdir()).filter((n) => n.startsWith('studio-export-'));
    const script = `
      import { main } from ${JSON.stringify(DIST)};
      import { noBrowserReferences } from ${JSON.stringify(SUPPORT)};
      await main(['export', 'notes', '--commit', 'HEAD', '--out', 'out'], {
        cwd: ${JSON.stringify(dir)},
        critic: {
          runRenderChecks: async () => { process.kill(process.pid, 'SIGINT'); await new Promise((r) => setTimeout(r, 20000)); return []; },
          renderPictures: async () => ({ written: [], findings: [] }),
          renderReferences: noBrowserReferences,
        },
        stdout: () => {},
        stderr: () => {},
      });
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(child.status).toBe(130);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith('studio-export-'))).toEqual(temps);
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  test('--commit with an unknown commit exits 2, and writes nothing', async () => {
    const dir = project();
    const { code, err } = await run(dir, [
      'export',
      'notes',
      '--commit',
      'deadbeef',
      '--out',
      'out',
    ]);
    expect(code).toBe(2);
    expect(err).toContain('unknown commit');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  test('--commit takes a full hash, and writes nothing under design/', async () => {
    const dir = project();
    const commitRef = git(dir, 'rev-parse', 'HEAD');
    const { code } = await run(dir, ['export', 'notes', '--commit', commitRef, '--out', 'out']);
    expect(code).toBe(0);
    expect(existsSync(join(dir, 'design', '.export'))).toBe(false);
  });
});

describe('studio export refuses', () => {
  const previous = async (dir: string) => {
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    return tree(join(dir, 'out'));
  };

  test('a stage before pages, naming the stage', async () => {
    const dir = project();
    edit(dir, 'design/studio.json', (j) => {
      j.stage = 'layout';
    });
    const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(code).toBe(2);
    expect(err).toContain('stage layout');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  test('a font the type roles need and the model lacks: exit 1, an asset error, nothing written', async () => {
    const dir = project();
    const before = await previous(dir);
    edit(dir, 'design/tokens/type.json', (j) => {
      j.type.family.sans.$extensions = { studio: { fontFiles: { 400: 'Sans-400.ttf' } } };
    });
    commit(dir);
    const { code, out, err } = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(code).toBe(1);
    expect(out).toContain('asset');
    expect(out).toContain('the weight 700 of the family Inter');
    expect(err).toContain('nothing was exported');
    expect(tree(join(dir, 'out'))).toEqual(before);
  });

  test('check reports the same missing font mappings as export', async () => {
    const dir = project();
    edit(dir, 'design/tokens/type.json', (j) => {
      delete j.type.family.sans.$extensions;
      delete j.type.family.mono.$extensions;
    });
    const exported = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(exported.code).toBe(1);
    const assets = exported.out.split('\n').filter((line) => line.includes('asset'));
    expect(assets).toHaveLength(2);
    expect(assets[0]).toContain('the family Inter is used by a type role and has no fontFiles');
    expect(assets[1]).toContain(
      'the family JetBrains Mono is used by a type role and has no fontFiles',
    );

    const checked = await run(dir, ['check']);
    expect(checked.code).toBe(1);
    expect(checked.out.split('\n').filter((line) => line.includes('asset'))).toEqual(assets);
  });

  test('a reference that does not check: exit 1, the findings, and the previous bundle intact', async () => {
    const dir = project();
    const before = await previous(dir);
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'Second';
    });
    const critic: Critic = {
      ...NO_BROWSER,
      renderReferences: async () => ({
        references: [],
        findings: [
          {
            check: 'touch-target',
            severity: 'error',
            file: 'design/layout/app.json',
            page: 'notes-list',
            state: 'NOTES-LIST',
            width: 768,
            viewport: '768',
            theme: 'light',
            message: 'too small',
          },
        ],
      }),
    };
    const { code, out, err } = await run(dir, ['export', 'notes', '--out', 'out'], { critic });
    expect(code).toBe(1);
    expect(out).toContain('touch-target');
    expect(out).toContain('too small');
    expect(err).toContain('references of notes do not check; nothing was exported');
    expect(tree(join(dir, 'out'))).toEqual(before);
    expect(leftovers(dir)).toEqual([]);
  });

  test('a browser that cannot start: exit 2, nothing written', async () => {
    const dir = project();
    const critic: Critic = {
      ...NO_BROWSER,
      renderReferences: async () => {
        throw new BrowserUnavailable('cannot start Chromium');
      },
    };
    const { code, err } = await run(dir, ['export', 'notes', '--out', 'out'], { critic });
    expect(code).toBe(2);
    expect(err).toContain('cannot start Chromium');
    expect(existsSync(join(dir, 'out'))).toBe(false);
    expect(leftovers(dir)).toEqual([]);
  });

  test('a check error: exit 1, the findings, and the previous bundle intact', async () => {
    const dir = project();
    const before = await previous(dir);
    edit(dir, 'design/pages/notes/note-edit.json', (j) => {
      j.tree.actions[0].variant.kind = 'secondary';
    });
    const { code, out } = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(code).toBe(1);
    expect(out).toContain('primary-action');
    expect(tree(join(dir, 'out'))).toEqual(before);
    expect(leftovers(dir)).toEqual([]);
  });

  test('an error on a page of another feature does not stop the feature', async () => {
    const dir = project();
    edit(dir, 'design/pages/settings/settings.json', (j) => {
      j.title = 7;
    });
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
  });

  test('a check that cannot run: exit 2, nothing written', async () => {
    const dir = project();
    const critic: Critic = {
      ...NO_BROWSER,
      runRenderChecks: async () => {
        throw new BrowserUnavailable('cannot start Chromium');
      },
    };
    const { code, err } = await run(dir, ['export', 'notes', '--out', 'out'], { critic });
    expect(code).toBe(2);
    expect(err).toContain('Chromium');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  test('an unknown feature', async () => {
    const dir = project();
    const { code, err } = await run(dir, ['export', 'nope', '--out', 'out']);
    expect(code).toBe(2);
    expect(err).toContain('unknown feature nope');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  test.each(['Tablet', '375', 'a/b', 'wide_screen', '1280'])(
    'an extra viewport named %s',
    async (name) => {
      const dir = project();
      edit(dir, 'design/studio.json', (j) => {
        j.viewports[name] = { width: 900, height: 600 };
      });
      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('cannot name files');
      expect(existsSync(join(dir, 'out'))).toBe(false);
    },
  );

  test('an extra viewport with a good name is fine', async () => {
    const dir = project();
    edit(dir, 'design/studio.json', (j) => {
      j.viewports['tablet-2'] = { width: 900, height: 600 };
    });
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
  });

  test('bad arguments', async () => {
    const dir = project();
    for (const argv of [
      ['export'],
      ['export', 'notes', 'extra'],
      ['export', 'notes', '--out'],
      ['export', 'notes', '--commit'],
      ['export', 'notes', '--what'],
    ]) {
      expect((await run(dir, argv)).code).toBe(2);
    }
  });

  describe('a destination', () => {
    test.each([
      ['design/ itself', (d: string) => join(d, 'design')],
      ['inside design/', (d: string) => join(d, 'design', 'pages', 'out')],
      ['design/.export itself', (d: string) => join(d, 'design', '.export')],
      ['the directory holding design/', (d: string) => d],
      ['a parent of design/', (d: string) => join(d, '..')],
    ])('%s', async (_, where) => {
      const dir = project();
      const before = tree(join(dir, 'design'));
      const { code, err } = await run(dir, ['export', 'notes', '--out', where(dir)]);
      expect(code).toBe(2);
      expect(err).toMatch(/design\//);
      expect(tree(join(dir, 'design'))).toEqual(before);
    });

    test('a link to design/, however it is named', async () => {
      const dir = project();
      symlinkSync(join(dir, 'design'), join(dir, 'link'));
      const before = tree(join(dir, 'design'));
      for (const out of ['link', 'link/x', 'link/.export/y']) {
        const { code } = await run(dir, ['export', 'notes', '--out', out]);
        // only a directory under design/.export/ is allowed inside design/
        expect(code).toBe(out === 'link/.export/y' ? 0 : 2);
      }
      expect(
        Object.keys(tree(join(dir, 'design'))).filter((p) => !p.startsWith('.export')),
      ).toEqual(Object.keys(before));
    });

    test('a directory under design/.export/ is allowed', async () => {
      const dir = project();
      const { code } = await run(dir, [
        'export',
        'notes',
        '--out',
        join(dir, 'design/.export/mine'),
      ]);
      expect(code).toBe(0);
      expect(existsSync(join(dir, 'design/.export/mine/HANDOFF.md'))).toBe(true);
    });

    test('a file', async () => {
      const dir = project();
      writeFileSync(join(dir, 'out'), 'x');
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(2);
      expect(readFileSync(join(dir, 'out'), 'utf8')).toBe('x');
    });

    test('a directory that is not empty and not a bundle', async () => {
      const dir = project();
      mkdirSync(join(dir, 'out'));
      writeFileSync(join(dir, 'out', 'mine.txt'), 'keep');
      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('not a bundle');
      expect(readFileSync(join(dir, 'out', 'mine.txt'), 'utf8')).toBe('keep');
    });

    test('a bundle of another feature', async () => {
      const dir = project();
      expect((await run(dir, ['export', 'settings', '--out', 'out'])).code).toBe(0);
      const before = tree(join(dir, 'out'));
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(2);
      expect(tree(join(dir, 'out'))).toEqual(before);
    });

    test('a previous bundle that holds a file the export would not write', async () => {
      const dir = project();
      const before = await previous(dir);
      writeFileSync(join(dir, 'out', 'my-notes.txt'), 'mine');
      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('my-notes.txt');
      expect(tree(join(dir, 'out'))).toEqual({
        ...before,
        'my-notes.txt': Buffer.from('mine').toString('base64'),
      });
    });

    test('an empty directory, and a previous bundle of the feature, are replaced', async () => {
      const dir = project();
      mkdirSync(join(dir, 'out'));
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      edit(dir, 'design/pages/notes/notes-list.json', (j) => {
        j.title = 'Second';
      });
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(readFileSync(join(dir, 'out', 'pages', 'notes-list.md'), 'utf8')).toContain(
        '# Second',
      );
      expect(leftovers(dir)).toEqual([]);
    });
  });

  describe('the lock', () => {
    test('an export paused before writing its pid cannot also acquire the lock', async () => {
      const dir = project();
      const lock = join(dir, 'out.lock');
      let releaseContender: (() => void) | undefined;
      vi.mocked(writeFileSync).mockImplementationOnce((file, data, options) => {
        // Simulate a pause past the empty lock's stale threshold, then let a contender acquire it.
        if (existsSync(lock)) {
          const old = new Date(Date.now() - 11_000);
          utimesSync(lock, old, old);
        }
        releaseContender = acquireLock(lock);
        writeFileSync(file, data, options);
      });

      try {
        const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
        expect(releaseContender).toBeTypeOf('function');
        expect(code).toBe(2);
        expect(err).toContain('held by another export');
        expect(readFileSync(lock, 'utf8')).toBe(`${process.pid}\n`);
        expect(existsSync(join(dir, 'out'))).toBe(false);
      } finally {
        releaseContender?.();
      }
      expect(leftovers(dir)).toEqual([]);
    });

    test('a failed pid write reports the error and removes the partial file', async () => {
      const dir = project();
      const before = await previous(dir);
      const names = readdirSync(dir).sort();
      vi.mocked(writeFileSync).mockImplementationOnce((file) => {
        writeFileSync(file, String(process.pid).slice(0, 1));
        throw new Error('injected pid write failure');
      });

      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('injected pid write failure');
      expect(readdirSync(dir).sort()).toEqual(names);
      expect(tree(join(dir, 'out'))).toEqual(before);
    });

    test('a live process holds it: exit 2, the previous bundle intact', async () => {
      const dir = project();
      const before = await previous(dir);
      writeFileSync(join(dir, 'out.lock'), `${process.pid}\n`);
      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('held by another export');
      expect(tree(join(dir, 'out'))).toEqual(before);
      expect(readFileSync(join(dir, 'out.lock'), 'utf8')).toBe(`${process.pid}\n`);
    });

    test('a dead pid, or an old empty file, is stale and taken over', async () => {
      const dir = project();
      const dead = spawnSync(process.execPath, ['-e', '0']).pid;
      writeFileSync(join(dir, 'out.lock'), `${dead}\n`);
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(existsSync(join(dir, 'out.lock'))).toBe(false);
      writeFileSync(join(dir, 'out.lock'), '');
      const old = new Date(Date.now() - 60_000);
      utimesSync(join(dir, 'out.lock'), old, old);
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(existsSync(join(dir, 'out.lock'))).toBe(false);
    });

    test('a stale lock being taken over by a live export is left alone', async () => {
      const dir = project();
      const dead = spawnSync(process.execPath, ['-e', '0']).pid;
      writeFileSync(join(dir, 'out.lock'), `${dead}\n`);
      writeFileSync(join(dir, 'out.lock.takeover'), `${process.pid}\n`);
      const { code, err } = await run(dir, ['export', 'notes', '--out', 'out']);
      expect(code).toBe(2);
      expect(err).toContain('taken over');
      expect(readFileSync(join(dir, 'out.lock'), 'utf8')).toBe(`${dead}\n`);
      expect(readFileSync(join(dir, 'out.lock.takeover'), 'utf8')).toBe(`${process.pid}\n`);
      expect(existsSync(join(dir, 'out'))).toBe(false);
    });

    test('a takeover leaves no .takeover file behind', async () => {
      const dir = project();
      const dead = spawnSync(process.execPath, ['-e', '0']).pid;
      writeFileSync(join(dir, 'out.lock'), `${dead}\n`);
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
      expect(existsSync(join(dir, 'out.lock.takeover'))).toBe(false);
    });

    test('an empty file younger than 10 s is not stale', async () => {
      const dir = project();
      writeFileSync(join(dir, 'out.lock'), '');
      expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(2);
    });
  });
});

describe('what the export must not touch', () => {
  test('a directory named like its temporary one, with other files in it, is refused', async () => {
    const dir = project();
    mkdirSync(join(dir, `out.tmp-${process.pid}`));
    writeFileSync(join(dir, `out.tmp-${process.pid}`, 'keep.txt'), 'mine');
    const { code } = await run(dir, ['export', 'notes', '--out', 'out']);
    expect(code).toBe(2);
    expect(readFileSync(join(dir, `out.tmp-${process.pid}`, 'keep.txt'), 'utf8')).toBe('mine');
  });

  test('a bundle of another feature at <dir>.tmp-<pid> is not deleted', async () => {
    const dir = project();
    const other = join(dir, `out.tmp-${process.pid}`);
    mkdirSync(other);
    writeFileSync(join(other, 'bundle.json'), '{"format":1,"feature":"settings"}');
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(2);
    expect(existsSync(join(other, 'bundle.json'))).toBe(true);
  });

  test('a link to a bundle at <dir>.old-<pid> is not a leftover', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'keep'])).code).toBe(0);
    const dead = spawnSync(process.execPath, ['-e', '0']).pid;
    symlinkSync(join(dir, 'keep'), join(dir, `out.old-${dead}`));
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(existsSync(join(dir, `out.old-${dead}`))).toBe(true);
    expect(existsSync(join(dir, 'keep', 'bundle.json'))).toBe(true);
  });

  test('a previous bundle at <dir>.old-<own pid> comes back before anything is deleted', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const before = tree(join(dir, 'out'));
    renameSync(join(dir, 'out'), join(dir, `out.old-${process.pid}`));
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(tree(join(dir, 'out'))).toEqual(before);
    expect(leftovers(dir)).toEqual([]);
  });

  test('a new directory under a parent that became a link is not created in design/', async () => {
    const dir = project();
    mkdirSync(join(dir, 'scratch'));
    const critic: Critic = {
      ...NO_BROWSER,
      runRenderChecks: async () => {
        rmSync(join(dir, 'scratch'), { recursive: true });
        symlinkSync(join(dir, 'design', 'tokens'), join(dir, 'scratch'));
        return [];
      },
    };
    const { code } = await run(dir, ['export', 'notes', '--out', 'scratch/new/out'], { critic });
    expect(code).toBe(2);
    expect(existsSync(join(dir, 'design', 'tokens', 'new'))).toBe(false);
  });

  test('a parent that becomes a link into design/ during the gate is refused', async () => {
    const dir = project();
    mkdirSync(join(dir, 'scratch'));
    const critic: Critic = {
      ...NO_BROWSER,
      runRenderChecks: async () => {
        rmSync(join(dir, 'scratch'), { recursive: true });
        symlinkSync(join(dir, 'design', 'tokens'), join(dir, 'scratch'));
        return [];
      },
    };
    const { code } = await run(dir, ['export', 'notes', '--out', 'scratch/out'], { critic });
    expect(code).toBe(2);
    expect(existsSync(join(dir, 'design', 'tokens', 'out'))).toBe(false);
  });

  test('the gate is the full check, not the quick one', async () => {
    const dir = project();
    const seen: unknown[] = [];
    const critic: Critic = {
      ...NO_BROWSER,
      runRenderChecks: async (input) => {
        seen.push(input.quick);
        return [];
      },
    };
    expect((await run(dir, ['export', 'notes', '--out', 'out'], { critic })).code).toBe(0);
    expect(seen).toEqual([false]);
  });

  test('an ignored file under design/ makes the bundle dirty', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8')).dirty).toBe(false);
    writeFileSync(join(dir, 'design', '.gitignore'), '/.render/\n/.export/\n/fonts/\n');
    writeFileSync(join(dir, 'design', 'fonts', 'x.ttf'), 'x');
    commit(dir);
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8')).dirty).toBe(true);
  });

  test('an ignored file at the render output path does not make the bundle dirty', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design', '.gitignore'), '/.render\n/.export/\n');
    commit(dir);
    writeFileSync(join(dir, 'design', '.render'), 'leftover');
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8')).dirty).toBe(false);
  });
});

describe('export beside a running studio (LIV)', () => {
  test('the files of design/.studio/ do not make the bundle dirty', async () => {
    const dir = project();
    writeFileSync(join(dir, 'design', '.gitignore'), '/.studio/\n/.render/\n/.export/\n');
    commit(dir);
    mkdirSync(join(dir, 'design', '.studio'));
    writeFileSync(join(dir, 'design', '.studio', 'session.json'), '{}');
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'bundle.json'), 'utf8')).dirty).toBe(false);
  });
});

describe('the atomic publication', () => {
  test('a failure between the two renames leaves the previous bundle at <dir>', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const before = tree(join(dir, 'out'));
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'Second';
    });
    const { code, err } = await run(dir, ['export', 'notes', '--out', 'out'], {
      exportHooks: {
        betweenRenames: () => {
          // At that moment `<dir>` is missing and the previous bundle is at `<dir>.old-<pid>`.
          expect(existsSync(join(dir, 'out'))).toBe(false);
          expect(existsSync(join(dir, `out.old-${process.pid}`))).toBe(true);
          throw new Error('injected');
        },
      },
    });
    expect(code).toBe(2);
    expect(err).toContain('injected');
    expect(tree(join(dir, 'out'))).toEqual(before);
    expect(leftovers(dir)).toEqual([]);
  });

  test('a run killed there leaves it at <dir>.old-<pid>, and the next export restores, then replaces it', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const before = tree(join(dir, 'out'));
    edit(dir, 'design/pages/notes/notes-list.json', (j) => {
      j.title = 'Second';
    });
    const script = `
      import { main } from ${JSON.stringify(DIST)};
      import { noBrowserReferences } from ${JSON.stringify(SUPPORT)};
      await main(['export', 'notes', '--out', 'out'], {
        cwd: ${JSON.stringify(dir)},
        critic: { runRenderChecks: async () => [], renderPictures: async () => ({ written: [], findings: [] }), renderReferences: noBrowserReferences },
        stdout: () => {},
        stderr: () => {},
        exportHooks: { betweenRenames: () => process.kill(process.pid, 'SIGKILL') },
      });
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    });
    expect(child.signal).toBe('SIGKILL');
    const left = readdirSync(dir).filter((n) => n.startsWith('out'));
    expect(existsSync(join(dir, 'out'))).toBe(false);
    const old = left.find((n) => n.startsWith('out.old-'));
    expect(old).toBeDefined();
    expect(tree(join(dir, old as string))).toEqual(before);
    // The killed run's lock names a dead pid and its tmp directory a bundle of the feature.
    expect(left).toContain('out.lock');
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    expect(readFileSync(join(dir, 'out', 'pages', 'notes-list.md'), 'utf8')).toContain('# Second');
    expect(leftovers(dir)).toEqual([]);
  });

  test('among several leftovers, the newest <dir>.old-<pid> comes back', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const bundle = tree(join(dir, 'out'));
    renameSync(join(dir, 'out'), join(dir, 'out.old-999990'));
    cpSync(join(dir, 'out.old-999990'), join(dir, 'out.old-999991'), { recursive: true });
    writeFileSync(join(dir, 'out.old-999991', 'marker'), 'newest');
    // the marker is a file the export would not write: it tells which one came back
    utimesSync(join(dir, 'out.old-999990'), new Date(1_000_000), new Date(1_000_000));
    utimesSync(join(dir, 'out.old-999991'), new Date(2_000_000), new Date(2_000_000));
    const { code } = await run(dir, ['export', 'notes', '--out', 'out'], {
      exportHooks: {
        betweenRenames: () => {
          throw new Error('injected');
        },
      },
    });
    // the restored bundle holds `marker`, so it is refused as a destination: exit 2, nothing moved
    expect(code).toBe(2);
    expect(existsSync(join(dir, 'out', 'marker'))).toBe(true);
    expect(Object.keys(tree(join(dir, 'out.old-999990')))).toEqual(Object.keys(bundle));
  });

  test('the restore alone: a missing <dir> and a failing export bring the old bundle back', async () => {
    const dir = project();
    expect((await run(dir, ['export', 'notes', '--out', 'out'])).code).toBe(0);
    const before = tree(join(dir, 'out'));
    renameSync(join(dir, 'out'), join(dir, 'out.old-999999'));
    // A bundle that is not a feature of the export is never restored.
    mkdirSync(join(dir, 'out.old-999998'));
    writeFileSync(join(dir, 'out.old-999998', 'bundle.json'), '{"format":1,"feature":"other"}');
    const { code } = await run(dir, ['export', 'notes', '--out', 'out'], {
      exportHooks: {
        betweenRenames: () => {
          throw new Error('injected');
        },
      },
    });
    expect(code).toBe(2);
    expect(tree(join(dir, 'out'))).toEqual(before);
    expect(existsSync(join(dir, 'out.old-999998'))).toBe(true);
  });
});

describe('the paths of a commit tree', () => {
  test('safeEntryPath refuses what could leave the temporary directory', () => {
    const dest = join(tmpdir(), 'studio-xp-guard');
    for (const bad of [
      'design/../../x',
      'design/./a',
      'design//a',
      '/etc/x',
      'design/.git/hooks/x',
      'design/.GIT/x',
      'design\\..\\x',
      '../x',
    ]) {
      expect(() => safeEntryPath(dest, bad), bad).toThrow('unsafe path');
    }
    expect(safeEntryPath(dest, 'design/pages/a.json')).toBe(join(dest, 'design/pages/a.json'));
  });

  test('--commit exports a project that sits in a subdirectory of the repository', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'studio-xp-'));
    made.push(repo);
    mkdirSync(join(repo, 'design'));
    cpSync(FIXTURE, join(repo, 'design', 'design'), { recursive: true });
    addDemoFonts(join(repo, 'design', 'design'));
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 'a@b.c');
    git(repo, 'config', 'user.name', 'a');
    commit(repo);
    const { code } = await run(join(repo, 'design'), [
      'export',
      'notes',
      '--commit',
      'HEAD',
      '--out',
      'out',
    ]);
    expect(code).toBe(0);
    expect(existsSync(join(repo, 'design', 'out', 'HANDOFF.md'))).toBe(true);
  });
});
