import { type ChildProcess, fork } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RenderFailure } from '@studio/renderer-web';
import type { Viewport, WorkerResponse } from './protocol.js';

/** The compiled worker: next to this file in `dist/`, or in `../dist/` when run from `src/`. */
function workerFile(): string {
  for (const relative of ['./worker.js', '../dist/worker.js']) {
    const path = fileURLToPath(new URL(relative, import.meta.url));
    if (existsSync(path)) return path;
  }
  throw new Error('the render worker is not built; run pnpm build (tsc -b)');
}

export interface RenderJob {
  pageId: string;
  stateIndex: number;
  viewport: Viewport;
  theme: 'light' | 'dark';
  fixture?: string | undefined;
  withLayout: boolean;
  frame?: boolean | undefined;
  reference?: boolean | undefined;
  hrefs: Record<string, string>;
}

export interface Rendered {
  html: string;
  failures: RenderFailure[];
  origins: Record<string, { file: string; pointer: string }>;
}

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
        resolve: (r: Rendered) => void;
        reject: (e: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;
  private next = 0;
  private ready: Promise<Record<string, string>> | undefined;
  /** Renders run one at a time: a hung render fails only itself. */
  private tail: Promise<unknown> = Promise.resolve();
  /** After `close()` the worker never starts again. */
  private closed = false;
  private kitDir: string | undefined;

  constructor(
    private readonly files: Record<string, string>,
    private readonly fonts: Record<string, string>,
    private readonly timeoutMs: number,
    /** Deadline for forking the worker and loading the kit; apart from a render's, which is short. */
    private readonly loadTimeoutMs: number = KIT_LOAD_TIMEOUT_MS,
    /** `TZ=UTC`, a fixed clock and seeded randomness in the worker (HOF §1). */
    private readonly deterministic = false,
    /** The default locale of a deterministic worker, as a BCP 47 tag: not the host's. */
    private readonly locale = 'en-US',
  ) {}

  /** Starts the process and loads the kit; resolves with the components that failed to build. */
  start(): Promise<Record<string, string>> {
    if (this.closed) return Promise.reject(new RenderError('the render worker was closed'));
    this.ready ??= new Promise((resolve, reject) => {
      // The parent owns the directory the kit bundles are written to, so it is removed even if the
      // worker is killed while loading.
      const kitDir = mkdtempSync(join(tmpdir(), 'studio-kit-'));
      this.kitDir = kitDir;
      LIVE.add(this);
      const child = fork(workerFile(), [], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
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
      // Loading the kit runs the product's module code: it too may hang.
      const timer = setTimeout(() => {
        reject(new RenderError(`loading the kit exceeded ${this.loadTimeoutMs} ms`));
        this.kill();
      }, this.loadTimeoutMs);
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.on('message', (message: WorkerResponse) => {
        // A worker that was stopped or replaced no longer speaks for this client.
        if (this.child !== child) return;
        if (message.type === 'ready') {
          clearTimeout(timer);
          resolve(message.buildErrors);
        } else if (message.type === 'init-error') {
          fail(new RenderError(`loading the kit failed: ${message.message}`));
          this.kill();
        } else this.settle(message);
      });
      child.on('error', fail);
      child.on('exit', (code, signal) => {
        // A worker that was killed, or replaced, is not a failure of the current one.
        try {
          rmSync(kitDir, { recursive: true, force: true });
        } catch {
          // the directory is in the system's temp root; a leftover must not fail the run
        }
        if (this.child !== child) return;
        const error = new RenderError(`the render worker ended (${signal ?? code})`);
        fail(error);
        this.failPending(error);
        this.child = undefined;
        this.ready = undefined;
      });
      child.on('disconnect', () => fail(new RenderError('the render worker disconnected')));
      child.send({
        type: 'init',
        files: this.files,
        fonts: this.fonts,
        kitDir,
        deterministic: this.deterministic,
      });
    });
    this.ready.catch(() => undefined);
    return this.ready;
  }

  private settle(message: WorkerResponse): void {
    if (
      message.type === 'ready' ||
      message.type === 'init-error' ||
      this.pending?.id !== message.id
    )
      return;
    const entry = this.pending;
    clearTimeout(entry.timer);
    this.pending = undefined;
    if (message.type === 'error') entry.reject(new RenderError(message.message));
    else
      entry.resolve({ html: message.html, failures: message.failures, origins: message.origins });
  }

  private failPending(error: Error): void {
    const entry = this.pending;
    this.pending = undefined;
    if (entry) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }

  /** Draws one state; a render that exceeds the timeout ends the worker and fails. */
  render(job: RenderJob): Promise<Rendered> {
    const run = async (): Promise<Rendered> => {
      await this.start();
      const id = this.next++;
      return new Promise<Rendered>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.failPending(new RenderError(`a render exceeded ${this.timeoutMs} ms`));
          this.kill();
        }, this.timeoutMs);
        this.pending = { id, resolve, reject, timer };
        this.child?.send({ type: 'render', id, ...job });
      });
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Ends the process; the next render starts a fresh one. */
  private kill(): void {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.failPending(new RenderError('the render worker was stopped'));
    if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
    if (this.kitDir) rmSync(this.kitDir, { recursive: true, force: true });
    this.kitDir = undefined;
    LIVE.delete(this);
  }

  /** Synchronous teardown for the process's own exit (a signal included). */
  reap(): void {
    this.closed = true;
    this.child?.kill('SIGKILL');
    if (this.kitDir) rmSync(this.kitDir, { recursive: true, force: true });
  }

  /** Ends the process for good; a pending render fails. */
  close(): void {
    this.closed = true;
    this.kill();
  }
}
