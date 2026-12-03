import { type ChildProcess, fork } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerRequest, WorkerResponse } from './protocol.js';

/** The compiled worker: next to this file in `dist/`, or in `../dist/` when run from `src/`. */
function workerFile(): string {
  for (const relative of ['./worker.js', '../dist/worker.js']) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(path)) return path;
  }
  throw new Error('the render worker is not built; run pnpm build (tsc -b)');
}

type RenderRequest = Extract<WorkerRequest, { type: 'render' }>;
type Request = RenderRequest | Extract<WorkerRequest, { type: 'reload' }>;
type Reply = Extract<WorkerResponse, { id: number }>;

export type RenderJob = Omit<RenderRequest, 'type' | 'id'>;
export type Rendered = Omit<Extract<Reply, { type: 'rendered' }>, 'type' | 'id'>;

/** A render that did not complete: the worker threw, hung, or died. */
export class RenderError extends Error {}

/** Forking, bundling and loading a kit is not a render: a slow machine must not fail it. */
export const KIT_LOAD_TIMEOUT_MS = 60_000;

/** Workers alive in this process: the process's exit reaps them, whatever ended it. */
const LIVE = new Set<KitWorker>();
process.on('exit', () => {
  for (const worker of LIVE) worker.reap();
});

/** The render worker, seen from its parent (FND §3). */
export class KitWorker {
  private child: ChildProcess | undefined;
  private pending:
    | {
        id: number;
        resolve: (r: Reply) => void;
        reject: (e: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;
  private next = 0;
  private ready: Promise<Record<string, string>> | undefined;
  private cancelLoad: ((error: RenderError) => void) | undefined;
  /** Renders and reloads run in order, and a failure never poisons the queue. */
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private kitDir: string | undefined;

  constructor(
    private files: Record<string, string>,
    private readonly fonts: Record<string, string>,
    private readonly timeoutMs: number,
    /** Deadline for forking the worker and loading the kit; apart from a render's, which is short. */
    private readonly loadTimeoutMs: number = KIT_LOAD_TIMEOUT_MS,
    /** `TZ=UTC`, a fixed clock and seeded randomness in the worker (HOF §1). */
    private readonly deterministic = false,
    /** The default locale of a deterministic worker, as a BCP 47 tag. */
    private readonly locale = 'en-US',
  ) {}

  /** Starts the process and loads the kit; resolves with the components that failed to build. */
  start(): Promise<Record<string, string>> {
    if (this.closed) return Promise.reject(new RenderError('the render worker was closed'));
    if (this.ready) return this.ready;
    const ready = new Promise<Record<string, string>>((resolve, reject) => {
      // The parent owns the bundles, so it can remove them even if the worker dies while loading.
      const kitDir = mkdtempSync(join(tmpdir(), 'studio-kit-'));
      this.kitDir = kitDir;
      LIVE.add(this);
      const child = fork(workerFile(), [], {
        // Kit code can log during an MCP export, where the parent reserves stdout for JSON-RPC.
        stdio: ['ignore', 2, 2, 'ipc'],
        execArgv: ['--max-old-space-size=1024'],
        ...(this.deterministic
          ? {
              env: {
                ...process.env,
                TZ: 'UTC',
                LC_ALL: this.locale.replaceAll('-', '_'),
                LANGUAGE: '',
              },
            }
          : {}),
      });
      this.child = child;
      const fail = (message: string) => {
        if (this.child === child) this.kill(new RenderError(message));
      };
      const timer = setTimeout(
        () => fail(`loading the kit exceeded ${this.loadTimeoutMs} ms`),
        this.loadTimeoutMs,
      );
      this.cancelLoad = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.on('message', (message: WorkerResponse) => {
        if (this.child !== child) return;
        if (message.type === 'ready') {
          clearTimeout(timer);
          this.cancelLoad = undefined;
          resolve(message.buildErrors);
        } else if (message.type === 'init-error') {
          fail(`loading the kit failed: ${message.message}`);
        } else if (this.pending?.id === message.id) {
          this.settle(message);
        }
      });
      child.on('error', (error) => fail(error.message));
      child.once('exit', (code, signal) => fail(`the render worker ended (${signal ?? code})`));
      child.once('disconnect', () => fail('the render worker disconnected'));
      child.send(
        {
          type: 'init',
          files: this.files,
          fonts: this.fonts,
          kitDir,
          deterministic: this.deterministic,
        },
        (error) => {
          if (error) fail(error.message);
        },
      );
    });
    this.ready = ready;
    void ready.catch(() => {
      if (this.ready === ready) this.kill();
    });
    return ready;
  }

  private settle(message: Reply | Error): void {
    const entry = this.pending;
    if (!entry) return;
    this.pending = undefined;
    clearTimeout(entry.timer);
    if (message instanceof Error) entry.reject(message);
    else if (message.type === 'error') entry.reject(new RenderError(message.message));
    else entry.resolve(message);
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private request(message: Request): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const child = this.child;
      if (!child) return reject(new RenderError('the render worker is unavailable'));
      const timer = setTimeout(() => {
        const action = message.type === 'render' ? 'a render' : 'reloading the model';
        this.kill(new RenderError(`${action} exceeded ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending = { id: message.id, resolve, reject, timer };
      child.send(message, (error) => {
        if (error && this.child === child) this.kill(new RenderError(error.message));
      });
    });
  }

  /** Draws one state; a render that exceeds the timeout ends the worker and fails. */
  render(job: RenderJob): Promise<Rendered> {
    return this.enqueue(async () => {
      await this.start();
      const result = await this.request({ type: 'render', id: this.next++, ...job });
      if (result.type !== 'rendered') throw new RenderError('unexpected render worker response');
      const { html, failures, origins } = result;
      return { html, failures, origins };
    });
  }

  /** Refreshes the model and its stress sets. A failed reload is reported and retires the worker. */
  reload(files: Record<string, string>): Promise<void> {
    return this.enqueue(async () => {
      this.files = files;
      if (!this.ready) return; // the next init already gets the new files
      await this.ready;
      try {
        const result = await this.request({ type: 'reload', id: this.next++, files });
        if (result.type !== 'reloaded') throw new RenderError('unexpected reload worker response');
      } catch (error) {
        // The next render starts with the newly supplied files.
        this.kill();
        throw error;
      }
    });
  }

  /** Ends the process; the next render starts a fresh one. */
  private kill(error = new RenderError('the render worker was stopped')): void {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.cancelLoad?.(error);
    this.cancelLoad = undefined;
    this.settle(error);
    if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
    if (this.kitDir) rmSync(this.kitDir, { recursive: true, force: true });
    this.kitDir = undefined;
    LIVE.delete(this);
  }

  /** Synchronous teardown for the process's own exit (a signal included). */
  reap(): void {
    this.closed = true;
    this.kill();
  }

  /** Ends the process for good; a pending render fails. */
  close(): void {
    this.reap();
  }
}
