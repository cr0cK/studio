import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs, {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserUnavailable, type RenderChecksOptions } from '@studio/critic';
import { readDesignFiles } from '@studio/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { changedFiles } from './design-dir.js';
import { type Critic, main } from './index.js';
import { addDemoFonts, noBrowserReferences } from './test-support.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const DIST_CRITIC = fileURLToPath(new URL('../../critic/dist/index.js', import.meta.url));
const made: string[] = [];
const TIMEOUT = 120_000;

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function project(edit?: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-render-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  addDemoFonts(join(dir, 'design'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: dir });
  edit?.(dir);
  return dir;
}

const commit = (dir: string) => {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'x'], { cwd: dir });
};

interface Call {
  pages: string[];
  layout: boolean;
  quick: boolean | undefined;
  withLayout: boolean;
}

/** A critic that records what it was asked to draw. */
function recorder(calls: Call[]): Critic {
  return {
    runRenderChecks: async (o: RenderChecksOptions) => {
      calls.push({
        pages: o.pages.map((p) => p.id),
        layout: o.layout,
        quick: o.quick,
        withLayout: o.withLayout,
      });
      return [];
    },
    renderPictures: async () => ({ written: [], findings: [] }),
    renderReferences: noBrowserReferences,
  };
}

async function run(cwd: string, critic: Critic, ...argv: string[]) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    cwd,
    critic,
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
  });
  return { code, out, err };
}

test('the CLI design reader includes JavaScript source files', () => {
  const sources = {
    'design/kit/web/helper.js': 'export const label = "JS";\n',
    'design/kit/web/helper.jsx': 'export const label = <span>JSX</span>;\n',
    'design/kit/web/helper.mjs': 'export const label = "ES module";\n',
    'design/kit/web/helper.cjs': 'module.exports = "CommonJS";\n',
  };
  const dir = project();
  for (const [path, content] of Object.entries(sources)) writeFileSync(join(dir, path), content);
  expect(readDesignFiles(dir)).toMatchObject(sources);
});

describe('studio check draws what the stage says', () => {
  test('--quick is passed on; every page is drawn at stage pages, with the layout', async () => {
    const calls: Call[] = [];
    const dir = project();
    expect((await run(dir, recorder(calls), 'check', '--quick')).code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.quick).toBe(true);
    expect(calls[0]?.pages).toHaveLength(5);
    expect(calls[0]?.withLayout).toBe(true);
  });

  test('stage ia draws nothing, direction and kit the sample page, layout adds the layout page', async () => {
    const at = (stage: string) =>
      project((dir) => {
        const file = join(dir, 'design/studio.json');
        writeFileSync(
          file,
          readFileSync(file, 'utf8').replace('"stage": "pages"', `"stage": "${stage}"`),
        );
        const page = join(dir, 'design/pages/notes/notes-list.json');
        writeFileSync(
          page,
          readFileSync(page, 'utf8').replace('"archetype"', '"sample": true,\n  "archetype"'),
        );
      });
    const seen = async (stage: string) => {
      const calls: Call[] = [];
      await run(at(stage), recorder(calls), 'check');
      return calls[0];
    };
    expect(await seen('ia')).toBeUndefined();
    expect(await seen('direction')).toMatchObject({
      pages: ['notes-list'],
      layout: false,
      withLayout: false,
    });
    expect(await seen('kit')).toMatchObject({ pages: ['notes-list'], layout: false });
    expect(await seen('layout')).toMatchObject({
      pages: ['notes-list'],
      layout: true,
      withLayout: true,
    });
  });

  test('a file that failed its schema skips every render check, each with a warning', async () => {
    const calls: Call[] = [];
    const dir = project((d) => writeFileSync(join(d, 'design/kit/Chip.json'), '{'));
    const { out, code } = await run(dir, recorder(calls), 'check', '--json');
    expect(calls).toHaveLength(0);
    const found = JSON.parse(out) as { check: string; severity: string; message: string }[];
    const skipped = found.filter(
      (f) => f.message.startsWith('skipped:') && f.severity === 'warning',
    );
    expect(skipped.map((f) => f.check)).toEqual(
      expect.arrayContaining(['axe', 'overflow', 'render', 'touch-target']),
    );
    expect(code).toBe(1);
  });

  test('a page that fails its schema is not drawn, the others are', async () => {
    const calls: Call[] = [];
    const dir = project((d) => writeFileSync(join(d, 'design/pages/settings/settings.json'), '{'));
    const { out } = await run(dir, recorder(calls), 'check', '--json');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.pages).not.toContain('settings');
    expect(calls[0]?.pages).toHaveLength(4);
    expect(out).toContain('design/pages/settings/settings.json');
  });

  test('no browser exits 2', async () => {
    const critic: Critic = {
      runRenderChecks: async () => {
        throw new BrowserUnavailable(
          'cannot start Chromium; run: pnpm --filter @studio/critic exec playwright install chromium',
        );
      },
      renderPictures: async () => ({ written: [], findings: [] }),
      renderReferences: noBrowserReferences,
    };
    const result = await run(project(), critic, 'check');
    expect(result.code).toBe(2);
    expect(result.err).toContain('playwright install chromium');
  });
});

