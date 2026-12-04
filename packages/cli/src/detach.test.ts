import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ensureGitignore,
  readSession,
  type Session,
  sessionAlive,
  studioDirOf,
} from '@studio/server';
import { afterEach, expect, test, vi } from 'vitest';
import { BIN, cleanup, repo } from './bridge-support.js';
import { type Io, main } from './index.js';
import { runUp } from './up.js';

const FIXTURE = fileURLToPath(new URL('../../core/fixtures/notes/design', import.meta.url));
const FAKE_CLAUDE = fileURLToPath(
  new URL('../../server/fixtures/fake-claude.mjs', import.meta.url),
);
const CLI = new URL('../dist/index.js', import.meta.url).href;
const CRITIC = new URL('../../critic/dist/index.js', import.meta.url).href;
interface Launch {
  child: ChildProcess;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
  stdout: () => string;
}
const launched: Launch[] = [];
const projects: string[] = [];

function project() {
  const root = repo();
  projects.push(root);
  cpSync(FIXTURE, join(root, 'design'), { recursive: true });
  const dir = studioDirOf(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const claude = join(bin, 'claude');
  cpSync(FAKE_CLAUDE, claude);
  chmodSync(claude, 0o755);
  const control = join(root, 'fake-control.json');
  const log = join(root, 'fake-claude.jsonl');
  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    CLAUDE_CONFIG_DIR: join(root, 'no-user-config'),
    FAKE_CLAUDE_CONTROL: control,
    FAKE_CLAUDE_LOG: log,
    FAKE_CLAUDE_PLUGINS: '[{"id":"studio@studio","enabled":true}]',
  };
  return { root, dir, env, control, log };
}

function launch(
  cwd: string,
  args: string[],
  env = process.env,
  detached = false,
  command = process.execPath,
): Launch {
  const child = spawn(command, args, { cwd, env, detached });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => {
    stdout += data;
  });
  child.stderr.on('data', (data) => {
    stderr += data;
  });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve({ code, stdout, stderr }));
    },
  );
  const run = { child, done, stdout: () => stdout };
  launched.push(run);
  return run;
}

function local(cwd: string, args: string[], seams: Io['up'] = {}) {
  let stdout = '';
  let stderr = '';
  const done = main(args, {
    cwd,
    stdout: (data) => {
      stdout += data;
    },
    stderr: (data) => {
      stderr += data;
    },
    up: { entry: BIN, ...seams },
  }).then((code) => ({ code, stdout, stderr }));
  return done;
}

