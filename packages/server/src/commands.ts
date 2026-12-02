import { spawn } from 'node:child_process';
import { ApiError } from './arguments.js';

const MAX_OUTPUT = 8 * 1024 * 1024;

/** The live server owns these CLI processes, including checks started by agents. */
export class Commands {
  private readonly controller = new AbortController();
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly root: string,
    private readonly entry: string,
    private readonly timeoutMs = 120_000,
  ) {}

  json(args: string[], allowed: readonly number[] = [0]): Promise<unknown> {
    const { signal } = this.controller;
    const command = `studio ${args[0]}`;
    const failure = (message: string) => new ApiError('command', `${command}: ${message}`, 500);
    if (signal.aborted) return Promise.reject(failure('studio closed'));
    const run = new Promise<unknown>((resolve, reject) => {
      const group = process.platform !== 'win32';
      const child = spawn(process.execPath, [this.entry, ...args], {
        cwd: this.root,
        detached: group,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      let bytes = 0;
      let error: Error | undefined;
      let force: NodeJS.Timeout | undefined;
      const kill = (killSignal: NodeJS.Signals) => {
        if (child.pid === undefined) return;
        try {
          if (group) process.kill(-child.pid, killSignal);
          else child.kill(killSignal);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(killSignal);
        }
      };
      const stop = (message: string) => {
        if (error) return;
        error = failure(message);
        // Give the CLI's browser launcher time to close Chromium, which has its own process group.
        kill('SIGTERM');
        force = setTimeout(() => {
          kill('SIGKILL');
          child.stdout.destroy();
          child.stderr.destroy();
        }, 500);
      };
      const aborted = () => stop('studio closed');
      const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
        if (error) return;
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT) stop('output exceeds 8 MiB');
        else chunks.push(chunk);
      };
      const timeout = setTimeout(() => stop('timed out'), this.timeoutMs);
      signal.addEventListener('abort', aborted, { once: true });
      child.stdout.on('data', collect(output));
      child.stderr.on('data', collect(errors));
      child.once('error', (cause) => stop(cause.message));
      child.once('exit', (code, killed) => {
        // A killed parent can leave workers holding its pipes open.
        if (killed || (code !== null && !allowed.includes(code))) kill('SIGKILL');
      });
      child.once('close', (code, killed) => {
        clearTimeout(timeout);
        clearTimeout(force);
        signal.removeEventListener('abort', aborted);
        const detail = Buffer.concat(errors).toString('utf8').trim().slice(-2000);
        if (error || killed || code === null || !allowed.includes(code)) {
          if (error) kill('SIGKILL');
          reject(
            error ??
              failure(
                killed
                  ? `killed by ${killed}${detail ? `: ${detail}` : ''}`
                  : detail || `exit ${code}`,
              ),
          );
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(output).toString('utf8')));
        } catch {
          reject(failure(detail || 'invalid JSON output'));
        }
      });
    });
    this.running.add(run);
    const forget = () => this.running.delete(run);
    void run.then(forget, forget);
    return run;
  }

  async close(): Promise<void> {
    this.controller.abort();
    await Promise.allSettled(this.running);
  }
}
