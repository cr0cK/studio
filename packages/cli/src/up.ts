import { type ChildProcess, execFile, spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { get } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadModel } from '@studio/core';
import {
  ensureGitignore,
  isStudioProcess,
  openLog,
  prepareStudioDir,
  type RunningStudio,
  readDesignFiles,
  readSession,
  removeSession,
  runInbox,
  runMcp,
  type Session,
  type StartOptions,
  StudioStartError,
  serverUrl,
  startStudio,
  stopCommandGroups,
  studioDirOf,
} from '@studio/server';
import { cannotRun, EXIT, type Io, locate } from './commands.js';
import { writeFileReplacing } from './design-dir.js';
import { type ClaudeConfigPaths, readMobbinConfig } from './mobbin-config.js';
import { entryOf, liveSession } from './studio-session.js';

const exec = promisify(execFile);

/** What `studio up` needs from its surroundings; the real ones by default. */
export interface UpSeams {
  /** The output of `claude plugin list --json`; undefined when `claude` is not on the `PATH`. */
  pluginList?: () => Promise<string | undefined>;
  /** Runs `claude` in this terminal; the handle's `done` resolves with its exit code. */
  launch?: (args: string[], cwd: string) => { done: Promise<number>; stop: () => void };
  /** Where to find Claude's global configuration. */
  claudeConfig?: ClaudeConfigPaths | undefined;
  /** Opens a local HTML file by absolute path in the default browser; false when it cannot. */
  open?: (filePath: string) => Promise<boolean>;
  /** Ends the studio as Ctrl-C does, once the art director session is over. */
  stop?: AbortSignal;
  /** Studio's entry script; this process's by default. */
  entry?: string;
  pid?: number;
  webDir?: string;
  ports?: { first: number; last: number };
  pingDelayMs?: number;
  pingTimeoutMs?: number;
  isStudio?: (pid: number) => Promise<boolean>;
  referenceDownload?: StartOptions['referenceDownload'];
  detachedCommand?: string;
  detachTimeoutMs?: number;
  termGraceMs?: number;
  idleStopMs?: number;
  /** Called once the server listens. */
  ready?: (studio: RunningStudio) => void;
}

const WEB_DIST = fileURLToPath(new URL('../../../apps/web/dist', import.meta.url));
const DETACH_TIMEOUT_MS = 120_000;
const STATUS_PROBE_TIMEOUT_MS = 5000;
const TERM_GRACE_MS = 10_000;
const LOG_TAIL_BYTES = 64 * 1024;

