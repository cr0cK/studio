import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { Bridge, type Mode } from './bridge.js';
import { Canvas } from './canvas.js';
import { createHandler } from './http.js';
import { acquireLock, type LockHandle, type LockResult } from './lock.js';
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

const run = promisify(execFile);

export interface StartOptions {
  /** The directory holding `design/`. */
  root: string;
  mode: Mode;
  /** False with `--no-agent`. */
  agent: boolean;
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
  /** Called when the lock is lost while running; the studio is then already stopped. */
  onLockLost?: () => void;
}

export interface RunningStudio {
  url: string;
  port: number;
  token: string;
  bridge: Bridge;
  /** Marks the art director's session as ended. */
  agentEnded(): void;
  /** Closes every connection, removes the lock and `session.json`. */
  close(): Promise<void>;
}

async function git(root: string, args: string[]): Promise<string | undefined> {
  try {
    return (await run('git', args, { cwd: root })).stdout;
  } catch {
    return undefined;
  }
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

/** The branch (`null` when detached) and the warnings of LIV §1. */
async function describe(root: string) {
  const head = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim();
  const branch = head === undefined || head === '' ? null : head;
  const warnings: string[] = [];
  if (branch === null) warnings.push('HEAD is detached.');
  const dirty = await git(root, ['status', '--porcelain', '--untracked-files=all', '--', 'design']);
  if (dirty !== undefined && dirty.trim() !== '') {
    warnings.push(
      'design/ has uncommitted changes: an iteration cannot start until they are committed or discarded.',
    );
  }
  return { product: productOf(root), branch, warnings };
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

/**
 * Starts the studio server (LIV §1): the lock, the port, the token, `session.json`. Throws a
 * `StudioStartError` when it cannot, having left nothing behind.
 */
export async function startStudio(o: StartOptions): Promise<RunningStudio> {
  const studioDir = studioDirOf(o.root);
  const pid = o.pid ?? process.pid;
  // Studio writes its files under design/.studio/ and replays its logs: neither may come from a clone.
  for (const dir of [join(o.root, 'design'), studioDir]) {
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
  await assertUntrackedStore(o.root, 'studio up');
  try {
    mkdirSync(studioDir, { recursive: true });
  } catch (cause) {
    const { code, path } = cause as NodeJS.ErrnoException;
    throw new StudioStartError(`cannot create ${path ?? studioDir} (${code ?? String(cause)})`, {
      cause,
    });
  }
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
  const token = randomBytes(32).toString('base64url');
  let store: Store;
  try {
    store = new Store(studioDir);
  } catch (cause) {
    await lock.release(); // an unreadable log: the studio does not start, and the lock is not kept
    const { code, path } = cause as NodeJS.ErrnoException;
    throw new StudioStartError(
      `cannot open store at ${path ?? studioDir} (${code ?? String(cause)})`,
      { cause },
    );
  }
  const bridge = new Bridge(store, {
    mode: o.mode,
    agent: o.agent,
    describe: () => describe(o.root),
    ...(o.pingDelayMs === undefined ? {} : { pingDelayMs: o.pingDelayMs }),
    ...(o.pingTimeoutMs === undefined ? {} : { pingTimeoutMs: o.pingTimeoutMs }),
  });
  const canvas = new Canvas(o.root, (event) => bridge.designChanged(event));
  let server: Server | undefined;
  let port = 0;
  let timers: NodeJS.Timeout[] = [];
  let closing: Promise<void> | undefined;

  const close = (): Promise<void> => {
    closing ??= (async () => {
      for (const t of timers) clearInterval(t);
      timers = [];
      canvas.close();
      bridge.close();
      if (server) {
        const closed = new Promise<void>((resolve) => server?.close(() => resolve()));
        server.closeAllConnections();
        await closed;
      }
      removeSession(studioDir, pid);
      await lock.release();
    })();
    return closing;
  };

  try {
    const range = o.ports ?? { first: PORT_FIRST, last: PORT_LAST };
    for (let candidate = range.first; candidate <= range.last && !server; candidate++) {
      const attempt = createServer(
        createHandler({ port: candidate, token, bridge, canvas, webDir: o.webDir }),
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
    writeSession(studioDir, { port, token, pid });
  } catch (error) {
    await close();
    throw error;
  }

  // The lock is checked as long as the studio runs: a studio that lost it stops.
  const check = setInterval(() => {
    void (async () => {
      if (await lock.holds()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (await lock.holds()) return;
      await close();
      o.onLockLost?.();
    })();
  }, o.lockCheckMs ?? 2000);
  check.unref();
  const beat = setInterval(() => bridge.heartbeat(), 15_000);
  beat.unref();
  timers = [check, beat];

  return {
    url: serverUrl(port, token),
    port,
    token,
    bridge,
    agentEnded: () => bridge.agentEnded(),
    close,
  };
}