async function current(dir: string): Promise<Session> {
  let session: Session | undefined;
  await expect
    .poll(
      () => {
        session = readSession(dir);
        return session?.agentPgid;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(1);
  if (!session) throw new Error('studio did not publish its session');
  return session;
}

function groupGone(group: number) {
  expect(() => process.kill(-group, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
}

async function stopped(dir: string, session: Session) {
  await expect
    .poll(
      () => {
        groupGone(session.pgid as number);
        groupGone(session.agentPgid as number);
        return true;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  expect(existsSync(join(dir, 'lock'))).toBe(false);
  expect(existsSync(join(dir, 'session.json'))).toBe(false);
}

async function api(
  session: Session,
  path: string,
  { body, agent = false }: { body?: unknown; agent?: boolean } = {},
) {
  const origin = `http://127.0.0.1:${session.port}`;
  const res = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(agent
        ? { authorization: `Bearer ${session.token}` }
        : { cookie: `studio_${session.port}=${session.token}`, origin }),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(3000),
  });
  const result = await res.json();
  expect(res.status, JSON.stringify(result)).toBe(200);
  return result;
}

afterEach(async () => {
  try {
    for (const root of projects.splice(0)) {
      const session = readSession(studioDirOf(root));
      if (session?.mode !== 'detached' || !sessionAlive(session.pid)) continue;
      // Try graceful teardown first so the server can reap Claude. Every pid came from this test's
      // private checkout, and the foreground/stale fixtures have no detached mode.
      const server = launched.find(({ child }) => child.pid === session.pid);
      if (server) {
        server.child.kill('SIGCONT');
        server.child.kill('SIGTERM');
        const result = await Promise.race([server.done, delay(3500)]);
        if (!result) {
          if (session.agentPgid) process.kill(-session.agentPgid, 'SIGKILL');
          server.child.kill('SIGKILL');
        }
      } else {
        await local(root, ['down'], { termGraceMs: 200 });
      }
    }
  } finally {
    for (const { child, done } of launched.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await done.catch(() => undefined);
    }
    vi.unstubAllEnvs();
    await cleanup();
  }
}, 15_000);

test('the detached server and Claude survive the calling shell and stop via down', async () => {
  const { root, dir, env } = project();
  const sub = join(root, 'bin');
  const up = launch(
    sub,
    ['-c', '"$0" "$1" up --detach && kill -HUP 0', process.execPath, BIN],
    env,
    true,
    'sh',
  );
  const result = await up.done;
  expect(up.child.signalCode, result.stderr).toBe('SIGHUP');
  const url = /^studio is at (\S+)\n$/.exec(result.stdout)?.[1];
  expect(url).toBeDefined();
  const session = await current(dir);
  expect(session.mode).toBe('detached');
  expect(session.pgid).toBe(session.pid);
  expect(session.agentPgid).not.toBe(session.pgid);
  expect(sessionAlive(session.pid)).toBe(true);
  expect(() => process.kill(-(session.agentPgid as number), 0)).not.toThrow();
  expect(statSync(join(dir, 'agent.log')).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(dir, 'agent.log'), 'utf8')).not.toContain(session.token);
  expect(await api(session, '/api/status', { agent: true })).toEqual({
    mode: 'detached',
    agent: 'connected',
    hello: true,
  });
  const { id } = await api(session, '/api/chat', { body: { text: 'Draw a welcome screen' } });
  await expect
    .poll(async () => (await api(session, '/api/state')).chat, { timeout: 10_000 })
    .toContainEqual(expect.objectContaining({ kind: 'reply', text: `Received message ${id}` }));
  expect(await launch(sub, [BIN, 'url'], env).done).toMatchObject({ code: 0, stdout: `${url}\n` });
  const duplicate = await launch(sub, [BIN, 'up', '--detach'], env).done;
  expect(duplicate.code).toBe(2);
  expect(duplicate.stderr).toContain(url);
  expect(await launch(sub, [BIN, 'down'], env).done).toMatchObject({
    code: 0,
    stdout: 'studio stopped\n',
  });
  await stopped(dir, session);
  expect(await launch(sub, [BIN, 'down'], env).done).toMatchObject({
    code: 0,
    stdout: 'no studio running\n',
  });
}, 30_000);

test('rotates raw stderr with a quiet agent and keeps the inherited child descriptor', async () => {
  const { root, dir, env } = project();
  const entry = join(root, 'noisy-server.mjs');
  const worker = join(root, 'noisy-child.mjs');
  const before = 'child stderr before rotation';
  const after = 'child stderr after rotation';
  const resume = join(root, 'resume-child');
  const written = join(root, 'child-wrote');
  writeFileSync(
    worker,
    `
      import { existsSync, writeFileSync } from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      const bulk = Buffer.alloc(6 * 1024 * 1024, 's');
      bulk.write('\\n' + ${JSON.stringify(before)} + '\\n');
      writeFileSync(2, bulk);
      writeFileSync(${JSON.stringify(written)}, '');
      const deadline = Date.now() + 45_000;
      while (!existsSync(${JSON.stringify(resume)}) && Date.now() < deadline) await delay(50);
      writeFileSync(2, ${JSON.stringify(after)} + '\\n');
    `,
  );
  writeFileSync(
    entry,
    `
      import { spawn } from 'node:child_process';
      import { main } from ${JSON.stringify(CLI)};
      process.once('SIGUSR2', () => {
        spawn(process.execPath, [${JSON.stringify(worker)}], { stdio: ['ignore', 1, 2] }).unref();
      });
      process.exitCode = await main(process.argv.slice(2), {
        cwd: process.cwd(), stdout: (text) => process.stdout.write(text),
        stderr: (text) => process.stderr.write(text)
      });
    `,
  );
  const log = join(dir, 'agent.log');
  const archive = `${log}.1`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(archive, 'old backup\n', { mode: 0o600 });
  try {
    expect(await launch(root, [entry, 'up', '--detach'], env).done).toMatchObject({
      code: 0,
      stderr: '',
    });
    const session = await current(dir);
    await expect.poll(() => readFileSync(log).includes('fake Claude stderr\n')).toBe(true);
    const inode = statSync(log).ino;
    process.kill(session.pid, 'SIGUSR2');
    await expect.poll(() => existsSync(written)).toBe(true);
    expect(readFileSync(log).includes(before) || readFileSync(archive).includes(before)).toBe(true);
    await expect
      .poll(() => readFileSync(archive).includes(before), { timeout: 35_000, interval: 200 })
      .toBe(true);
    await expect.poll(() => statSync(log).size).toBeLessThan(5 * 1024 * 1024);
    expect(statSync(log).ino).toBe(inode);
    expect(readFileSync(archive).includes('old backup')).toBe(false);
    expect((await current(dir)).agentPgid).toBe(session.agentPgid);

    writeFileSync(resume, '');
    await expect.poll(() => readFileSync(log).includes(after)).toBe(true);
    expect(readFileSync(archive).includes(after)).toBe(false);
  } finally {
    writeFileSync(resume, '');
    await local(root, ['down'], { entry });
  }
}, 55_000);

test('down sends SIGTERM only to the server after the second agent exit', async () => {
  const { root, dir, env } = project();
  const server = launch(root, [BIN, 'up', '--detached-server'], env, true);
  const first = await current(dir);
  // Wait for hello so the restart has a session ID and can resume normally.
  await expect
    .poll(async () => (await api(first, '/api/status', { agent: true })).agent, {
      timeout: 10_000,
    })
    .toBe('connected');
  process.kill(first.agentPgid as number, 'SIGKILL');
  await expect
    .poll(() => readSession(dir)?.agentPgid, { timeout: 10_000 })
    .not.toBe(first.agentPgid);
  const second = await current(dir);
  process.kill(second.agentPgid as number, 'SIGKILL');
  await expect
    .poll(async () => (await api(second, '/api/status', { agent: true })).agent, {
      timeout: 10_000,
    })
    .toBe('ended');
  groupGone(first.agentPgid as number);
  groupGone(second.agentPgid as number);
  const ended = readSession(dir);
  expect(ended).toMatchObject({
    mode: 'detached',
    pgid: first.pgid,
    sessionId: `studio-test-${first.agentPgid}`,
  });
  expect(ended).not.toHaveProperty('agentPgid');

  const kill = vi.spyOn(process, 'kill');
  try {
    expect(await local(root, ['down'])).toMatchObject({ code: 0, stdout: 'studio stopped\n' });
    expect(kill).toHaveBeenCalledWith(server.child.pid, 'SIGTERM');
    expect(kill.mock.calls.filter(([pid]) => pid < 0)).toEqual([]);
  } finally {
    kill.mockRestore();
  }
  expect((await server.done).code).toBe(0);
  expect(readSession(dir)).toBeUndefined();
}, 30_000);

test('down kills a surviving agent child after the server removes its session and exits', async () => {
  const { root, dir, env, control } = project();
  const childPidFile = join(root, 'agent-child.pid');
  writeFileSync(control, JSON.stringify({ childPidFile }));
  // Simulate the server mistaking the leader's exit for the whole group's exit.
  const source = `
    import { main } from ${JSON.stringify(CLI)};
    const kill = process.kill;
    process.kill = (pid, signal) => kill(pid < 0 && signal === 0 ? -pid : pid, signal);
    process.exitCode = await main(process.argv.slice(2), {
      cwd: process.cwd(), stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text), up: { entry: ${JSON.stringify(BIN)} }
    });
  `;
  const server = launch(
    root,
    ['--input-type=module', '--eval', source, BIN, 'up', '--detached-server'],
    env,
    true,
  );
  const childPid = () =>
    existsSync(childPidFile) ? Number(readFileSync(childPidFile, 'utf8')) : 0;
  try {
    const session = await current(dir);
    await expect.poll(childPid, { timeout: 10_000 }).toBeGreaterThan(1);
    expect(await launch(root, [BIN, 'down'], env).done).toMatchObject({
      code: 0,
      stdout: 'studio stopped\n',
    });
    expect((await server.done).code).toBe(0);
    await stopped(dir, session);
  } finally {
    const pid = childPid();
    if (pid > 1 && sessionAlive(pid)) {
      process.kill(pid, 'SIGKILL');
      await expect.poll(() => sessionAlive(pid), { timeout: 10_000 }).toBe(false);
    }
  }
}, 30_000);

test.each(['--no-agent', '--inbox', '--open'])(
  'detach refuses %s before starting',
  async (flag) => {
    const { root, dir, env } = project();
    const { code, stderr } = await launch(root, [BIN, 'up', '--detach', flag], env).done;
    expect(code).toBe(2);
    expect(stderr).toContain('--detach cannot be combined');
    expect(existsSync(dir)).toBe(false);
  },
);

test.each([false, true])(
  'detach reports up to 20 lines from the log tail (large log: %s)',
  async (large) => {
    const { root, dir, env, log } = project();
    mkdirSync(join(dir, 'mcp.json'), { recursive: true });
    const agentLog = join(dir, 'agent.log');
    const contents = large
      ? `old prefix ${'x'.repeat(70 * 1024)}\nlast line\n`
      : Array.from({ length: 25 }, (_, i) => `old line ${i}\n`).join('');
    writeFileSync(agentLog, contents, { mode: 0o600 });
    const result = await launch(root, [BIN, 'up', '--detach'], env).done;
    const tail = readFileSync(agentLog, 'utf8')
      .slice(-64 * 1024)
      .trimEnd()
      .split('\n')
      .slice(-20);
    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: `${tail.join('\n')}\nstudio: the detached studio exited before the art director connected\n`,
    });
    expect(existsSync(log)).toBe(false);
    expect(readSession(dir)).toBeUndefined();
    expect(existsSync(join(dir, 'lock'))).toBe(false);
  },
);

test.each([false, true])(
  'detach reports a raw startup error from the log tail (archive exists: %s)',
  async (archived) => {
    const { root, dir } = project();
    const entry = join(root, 'crashing-server.mjs');
    const log = join(dir, 'agent.log');
    if (archived) {
      mkdirSync(dir);
      writeFileSync(`${log}.1`, 'archived diagnostic\n', { mode: 0o600 });
    }
    writeFileSync(entry, 'throw new Error("server startup crashed");\n');
    const result = await local(root, ['up', '--detach'], {
      entry,
      pluginList: async () => '[{"id":"studio@studio"}]',
    });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('Error: server startup crashed');
    expect(result.stderr).toContain('crashing-server.mjs:1');
    expect(result.stderr).toContain('the detached studio exited before the art director connected');
    if (archived) expect(result.stderr).toMatch(/^archived diagnostic\n/);
  },
);

test('down and url treat a dead pid as stale', async () => {
  const { root, dir } = project();
  const exited = launch(root, ['-e', '']);
  await exited.done;
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'session.json'),
    JSON.stringify({ port: 4600, token: 'stale', pid: exited.child.pid }),
  );
  expect(await local(root, ['down'])).toMatchObject({ code: 0, stdout: 'no studio running\n' });
  expect(await local(root, ['url'])).toMatchObject({
    code: 2,
    stderr: 'studio: no studio running\n',
  });
});

