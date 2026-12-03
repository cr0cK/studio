import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type Dirent, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from './arguments.js';
import { type Session, sessionAlive, studioDirOf } from './session.js';

const MAX_OUTPUT = 8 * 1024 * 1024;
const START_GATE = new URL('./command-start.js', import.meta.url).href;
type CommandOwner = Pick<Session, 'pid' | 'token'>;
type GroupAction = 'stop' | 'remove' | 'keep';

function groupPrefix({ pid, token }: CommandOwner): string {
  return `command-group-${pid}-${createHash('sha256').update(token).digest('hex')}-`;
}

function sweepCommandGroups(
  dir: string,
  shouldStop: (prefix: string, pid: number) => boolean,
  actionFor?: (marker: string, pgid: number) => GroupAction,
): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  let failure: unknown;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = entry.name;
    const match = /^(command-group-(\d+)-[a-f0-9]{64}-)(\d+)\.tmp$/.exec(file);
    if (!match) continue;
    const [, prefix = '', ownerPid, groupPid] = match;
    const pid = Number(ownerPid);
    const pgid = Number(groupPid);
    if (pid < 1 || pid > 0x7fffffff || pgid <= 1 || pgid > 0x7fffffff) continue;
    if (!shouldStop(prefix, pid)) continue;
    const marker = join(dir, file);
    try {
      const action = actionFor?.(marker, pgid) ?? 'stop';
      if (action === 'keep') continue;
      if (action === 'stop') {
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
      rmSync(marker, { force: true });
    } catch (error) {
      failure ??= new Error(`${file}: ${(error as Error).message}`, { cause: error });
    }
  }
  if (failure) throw failure;
}

/** Sweep only groups from this session, even if its session.json was removed during shutdown. */
export function stopCommandGroups(dir: string, owner: CommandOwner): void {
  const prefix = groupPrefix(owner);
  sweepCommandGroups(dir, (candidate) => candidate === prefix);
}

interface GroupLeader {
  group: number;
  startedAt: number;
  args: string[];
}

function linuxGroupLeader(pgid: number): GroupLeader | undefined {
  try {
    const stat = readFileSync(`/proc/${pgid}/stat`, 'utf8');
    // The parenthesized process name can itself contain spaces and parentheses.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z') return;
    const args = readFileSync(`/proc/${pgid}/cmdline`, 'utf8').split('\0');
    const boot = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1];
    // Linux exposes starttime in hundredths of a second on Node's supported architectures.
    const startedAt = Number(boot) * 1000 + Number(fields[19]) * 10;
    if (!Number.isFinite(startedAt)) throw new Error('cannot read process start time');
    return { group: Number(fields[2]), startedAt, args };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ESRCH' && code !== 'EACCES' && code !== 'EPERM') throw error;
  }
}

function groupLeader(pgid: number): GroupLeader | undefined {
  if (process.platform === 'linux') return linuxGroupLeader(pgid);
  const leader = spawnSync(
    'ps',
    ['-ww', '-p', String(pgid), '-o', 'stat=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'args='],
    { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 1000 },
  );
  if (leader.error) throw leader.error;
  if (leader.status === 1 && !leader.stdout.trim() && !leader.stderr.trim()) return;
  if (leader.status !== 0) throw new Error('cannot inspect process group');
  const [state, group, weekday, month, day, time, year, ...args] = leader.stdout
    .trim()
    .split(/\s+/);
  if (state?.startsWith('Z')) return;
  return {
    group: Number(group),
    startedAt: Date.parse(`${weekday} ${month} ${day} ${time} ${year} UTC`),
    args,
  };
}

function orphanAction(marker: string, pgid: number): GroupAction {
  const stat = lstatSync(marker, { throwIfNoEntry: false });
  if (!stat) return 'remove';
  if (!stat.isFile()) return 'keep';
  const leader = groupLeader(pgid);
  // A leaderless group may be a recycled group whose leader also exited. Preserve the marker
  // while the group's identity is unknown so a surviving process is never signalled by PID alone.
  if (!leader) return sessionAlive(-pgid) ? 'keep' : 'remove';
  // A verified group predates the marker and still carries Studio's startup gate. The install
  // path may have changed since then, so match the gate's filename.
  const matches =
    leader.group === pgid &&
    leader.startedAt <= stat.mtimeMs &&
    leader.args.some((arg) => /^--import=file:\/\/\S*\/command-start\.js$/.test(arg));
  return matches ? 'stop' : 'remove';
}

/** Recover commands from any dead session, including ones no longer in session.json. */
export function stopOrphanedCommandGroups(dir: string): void {
  if (process.platform !== 'win32') {
    sweepCommandGroups(dir, (_prefix, pid) => !sessionAlive(pid), orphanAction);
  }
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