async function defaultPluginList(): Promise<string | undefined> {
  try {
    return (await exec('claude', ['plugin', 'list', '--json'], { maxBuffer: 16 * 1024 * 1024 }))
      .stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function defaultLaunch(args: string[], cwd: string) {
  const child: ChildProcess = spawn('claude', args, { cwd, stdio: 'inherit' });
  let shutdownTimer: NodeJS.Timeout | undefined;
  const done = new Promise<number>((resolve) => {
    const finish = (code: number) => {
      clearTimeout(shutdownTimer);
      resolve(code);
    };
    child.once('error', () => finish(1));
    child.once('exit', (code, signal) => finish(code ?? (signal ? 1 : 0)));
  });
  return {
    done,
    stop: () => {
      if (!child.kill('SIGTERM')) return;
      // A session that ignores SIGTERM must not keep studio up running after its server closed.
      shutdownTimer ??= setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    },
  };
}

async function defaultOpen(filePath: string): Promise<boolean> {
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((resolve) => {
    const child = spawn(command, [filePath], { stdio: 'ignore', detached: true });
    child.once('error', () => resolve(false));
    child.unref();
    child.once('exit', (code) => resolve(code === 0));
    setTimeout(() => resolve(true), 5000).unref(); // a launcher that stays up has opened it
  });
}

/** Why the art director cannot be started, or undefined (LIV §1, FND §8). */
async function preflight(seams: UpSeams): Promise<string | undefined> {
  let listed: string | undefined;
  try {
    listed = await (seams.pluginList ?? defaultPluginList)();
  } catch (error) {
    return `claude plugin list failed (${(error as Error).message.split('\n')[0]}): install the studio plugin as plugin/README.md says, or run studio up --no-agent`;
  }
  if (listed === undefined) {
    return 'claude is not on the PATH: install Claude Code (https://code.claude.com/docs), or run studio up --no-agent';
  }
  let installed = false;
  try {
    const plugins = JSON.parse(listed) as { id?: string; enabled?: boolean }[];
    installed = plugins.some((p) => p.id?.startsWith('studio@') === true && p.enabled !== false);
  } catch {
    // an output that is not the list: treated as no plugin
  }
  if (!installed) {
    return 'the studio plugin is not installed: from the studio repository run `claude plugin marketplace add .` then `claude plugin install studio@studio` (see plugin/README.md), or run studio up --no-agent';
  }
  return undefined;
}

function writeAgentConfig(root: string, studioDir: string, paths: ClaudeConfigPaths): void {
  const mobbin = readMobbinConfig(root, paths, (path) => readFileSync(path, 'utf8'));
  const mcpConfig = {
    mcpServers: {
      studio: { command: 'studio', args: ['mcp'] },
      ...(mobbin ? { mobbin } : {}),
    },
  };
  const settings = {
    permissions: {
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
        ...(mobbin
          ? [
              'mcp__mobbin__search_screens',
              'mcp__mobbin__search_flows',
              'mcp__mobbin__search_sections',
            ]
          : []),
      ],
      deny: [
        // Keep the owner URL and session controls out of the agent.
        'Bash(studio url:*)',
        'Bash(studio down:*)',
        'Bash(studio up:*)',
        'Edit(design/.studio/**)',
        'Write(design/.studio/**)',
        // A recursive Read deny (**) would block the images in design/.studio/references/.
        // Extend this list for every file Studio adds at the top level of design/.studio/.
        // session.json and open.html hold the session token. mcp.json may hold the Mobbin entry.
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
    },
  };
  writeFileReplacing(
    join(studioDir, 'mcp.json'),
    `${JSON.stringify(mcpConfig, null, 2)}\n`,
    mobbin ? 0o600 : undefined,
  );
  writeFileReplacing(join(studioDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
}

function signal(pid: number, sig: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, sig);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH' || code === 'EPERM') return false;
    throw error;
  }
}

function agentGroup(session: Session | undefined, pid: number): number | undefined {
  const group = session?.agentPgid;
  if (session?.pid === pid && group !== undefined && Number.isSafeInteger(group) && group > 1) {
    return group;
  }
}

function removeStoppedFiles(dir: string, pid: number): void {
  removeSession(dir, pid);
  const lock = join(dir, 'lock');
  try {
    if (Number(readFileSync(lock, 'utf8').trim()) === pid) rmSync(lock, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Stops a live detached studio, or the child we just spawned before it publishes its session. */
async function stopDetached(
  dir: string,
  pid: number,
  entry: string,
  graceMs: number,
  initial = readSession(dir),
): Promise<'stopped' | 'missing' | 'killed'> {
  let session = initial?.pid === pid ? initial : undefined;
  let agentPgid = agentGroup(session, pid);
  const signalled = signal(pid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  for (;;) {
    const alive = await isStudioProcess(pid, entry);
    const current = readSession(dir);
    if (current?.pid === pid) session ??= current;
    agentPgid = agentGroup(current, pid) ?? agentPgid;
    if (!alive) break;
    if (!signalled) return 'missing';
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      if (agentPgid !== undefined) signal(-agentPgid, 'SIGKILL');
      // The detached server leads its group, including any Git commands in flight.
      signal(-pid, 'SIGKILL');
      try {
        if (session) stopCommandGroups(dir, session);
      } finally {
        removeStoppedFiles(dir, pid);
      }
      return 'killed';
    }
    await delay(Math.min(100, remaining));
  }
  // The server removes the session file on shutdown, so use the last group we saw.
  if (agentPgid !== undefined && signal(-agentPgid, 0)) signal(-agentPgid, 'SIGKILL');
  if (session) stopCommandGroups(dir, session);
  return signalled ? 'stopped' : 'missing';
}

function readLogTail(file: string, limit: number): Buffer {
  const fd = openLog(file, constants.O_RDONLY);
  try {
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, limit));
    const bytes = readSync(fd, tail, 0, tail.length, size - tail.length);
    return tail.subarray(0, bytes);
  } finally {
    closeSync(fd);
  }
}

function detachedStatus(
  session: Session,
  timeoutMs: number,
  abort: AbortSignal,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let status: string | undefined;
    const req = get(
      `${serverUrl(session.port)}api/status`,
      { agent: false, headers: { authorization: `Bearer ${session.token}` }, signal: abort },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('error', () => req.destroy());
        res.on('end', () => {
          try {
            if (res.statusCode === 200) status = JSON.parse(body)?.agent;
          } catch {
            // Retry while the server is starting.
          }
        });
      },
    );
    const timer = setTimeout(() => req.destroy(), timeoutMs);
    req.on('error', () => {});
    req.on('close', () => {
      clearTimeout(timer);
      resolve(status);
    });
  });
}

