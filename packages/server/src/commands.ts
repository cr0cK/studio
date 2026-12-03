import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from './arguments.js';
import { type Session, studioDirOf } from './session.js';

const MAX_OUTPUT = 8 * 1024 * 1024;
const START_GATE = new URL('./command-start.js', import.meta.url).href;
type CommandOwner = Pick<Session, 'pid' | 'token'>;

function groupPrefix({ pid, token }: CommandOwner): string {
  return `command-group-${pid}-${createHash('sha256').update(token).digest('hex')}-`;
}

/** Sweep only groups from this session, even if its session.json was removed during shutdown. */
export function stopCommandGroups(dir: string, owner: CommandOwner): void {
  const prefix = groupPrefix(owner);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let failure: unknown;
  for (const file of entries) {
    if (!file.startsWith(prefix)) continue;
    const match = /^(\d+)\.tmp$/.exec(file.slice(prefix.length));
    const pgid = Number(match?.[1]);
    if (!match || pgid <= 1 || pgid > 0x7fffffff) continue;
    try {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      rmSync(join(dir, file), { force: true });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

/** The live server owns these CLI processes, including checks started by agents. */
export class Commands {
  private readonly controller = new AbortController();
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly root: string,
    private readonly entry: string,
    private readonly timeoutMs = 120_000,
    private readonly owner?: CommandOwner,
  ) {}

  json(args: string[], allowed: readonly number[] = [0]): Promise<unknown> {
    const { signal } = this.controller;
    const command = `studio ${args[0]}`;
    const failure = (message: string) => new ApiError('command', `${command}: ${message}`, 500);
    if (signal.aborted) return Promise.reject(failure('studio closed'));
    const run = new Promise<unknown>((resolve, reject) => {
      const group = process.platform !== 'win32';
      const prefix = group && this.owner ? groupPrefix(this.owner) : undefined;
      const options = { cwd: this.root, detached: group, windowsHide: true };
      const argv = [this.entry, ...args];
      const child = prefix
        ? spawn(process.execPath, [`--import=${START_GATE}`, ...argv], {
            ...options,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : spawn(process.execPath, argv, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
      const output: Buffer[] = [];
      const errors: Buffer[] = [];
      let bytes = 0;
      let error: Error | undefined;
      let force: NodeJS.Timeout | undefined;
      let marker: string | undefined;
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
        if (error) kill('SIGKILL');
        if (marker) {
          try {
            rmSync(marker, { force: true });
          } catch (cause) {
            error ??= failure(`cannot unregister process group: ${(cause as Error).message}`);
          }
        }
        const detail = Buffer.concat(errors).toString('utf8').trim().slice(-2000);
        if (error || killed || code === null || !allowed.includes(code)) {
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
      const gate = child.stdin;
      gate?.on('error', (cause) => stop(cause.message));
      if (prefix && gate && child.pid !== undefined) {
        try {
          const path = join(studioDirOf(this.root), `${prefix}${child.pid}.tmp`);
          writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
          marker = path;
          // A server killed between spawn and registration leaves only a child reading EOF.
          gate.end('1');
        } catch (cause) {
          gate.end();
          stop(`cannot register process group: ${(cause as Error).message}`);
        }
      } else {
        gate?.end();
      }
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
