import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentTools } from './agent-tools.js';
import { Bridge, type Mode } from './bridge.js';
import { Canvas } from './canvas.js';
import { Commands, stopOrphanedCommandGroups } from './commands.js';
import { DetachedAgent } from './detached-agent.js';
import { type CheckRunner, Findings } from './findings.js';
import { History } from './history.js';
import { createHandler } from './http.js';
import { acquireLock, type LockHandle, type LockResult } from './lock.js';
import type { downloadImage } from './reference-download.js';
import {
  PORT_FIRST,
  PORT_LAST,
  readSession,
  removeSession,
  serverUrl,
  studioDirOf,
  writeSession,
} from './session.js';
import { Store } from './store.js';
import { assertUntrackedStore, StudioStartError } from './store-guard.js';

export { StudioStartError } from './store-guard.js';

export interface StartOptions {
  /** The directory holding `design/`. */
  root: string;
  mode: Mode;
  /** False with `--no-agent`. */
  agent: boolean;
  detached?: {
    command?: string;
    env?: NodeJS.ProcessEnv;
    killGraceMs?: number;
    prepare?: () => void;
  };
  /** Idle timeout in milliseconds. By default, four hours in detached mode and disabled elsewhere. */
  idleStopMs?: number;
  onIdle?: () => void;
  /** Studio's entry script, to tell a live studio from an unrelated process (LIV §1). */
  entry: string;
  /** The built page (`apps/web/dist`). */
  webDir?: string;
  ports?: { first: number; last: number };
  /** Test seams: this studio's pid, lock liveness, ping timing, the lock check period. */
  pid?: number;
  isStudio?: (pid: number) => Promise<boolean>;
  pingDelayMs?: number;
  pingTimeoutMs?: number;
  lockCheckMs?: number;
  checkRunner?: CheckRunner;
  referenceDownload?: typeof downloadImage;
  commandTimeoutMs?: number;
  /** Called when the lock is lost while running; the studio is then already stopped. */
  onLockLost?: () => void;
}

export interface RunningStudio {
  url: string;
  port: number;
  token: string;
  bridge: Bridge;
  agent?: DetachedAgent;
  /** Marks the art director's session as ended. */
  agentEnded(): void;
  /** Closes every connection, removes the lock and `session.json`. */
  close(): Promise<void>;
}

function productOf(root: string): string {
  try {
    const parsed = JSON.parse(readFileSync(join(root, 'design', 'studio.json'), 'utf8')) as {
      product?: unknown;
    };
    if (typeof parsed.product === 'string' && parsed.product !== '') return parsed.product;
  } catch {
    // fall back to the directory's name
  }
  return basename(root);
}

function listenOn(server: Server, port: number): Promise<'listening' | 'in-use'> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE') resolve('in-use');
      else reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve('listening');
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** Checks and creates the local store before either process of `studio up --detach` writes to it. */
export async function prepareStudioDir(root: string): Promise<string> {
  const studioDir = studioDirOf(root);
  // Studio writes its files under design/.studio/ and replays its logs: neither may come from a clone.
  for (const dir of [join(root, 'design'), studioDir]) {
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(dir);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') continue;
      throw new StudioStartError(`cannot inspect ${dir} (${code ?? String(cause)})`, { cause });
    }
    if (stats.isSymbolicLink()) throw new StudioStartError(`${dir} is a link`);
    if (!stats.isDirectory()) throw new StudioStartError(`${dir} is not a directory`);
  }
  await assertUntrackedStore(root, 'studio up');
  try {
    mkdirSync(studioDir, { recursive: true });
  } catch (cause) {
    const { code, path } = cause as NodeJS.ErrnoException;
    throw new StudioStartError(`cannot create ${path ?? studioDir} (${code ?? String(cause)})`, {
      cause,
    });
  }
  return studioDir;
}

