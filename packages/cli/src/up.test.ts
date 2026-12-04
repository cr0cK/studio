import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { readDesignFiles, readSession } from '@studio/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BIN, ports } from './bridge-support.js';
import { type Io, main } from './index.js';
import { readMobbinConfig } from './mobbin-config.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(
  new URL('../../server/fixtures/fake-claude.mjs', import.meta.url),
);
const made: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const c of children.splice(0)) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    const exited = new Promise((resolve) => c.once('exit', resolve));
    if (c.kill('SIGKILL')) await exited;
  }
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
function up(
  cwd: string,
  args: string[],
  { useDefaultLaunch, ...seams }: Io['up'] & { useDefaultLaunch?: boolean } = {},
): Run {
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
      ...(!useDefaultLaunch && {
        launch: () => ({ done: new Promise<number>(() => undefined), stop: () => undefined }),
      }),
      claudeConfig: { home: join(cwd, 'test-claude-home') },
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

const STUDIO_SERVER = { command: 'studio', args: ['mcp'] };
const STUDIO_PERMISSIONS = {
  allow: [
    'mcp__studio__*',
    'Bash(studio check:*)',
    'Bash(studio render:*)',
    'Bash(studio impact:*)',
    'Bash(studio fixtures:*)',
    'Bash(studio font-install:*)',
    'Bash(studio ia:*)',
    'Bash(studio extract:*)',
    'Bash(studio inbox:*)',
    'Read',
    'Glob',
    'Grep',
    'Edit(design/**)',
    'Write(design/**)',
  ],
  deny: [
    'Bash(studio url:*)',
    'Bash(studio down:*)',
    'Bash(studio up:*)',
    'Edit(design/.studio/**)',
    'Write(design/.studio/**)',
    'Read(design/.studio/session.json)',
    'Read(design/.studio/mcp.json)',
    'Read(design/.studio/settings.json)',
    'Read(design/.studio/open.html)',
    'Read(design/.studio/agent.log)',
    'Read(design/.studio/agent.log.1)',
    'Read(design/.studio/state.json)',
    'Read(design/.studio/*.tmp)',
    'Read(design/.studio/lock*)',
    'Read(design/.studio/*.jsonl)',
    'Read(design/.studio/references.sequence)',
  ],
};

describe('Claude Mobbin config', () => {
  const root = join(tmpdir(), 'product');
  const home = join(tmpdir(), 'claude-home');
  const globalPath = join(home, '.claude.json');
  const projectPath = join(root, '.mcp.json');
  const local = {
    type: 'http',
    url: 'https://local.example',
    headers: { Token: `\${MOBBIN_KEY}` },
  };
  const projectEntry = { command: 'mobbin', args: ['serve'], env: { KEY: `\${MOBBIN_KEY}` } };
  const user = { type: 'sse', url: 'https://user.example' };

  test.each([
    { scope: 'local', local, user, selected: local },
    { scope: 'user', local: undefined, user, selected: user },
    { scope: 'none', local: undefined, user: undefined, selected: undefined },
  ])('selects $scope while ignoring the repository .mcp.json', ({ local, user, selected }) => {
    const files = {
      [globalPath]: {
        projects: { [root]: { mcpServers: { mobbin: local } } },
        mcpServers: { mobbin: user },
      },
      [projectPath]: { mcpServers: { mobbin: projectEntry } },
    };
    const readFile = vi.fn((path: string) => JSON.stringify(files[path]));
    expect(readMobbinConfig(root, { home }, readFile)).toEqual(selected);
    expect(readFile.mock.calls).toEqual([[globalPath]]);
  });

  test.each([
    [null],
    [[]],
    ['mobbin'],
    [{}],
    [{ type: 'http', url: 23, command: 'mobbin' }],
    [{ type: 'sse' }],
    [{ type: 'stdio', command: 23 }],
    [{ type: 'other', command: 'mobbin', url: 'https://wrong.example' }],
  ])('skips a malformed server definition (%j)', (mobbin) => {
    const global = {
      projects: { [root]: { mcpServers: { mobbin } } },
      mcpServers: { mobbin: user },
    };
    const readFile = (path: string) =>
      JSON.stringify(path === globalPath ? global : { mcpServers: { mobbin } });
    expect(readMobbinConfig(root, { home }, readFile)).toEqual(user);
  });

  test('ignores unreadable config and invalid JSON', () => {
    const readFile = () => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
    };
    expect(readMobbinConfig(root, { home }, readFile)).toBeUndefined();
    expect(readMobbinConfig(root, { home }, () => '{ invalid')).toBeUndefined();
  });
});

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
      mcpServers: { studio: STUDIO_SERVER },
    });
    expect(JSON.parse(readFileSync(join(studioDir(root), 'settings.json'), 'utf8'))).toEqual({
      permissions: STUDIO_PERMISSIONS,
    });
    expect(statSync(join(studioDir(root), 'mcp.json')).mode & 0o777).toBe(0o666 & ~process.umask());
    run.stop();
    expect(await run.code).toBe(0);
  });

  test('allows the plugin commands except init and excludes owner commands', async () => {
    const root = project();
    const run = up(root, ['--inbox']);
    try {
      await run.url();
      const { permissions } = JSON.parse(
        readFileSync(join(studioDir(root), 'settings.json'), 'utf8'),
      ) as {
        permissions: { allow: string[] };
      };
      const { allow } = permissions;
      const prefixes = allow.flatMap((rule) => {
        const prefix = /^Bash\((.+):\*\)$/.exec(rule)?.[1];
        return prefix ? [prefix] : [];
      });
      const matchesAllowRule = (command: string) =>
        allow.includes('Bash') ||
        allow.includes(`Bash(${command})`) ||
        prefixes.some((prefix) => command === prefix || command.startsWith(`${prefix} `));

      expect(allow).not.toContain('Bash(studio:*)');
      for (const cmd of ['url', 'down', 'up', 'init']) {
        expect(matchesAllowRule(`studio ${cmd}`), cmd).toBe(false);
      }

      const plugin = fileURLToPath(new URL('../../../plugin', import.meta.url));
      const agents = join(plugin, 'agents');
      const files = [
        join(plugin, 'skills/direct/SKILL.md'),
        ...readdirSync(agents)
          .filter((name) => name.endsWith('.md'))
          .map((name) => join(agents, name)),
      ];
      for (const file of files) {
        const text = readFileSync(file, 'utf8');
        for (const [span] of text.matchAll(/`studio [^`]*`/g)) {
          for (const [command] of span.matchAll(/\bstudio [a-z][a-z0-9-]*/g)) {
            if (command !== 'studio init')
              expect(matchesAllowRule(command), `${file}: ${command}`).toBe(true);
          }
        }
        if (file === join(agents, 'tokens.md')) {
          const blocked = [...text.matchAll(/`((?:mkdir|cp) [^`]+)`/g)]
            .map(([, command]) => command as string)
            .filter((command) => !matchesAllowRule(command));
          expect(blocked, 'font installation commands refused by studio up').toEqual([]);
        }
      }
    } finally {
      run.stop();
      expect(await run.code).toBe(0);
    }
  });

  test.each(['channel', 'inbox'])(
    'copies Mobbin from CLAUDE_CONFIG_DIR in %s mode',
    async (mode) => {
      const root = project();
      const configDir = join(root, 'claude-config');
      const mcpPath = join(studioDir(root), 'mcp.json');
      const mobbin = {
        type: 'http',
        url: 'https://mobbin.example',
        headers: { Authorization: 'Bearer fixture-only' },
      };
      mkdirSync(configDir);
      writeFileSync(
        join(configDir, '.claude.json'),
        JSON.stringify({
          projects: { [root]: { mcpServers: { mobbin, unrelated: STUDIO_SERVER } } },
        }),
      );
      // Replace an existing readable config with an owner-only file before launch.
      mkdirSync(studioDir(root));
      writeFileSync(mcpPath, '{}', { mode: 0o644 });
      vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
      const run = up(root, mode === 'inbox' ? ['--inbox'] : [], { claudeConfig: undefined });
      try {
        await run.url();
        expect(JSON.parse(readFileSync(mcpPath, 'utf8'))).toEqual({
          mcpServers: { studio: STUDIO_SERVER, mobbin },
        });
        expect(statSync(mcpPath).mode & 0o777).toBe(0o600);
        expect(JSON.parse(readFileSync(join(studioDir(root), 'settings.json'), 'utf8'))).toEqual({
          permissions: {
            allow: [
              ...STUDIO_PERMISSIONS.allow,
              'mcp__mobbin__search_screens',
              'mcp__mobbin__search_flows',
              'mcp__mobbin__search_sections',
            ],
            deny: STUDIO_PERMISSIONS.deny,
          },
        });
        expect(run.out() + run.err()).not.toContain('fixture-only');
      } finally {
        vi.unstubAllEnvs();
        run.stop();
        expect(await run.code).toBe(0);
      }
    },
  );

  test.each(['inbox', 'detached'])(
    'the read deny rules cover session files and leave references accessible in %s mode',
    async (mode) => {
      const root = project();
      const dir = studioDir(root);
      const detached = mode === 'detached';
      let agentPgid: number | undefined;
      vi.stubEnv('FAKE_CLAUDE_LOG', join(root, 'fake-claude.jsonl'));
      vi.stubEnv('FAKE_CLAUDE_CONTROL', join(root, 'fake-control.json'));
      const run = detached
        ? up(root, ['--detached-server'], { detachedCommand: FAKE_CLAUDE })
        : up(root, ['--inbox', '--open'], { open: async () => true });
      try {
        if (detached) {
          await expect
            .poll(() => {
              agentPgid = readSession(dir)?.agentPgid;
              return agentPgid;
            })
            .toBeGreaterThan(1);
        } else {
          await run.url();
        }
        const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
          permissions: { deny: string[] };
        };
        expect(settings.permissions).toEqual(STUDIO_PERMISSIONS);
        const readDenies = settings.permissions.deny.flatMap((rule) => {
          const pattern = /^Read\(design\/\.studio\/(.+)\)$/.exec(rule)?.[1];
          if (!pattern) return [];
          return [new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '[^/]*')}$`)];
        });
        const isDenied = (path: string) => readDenies.some((pattern) => pattern.test(path));
        const files = readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
        expect(files).toContain('session.json');
        expect(files).toContain(detached ? 'agent.log' : 'open.html');
        for (const file of files) {
          expect(isDenied(file), file).toBe(true);
        }

        const references = join(dir, 'references');
        mkdirSync(join(references, 's1'), { recursive: true });
        writeFileSync(join(references, 's1', 'i1.png'), '');
        writeFileSync(join(references, 's1', 'set.json'), '{}');
        // Check the parent paths too, since a deny that matches a parent blocks the image.
        expect(isDenied('references')).toBe(false);
        for (const path of readdirSync(references, { encoding: 'utf8', recursive: true })) {
          const relative = `references/${path.replaceAll('\\', '/')}`;
          expect(isDenied(relative), relative).toBe(false);
        }
      } finally {
        run.stop();
        expect(await run.code).toBe(0);
        const group = agentPgid;
        if (group !== undefined) {
          expect(() => process.kill(-group, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
        }
      }
    },
  );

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

  test('clears the agent shutdown timer when the child exits', async () => {
    const root = project();
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o700 });
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`);
    const run = up(root, [], { useDefaultLaunch: true });
    const schedule = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    try {
      await run.url();
      run.stop();
      const index = schedule.mock.calls.findIndex(([, ms]) => ms === 3000);
      expect(index).toBeGreaterThanOrEqual(0);
      const timer = schedule.mock.results[index]?.value;
      expect(timer).toBeDefined();
      await expect.poll(run.out).toContain('The art director session ended.');
      expect(clear.mock.calls.some(([cleared]) => cleared === timer)).toBe(true);
    } finally {
      run.stop();
      await run.code;
      schedule.mockRestore();
      clear.mockRestore();
    }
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
