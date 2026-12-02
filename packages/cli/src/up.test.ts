import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { BIN, ports } from './bridge-support.js';
import { readDesignFiles } from './design-dir.js';
import { type Io, main } from './index.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const made: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A git repository holding a copy of the demo model. */
function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studio-up-'));
  made.push(dir);
  cpSync(FIXTURE, join(dir, 'design'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const PLUGINS = JSON.stringify([
  { id: 'code-simplifier@claude-plugins-official', enabled: true },
  { id: 'studio@studio', enabled: true },
]);

interface Run {
  code: Promise<number>;
  out: () => string;
  err: () => string;
  stop: () => void;
  url: () => Promise<string>;
}

/** `studio up` in this process, stopped by an abort signal in place of Ctrl-C. */
function up(cwd: string, args: string[], seams: Io['up'] = {}): Run {
  let out = '';
  let err = '';
  const controller = new AbortController();
  const code = main(['up', ...args], {
    cwd,
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
    up: {
      entry: BIN,
      ports: ports(),
      pluginList: async () => PLUGINS,
      launch: () => ({ done: new Promise<number>(() => undefined), stop: () => undefined }),
      stop: controller.signal,
      webDir: join(cwd, 'no-web'),
      ...seams,
    },
  });
  const url = async () => {
    for (let i = 0; i < 200; i++) {
      const found = /studio is at (\S+)/.exec(out)?.[1];
      if (found) return found;
      if (/^studio: /m.test(err)) throw new Error(err);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`no URL printed: ${out} ${err}`);
  };
  return { code, out: () => out, err: () => err, stop: () => controller.abort(), url };
}

const studioDir = (root: string) => join(root, 'design', '.studio');

describe('studio up: preflight (LIV §1, FND §8)', () => {
  test('without a design/ or a git repository it exits 2 like every command', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'studio-up-'));
    made.push(empty);
    const run = up(empty, []);
    expect(await run.code).toBe(2);
    expect(run.err()).toContain('no design/ found');
  });

  test('claude not on the PATH: exit 2 naming it and --no-agent', async () => {
    const run = up(project(), [], { pluginList: async () => undefined });
    expect(await run.code).toBe(2);
    expect(run.err()).toContain('claude is not on the PATH');
    expect(run.err()).toContain('--no-agent');
  });

  test('the studio plugin not installed: exit 2 naming how to install it', async () => {
    for (const listed of [
      '[]',
      JSON.stringify([{ id: 'studio@studio', enabled: false }]),
      JSON.stringify([{ id: 'other-studio@x', enabled: true }]),
      'not json',
    ]) {
      const root = project();
      const run = up(root, [], { pluginList: async () => listed });
      expect(await run.code, listed).toBe(2);
      expect(run.err()).toContain('the studio plugin is not installed');
      expect(run.err()).toContain('claude plugin install studio@studio');
      // Nothing was started nor written.
      expect(existsSync(studioDir(root))).toBe(false);
    }
  });

  test('a claude that fails to list its plugins is exit 2, not a crash', async () => {
    const run = up(project(), [], {
      pluginList: async () => {
        throw new Error('claude exploded');
      },
    });
    expect(await run.code).toBe(2);
    expect(run.err()).toContain('claude plugin list failed');
  });

  test('--no-agent does not look for claude', async () => {
    const run = up(project(), ['--no-agent'], {
      pluginList: async () => {
        throw new Error('preflight ran');
      },
    });
    await run.url();
    run.stop();
    expect(await run.code).toBe(0);
  });

  test('bad arguments exit 2', async () => {
    for (const args of [['--nope'], ['extra'], ['--inbox', '--no-agent']]) {
      const run = up(project(), args);
      expect(await run.code, args.join(' ')).toBe(2);
    }
  });
});