/**
 * Starts the studio server (LIV §1): the lock, the port, the token, `session.json`. Throws a
 * `StudioStartError` when it cannot, having left nothing behind.
 */
export async function startStudio(o: StartOptions): Promise<RunningStudio> {
  const studioDir = await prepareStudioDir(o.root);
  const pid = o.pid ?? process.pid;
  let locked: LockResult;
  try {
    locked = await acquireLock(studioDir, {
      pid,
      entry: o.entry,
      ...(o.isStudio ? { isStudio: o.isStudio } : {}),
    });
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException | undefined)?.code;
    throw new StudioStartError(
      `cannot acquire lock at ${join(studioDir, 'lock')} (${code ?? String(cause)})`,
      { cause },
    );
  }
  if (!locked.ok) {
    if (locked.reason !== 'running') {
      throw new StudioStartError(
        locked.reason === 'raced'
          ? 'another studio started at the same time; run studio up again'
          : 'another studio is taking over the lock; run studio up again (if none is, remove design/.studio/lock.guard)',
      );
    }
    const running = readSession(studioDir);
    const where =
      running?.pid === locked.pid
        ? serverUrl(running.port, running.token)
        : 'its URL is not known yet';
    throw new StudioStartError(`a studio is already running here (pid ${locked.pid}): ${where}`);
  }
  const lock: LockHandle = locked.lock;
  try {
    stopOrphanedCommandGroups(studioDir);
  } catch (cause) {
    await lock.release();
    throw new StudioStartError(`cannot recover command groups: ${(cause as Error).message}`, {
      cause,
    });
  }
  const token = randomBytes(32).toString('base64url');
  const detached = o.mode === 'detached';
  const commands = new Commands(
    o.root,
    o.entry,
    o.commandTimeoutMs,
    detached ? { pid, token } : undefined,
  );
  const tools = new AgentTools(o.root, commands);
  let agent: DetachedAgent | undefined;
  let bridge: Bridge;
  let canvas: Canvas;
  let history: History;
  const findings = new Findings(o.root, o.checkRunner ?? (() => tools.checkChanged()), () =>
    bridge.findingsChanged(),
  );
  try {
    history = new History(o.root);
    bridge = new Bridge(new Store(studioDir), {
      mode: o.mode,
      agent: o.agent,
      ...(detached && { detachedAgent: () => agent }),
      root: o.root,
      product: () => productOf(o.root),
      findings: () => findings.snapshot(),
      onIterationChange: (review) => canvas?.iterationChanged(review),
      onDesignRestoreFinished: () => canvas?.designRestoreFinished(),
      ...(o.referenceDownload && { referenceDownload: o.referenceDownload }),
      ...(o.pingDelayMs === undefined ? {} : { pingDelayMs: o.pingDelayMs }),
      ...(o.pingTimeoutMs === undefined ? {} : { pingTimeoutMs: o.pingTimeoutMs }),
    });
  } catch (cause) {
    await findings.close();
    await commands.close();
    await lock.release(); // an unreadable log: the studio does not start, and the lock is not kept
    const { code, path } = cause as NodeJS.ErrnoException;
    throw new StudioStartError(
      `cannot open store at ${path ?? studioDir} (${code ?? String(cause)})`,
      { cause },
    );
  }
  canvas = new Canvas(
    o.root,
    (event) => bridge.designChanged(event),
    () => bridge.designWritten(),
    findings,
  );
  let server: Server | undefined;
  let port = 0;
  let timers: NodeJS.Timeout[] = [];
  let closing: Promise<void> | undefined;
  const stop = new AbortController();

  const close = (): Promise<void> => {
    closing ??= (async () => {
      const agentStopped = Promise.allSettled([agent?.stop(o.detached?.killGraceMs)]);
      stop.abort();
      for (const t of timers) clearInterval(t);
      timers = [];
      const bridgeClosed = bridge.close(detached ? { graceMs: 10_000 } : undefined);
      if (detached) await bridgeClosed.catch(() => undefined);
      const servicesClosed = Promise.allSettled([
        Promise.resolve().then(() => canvas.close()),
        history.close(),
        bridgeClosed,
        findings.close(),
        commands.close(),
      ]);
      let agentResult: PromiseSettledResult<void>;
      try {
        if (server) {
          const closed = new Promise<void>((resolve) => server?.close(() => resolve()));
          server.closeAllConnections();
          await closed;
        }
        const closed = await servicesClosed;
        const failed = closed.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
      } finally {
        [agentResult] = await agentStopped;
        removeSession(studioDir, pid);
        await lock.release();
      }
      if (agentResult.status === 'rejected') throw agentResult.reason;
    })();
    return closing;
  };

  try {
    tools.cleanStaleRenders();
    const range = o.ports ?? { first: PORT_FIRST, last: PORT_LAST };
    for (let candidate = range.first; candidate <= range.last && !server; candidate++) {
      const attempt = createServer(
        createHandler({ port: candidate, token, bridge, canvas, history, tools, webDir: o.webDir }),
      );
      if ((await listenOn(attempt, candidate)) === 'listening') {
        server = attempt;
        port = candidate;
      }
    }
    if (!server) throw new StudioStartError(`no free port in ${range.first}-${range.last}`);
    // Another studio may have taken the lock while this one started: it must not meet its session.json.
    if (!(await lock.holds())) {
      throw new StudioStartError('another studio holds the lock; run studio up again');
    }
    const session = {
      port,
      token,
      pid,
      ...(detached && { mode: 'detached' as const, pgid: pid }),
    };
    writeSession(studioDir, session);
    if (detached && o.agent) {
      const { command, env, prepare } = o.detached ?? {};
      prepare?.();
      agent = new DetachedAgent(o.root, bridge.store, {
        ...(command !== undefined && { command }),
        ...(env !== undefined && { env }),
        onSession: ({ agentPgid, sessionId }) => {
          if (readSession(studioDir)?.token !== token) return;
          try {
            writeSession(studioDir, {
              ...session,
              sessionId,
              ...(agentPgid !== null && { agentPgid }),
            });
          } catch (error) {
            console.error('studio: cannot update session.json', error);
            void close().catch(() => undefined);
          }
        },
        onStateChange: () => bridge.agentChanged(),
        onEnded: () => bridge.agentEnded(),
      });
      bridge.setEventSink(agent.deliver.bind(agent));
      agent.start();
    }
  } catch (error) {
    await close();
    throw error;
  }

  // The lock is checked as long as the studio runs: a studio that lost it stops.
  const check = setInterval(() => {
    void (async () => {
      if (stop.signal.aborted || (await lock.holds())) return;
      await delay(100, undefined, { signal: stop.signal }).catch(() => undefined);
      if (stop.signal.aborted || (await lock.holds()) || stop.signal.aborted) return;
      // The timer has no caller to receive a rejection. Explicit close() still reports it.
      await close().catch(() => undefined);
      o.onLockLost?.();
    })();
  }, o.lockCheckMs ?? 2000);
  check.unref();
  const beat = setInterval(() => bridge.heartbeat(), 15_000);
  beat.unref();
  timers = [check, beat];
  const idleStopMs = o.idleStopMs ?? (detached ? 4 * 60 * 60 * 1000 : 0);
  if (idleStopMs > 0) {
    const idle = setInterval(
      () => {
        if (!bridge.isIdle(idleStopMs)) return;
        clearInterval(idle);
        if (o.onIdle) o.onIdle();
        else void close().catch((error) => console.error('studio: idle shutdown failed', error));
      },
      Math.min(idleStopMs / 4, 60_000),
    );
    idle.unref();
    timers.push(idle);
  }

  return {
    url: serverUrl(port, token),
    port,
    token,
    bridge,
    ...(agent && { agent }),
    agentEnded: () => bridge.agentEnded(),
    close,
  };
}