describe('studio check --changed', () => {
  const pagesOf = async (dir: string) => {
    const calls: Call[] = [];
    const result = await run(dir, recorder(calls), 'check', '--changed');
    return { calls, result };
  };

  test('without a HEAD every file counts as changed', async () => {
    const { calls } = await pagesOf(project());
    expect(calls[0]?.pages).toHaveLength(5);
  });

  test('draws only the pages the changed files reach', async () => {
    const dir = project(commit);
    expect((await pagesOf(dir)).calls).toHaveLength(0); // nothing changed: no page
    writeFileSync(
      join(dir, 'design/kit/web/Switch.css'),
      `${readFileSync(join(dir, 'design/kit/web/Switch.css'), 'utf8')}\n`,
    );
    expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);
    commit(dir);
    // an untracked file counts: a new icon reaches no page, a new page reaches itself
    writeFileSync(join(dir, 'design/icons/extra.svg'), '<svg viewBox="0 0 24 24"/>');
    expect((await pagesOf(dir)).calls).toHaveLength(0);
  });

  test.each([false, true])(
    'compares a file removed from the index to HEAD (ignored: %s)',
    async (ignored) => {
      const dir = project();
      const css = 'design/kit/web/Switch.css';
      const file = join(dir, css);
      const original = readFileSync(file, 'utf8');
      commit(dir);
      if (ignored) {
        writeFileSync(join(dir, '.gitignore'), `/${css}\n`);
        commit(dir);
      }
      execFileSync('git', ['rm', '-q', '--cached', '--', css], { cwd: dir });
      expect(readFileSync(file, 'utf8')).toBe(original);
      expect((await pagesOf(dir)).calls.map((call) => call.pages)).toEqual([]);

      writeFileSync(file, `${original}\n`);
      expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);

      rmSync(file);
      expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);
    },
  );

  test('a deleted file is read on HEAD, a renamed one on both sides', async () => {
    const dir = project(commit);
    rmSync(join(dir, 'design/kit/web/Switch.css'));
    expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);
    execFileSync('git', ['checkout', '--', '.'], { cwd: dir });
    execFileSync('git', ['mv', 'design/kit/web/Dialog.css', 'design/kit/web/Dialog2.css'], {
      cwd: dir,
    });
    expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['notes-list']);
  });

  test('a deleted kit dependency is reached through a JavaScript helper on HEAD', async () => {
    const dir = project();
    const kit = join(dir, 'design/kit/web');
    const component = join(kit, 'Switch.tsx');
    const dependency = join(kit, 'theme-options.ts');
    writeFileSync(component, `import './theme';\n${readFileSync(component, 'utf8')}`);
    writeFileSync(join(kit, 'theme.js'), "import './theme-options';");
    writeFileSync(dependency, 'export {};');
    commit(dir);
    rmSync(dependency);
    expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);
  });

  test('a changed page that does not load keeps its schema error', async () => {
    const dir = project(commit);
    writeFileSync(join(dir, 'design/pages/settings/settings.json'), '{');
    const calls: Call[] = [];
    const result = await run(dir, recorder(calls), 'check', '--changed');
    expect(result.code).toBe(1);
    expect(result.out).toContain('design/pages/settings/settings.json');
    expect(calls).toHaveLength(0);
  });

  test.each(['--assume-unchanged', '--skip-worktree'])(
    'reports a schema error in a page whose edit is hidden by %s',
    async (flag) => {
      const dir = project(commit);
      const page = 'design/pages/settings/settings.json';
      execFileSync('git', ['update-index', flag, '--', page], { cwd: dir });
      expect(changedFiles(dir)).toEqual({ present: [], removed: [] });
      writeFileSync(join(dir, page), '{');

      const { result } = await pagesOf(dir);
      expect(result.code).toBe(1);
      expect(result.out).toContain(page);
    },
  );

  test.each(['--assume-unchanged', '--skip-worktree'])(
    'reads a deletion hidden by %s on HEAD',
    async (flag) => {
      const dir = project(commit);
      const css = 'design/kit/web/Switch.css';
      execFileSync('git', ['update-index', flag, '--', css], { cwd: dir });
      rmSync(join(dir, css));

      expect(changedFiles(dir)).toEqual({ present: [], removed: [css] });
      expect((await pagesOf(dir)).calls[0]?.pages).toEqual(['settings']);
    },
  );

  test('a sparse checkout excludes missing files and finds hidden deletions in a nested design', () => {
    const repo = project();
    const dir = join(repo, 'nested');
    mkdirSync(dir);
    renameSync(join(repo, 'design'), join(dir, 'design'));
    commit(repo);
    const css = 'design/kit/web/Switch.css';
    execFileSync('git', ['sparse-checkout', 'set', '--no-cone', '/*', `!/nested/${css}`], {
      cwd: repo,
    });
    expect(existsSync(join(dir, css))).toBe(false);
    expect(changedFiles(dir)).toEqual({ present: [], removed: [] });

    const includedCss = 'design/kit/web/Dialog.css';
    execFileSync('git', ['update-index', '--skip-worktree', '--', includedCss], { cwd: dir });
    rmSync(join(dir, includedCss));
    expect(changedFiles(dir)).toEqual({ present: [], removed: [includedCss] });
  });

  test('a staged design with no design files on HEAD is checked even with index flags', async () => {
    const dir = project();
    execFileSync('git', ['commit', '-qm', 'base', '--allow-empty'], { cwd: dir });
    execFileSync('git', ['add', '--', 'design'], { cwd: dir });
    execFileSync('git', ['update-index', '--assume-unchanged', '--', 'design/studio.json'], {
      cwd: dir,
    });
    expect((await pagesOf(dir)).calls[0]?.pages).toHaveLength(5);
  });

  test('a change staged and undone in the work tree is no change, a new file removed again is none', async () => {
    const dir = project(commit);
    const file = join(dir, 'design/kit/web/Switch.css');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, `${original}\n`);
    execFileSync('git', ['add', file], { cwd: dir });
    writeFileSync(file, original);
    expect((await pagesOf(dir)).calls).toHaveLength(0);
    writeFileSync(join(dir, 'design/kit/web/Extra.css'), '.x {}\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    rmSync(join(dir, 'design/kit/web/Extra.css'));
    expect((await pagesOf(dir)).calls).toHaveLength(0);
  });

  test('a token change reaches every page', async () => {
    const dir = project(commit);
    const file = join(dir, 'design/tokens/space.json');
    writeFileSync(file, `${readFileSync(file, 'utf8')} `);
    expect((await pagesOf(dir)).calls[0]?.pages).toHaveLength(5);
  });
});

