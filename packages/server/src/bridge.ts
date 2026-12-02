import type { ServerResponse } from 'node:http';
import type { DesignEvent } from './canvas.js';
import type { ChatItem, Store, StudioEvent } from './store.js';

export type Mode = 'channel' | 'inbox';
export type AgentState = 'none' | 'waiting' | 'connected' | 'ended';

/** A failure of an agent call, as the studio MCP reports it: `{ code, message }`. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** What the page shows (LIV §3.1, §3.4, §3.8). */
export interface Snapshot {
  product: string;
  branch: string | null;
  warnings: string[];
  agent: { state: AgentState; mode: Mode };
  /** `failing` when the art director did not acknowledge the `ping` (LIV §4). */
  delivery: 'ok' | 'failing';
  chat: ChatItem[];
}

export interface BridgeOptions {
  mode: Mode;
  /** False with `--no-agent`. */
  agent: boolean;
  /** Time from `hello` to the `ping`, and from the `ping` to the banner. */
  pingDelayMs?: number;
  pingTimeoutMs?: number;
  /** The product's name, branch and warnings, read fresh for each snapshot. */
  describe: () => Promise<Pick<Snapshot, 'product' | 'branch' | 'warnings'>>;
}

const text = (value: unknown, what: string, max = 20_000): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError('invalid-argument', `${what} must be a non-empty string`);
  }
  if (value.length > max) throw new ApiError('invalid-argument', `${what} is too long`);
  return value;
};

/**
 * The state of the bridge between the page and the art director (LIV §3.4, §4): chat, events and
 * who listens. The HTTP layer calls it; it knows nothing of HTTP but the streams it writes to.
 */
export class Bridge {
  private readonly agentStreams = new Set<ServerResponse>();
  private readonly pageStreams = new Set<ServerResponse>();
  private readonly waiters = new Set<() => void>();
  private ended = false;
  private delivery: 'ok' | 'failing' = 'ok';
  private ping: { id: number; timer: NodeJS.Timeout } | undefined;
  private pingTimer: NodeJS.Timeout | undefined;
  /** Pings that raised the banner. */
  private readonly late = new Set<number>();
  private closed = false;

  constructor(
    readonly store: Store,
    private readonly options: BridgeOptions,
  ) {
    // A ping of an earlier run means nothing now.
    for (const e of store.pending()) if (e.kind === 'ping') store.ack(e.id);
  }

  get mode(): Mode {
    return this.options.mode;
  }

  agentState(): AgentState {
    if (!this.options.agent) return 'none';
    if (this.ended) return 'ended';
    return this.agentStreams.size > 0 ? 'connected' : 'waiting';
  }

  /** The art director's session ended (`studio up` saw `claude` exit). */
  agentEnded(): void {
    this.ended = true;
    this.changed();
  }

  // ---- calls of the art director (`studio mcp`, `studio inbox`) ----

  hello(): { mode: Mode; pending: number[]; iteration: null } {
    if (this.options.mode === 'channel') this.schedulePing();
    return {
      mode: this.options.mode,
      pending: this.store.pending().map((e) => e.id),
      iteration: null,
    };
  }

  ack(id: unknown): Record<string, never> {
    if (!Number.isInteger(id)) throw new ApiError('invalid-argument', 'id must be an integer');
    if (!this.store.ack(id as number)) throw new ApiError('unknown-event', `no event ${id}`);
    // The acknowledgement of the ping awaited, or of one that already raised the banner, shows the
    // art director receives events; a repeated one for an earlier ping says nothing.
    const current = this.ping?.id === id;
    if (current || this.late.has(id as number)) {
      if (this.ping && current) clearTimeout(this.ping.timer);
      if (current) this.ping = undefined;
      this.late.clear();
      this.delivery = 'ok';
      this.changed();
    }
    return {};
  }

  reply(args: { text?: unknown }): Record<string, never> {
    this.store.addChat({ from: 'agent', kind: 'reply', text: text(args.text, 'text') });
    this.changed();
    return {};
  }

  ask(args: { question?: unknown; options?: unknown; annotation?: unknown }): { id: number } {
    const question = text(args.question, 'question');
    const options = args.options ?? [];
    if (
      !Array.isArray(options) ||
      options.length > 12 ||
      options.some((o) => typeof o !== 'string' || o.trim() === '' || o.length > 200)
    ) {
      throw new ApiError('invalid-argument', 'options must be at most 12 short non-empty strings');
    }
    if (args.annotation !== undefined && !Number.isInteger(args.annotation)) {
      throw new ApiError('invalid-argument', 'annotation must be an integer');
    }
    const item = this.store.addChat({
      from: 'agent',
      kind: 'ask',
      text: question,
      options: options as string[],
      ...(args.annotation === undefined ? {} : { annotation: args.annotation as number }),
    });
    this.changed();
    return { id: item.n };
  }