test('down refuses to stop a live foreground studio', async () => {
  const { root } = project();
  const run = launch(root, [BIN, 'up', '--no-agent']);
  try {
    await expect.poll(run.stdout, { timeout: 15_000 }).toMatch(/^studio is at /);
    expect(await local(root, ['down'])).toMatchObject({
      code: 2,
      stderr: 'studio: this studio runs in the foreground: stop it with Ctrl-C\n',
    });
    expect(sessionAlive(run.child.pid as number)).toBe(true);
  } finally {
    run.child.kill('SIGTERM');
  }
  // Outside the finally: a failed assertion above must not be replaced by this one.
  expect((await run.done).code).toBe(0);
  expect(sessionAlive(run.child.pid as number)).toBe(false);
});

test('down kills both groups when the server stalls after losing its session file', async () => {
  const { root, dir, env } = project();
  const server = launch(root, [BIN, 'up', '--detached-server'], env, true);
  const session = await current(dir);
  expect(session.pid).toBe(server.child.pid);
  const agentPgid = session.agentPgid as number;
  expect(() => process.kill(-agentPgid, 0)).not.toThrow();
  server.child.kill('SIGSTOP');
  const kill = process.kill;
  const sessionFile = join(dir, 'session.json');
  const onKill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === session.pid && signal === 'SIGTERM') rmSync(sessionFile);
    return kill(pid, signal);
  });
  try {
    expect(await local(root, ['down'], { termGraceMs: 150 })).toMatchObject({
      code: 1,
      stderr: 'studio: studio did not stop in 10 s: killed\n',
    });
    expect((await server.done).code).toBeNull();
    expect(server.child.signalCode).toBe('SIGKILL');
    await stopped(dir, session);
  } finally {
    onKill.mockRestore();
    if (sessionAlive(-agentPgid)) process.kill(-agentPgid, 'SIGKILL');
  }
}, 30_000);