describe('studio impact', () => {
  const none: Critic = recorder([]);
  test('prints the pages one per line, or as JSON', async () => {
    const dir = project();
    expect((await run(dir, none, 'impact', 'Switch')).out).toBe('settings\n');
    expect(JSON.parse((await run(dir, none, 'impact', 'Dialog', '--json')).out)).toEqual([
      'notes-list',
    ]);
    expect((await run(dir, none, 'impact', 'AppBar')).out.trim().split('\n')).toHaveLength(5);
    expect((await run(dir, none, 'impact', 'elevation.lg')).out).toBe('notes-list\n');
    expect((await run(dir, none, 'impact', 'switch')).out).toBe('settings\n');
  });

  test.each(['deleted', 'renamed'])('reads a %s path on HEAD', async (change) => {
    const dir = project(commit);
    const path = 'design/patterns/switch.md';
    expect(await run(dir, none, 'impact', path, '--json')).toEqual({
      code: 0,
      out: '["settings"]\n',
      err: '',
    });

    if (change === 'deleted') rmSync(join(dir, path));
    else execFileSync('git', ['mv', path, 'design/patterns/toggle.md'], { cwd: dir });

    expect(await run(dir, none, 'impact', path, '--json')).toEqual({
      code: 0,
      out: '["settings"]\n',
      err: '',
    });
  });

  test('reads a deleted path on HEAD when a tracked fixture exceeds 1 MiB', async () => {
    const dir = project();
    const fixture = join(dir, 'design/data/note.json');
    writeFileSync(fixture, `${readFileSync(fixture, 'utf8')}${' '.repeat(1 << 20)}`);
    commit(dir);

    const path = 'design/patterns/switch.md';
    rmSync(join(dir, path));

    const calls: Call[] = [];
    expect(await run(dir, recorder(calls), 'check', '--changed')).toMatchObject({
      code: 1,
      out: expect.stringContaining('pattern switch does not exist'),
      err: '',
    });
    expect(calls[0]?.pages).toEqual(['settings']);

    expect(await run(dir, none, 'impact', path, '--json')).toEqual({
      code: 0,
      out: '["settings"]\n',
      err: '',
    });
  });

  test('an unknown target, no target, no model: exit 2', async () => {
    const dir = project();
    expect((await run(dir, none, 'impact', 'Nope')).code).toBe(2);
    expect((await run(dir, none, 'impact')).code).toBe(2);
    expect((await run(tmpdir(), none, 'impact', 'Button')).code).toBe(2);
  });
});