describe('studio up: the server and the session (LIV §1)', () => {
  test('--no-agent: ignores the three folders, listens, writes session.json 0600, and cleans up on stop', async () => {
    const root = project();
    writeFileSync(join(root, 'design', '.gitignore'), '/.render/');
    const run = up(root, ['--no-agent']);
    const url = await run.url();
    expect(readFileSync(join(root, 'design', '.gitignore'), 'utf8')).toBe(
      '/.render/\n/.studio/\n/.export/\n',
    );
    const session = JSON.parse(readFileSync(join(studioDir(root), 'session.json'), 'utf8'));
    expect(url).toBe(`http://127.0.0.1:${session.port}/?t=${session.token}`);
    expect(session.pid).toBe(process.pid);
    expect(statSync(join(studioDir(root), 'session.json')).mode & 0o777).toBe(0o600);
    expect(existsSync(join(studioDir(root), 'mcp.json'))).toBe(false);
    run.stop();
    expect(await run.code).toBe(0);
    expect(existsSync(join(studioDir(root), 'session.json'))).toBe(false);
    expect(existsSync(join(studioDir(root), 'lock'))).toBe(false);
  });

  test('the files of design/.studio/ are not part of the design model', async () => {
    const root = project();
    const run = up(root, ['--no-agent']);
    await run.url();
    expect(existsSync(join(studioDir(root), 'session.json'))).toBe(true);
    const files = Object.keys(readDesignFiles(root));
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((f) => f.startsWith('design/.studio/'))).toEqual([]);
    run.stop();
    await run.code;
  });

  test('no free port in the range: exit 2 saying so, nothing left behind', async () => {
    const root = project();
    const range = ports(1);
    const { createServer } = await import('node:http');
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(range.first, '127.0.0.1', resolve));
    const run = up(root, ['--no-agent'], { ports: range });
    expect(await run.code).toBe(2);
    expect(run.err()).toContain(`no free port in ${range.first}-${range.last}`);
    expect(existsSync(join(studioDir(root), 'lock'))).toBe(false);
    blocker.close();
  });

  test('--open replaces an old redirect with a private file and removes it on stop', async () => {
    const root = project();
    const path = join(studioDir(root), 'open.html');
    const target = join(root, 'old-open.html');
    mkdirSync(studioDir(root), { recursive: true });
    writeFileSync(target, 'previous contents');
    symlinkSync(target, path);
    const opened: string[] = [];
    const run = up(root, ['--no-agent', '--open'], {
      open: async (filePath) => {
        opened.push(filePath);
        return false;
      },
    });
    try {
      const url = await run.url();
      const html = readFileSync(path, 'utf8');
      expect(opened).toEqual([path]);
      expect(opened.join(' ')).not.toContain(new URL(url).searchParams.get('t') ?? '');
      expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${url}">`);
      expect(html).toContain(`<a href="${url}">`);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readFileSync(target, 'utf8')).toBe('previous contents');
      expect(run.err()).toContain('warning: could not open the browser');
    } finally {
      run.stop();
      expect(await run.code).toBe(0);
    }
    expect(existsSync(path)).toBe(false);
  });

  test('--open warns and keeps running when the redirect cannot be written', async () => {
    const root = project();
    const path = join(studioDir(root), 'open.html');
    mkdirSync(path, { recursive: true });
    let opened = false;
    const run = up(root, ['--no-agent', '--open'], {
      open: async () => {
        opened = true;
        return true;
      },
    });
    try {
      await run.url();
      expect(run.err()).toContain('warning: could not open the browser');
      expect(opened).toBe(false);
    } finally {
      run.stop();
      expect(await run.code).toBe(0);
    }
    expect(statSync(path).isDirectory()).toBe(true);
  });

  test('a stale lock naming a live process that is not a studio is taken over', async () => {
    const root = project();
    const sleeper = spawn('sleep', ['30'], { stdio: 'ignore' });
    children.push(sleeper);
    mkdirSync(studioDir(root), { recursive: true });
    writeFileSync(join(studioDir(root), 'lock'), `${sleeper.pid}\n`);
    const run = up(root, ['--no-agent']);
    await run.url();
    expect(readFileSync(join(studioDir(root), 'lock'), 'utf8').trim()).toBe(String(process.pid));
    run.stop();
    expect(await run.code).toBe(0);
  });
});