test.each(['forced down', 'graceful down', 'up after a crash'])(
  '%s kills a running check and its Chromium',
  async (mode) => {
    const { root, dir, env } = project();
    const entry = join(root, 'check-server.mjs');
    const browserTmp = join(root, 'browser');
    const finishBackgroundCheck = join(root, 'finish-background-check');
    mkdirSync(browserTmp);
    // Use the real server and browser launcher, with a check that stays running until stopped.
    writeFileSync(
      entry,
      `
      import { existsSync } from 'node:fs';
      import { setTimeout as delay } from 'node:timers/promises';
      import { main } from ${JSON.stringify(CLI)};
      import { openBrowser } from ${JSON.stringify(CRITIC)};
      if (process.argv[2] === 'check' && process.argv.length === 4) {
        process.env.TMPDIR = ${JSON.stringify(browserTmp)};
        await openBrowser();
        setInterval(() => {}, 1000);
      } else if (process.argv[2] === 'check') {
        const deadline = Date.now() + 30_000;
        while (!existsSync(${JSON.stringify(finishBackgroundCheck)})) {
          if (Date.now() >= deadline) throw new Error('test did not release the Findings check');
          await delay(10);
        }
        console.log('[]');
      } else {
        process.exitCode = await main(process.argv.slice(2), {
          cwd: process.cwd(), stdout: (text) => process.stdout.write(text),
          stderr: (text) => process.stderr.write(text), up: { entry: process.argv[1] }
        });
      }
    `,
    );
    const isCheck = (line: string) => line.endsWith(`${entry} check --json`);
    const checkAndBrowser = () =>
      execFileSync('ps', ['-eo', 'pid=,stat=,args='], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => {
          const [, state] = line.trim().split(/\s+/, 2);
          return !state?.startsWith('Z') && (isCheck(line) || line.includes(browserTmp));
        });
    const server = launch(root, [entry, 'up', '--detached-server'], env, true);
    const session = await current(dir);
    const check = api(session, '/agent/check', { agent: true, body: {} }).catch(() => undefined);
    const markers = () => readdirSync(dir).filter((file) => file.startsWith('command-group-'));
    try {
      await expect
        .poll(checkAndBrowser, { timeout: 10_000 })
        .toEqual(
          expect.arrayContaining([
            expect.stringMatching(/check --json$/),
            expect.stringContaining(browserTmp),
          ]),
        );
      const checkPid = checkAndBrowser().find(isCheck)?.trim().split(/\s+/, 1)[0];
      expect(checkPid).toBeDefined();
      // The initial Findings check can overlap the requested check. Release it on the next
      // event-loop turn so the first marker read still sees both registered command groups.
      await expect.poll(markers, { timeout: 3000 }).toHaveLength(2);
      const release = setImmediate(writeFileSync, finishBackgroundCheck, '');
      try {
        await expect
          .poll(markers, { timeout: 3000 })
          .toEqual([expect.stringMatching(new RegExp(`-${checkPid}\\.tmp$`))]);
      } finally {
        clearImmediate(release);
      }
      if (mode === 'up after a crash') {
        const liveGroup = launch(root, ['-e', 'setInterval(() => {}, 1000)'], env, true);
        const liveMarker = `command-group-${process.pid}-${'a'.repeat(64)}-${liveGroup.child.pid}.tmp`;
        // Model a stale marker whose group ID has been recycled by an unrelated process.
        const reusedMarker = `command-group-${session.pid}-${'a'.repeat(64)}-${liveGroup.child.pid}.tmp`;
        writeFileSync(join(dir, liveMarker), '');
        writeFileSync(join(dir, reusedMarker), '');
        // A recycled group can itself be a newer Studio command, with the same startup argument.
        const gate = join(root, 'command-start.js');
        writeFileSync(gate, '');
        const newerGroup = launch(
          root,
          [`--import=${pathToFileURL(gate).href}`, '-e', 'setInterval(() => {}, 1000)'],
          env,
          true,
        );
        const olderMarker = join(
          dir,
          `command-group-${session.pid}-${'a'.repeat(64)}-${newerGroup.child.pid}.tmp`,
        );
        writeFileSync(olderMarker, '');
        utimesSync(olderMarker, 1, 1);
        expect(server.child.kill('SIGKILL')).toBe(true);
        await server.done;
        expect(server.child.signalCode).toBe('SIGKILL');
        const restart = launch(root, [entry, 'up', '--no-agent'], env);
        try {
          await expect.poll(restart.stdout, { timeout: 15_000 }).toMatch(/^studio is at /);
          const markersAtStartup = markers();
          await expect
            .poll(() => ({ processes: checkAndBrowser(), markers: markersAtStartup }), {
              timeout: 3000,
            })
            .toEqual({ processes: [], markers: [liveMarker] });
          expect(sessionAlive(-(liveGroup.child.pid as number))).toBe(true);
          expect(sessionAlive(-(newerGroup.child.pid as number))).toBe(true);
        } finally {
          restart.child.kill('SIGTERM');
          await restart.done;
        }
        return;
      }
      if (mode === 'forced down') {
        expect(server.child.kill('SIGSTOP')).toBe(true);
        expect(await local(root, ['down'], { entry, termGraceMs: 150 })).toMatchObject({
          code: 1,
          stderr: 'studio: studio did not stop in 10 s: killed\n',
        });
        expect((await server.done).code).toBeNull();
        expect(server.child.signalCode).toBe('SIGKILL');
      } else {
        expect(await local(root, ['down'], { entry })).toMatchObject({
          code: 0,
          stdout: 'studio stopped\n',
        });
        expect((await server.done).code).toBe(0);
      }
      await expect.poll(checkAndBrowser, { timeout: 3000 }).toEqual([]);
      expect(markers()).toEqual([]);
    } finally {
      if (mode === 'up after a crash' && session.agentPgid && sessionAlive(-session.agentPgid)) {
        process.kill(-session.agentPgid, 'SIGKILL');
      }
      for (const line of checkAndBrowser()) {
        if (!isCheck(line)) continue;
        const pid = Number(line.trim().split(/\s+/, 1)[0]);
        if (sessionAlive(-pid)) process.kill(-pid, 'SIGKILL');
      }
      await check;
    }
  },
  30_000,
);