describe('studio render (Chromium)', () => {
  const real = async (cwd: string, ...argv: string[]) => {
    let out = '';
    let err = '';
    const code = await main(argv, {
      cwd,
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        err += t;
      },
    });
    return { code, out, err };
  };

  async function withRenderWrites<T>(
    beforeWrite: (path: string) => void,
    render: () => Promise<T>,
  ) {
    const realWrite = fs.writeFileSync;
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((path, data, options) => {
      beforeWrite(String(path));
      realWrite(path, data, options);
    });
    syncBuiltinESMExports();
    try {
      return await render();
    } finally {
      write.mockRestore();
      syncBuiltinESMExports();
    }
  }

  const renderSignIn = (dir: string) => real(dir, 'render', 'sign-in#SIGN-IN', '--viewport', '768');

  test(
    'a run that throws after drawing leaves the previous pictures byte-identical',
    async () => {
      const dir = project();
      const out = join(dir, 'design/.render');
      const previous = {
        'SIGN-IN.dark.768.html': '<p>Previous render</p>',
        'SIGN-IN.dark.768.png': Buffer.from([137, 80, 78, 71]),
        'index.html': '<p>Previous contact sheet</p>',
      };
      mkdirSync(out);
      for (const [file, contents] of Object.entries(previous))
        writeFileSync(join(out, file), contents);

      let drawn = false;
      const render = withRenderWrites(
        (path) => {
          if (basename(path) !== 'index.html') return;
          drawn = readFileSync(join(dirname(path), 'SIGN-IN.dark.768.html'), 'utf8').includes(
            '<title>SIGN-IN</title>',
          );
          throw new Error('test contact sheet write failed');
        },
        () => real(dir, 'render', '--all'),
      );
      await expect(render).rejects.toThrow('test contact sheet write failed');
      expect(drawn).toBe(true);
      for (const [file, contents] of Object.entries(previous))
        expect.soft(readFileSync(join(out, file)).equals(Buffer.from(contents)), file).toBe(true);
      expect(readdirSync(out).sort()).toEqual(Object.keys(previous).sort());
    },
    TIMEOUT,
  );

  test(
    'removes staging from a dead PID and leaves a live PID alone',
    async () => {
      const dir = project();
      const out = join(dir, 'design/.render');
      const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
      expect(await exited(dead)).toBe(0);
      const stale = join(out, `.render-staging-${dead.pid}`);
      const live = join(out, `.render-staging-${process.ppid}`);
      mkdirSync(stale, { recursive: true });
      writeFileSync(join(stale, 'SIGN-IN.dark.768.png'), 'interrupted render');
      mkdirSync(live);

      expect((await renderSignIn(dir)).code).toBe(0);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(live)).toBe(true);
      expect(existsSync(join(out, `.render-staging-${process.pid}`))).toBe(false);
    },
    TIMEOUT,
  );

  test(
    'publishes pictures in a shared output without altering unrelated files or folders',
    async () => {
      const dir = project();
      const out = join(dir, 'design/.render');
      mkdirSync(join(out, 'agent-review'), { recursive: true });
      const notes = join(out, 'notes.txt');
      const agent = join(out, 'agent-review', 'index.html');
      const png = join(out, 'SIGN-IN.dark.768.png');
      writeFileSync(notes, 'notes');
      writeFileSync(agent, 'agent render');
      writeFileSync(png, 'previous PNG');

      let previousPngDuringDraw = false;
      const result = await withRenderWrites(
        (path) => {
          if (basename(path) === 'SIGN-IN.dark.768.html')
            previousPngDuringDraw = readFileSync(png, 'utf8') === 'previous PNG';
        },
        () => renderSignIn(dir),
      );
      expect(result.code).toBe(0);
      expect(readFileSync(notes, 'utf8')).toBe('notes');
      expect(readFileSync(agent, 'utf8')).toBe('agent render');
      expect(readFileSync(png).subarray(1, 4).toString()).toBe('PNG');
      expect(previousPngDuringDraw).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'a partial picture failure reports the finding and publishes the successful pair',
    async () => {
      const dir = project();
      const out = join(dir, 'design/.render');
      const failed = 'SIGN-IN.dark.768';
      mkdirSync(out);
      writeFileSync(join(out, `${failed}.html`), 'previous HTML');
      writeFileSync(join(out, `${failed}.png`), 'previous PNG');

      let previousPngDuringDraw = false;
      const result = await withRenderWrites(
        (path) => {
          if (basename(path) !== `${failed}.html`) return;
          previousPngDuringDraw =
            readFileSync(join(out, `${failed}.png`), 'utf8') === 'previous PNG';
          throw new Error('test picture write failed');
        },
        () => renderSignIn(dir),
      );
      expect(result.code).toBe(1);
      expect(result.out).toContain('test picture write failed');
      expect(result.out).toContain('wrote 2 files');
      expect(previousPngDuringDraw).toBe(true);
      expect(readdirSync(out).sort()).toEqual(['SIGN-IN.light.768.html', 'SIGN-IN.light.768.png']);
    },
    TIMEOUT,
  );

  test(
    'writes <STATE>.<theme>.<viewport>.html and .png, to design/.render by default',
    async () => {
      const dir = project();
      const result = await real(
        dir,
        'render',
        'notes-list#NOTES-LIST',
        '--viewport',
        '768',
        '--theme',
        'dark',
      );
      expect(result.code).toBe(0);
      expect(readdirSync(join(dir, 'design/.render')).sort()).toEqual([
        'NOTES-LIST.dark.768.html',
        'NOTES-LIST.dark.768.png',
      ]);
      const png = readFileSync(join(dir, 'design/.render/NOTES-LIST.dark.768.png'));
      expect(png.subarray(1, 4).toString()).toBe('PNG');
      // scale factor 2: 768 px wide, unframed
      expect(png.readUInt32BE(16)).toBe(768 * 2);
    },
    TIMEOUT,
  );

  test(
    'every state of a page at 375, 768 and 1280, in both themes; the compact class is framed',
    async () => {
      const dir = project();
      const out = join(dir, 'pictures');
      expect((await real(dir, 'render', 'sign-in', '--out', out)).code).toBe(0);
      const names = readdirSync(out).filter((f) => f.endsWith('.png'));
      expect(names).toHaveLength(2 * 2 * 3); // two states, two themes, three viewports
      expect(names).toContain('SIGN-IN.light.375.png');
      const framed = readFileSync(join(out, 'SIGN-IN.light.375.html'), 'utf8');
      expect(framed).toContain('class="studio-device"');
      expect(readFileSync(join(out, 'SIGN-IN.light.1280.html'), 'utf8')).not.toContain(
        'class="studio-device"',
      );
    },
    TIMEOUT,
  );

  test(
    'render --all writes a contact sheet, and every action link leads to an existing file',
    async () => {
      const dir = project();
      const out = join(dir, 'all');
      expect((await real(dir, 'render', '--all', '--out', out)).code).toBe(0);
      const files = new Set(readdirSync(out));
      expect(files.has('index.html')).toBe(true);
      const sheet = readFileSync(join(out, 'index.html'), 'utf8');
      expect(sheet).toContain('<h2>notes</h2>');
      expect(sheet).toContain('<h3>notes-list</h3>');
      let links = 0;
      for (const name of files) {
        if (!name.endsWith('.html') || name === 'index.html') continue;
        const html = readFileSync(join(out, name), 'utf8');
        for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
          links++;
          expect(files.has(m[1] as string), `${name} -> ${m[1]}`).toBe(true);
        }
        for (const m of html.matchAll(/<img src="([^"]+)"/g))
          expect(files.has(m[1] as string)).toBe(true);
      }
      expect(links).toBeGreaterThan(10);
      // every state of every page has its pictures
      for (const m of sheet.matchAll(/<img src="([^"]+)"/g))
        expect(files.has(m[1] as string)).toBe(true);
    },
    TIMEOUT * 2,
  );

  test('unknown page, state, viewport and bad usage exit 2', async () => {
    const dir = project();
    expect((await real(dir, 'render', 'nope')).code).toBe(2);
    expect((await real(dir, 'render', 'sign-in#NOPE')).code).toBe(2);
    expect((await real(dir, 'render', 'sign-in', '--viewport', 'tablet')).code).toBe(2);
    expect((await real(dir, 'render')).code).toBe(2);
    expect((await real(dir, 'render', '--all', 'sign-in')).code).toBe(2);
    expect((await real(dir, 'render', 'sign-in', '--theme', 'blue')).code).toBe(2);
  });

  test(
    'render --all falls back or disables actions when a target picture fails to write',
    async () => {
      const dir = project();
      const out = join(dir, 'design/.render');
      const blocked = ['SIGN-IN.light.375', 'SIGN-IN.light.1280', 'SIGN-IN.dark.768'];
      const result = await withRenderWrites(
        (path) => {
          const name = basename(path, '.html');
          if (blocked.includes(name)) throw new Error(`test failed to write ${name}.html`);
        },
        () => real(dir, 'render', '--all'),
      );
      expect(result.code).toBe(1);
      for (const name of blocked) {
        expect(result.out).toContain(`test failed to write ${name}.html`);
        expect(existsSync(join(out, `${name}.html`))).toBe(false);
        expect(existsSync(join(out, `${name}.png`))).toBe(false);
      }

      const settings = (theme: string, viewport: string) =>
        readFileSync(join(out, `SETTINGS.${theme}.${viewport}.html`), 'utf8');
      const signOut = (theme: string, viewport: string) =>
        settings(theme, viewport).match(/<a\b[^>]*data-studio-to="SIGN-IN"[^>]*>/)?.[0];
      expect.soft(signOut('light', '375')).toContain('aria-disabled="true"');
      expect.soft(signOut('light', '375')).not.toContain('href=');
      expect.soft(signOut('light', '1280')).toContain('aria-disabled="true"');
      expect.soft(signOut('light', '1280')).not.toContain('href=');
      expect.soft(signOut('dark', '768')).toContain('href="SIGN-IN.dark.375.html"');
      expect(signOut('light', '768')).toContain('href="SIGN-IN.light.768.html"');
      const repaired = settings('dark', '768');
      expect(repaired).toContain('<html lang="en"');
      expect(repaired).toContain('<title>SETTINGS</title>');
      expect(repaired).toContain('--color-primary:');

      const missing: string[] = [];
      for (const name of readdirSync(out)) {
        if (!name.endsWith('.html') || name === 'index.html') continue;
        const html = readFileSync(join(out, name), 'utf8');
        for (const [, href] of html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) {
          if (href && !existsSync(join(out, href))) missing.push(`${name} -> ${href}`);
        }
      }
      expect(missing).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    'render --all reports a failed action link rewrite and disables links to that picture',
    async () => {
      const dir = project();
      const note = join(dir, 'design/pages/notes/note-edit.json');
      writeFileSync(
        note,
        readFileSync(note, 'utf8').replace('"to": "NOTES-LIST"', '"to": "SETTINGS"'),
      );
      const out = join(dir, 'design/.render');
      const settings = join(out, 'SETTINGS.light.375.html');
      let writes = 0;
      const result = await withRenderWrites(
        (path) => {
          const name = basename(path);
          if (name === 'SIGN-IN.light.375.html') throw new Error('test sign-in write failed');
          if (name === basename(settings) && ++writes === 2)
            throw new Error('test link rewrite failed');
        },
        () => real(dir, 'render', '--all'),
      );
      expect(result.code).toBe(1);
      expect(result.out).toContain('test link rewrite failed');
      expect(result.out).toContain('test sign-in write failed');

      expect(existsSync(settings)).toBe(false);
      expect(existsSync(join(out, 'SETTINGS.light.375.png'))).toBe(false);
      const html = readFileSync(join(out, 'NOTE-EDIT.light.375.html'), 'utf8');
      const action = html.match(/<a\b[^>]*data-studio-to="SETTINGS"[^>]*>/)?.[0];
      expect(action).toContain('aria-disabled="true"');
      expect(action).not.toContain('href=');
      expect(readFileSync(join(out, 'index.html'), 'utf8')).not.toContain(
        'SETTINGS.light.375.html',
      );
    },
    TIMEOUT,
  );
});