async function startDetached(
  root: string,
  entry: string,
  io: Io,
  seams: UpSeams,
  abort?: AbortSignal,
): Promise<number> {
  const dir = await prepareStudioDir(root);
  const running = await liveSession(dir, entry);
  abort?.throwIfAborted();
  if (running) {
    return cannotRun(
      io,
      `a studio is already running here (pid ${running.pid}): ${serverUrl(running.port, running.token)}`,
    );
  }
  const log = join(dir, 'agent.log');
  let child: ChildProcess;
  try {
    const fd = openLog(log, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try {
      child = spawn(process.execPath, [entry, 'up', '--detached-server'], {
        cwd: root,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: process.env,
      });
      child.unref();
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return cannotRun(io, `cannot launch the detached studio: ${(error as Error).message}`);
  }
  const polling = new AbortController();
  let exited = false;
  const done = new Promise<void>((resolve) => {
    const markExited = () => {
      exited = true;
      polling.abort();
      resolve();
    };
    child.once('error', markExited);
    child.once('exit', markExited);
  });
  const deadline = Date.now() + (seams.detachTimeoutMs ?? DETACH_TIMEOUT_MS);
  let failure = 'the art director did not answer in 120 s';
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    polling.abort();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  process.on('SIGHUP', interrupt);
  abort?.addEventListener('abort', interrupt, { once: true });
  try {
    while (!exited && !interrupted && Date.now() < deadline) {
      const nextPoll = Date.now() + 100;
      const session = readSession(dir);
      if (session && session.pid === child.pid) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const status = await detachedStatus(
          session,
          Math.min(STATUS_PROBE_TIMEOUT_MS, remaining),
          polling.signal,
        );
        if (interrupted) break;
        if (!exited && status === 'connected' && Date.now() < deadline) {
          io.stdout(`studio is at ${serverUrl(session.port, session.token)}\n`);
          return EXIT.ok;
        }
        if (status === 'ended') {
          failure = 'the art director session ended before connecting';
          break;
        }
      }
      if (!exited) await delay(Math.max(0, Math.min(nextPoll, deadline) - Date.now()));
    }
    if (exited) {
      if (child.pid !== undefined) {
        const session = readSession(dir);
        const group = agentGroup(session, child.pid);
        if (group !== undefined) signal(-group, 'SIGKILL');
        signal(-child.pid, 'SIGKILL');
        removeStoppedFiles(dir, child.pid);
      }
      try {
        let bytes = readLogTail(log, LOG_TAIL_BYTES);
        if (bytes.length < LOG_TAIL_BYTES) {
          try {
            // A line or UTF-8 character may be split across the two files.
            bytes = Buffer.concat([readLogTail(`${log}.1`, LOG_TAIL_BYTES - bytes.length), bytes]);
          } catch {
            // The archive is optional. Still report the active log if it cannot be read.
          }
        }
        const tail = bytes.toString('utf8').trimEnd().split('\n').slice(-20).join('\n');
        if (tail) io.stderr(`${tail}\n`);
      } catch (error) {
        io.stderr(`studio: cannot read agent.log: ${(error as Error).message}\n`);
      }
      failure = 'the detached studio exited before the art director connected';
    } else if (child.pid !== undefined) {
      // Keep the child referenced until its exit is reaped, including after a forced stop.
      child.ref();
      await stopDetached(dir, child.pid, entry, seams.termGraceMs ?? TERM_GRACE_MS);
      await done;
    }
    return cannotRun(io, interrupted ? 'interrupted: the detached studio was stopped' : failure);
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    process.off('SIGHUP', interrupt);
    abort?.removeEventListener('abort', interrupt);
  }
}

/** `studio down` (MCP §2). */
export async function runDown(args: string[], io: Io): Promise<number> {
  if (args.length > 0) return cannotRun(io, `down takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const dir = studioDirOf(where.root);
  const entry = entryOf(io.up ?? {});
  const session = await liveSession(dir, entry);
  if (!session || !signal(session.pid, 0)) {
    io.stdout('no studio running\n');
    return EXIT.ok;
  }
  if (session.mode !== 'detached') {
    return cannotRun(io, 'this studio runs in the foreground: stop it with Ctrl-C');
  }
  try {
    const stopped = await stopDetached(
      dir,
      session.pid,
      entry,
      io.up?.termGraceMs ?? TERM_GRACE_MS,
      session,
    );
    if (stopped === 'killed') {
      io.stderr('studio: studio did not stop in 10 s: killed\n');
      return EXIT.errors;
    }
    io.stdout(stopped === 'missing' ? 'no studio running\n' : 'studio stopped\n');
    return EXIT.ok;
  } catch (error) {
    io.stderr(`studio: cannot complete shutdown: ${(error as Error).message}\n`);
    return EXIT.errors;
  }
}

/** `studio url` (MCP §2). */
export async function runUrl(args: string[], io: Io): Promise<number> {
  if (args.length > 0) return cannotRun(io, `url takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const session = await liveSession(studioDirOf(where.root), entryOf(io.up ?? {}));
  if (!session) return cannotRun(io, 'no studio running');
  io.stdout(`${serverUrl(session.port, session.token)}\n`);
  return EXIT.ok;
}

/** `studio up [--no-agent] [--inbox] [--open] [--detach]` (LIV §1, MCP §2). */
export async function runUp(args: string[], io: Io, abort?: AbortSignal): Promise<number> {
  let noAgent = false;
  let inbox = false;
  let open = false;
  let detach = false;
  let detachedServer = false;
  for (const arg of args) {
    if (arg === '--no-agent') noAgent = true;
    else if (arg === '--inbox') inbox = true;
    else if (arg === '--open') open = true;
    else if (arg === '--detach') detach = true;
    else if (arg === '--detached-server') detachedServer = true;
    else
      return cannotRun(
        io,
        arg.startsWith('-') ? `unknown option ${arg}` : `unexpected argument ${arg}`,
      );
  }
  if ((detach || detachedServer) && (noAgent || inbox || open)) {
    return cannotRun(io, '--detach cannot be combined with --no-agent, --inbox, or --open');
  }
  if (detach && detachedServer) return cannotRun(io, 'conflicting detached startup flags');
  if (noAgent && inbox)
    return cannotRun(io, '--inbox needs an art director session; drop --no-agent');
  const seams = io.up ?? {};
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  const root = where.root;
  const loaded = loadModel(readDesignFiles(root));
  if (loaded.fatal) return cannotRun(io, loaded.fatal.message);
  if (!noAgent && !detachedServer) {
    const missing = await preflight(seams);
    if (missing) return cannotRun(io, missing);
  }
  abort?.throwIfAborted();

  // The ignore lines come before any file under `.studio/`, `.render/` or `.export/`.
  ensureGitignore(root);
  const entry = entryOf(seams);
  if (detach) {
    try {
      return await startDetached(root, entry, io, seams, abort);
    } catch (error) {
      if (error instanceof StudioStartError) return cannotRun(io, error.message);
      throw error;
    }
  }
  let finish!: (code: number) => void;
  const stopped = new Promise<number>((resolve) => {
    finish = resolve;
  });
  let running: RunningStudio | undefined;
  let agent: { done: Promise<number>; stop: () => void } | undefined;
  let agentRunning = false;
  let finished = false;
  let openFile: string | undefined;
  // Ctrl-C belongs to the art director while its session runs; the studio then stops on SIGTERM only.
  const onSigint = () => {
    if (agentRunning) return;
    finished = true;
    finish(EXIT.ok);
  };
  const onSigterm = () => {
    finished = true;
    agent?.stop();
    finish(EXIT.ok);
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  seams.stop?.addEventListener('abort', onSigterm);
  if (seams.stop?.aborted) onSigterm();

  try {
    if (finished) return await stopped;
    const studioDir = studioDirOf(root);
    const configPaths = seams.claudeConfig ?? {
      home: homedir(),
      configDir: process.env.CLAUDE_CONFIG_DIR,
    };
    const studio = await startStudio({
      root,
      ...(seams.pid === undefined ? {} : { pid: seams.pid }),
      mode: detachedServer ? 'detached' : inbox ? 'inbox' : 'channel',
      agent: !noAgent,
      entry,
      webDir: seams.webDir ?? WEB_DIST,
      ...(detachedServer && {
        detached: {
          ...(seams.detachedCommand !== undefined && { command: seams.detachedCommand }),
          prepare: () => writeAgentConfig(root, studioDir, configPaths),
        },
        onIdle: onSigterm,
      }),
      ...(seams.idleStopMs === undefined ? {} : { idleStopMs: seams.idleStopMs }),
      ...(seams.ports ? { ports: seams.ports } : {}),
      ...(seams.pingDelayMs === undefined ? {} : { pingDelayMs: seams.pingDelayMs }),
      ...(seams.pingTimeoutMs === undefined ? {} : { pingTimeoutMs: seams.pingTimeoutMs }),
      ...(seams.isStudio ? { isStudio: seams.isStudio } : {}),
      ...(seams.referenceDownload && { referenceDownload: seams.referenceDownload }),
      onLockLost: () => {
        io.stderr('studio: another studio took the lock; stopping\n');
        finish(EXIT.cannotRun);
      },
    });
    running = studio;
    if (!detachedServer) io.stdout(`studio is at ${studio.url}\n`);
    seams.ready?.(studio);
    if (detachedServer) return await stopped;
    if (open) {
      let opened: boolean;
      try {
        // Keep the session token in an owner-only file and out of the opener's command line.
        const path = join(studioDir, 'open.html');
        rmSync(path, { force: true });
        const flags =
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
        const fd = openSync(path, flags, 0o600);
        openFile = path;
        try {
          const url = studio.url
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;');
          writeFileSync(
            fd,
            `<!doctype html>\n<meta http-equiv="refresh" content="0;url=${url}">\n` +
              `<a href="${url}">Open Studio</a>\n`,
          );
        } finally {
          closeSync(fd);
        }
        opened = await (seams.open ?? defaultOpen)(path);
      } catch {
        opened = false;
      }
      if (!opened) io.stderr('studio: warning: could not open the browser; open the URL above\n');
    }
    if (!noAgent && !finished) {
      writeAgentConfig(root, studioDir, configPaths);
      const prompt = `Use the studio:direct skill: a studio up session${inbox ? ' in inbox mode' : ''}.`;
      // The prompt comes first: the channel flag takes every argument after it.
      const claudeArgs = [
        prompt,
        '--mcp-config',
        'design/.studio/mcp.json',
        '--strict-mcp-config',
        '--settings',
        'design/.studio/settings.json',
        ...(inbox ? [] : ['--dangerously-load-development-channels', 'server:studio']),
      ];
      agent = (seams.launch ?? defaultLaunch)(claudeArgs, root);
      agentRunning = true;
      void agent.done.then(() => {
        agentRunning = false;
        studio.agentEnded();
        io.stdout(
          `The art director session ended. studio is still at ${studio.url}. Ctrl-C to stop.\n`,
        );
      });
    }
    return await stopped;
  } catch (error) {
    if (error instanceof StudioStartError) {
      // The child's stderr goes to agent.log, including when a concurrent start won the lock.
      return cannotRun(
        io,
        detachedServer ? error.message.replace(/\?t=[\w-]+/g, '') : error.message,
      );
    }
    throw error;
  } finally {
    try {
      try {
        if (openFile) rmSync(openFile, { force: true });
      } finally {
        await running?.close();
      }
    } finally {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
      seams.stop?.removeEventListener('abort', onSigterm);
    }
  }
}

/** `studio mcp`: the studio MCP server on stdio (LIV §4). */
export async function runMcpCommand(args: string[], io: Io): Promise<number> {
  if (args.length === 1 && args[0] === '--sdp') {
    const { runSdpMcp } = await import('./sdp-mcp.js');
    return runSdpMcp(io);
  }
  if (args.length > 0) return cannotRun(io, `mcp takes no argument, got ${args[0]}`);
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  return runMcp({
    studioDir: studioDirOf(where.root),
    stdin: io.stdin ?? process.stdin,
    stdout: io.stdoutStream ?? process.stdout,
    stderr: io.stderr,
  });
}

/** `studio inbox [--wait]` (LIV §4). */
export async function runInboxCommand(args: string[], io: Io): Promise<number> {
  let wait = false;
  for (const arg of args) {
    if (arg === '--wait') wait = true;
    else
      return cannotRun(
        io,
        arg.startsWith('-') ? `unknown option ${arg}` : `unexpected argument ${arg}`,
      );
  }
  const where = locate(io);
  if ('error' in where) return cannotRun(io, where.error);
  return runInbox({
    studioDir: studioDirOf(where.root),
    wait,
    stdout: io.stdout,
    stderr: io.stderr,
  });
}