function slowStatusServer(responseDelayMs: number, stallFirstProbe = false) {
  const { root, dir } = project();
  const entry = join(root, 'slow-status.mjs');
  const sessionFile = join(dir, 'session.json');
  const probeStarted = join(dir, 'probe-started');
  const probeClosed = join(dir, 'probe-closed');
  writeFileSync(
    entry,
    `
      import { rmSync, writeFileSync } from 'node:fs';
      import { createServer } from 'node:http';
      const sessionFile = ${JSON.stringify(sessionFile)};
      const token = 'slow-status-test';
      let stall = ${stallFirstProbe};
      const server = createServer((req, res) => {
        if (req.url !== '/api/status' || req.headers.authorization !== 'Bearer ' + token) {
          res.writeHead(404).end();
          return;
        }
        if (stall) {
          stall = false;
          return;
        }
        const timer = setTimeout(() => res.end(JSON.stringify({ agent: 'connected' })), ${responseDelayMs});
        res.on('close', () => {
          clearTimeout(timer);
          writeFileSync(${JSON.stringify(probeClosed)}, '');
        });
        writeFileSync(${JSON.stringify(probeStarted)}, '');
      });
      process.on('SIGTERM', () => {
        rmSync(sessionFile, { force: true });
        server.close();
      });
      server.listen(0, '127.0.0.1', () => {
        writeFileSync(sessionFile, JSON.stringify({
          mode: 'detached', pid: process.pid, port: server.address().port, token
        }));
      });
    `,
  );
  return {
    root,
    dir,
    probeStarted,
    probeClosed,
    up: { entry, pluginList: async () => '[{"id":"studio@studio"}]' },
  };
}