/** The Chromium processes started with this temporary directory as their profile root. */
function chromiumOf(tmp: string): string[] {
  const ps = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' });
  return ps.split('\n').filter((l) => l.includes(tmp) && /chrom/i.test(l));
}

async function until(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return fn();
}

const exited = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode);
    else child.once('exit', (code) => resolve(code));
  });

describe('Chromium is gone when the process ends (subprocess)', () => {
  const tmpFor = () => {
    const tmp = mkdtempSync(join(tmpdir(), 'studio-proc-'));
    made.push(tmp);
    return tmp;
  };

  test(
    'after a normal exit',
    async () => {
      const dir = project();
      const tmp = tmpFor();
      const child = spawn('node', [BIN, 'check', '--quick', 'sign-in'], {
        cwd: dir,
        env: { ...process.env, TMPDIR: tmp },
        stdio: 'ignore',
      });
      expect(await exited(child)).toBe(0);
      expect(await until(() => chromiumOf(tmp).length === 0, 10_000)).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'after an error thrown while it is open',
    async () => {
      const tmp = tmpFor();
      const script = `import { openBrowser } from ${JSON.stringify(DIST_CRITIC)};
      await openBrowser();
      console.log('open');
      throw new Error('boom');`;
      const child = spawn('node', ['--input-type=module', '-e', script], {
        env: { ...process.env, TMPDIR: tmp },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let seen = '';
      child.stdout?.on('data', (d: Buffer) => {
        seen += d.toString();
      });
      expect(await exited(child)).toBe(1);
      expect(seen).toContain('open');
      expect(await until(() => chromiumOf(tmp).length === 0, 10_000)).toBe(true);
    },
    TIMEOUT,
  );

  test(
    'after SIGINT, mid-run',
    async () => {
      const dir = project();
      const tmp = tmpFor();
      const child = spawn('node', [BIN, 'check'], {
        cwd: dir,
        env: { ...process.env, TMPDIR: tmp },
        stdio: 'ignore',
      });
      expect(await until(() => chromiumOf(tmp).length > 0, 30_000)).toBe(true);
      child.kill('SIGINT');
      expect(await exited(child)).toBe(130);
      expect(await until(() => chromiumOf(tmp).length === 0, 10_000)).toBe(true);
    },
    TIMEOUT,
  );
});

test('the built bin is where the subprocess tests expect it', () => {
  expect(existsSync(BIN)).toBe(true);
});
