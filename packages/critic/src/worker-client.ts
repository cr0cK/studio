import { type ChildProcess, fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RenderFailure } from '@studio/renderer-web';
import type { Viewport, WorkerRequest, WorkerResponse } from './protocol.js';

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
  hrefs: Record<string, string>;
}

export interface Rendered {
  html: string;
  failures: RenderFailure[];
  origins: Record<string, { file: string; pointer: string }>;
}

/** A render that did not complete: the worker threw, hung, or died. */
export class RenderError extends Error {}

/** The render worker, seen from its parent (FND §3). */
export class KitWorker {
  private child: ChildProcess | undefined;
  private readonly pending = new Map<
    number,
    { resolve: (r: Rendered) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private next = 0;
  private ready: Promise<Record<string, string>> | undefined;

  constructor(
    private readonly files: Record<string, string>,
    private readonly fonts: Record<string, string>,
    private readonly timeoutMs: number,
  ) {}

  /** Starts the process and loads the kit; resolves with the components that failed to build. */
  start(): Promise<Record<string, string>> {
    this.ready ??= new Promise((resolve, reject) => {
      const child = fork(workerFile(), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      this.child = child;
      child.on('message', (message: WorkerResponse) => {
        if (message.type === 'ready') resolve(message.buildErrors);
        else this.settle(message);
      });
      child.on('error', reject);
      child.on('exit', (code, signal) => {
        // A worker that was closed, or replaced, is not a failure of the current one.
        if (this.child !== child) return;
        const error = new RenderError(`the render worker ended (${signal ?? code})`);
        reject(error);
        this.failAll(error);
        this.child = undefined;
        this.ready = undefined;
      });
      this.send({ type: 'init', files: this.files, fonts: this.fonts });
    });
    this.ready.catch(() => undefined);
    return this.ready;
  }

  private send(message: WorkerRequest): void {
    this.child?.send(message);
  }

  private settle(message: WorkerResponse): void {
    if (message.type === 'ready') return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(message.id);
    if (message.type === 'error') entry.reject(new RenderError(message.message));
    else
      entry.resolve({ html: message.html, failures: message.failures, origins: message.origins });
  }

  private failAll(error: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  /** Draws one state; a render that exceeds the timeout ends the worker and fails. */
  async render(job: RenderJob): Promise<Rendered> {
    await this.start();
    const id = this.next++;
    return new Promise<Rendered>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RenderError(`a render exceeded ${this.timeoutMs} ms`));
        this.close();
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: 'render', id, ...job });
    });
  }

  /** Ends the process; a pending render fails. */
  close(): void {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.failAll(new RenderError('the render worker was closed'));
    if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
  }
}
