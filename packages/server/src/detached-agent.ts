import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { closeSync, constants, writeSync } from 'node:fs';
import { join } from 'node:path';
import { studioDirOf } from './session.js';
import { openLog, type Store, type StudioEvent } from './store.js';

export const DETACHED_PROMPT = 'Use the studio:direct skill: a detached studio.';

export function detachedClaudeArgs(resume?: string): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--mcp-config',
    'design/.studio/mcp.json',
    '--strict-mcp-config',
    '--settings',
    'design/.studio/settings.json',
    '--permission-mode',
    'dontAsk',
    '--tools',
    'Read,Glob,Grep,Edit,Write,Bash,Agent,Skill',
    ...(resume === undefined ? [] : ['--resume', resume]),
  ];
}

interface DetachedAgentOptions {
  command?: string;
  env?: NodeJS.ProcessEnv;
  onSession?: (info: { agentPgid: number | null; sessionId: string | null }) => void;
  onStateChange?: () => void;
  onEnded?: () => void;
}

interface Run {
  child: ChildProcessWithoutNullStreams;
  alive: boolean;
  closed: Promise<void>;
  sent: Set<number>;
}

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

const MAX_LINE_BYTES = 8 * 1024 * 1024;

/** Find the first stream-json session id, skipping oversized or non-JSON lines. */
function sessionReader(found: (id: string) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = [];
  let size = 0;
  let done = false;
  return (chunk) => {
    for (let start = 0; !done && start < chunk.length; ) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      size += end - start;
      if (size > MAX_LINE_BYTES) parts = [];
      else if (end > start) parts.push(chunk.subarray(start, end));
      if (newline < 0) return;

      let id: unknown;
      if (size > 0 && size <= MAX_LINE_BYTES) {
        try {
          id = JSON.parse(Buffer.concat(parts, size).toString('utf8'))?.session_id;
        } catch {
          // Startup output may include lines that are not stream-json.
        }
      }
      parts = [];
      size = 0;
      if (typeof id === 'string') {
        done = true;
        found(id);
      }
      start = end + 1;
    }
  };
}

export class DetachedAgent {
  private run: Run | undefined;
  private log: number | undefined;
  private logError = false;
  private currentSession: string | null = null;
  private saidHello = false;
  private started = false;
  private restarted = false;
  private stopping: Promise<void> | undefined;

  constructor(
    private readonly root: string,
    private readonly store: Store,
    private readonly options: DetachedAgentOptions = {},
  ) {}

  get pid(): number | undefined {
    return this.run?.alive ? this.run.child.pid : undefined;
  }

  get pgid(): number | undefined {
    return this.pid;
  }

  get sessionId(): string | null {
    return this.currentSession;
  }

  get helloReceived(): boolean {
    return this.saidHello;
  }

  hello(): void {
    this.saidHello = true;
  }

  start(): void {
    if (this.started || this.stopping) return;
    this.log = openLog(
      join(studioDirOf(this.root), 'agent.log'),
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT,
    );
    this.started = true;
    this.launch();
  }

  deliver(event: StudioEvent): void {
    // The bridge already wrote this event to the store. A later process replays it from there.
    const run = this.run;
    if (!run?.alive || this.stopping || run.sent.has(event.id)) return;
    run.sent.add(event.id);
    this.write(run.child, JSON.stringify(event));
  }

  private write(child: ChildProcessWithoutNullStreams, text: string): void {
    if (!child.stdin.writable || child.stdin.destroyed) return;
    child.stdin.write(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`,
    );
  }

  private append(chunk: Buffer): void {
    if (this.log === undefined) return;
    try {
      for (let offset = 0; offset < chunk.length; ) {
        const written = writeSync(this.log, chunk, offset, chunk.length - offset);
        if (written === 0) throw new Error('short write to agent.log');
        offset += written;
      }
    } catch (error) {
      // Keep draining both pipes even if the log cannot be written.
      if (!this.logError) console.error('studio: cannot append to agent.log', error);
      this.logError = true;
    }
  }

  private closeLog(): void {
    if (this.log === undefined) return;
    const fd = this.log;
    this.log = undefined;
    closeSync(fd);
  }

  private launch(): void {
    const resume = this.currentSession ?? undefined;
    const child = spawn(this.options.command ?? 'claude', detachedClaudeArgs(resume), {
      cwd: this.root,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: this.options.env,
    });
    const run: Run = {
      child,
      alive: false,
      closed: new Promise((resolve) => child.once('close', () => resolve())),
      sent: new Set(),
    };
    this.run = run;
    const publishSession = () => {
      this.options.onSession?.({
        agentPgid: (run.alive ? child.pid : undefined) ?? null,
        sessionId: this.currentSession,
      });
    };
    const readSessionId = sessionReader((id) => {
      if (this.currentSession === id) return;
      this.currentSession = id;
      publishSession();
    });
    child.stdin.on('error', () => {}); // The process may exit with messages still in the pipe.
    child.stdout.on('data', (chunk: Buffer) => {
      this.append(chunk);
      readSessionId(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => this.append(chunk));
    child.once('spawn', () => {
      if (this.stopping) return;
      run.alive = true;
      publishSession();
      if (this.stopping) return;
      if (resume === undefined) this.write(child, DETACHED_PROMPT);
      for (const event of this.store.pending()) this.deliver(event);
      this.options.onStateChange?.();
    });
    child.once('error', (error) => this.append(Buffer.from(`${error.message}\n`)));
    child.once('exit', () => {
      run.alive = false;
      // A crashed leader can leave MCP subprocesses holding its output pipes open.
      if (!this.stopping && child.pid !== undefined) signalGroup(child.pid, 'SIGKILL');
      publishSession();
      this.options.onStateChange?.();
    });
    child.once('close', () => {
      this.run = undefined;
      if (this.stopping) return;
      if (this.restarted) {
        this.closeLog();
        this.options.onEnded?.();
      } else {
        this.restarted = true;
        this.launch();
      }
    });
  }

  stop(graceMs = 3000): Promise<void> {
    this.stopping ??= this.shutdown(graceMs);
    return this.stopping;
  }

  private async shutdown(graceMs: number): Promise<void> {
    const run = this.run;
    const pgid = run?.child.pid;
    let timer: NodeJS.Timeout | undefined;
    try {
      if (pgid !== undefined && run && signalGroup(pgid, 'SIGTERM')) {
        const grace = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, graceMs);
        });
        await Promise.race([run.closed, grace]);
        // The group may outlive its leader even when the leader's pipes have closed.
        if (signalGroup(pgid, 0)) {
          await grace;
          signalGroup(pgid, 'SIGKILL');
        }
      }
      await run?.closed;
    } finally {
      clearTimeout(timer);
      this.closeLog();
    }
  }
}