  // ---- calls of the page ----

  private requireAgent(): void {
    const state = this.agentState();
    if (state === 'none' || state === 'ended') {
      throw new ApiError('no-agent', 'there is no art director session', 409);
    }
  }

  chat(body: { text?: unknown }): { id: number } {
    this.requireAgent();
    const message = text(body.text, 'text');
    // The chat first: a failure between the two leaves a message the owner sees and can send again,
    // never a request the art director gets that the page does not show.
    this.store.addChat({ from: 'owner', kind: 'message', text: message });
    const event = this.store.addEvent('message', { text: message });
    this.deliver(event);
    this.changed();
    return { id: event.id };
  }

  answer(body: { ask?: unknown; answer?: unknown }): { accepted: boolean } {
    this.requireAgent();
    const answer = text(body.answer, 'answer');
    const ask = this.store.chat.find((c) => c.n === body.ask && c.kind === 'ask');
    if (!ask) throw new ApiError('unknown-question', `no question ${String(body.ask)}`, 404);
    if (ask.answer) return { accepted: false };
    // The event first: an answer that is marked but never sent could not be given again.
    const event = this.store.addEvent('answer', { ask: ask.n, question: ask.text, answer });
    this.store.answer(ask.n, answer);
    this.deliver(event);
    this.changed();
    return { accepted: true };
  }

  // ---- delivery ----

  private schedulePing(): void {
    clearTimeout(this.pingTimer);
    this.pingTimer = setTimeout(() => {
      if (this.closed) return;
      try {
        if (this.ping) clearTimeout(this.ping.timer);
        for (const e of this.store.pending()) if (e.kind === 'ping') this.store.ack(e.id);
        const event = this.store.addEvent('ping', {});
        const timer = setTimeout(() => {
          if (this.ping?.id === event.id) {
            this.late.add(event.id);
            this.delivery = 'failing';
            this.changed();
          }
        }, this.options.pingTimeoutMs ?? 60_000);
        this.ping = { id: event.id, timer };
        this.deliver(event);
      } catch {
        // the event log cannot be written: no ping, the banner stays as it was
      }
    }, this.options.pingDelayMs ?? 1000);
  }

  private deliver(event: StudioEvent): void {
    for (const res of this.agentStreams) {
      if (this.options.mode === 'channel') writeSse(res, 'event', event);
    }
    for (const wake of this.waiters) wake();
  }

  /** Opens the art director's stream: the mode, then every event not acknowledged (channel mode). */
  attachAgent(res: ServerResponse): void {
    this.agentStreams.add(res);
    writeSse(res, 'mode', { mode: this.options.mode });
    if (this.options.mode === 'channel')
      for (const e of this.store.pending()) writeSse(res, 'event', e);
    res.on('close', () => {
      this.agentStreams.delete(res);
      this.changed();
    });
    this.changed();
  }

  /** Inbox mode: the first event not acknowledged, waiting up to `waitMs` for one. */
  async next(waitMs: number, aborted: AbortSignal): Promise<StudioEvent | undefined> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const first = this.store.pending()[0];
      if (first) return first;
      const left = deadline - Date.now();
      if (left <= 0 || aborted.aborted || this.closed) return undefined;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          aborted.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.waiters.add(done);
        aborted.addEventListener('abort', done);
      });
    }
  }

  // ---- the page's stream ----

  async snapshot(): Promise<Snapshot> {
    const described = await this.options.describe();
    return {
      ...described,
      agent: { state: this.agentState(), mode: this.options.mode },
      delivery: this.delivery,
      chat: this.store.chat,
    };
  }

  async attachPage(
    res: ServerResponse,
    initialError?: () => DesignEvent | undefined,
  ): Promise<void> {
    const snapshot = await this.snapshot();
    if (this.closed || res.destroyed) return;
    writeSse(res, 'snapshot', snapshot);
    const design = initialError?.();
    if (design) writeSse(res, 'design', design);
    this.pageStreams.add(res);
    res.on('close', () => this.pageStreams.delete(res));
  }

  designChanged(event: DesignEvent): void {
    for (const res of this.pageStreams) writeSse(res, 'design', event);
  }

  private changed(): void {
    if (this.closed || this.pageStreams.size === 0) return;
    void this.snapshot().then((snapshot) => {
      for (const res of this.pageStreams) writeSse(res, 'snapshot', snapshot);
    });
  }

  /** Heartbeat comment on every stream, so a dead peer is noticed. */
  heartbeat(): void {
    for (const res of [...this.agentStreams, ...this.pageStreams]) res.write(': keep-alive\n\n');
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.pingTimer);
    if (this.ping) clearTimeout(this.ping.timer);
    for (const wake of this.waiters) wake();
  }
}

export function writeSse(res: ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