test.each([
  { behavior: 'prints the URL when the status response takes over 100 ms', stall: false },
  { behavior: 'retries a status request that times out', stall: true },
])('up --detach $behavior', async ({ stall }) => {
  const { root, dir, up } = slowStatusServer(250, stall);
  try {
    const result = await local(root, ['up', '--detach'], {
      ...up,
      detachTimeoutMs: stall ? 10_000 : 3000,
    });
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const session = readSession(dir);
    expect(result.stdout).toBe(
      `studio is at http://127.0.0.1:${session?.port}/?t=slow-status-test\n`,
    );
  } finally {
    await local(root, ['down'], { entry: up.entry, termGraceMs: 200 });
  }
});

test('aborting up --detach cancels an in-flight status request and stops the server', async () => {
  const { root, dir, probeStarted, probeClosed, up } = slowStatusServer(10_000);
  const abort = new AbortController();
  const stdout = vi.fn();
  const stderr = vi.fn();
  const result = runUp(['--detach'], { cwd: root, stdout, stderr, up }, abort.signal);
  try {
    await expect.poll(() => existsSync(probeStarted), { timeout: 5000 }).toBe(true);
    abort.abort();
    await expect.poll(() => existsSync(probeClosed), { timeout: 2000 }).toBe(true);
    expect(await result).toBe(2);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith('studio: interrupted: the detached studio was stopped\n');
    expect(readSession(dir)).toBeUndefined();
  } finally {
    abort.abort();
    try {
      await result;
    } finally {
      await local(root, ['down'], { entry: up.entry, termGraceMs: 200 });
    }
  }
});