describe('studio up: the art director session (LIV §1)', () => {
  test('runs claude in the repository with the channel flag after the prompt, and writes its files', async () => {
    const root = project();
    const launched: { args: string[]; cwd: string }[] = [];
    // Started from a sub-directory: claude still runs at the root of the product repo.
    mkdirSync(join(root, 'src'));
    const run = up(join(root, 'src'), [], {
      launch: (args, cwd) => {
        launched.push({ args, cwd });
        return { done: new Promise<number>(() => undefined), stop: () => undefined };
      },
    });
    await run.url();
    expect(launched).toHaveLength(1);
    expect(launched[0]?.cwd).toBe(root);
    expect(launched[0]?.args).toEqual([
      'Use the studio:direct skill: a studio up session.',
      '--mcp-config',
      'design/.studio/mcp.json',
      '--strict-mcp-config',
      '--settings',
      'design/.studio/settings.json',
      '--dangerously-load-development-channels',
      'server:studio',
    ]);
    expect(JSON.parse(readFileSync(join(studioDir(root), 'mcp.json'), 'utf8'))).toEqual({
      mcpServers: { studio: { command: 'studio', args: ['mcp'] } },
    });
    expect(JSON.parse(readFileSync(join(studioDir(root), 'settings.json'), 'utf8'))).toEqual({
      permissions: {
        allow: [
          'mcp__studio__*',
          'Bash(studio:*)',
          'Read',
          'Glob',
          'Grep',
          'Edit(design/**)',
          'Write(design/**)',
        ],
        deny: ['Edit(design/.studio/**)', 'Write(design/.studio/**)', 'Read(design/.studio/**)'],
      },
    });
    run.stop();
    expect(await run.code).toBe(0);
  });

  test('--inbox: the prompt says so and there is no channel flag', async () => {
    const root = project();
    let args: string[] = [];
    const run = up(root, ['--inbox'], {
      launch: (a) => {
        args = a;
        return { done: new Promise<number>(() => undefined), stop: () => undefined };
      },
    });
    await run.url();
    expect(args[0]).toBe('Use the studio:direct skill: a studio up session in inbox mode.');
    expect(args).not.toContain('--dangerously-load-development-channels');
    expect(args).toContain('--strict-mcp-config');
    run.stop();
    await run.code;
  });

  test('when the session ends, the server stays until stopped', async () => {
    const root = project();
    let end: (code: number) => void = () => undefined;
    const run = up(root, [], {
      launch: () => ({
        done: new Promise<number>((resolve) => {
          end = resolve;
        }),
        stop: () => undefined,
      }),
    });
    const url = await run.url();
    end(0);
    const session = JSON.parse(readFileSync(join(studioDir(root), 'session.json'), 'utf8'));
    for (let i = 0; i < 100 && !run.out().includes('session ended'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(run.out()).toContain(
      `The art director session ended. studio is still at ${url}. Ctrl-C to stop.`,
    );
    const state = await new Promise<{ agent: { state: string } }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: session.port,
          path: '/api/state',
          agent: false,
          headers: { cookie: `studio_${session.port}=${session.token}` },
        },
        (res) => {
          let body = '';
          res.on('data', (c) => {
            body += c;
          });
          res.on('end', () => resolve(JSON.parse(body)));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(state.agent.state).toBe('ended');
    run.stop();
    expect(await run.code).toBe(0);
  });

  test('stopping while the browser opens does not start claude', async () => {
    const root = project();
    let launched = false;
    let release: (ok: boolean) => void = () => undefined;
    const run = up(root, ['--open'], {
      open: () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
      launch: () => {
        launched = true;
        return { done: new Promise<number>(() => undefined), stop: () => undefined };
      },
    });
    await run.url();
    run.stop();
    release(true);
    expect(await run.code).toBe(0);
    expect(launched).toBe(false);
  });

  test('stopping while the session runs stops claude too', async () => {
    const root = project();
    let stopped = false;
    const run = up(root, [], {
      launch: () => ({
        done: new Promise<number>(() => undefined),
        stop: () => {
          stopped = true;
        },
      }),
    });
    await run.url();
    run.stop();
    expect(await run.code).toBe(0);
    expect(stopped).toBe(true);
  });
});

/** A real `studio up --no-agent` process. */
function spawnUp(
  cwd: string,
  args: string[] = [],
  env = process.env,
): {
  child: ChildProcess;
  url: Promise<string>;
  exit: Promise<number | null>;
} {
  const child = spawn(process.execPath, [BIN, 'up', '--no-agent', ...args], { cwd, env });
  children.push(child);
  let out = '';
  const url = new Promise<string>((resolve, reject) => {
    child.stdout?.on('data', (d) => {
      out += d;
      const found = /studio is at (\S+)/.exec(out)?.[1];
      if (found) resolve(found);
    });
    child.on('close', () => reject(new Error(`exited before printing a URL: ${out}`)));
  });
  url.catch(() => undefined);
  const exit = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  return { child, url, exit };
}

describe('studio up as a process', () => {
  test('--open keeps the session token out of the browser opener argv', async () => {
    const root = project();
    const bin = join(root, 'bin');
    const captured = join(root, 'opener-args');
    mkdirSync(bin);
    writeFileSync(
      join(bin, process.platform === 'darwin' ? 'open' : 'xdg-open'),
      '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$STUDIO_TEST_OPENER_ARGS"\n',
      { mode: 0o700 },
    );
    const { child, url, exit } = spawnUp(root, ['--open'], {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      STUDIO_TEST_OPENER_ARGS: captured,
    });
    try {
      const token = new URL(await url).searchParams.get('t') ?? '';
      await expect
        .poll(() => (existsSync(captured) ? readFileSync(captured, 'utf8') : ''), { timeout: 5000 })
        .not.toBe('');
      const argv = readFileSync(captured, 'utf8');
      expect(argv).not.toContain(token);
      expect(argv).toBe(`${join(studioDir(root), 'open.html')}\n`);
    } finally {
      child.kill('SIGTERM');
      expect(await exit).toBe(0);
    }
  });

  test('SIGINT and SIGTERM stop it with an open event stream, remove the lock and session.json, exit 0', async () => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const root = project();
      const { child, url, exit } = spawnUp(root);
      const printed = new URL(await url);
      const port = Number(printed.port);
      const token = printed.searchParams.get('t');
      const closed = new Promise<void>((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path: '/api/stream',
            agent: false,
            headers: { cookie: `studio_${port}=${token}` },
          },
          (res) => {
            expect(res.statusCode).toBe(200);
            res.on('data', () => child.kill(signal)); // the stream is open: now stop the studio
            res.on('close', () => resolve());
            res.on('error', () => resolve());
          },
        );
        req.on('error', (e) => (child.exitCode === null ? reject(e) : resolve()));
        req.end();
      });
      await closed;
      expect(await exit, signal).toBe(0);
      expect(existsSync(join(studioDir(root), 'session.json')), signal).toBe(false);
      expect(existsSync(join(studioDir(root), 'lock')), signal).toBe(false);
    }
  }, 30_000);

  test('concurrent starts in one checkout: exactly one studio runs, the others exit 2 with a reason', async () => {
    const root = project();
    const runs = [0, 1, 2, 3].map(() => spawnUp(root));
    // Wait until every process but one has exited.
    const exited: (number | null)[] = [];
    runs.forEach((r) => void r.exit.then((c) => exited.push(c)));
    for (let i = 0; i < 300 && exited.length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(exited).toEqual([2, 2, 2]);
    const alive = runs.filter((r) => r.child.exitCode === null);
    expect(alive).toHaveLength(1);
    const lock = readFileSync(join(studioDir(root), 'lock'), 'utf8').trim();
    expect(lock).toBe(String(alive[0]?.child.pid));
    // A later start names the one that runs.
    const later = up(root, ['--no-agent']);
    expect(await later.code).toBe(2);
    expect(later.err()).toContain(`pid ${alive[0]?.child.pid}`);
    expect(later.err()).toContain('http://127.0.0.1:');
    alive[0]?.child.kill('SIGINT');
    expect(await alive[0]?.exit).toBe(0);
  }, 30_000);
});