test('a hello timeout stops and reaps a real detached child and its Claude group', async () => {
  const { root, dir, env, control } = project();
  writeFileSync(control, JSON.stringify({ holdHello: true }));
  for (const key of [
    'PATH',
    'CLAUDE_CONFIG_DIR',
    'FAKE_CLAUDE_CONTROL',
    'FAKE_CLAUDE_LOG',
    'FAKE_CLAUDE_PLUGINS',
  ] as const) {
    vi.stubEnv(key, env[key]);
  }
  const up = local(root, ['up', '--detach'], { detachTimeoutMs: 8000 });
  const session = await current(dir);
  expect(await api(session, '/api/status', { agent: true })).toMatchObject({
    agent: 'waiting',
    hello: false,
  });
  expect(await up).toMatchObject({
    code: 2,
    stderr: 'studio: the art director did not answer in 120 s\n',
  });
  await stopped(dir, session);
}, 30_000);

test.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
  '%s during the hello wait stops the server and its Claude group',
  async (signal) => {
    const { root, dir, env, control } = project();
    writeFileSync(control, JSON.stringify({ holdHello: true }));
    const up = launch(root, [BIN, 'up', '--detach'], env);
    const session = await current(dir);
    expect(await api(session, '/api/status', { agent: true })).toMatchObject({
      agent: 'waiting',
      hello: false,
    });
    expect(up.child.kill(signal)).toBe(true);
    expect(await up.done).toEqual({
      code: 2,
      stdout: '',
      stderr: 'studio: interrupted: the detached studio was stopped\n',
    });
    await stopped(dir, session);
  },
  30_000,
);

test('idle stop exits by itself and a second start restores the ready iteration and queued reference', async () => {
  const { root, dir, env } = project();
  ensureGitignore(root);
  execFileSync('git', ['add', 'design'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Studio Test',
      '-c',
      'user.email=studio@example.invalid',
      'commit',
      '-qm',
      'initial',
    ],
    { cwd: root },
  );

  // Exercise the real child CLI path with a short idle timeout supplied through its in-process Io.
  const source = `
    import { main } from ${JSON.stringify(CLI)};
    process.exitCode = await main(process.argv.slice(1), {
      cwd: process.cwd(), stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
      up: { entry: ${JSON.stringify(BIN)}, idleStopMs: 600 }
    });
  `;
  const first = launch(
    root,
    ['--input-type=module', '--eval', source, 'up', '--detached-server'],
    env,
    true,
  );
  const session = await current(dir);
  const { iteration } = await api(session, '/agent/plan', {
    agent: true,
    body: { level: 'page', targets: ['notes'], reason: 'Draw notes' },
  });
  const { set } = await api(session, '/agent/references', {
    agent: true,
    body: {
      query: 'Notes',
      items: [{ title: 'Notebook', app: 'Example', sourceUrl: 'https://example.com' }],
    },
  });
  await expect
    .poll(async () => (await api(session, '/api/state')).references.length, { timeout: 10_000 })
    .toBe(1);
  expect(await api(session, '/api/reference', { body: { set, item: 'i1' } })).toMatchObject({
    queued: true,
  });
  await api(session, '/agent/ready', { agent: true, body: { iteration, summary: 'Notes ready' } });
  expect(await first.done).toEqual({ code: 0, stdout: '', stderr: '' });
  await stopped(dir, session);
  expect(readFileSync(join(dir, 'references.jsonl'), 'utf8')).toContain('"type":"queued"');

  const second = launch(root, [BIN, 'up', '--detached-server'], env, true);
  const restored = await current(dir);
  expect(await api(restored, '/api/state')).toMatchObject({
    iteration: { id: iteration, state: 'ready', restored: true },
    references: [{ id: set, items: [{ id: 'i1', queued: true }] }],
  });
  second.child.kill('SIGTERM');
  expect((await second.done).code).toBe(0);
  await stopped(dir, restored);
}, 30_000);
