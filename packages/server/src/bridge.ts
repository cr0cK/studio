import type { ServerResponse } from 'node:http';
import { type Annotation, Annotations } from './annotations.js';
import { ApiError, fields, gitId, integer, isSha1, oneOf, text } from './arguments.js';
import type { DesignEvent } from './canvas.js';
import {
  artifactExists,
  artifacts,
  type Checkpoint,
  type CheckpointAnswer,
  directionNumber,
  readArtifact,
} from './checkpoints.js';
import type { DetachedAgent } from './detached-agent.js';
import type { FindingsSnapshot } from './findings.js';
import type { HistorySource } from './history.js';
import { designChanges, designDirty, gitHead, matchesBaseline } from './iteration-git.js';
import {
  type IterationError,
  type IterationRecord,
  type IterationResult,
  Iterations,
  planLevels,
  workerStates,
} from './iterations.js';
import type { downloadImage } from './reference-download.js';
import { type QueuedReference, ReferenceQueue } from './reference-queue.js';
import { type ReferenceSet, References, referenceItemId, referenceSetId } from './references.js';
import {
  featurePageIds,
  readSdpState,
  type SdpOpen,
  sdpFeature,
  sdpOpenFields,
  writeSdpState,
} from './sdp.js';
import { studioDirOf } from './session.js';
import type { ChatItem, Store, StudioEvent } from './store.js';

export type Mode = 'channel' | 'inbox' | 'detached';
export type AgentState = 'none' | 'waiting' | 'connected' | 'ended';

type PresentedIteration = IterationRecord & {
  state: IterationRecord['outcome'];
  error?: IterationError;
  baselineMoved?: boolean;
  restored?: boolean;
};

interface CheckpointChatItem extends Omit<ChatItem, 'kind'> {
  kind: 'checkpoint';
  checkpoint: Omit<Checkpoint, 'artifacts'> & {
    iteration: number;
    active: boolean;
    artifacts: (Checkpoint['artifacts'][number] & { href?: string; choice?: number })[];
  };
}

/** What the page shows (LIV §3.1, §3.4, §3.8). */
export interface Snapshot {
  product: string;
  feature: string | null;
  branch: string | null;
  warnings: string[];
  agent: { state: AgentState; mode: Mode };
  /** `failing` when the art director did not acknowledge the `ping` (LIV §4). */
  delivery: 'ok' | 'failing';
  chat: (ChatItem | CheckpointChatItem)[];
  annotations: (Annotation & { queued: boolean; iteration: number | null })[];
  annotationAsks: Record<number, ChatItem[]>;
  iteration: PresentedIteration | null;
  recentIterations: PresentedIteration[];
  revision: Annotation['revision'] | null;
  dirtyDesign: { files: string[]; canDiscard: boolean; iteration: null } | null;
  findings: FindingsSnapshot;
  references: (Omit<ReferenceSet, 'items'> & {
    items: readonly (ReferenceSet['items'][number] & { queued: boolean })[];
  })[];
}

export interface BridgeOptions {
  mode: Mode;
  /** False with `--no-agent`. */
  agent: boolean;
  detachedAgent?: () => DetachedAgent | undefined;
  /** Time from `hello` to the `ping`, and from the `ping` to the banner. */
  pingDelayMs?: number;
  pingTimeoutMs?: number;
  root: string;
  product: () => string;
  findings?: () => FindingsSnapshot;
  referenceDownload?: typeof downloadImage;
  onIterationChange?: (review: IterationRecord | undefined) => void;
}

export const decisions = ['accept', 'refuse', 'retry', 'abandon', 'commit', 'discard'] as const;
const ignored = { applied: false };

function value<T>(result: IterationResult<T>): T {
  if (result.ok) return result.value;
  const { code, message } = result.error;
  const status =
    code === 'unknown-iteration'
      ? 404
      : code === 'log' || code === 'git'
        ? 500
        : code === 'closed'
          ? 503
          : 409;
  throw new ApiError(code, message, status);
}

/**
 * The state of the bridge between the page and the art director (LIV §3.4, §4): chat, events and
 * who listens. The HTTP layer calls it; it knows nothing of HTTP but the streams it writes to.
 */
export class Bridge {
  private readonly agentStreams = new Set<ServerResponse>();
  private readonly pageStreams = new Set<ServerResponse>();
  private readonly waiters = new Set<() => void>();
  private ended = false;
  private saidHello = false;
  private eventSink: ((event: StudioEvent) => void) | undefined;
  private delivery: 'ok' | 'failing' = 'ok';
  private ping: { id: number; timer: NodeJS.Timeout } | undefined;
  private pingTimer: NodeJS.Timeout | undefined;
  /** Pings that raised the banner. */
  private readonly late = new Set<number>();
  private readonly annotations: Annotations;
  private readonly referenceQueue: ReferenceQueue;
  private readonly referenceSets: References;
  private readonly publishedPins = new Set<number>();
  private ownerQueueError: string | undefined;
  private referencesReadyError: string | undefined;
  private queuedOpenError: string | undefined;
  private readonly openedFeatures = new Set<string>();
  private featureTask: Promise<unknown> = Promise.resolve();
  private planning = false;
  private dirtyPlan = false;
  private resumePending = true;
  private resumeEventError: string | undefined;
  private referenceRevision:
    | { id: number; queued: QueuedReference[]; task: Promise<void> }
    | undefined;
  private readonly iterations: Iterations;
  private readonly controller = new AbortController();
  private readonly reads = new Set<Promise<Snapshot>>();
  private writing: Promise<void> | undefined;
  private designWritePending = false;
  private publishing: Promise<void> | undefined;
  private snapshotPending = false;
  private closed = false;
  private lastActivity = Date.now();

  constructor(
    readonly store: Store,
    private readonly options: BridgeOptions,
  ) {
    for (const e of store.pending()) {
      if (e.kind === 'ping' || e.kind === 'resume') store.ack(e.id);
      if (e.kind === 'open' && typeof e.payload.feature === 'string') {
        this.openedFeatures.add(e.payload.feature);
      }
    }
    const studioDir = studioDirOf(options.root);
    this.annotations = new Annotations(studioDir);
    this.referenceQueue = new ReferenceQueue(studioDir, store.maxReferenceNumber);
    this.referenceSets = new References(studioDir, {
      ...(options.referenceDownload && { download: options.referenceDownload }),
      protectedSets: () => {
        const sets = new Set([...this.referenceQueue.pending.values()].map(({ set }) => set));
        for (const { kind, payload } of store.pending()) {
          if (kind === 'reference' && typeof payload.set === 'string') sets.add(payload.set);
        }
        return sets;
      },
      onReady: (ready) => {
        try {
          this.deliver(store.addEvent('references-ready', ready));
          this.referencesReadyError = undefined;
        } catch (error) {
          this.referencesReadyError = `Cannot deliver references-ready: ${String(error)}`;
        }
        this.changed();
      },
    });
    for (const event of store.events) {
      if (event.kind === 'annotation' && typeof event.payload.id === 'number') {
        this.publishedPins.add(event.payload.id);
      }
    }
    this.iterations = new Iterations(options.root, store, {
      sessionEnded: () => this.ended,
      onChange: (event) => {
        options.onIterationChange?.(this.reviewIteration());
        if (event) this.deliver(event);
        this.flushOwnerEvents();
        this.flushQueuedOpen();
        this.changed();
      },
    });
    for (const id of this.iterations.checkpoints.keys()) store.observeChatId(id);
    void this.iterations.resumed.then(() => {
      this.sendResume();
      this.flushOwnerEvents();
      this.flushQueuedOpen();
      this.changed();
    });
  }

  get mode(): Mode {
    return this.options.mode;
  }

  touch(): void {
    this.lastActivity = Date.now();
  }

  isIdle(timeoutMs: number): boolean {
    const current = this.iterations.current;
    return (
      (!current || current.outcome === 'ready' || current.outcome === 'failed') &&
      Date.now() - this.lastActivity >= timeoutMs
    );
  }

  agentState(): AgentState {
    if (!this.options.agent) return 'none';
    if (this.ended) return 'ended';
    if (this.mode === 'detached') {
      const agent = this.options.detachedAgent?.();
      return agent?.pid !== undefined && agent.helloReceived ? 'connected' : 'waiting';
    }
    return this.agentStreams.size > 0 ? 'connected' : 'waiting';
  }

  agentStatus(): { mode: Mode; agent: AgentState; hello: boolean } {
    return { mode: this.mode, agent: this.agentState(), hello: this.saidHello };
  }

  setEventSink(sink: ((event: StudioEvent) => void) | undefined): void {
    this.eventSink = sink;
  }

  agentChanged(): void {
    this.changed();
  }

  /** The art director's session ended (`studio up` saw `claude` exit). */
  agentEnded(): void {
    this.ended = true;
    clearTimeout(this.pingTimer);
    clearTimeout(this.ping?.timer);
    // The engine consults the session state when deciding whether Abandon is available.
    this.changed();
  }

  // ---- calls of the art director (`studio mcp`, `studio inbox`) ----

  async hello(args: Record<string, unknown> = {}) {
    fields(args, []);
    await this.resumeDelivery();
    this.saidHello = true;
    if (this.mode === 'detached') {
      this.options.detachedAgent?.()?.hello();
      this.agentChanged();
    }
    if (this.mode === 'channel' && !this.ended && !this.closed) this.schedulePing();
    return {
      mode: this.options.mode,
      pending: this.store.pending().map((e) => e.id),
      iteration: this.iterations.current,
    };
  }

  async plan(args: Record<string, unknown>): Promise<{ iteration: number }> {
    this.requireAgent();
    fields(args, ['level', 'targets', 'reason', 'annotations']);
    const level = oneOf(args.level, 'level', planLevels);
    if (!Array.isArray(args.targets) || !args.targets.length || args.targets.length > 128) {
      throw new ApiError('invalid-argument', 'targets must contain from 1 to 128 strings');
    }
    const targets = args.targets.map((target) => text(target, 'target', 1024));
    const reason = text(args.reason, 'reason');
    const annotations = args.annotations === undefined ? [] : args.annotations;
    if (!Array.isArray(annotations) || annotations.length > 128) {
      throw new ApiError('invalid-argument', 'annotations must contain at most 128 ids');
    }
    const pins = [...new Set(annotations.map((id) => integer(id, 'annotation')))].map((id) => {
      const pin = this.annotations.pins.find((pin) => pin.id === id);
      if (!pin) throw new ApiError('unknown-annotation', `no annotation ${id}`, 404);
      return pin;
    });
    await this.resumeDelivery();
    const request = pins.length
      ? pins.map((pin) => pin.comment).join('\n\n')
      : (this.store.chat.findLast((item) => item.kind === 'message')?.text ?? reason);
    return this.withFeatureState(async () => {
      const deliveryError = this.ownerQueueError ?? this.queuedOpenError;
      if (deliveryError && !this.iterations.current) throw new ApiError('log', deliveryError, 500);
      this.planning = true;
      try {
        const result = await this.iterations.plan({
          request,
          annotations: pins.map((pin) => pin.id),
          plan: { level, targets, reason },
        });
        if (result.ok) this.dirtyPlan = false;
        else if (result.error.code === 'dirty') this.dirtyPlan = true;
        return { iteration: value(result) };
      } finally {
        this.planning = false;
        this.flushQueuedOpen();
      }
    });
  }

  async ready(args: Record<string, unknown>): Promise<Record<string, never>> {
    this.requireAgent();
    fields(args, ['iteration', 'summary']);
    value(
      await this.iterations.ready(
        integer(args.iteration, 'iteration'),
        text(args.summary, 'summary'),
      ),
    );
    return {};
  }

  async failed(args: Record<string, unknown>): Promise<Record<string, never>> {
    this.requireAgent();
    fields(args, ['iteration', 'message']);
    value(
      await this.iterations.failed(
        integer(args.iteration, 'iteration'),
        text(args.message, 'message'),
      ),
    );
    return {};
  }

  async activity(args: Record<string, unknown>): Promise<Record<string, never>> {
    this.requireAgent();
    fields(args, ['iteration', 'worker', 'file', 'state', 'errors']);
    const errors = args.errors === undefined ? undefined : integer(args.errors, 'errors', 0);
    value(
      await this.iterations.activity(integer(args.iteration, 'iteration'), {
        worker: text(args.worker, 'worker', 256),
        file: text(args.file, 'file', 4096),
        state: oneOf(args.state, 'state', workerStates),
        ...(errors === undefined ? {} : { errors }),
      }),
    );
    return {};
  }

  async checkpoint(args: Record<string, unknown>): Promise<{ id: number }> {
    this.requireAgent();
    fields(args, ['iteration', 'step', 'artifacts']);
    const iteration = integer(args.iteration, 'iteration');
    const step = oneOf(args.step, 'step', ['IA', 'Direction']);
    const files = artifacts(this.options.root, step, args.artifacts);
    const id = this.store.reserveChatId();
    value(
      await this.iterations.ready(iteration, step, {
        id,
        at: new Date().toISOString(),
        step,
        artifacts: files,
      }),
    );
    return { id };
  }

  references(args: Record<string, unknown>): { set: string } {
    this.requireAgent();
    fields(args, ['query', 'items']);
    return { set: this.referenceSets.create(args.query, args.items).id };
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

  referenceImage(set: string, item: string) {
    if (!referenceSetId.test(set) || !referenceItemId.test(item)) {
      throw new ApiError('invalid-argument', 'invalid reference set or item id');
    }
    return this.referenceSets.image(set, item);
  }

  private requireAgent(): void {
    const state = this.agentState();
    if (state === 'none' || state === 'ended') {
      throw new ApiError('no-agent', 'there is no art director session', 409);
    }
  }

  private withFeatureState<T>(action: () => T | Promise<T>): Promise<T> {
    // Let a plan capture its active feature before a concurrent switch decides whether to queue.
    const task = this.featureTask.then(action, action);
    this.featureTask = task;
    return task;
  }

  sdpOpen(
    body: Record<string, unknown>,
  ): Promise<{ active: boolean; queuedBehind: number | null }> {
    return this.withFeatureState(() => {
      this.requireAgent();
      fields(body, ['feature', 'spec', 'code']);
      const request = sdpOpenFields(body);
      if (this.closed) throw new ApiError('closed', 'the bridge is closed', 503);
      const studioDir = studioDirOf(this.options.root);
      const { active, queued } = readSdpState(studioDir);
      if (request.feature === active) {
        if (!this.openedFeatures.has(active)) this.deliverOpen(request);
        return { active: true, queuedBehind: null };
      }
      const current = this.iterations.current;
      if (!current) {
        if (queued && this.queuedOpenError) {
          // Finish the interrupted switch before appending another open to the journal.
          this.flushQueuedOpen();
          if (this.queuedOpenError) throw new ApiError('log', this.queuedOpenError, 500);
          if (queued.feature === request.feature) return { active: true, queuedBehind: null };
        }
        this.activateFeature(request);
        return { active: true, queuedBehind: null };
      }
      writeSdpState(studioDir, { active, queued: request });
      this.store.addChat({
        from: 'agent',
        kind: 'reply',
        text: `The switch to feature ${request.feature} is queued behind iteration ${current.id}.`,
      });
      this.changed();
      return { active: false, queuedBehind: current.id };
    });
  }

  private deliverOpen(request: SdpOpen): void {
    const event = this.store.addEvent('open', request);
    this.openedFeatures.add(request.feature);
    this.deliver(event);
  }

  private activateFeature(request: SdpOpen): void {
    const { feature, spec, code } = request;
    const last = this.store.events.findLast((event) => event.kind === 'open');
    // An event can outlive a failed state write. Finish that switch without delivering it again.
    if (
      last?.payload.feature !== feature ||
      last.payload.spec !== spec ||
      last.payload.code !== code
    ) {
      this.deliverOpen(request);
    }
    writeSdpState(studioDirOf(this.options.root), { active: feature, queued: null });
    this.queuedOpenError = undefined;
    this.changed();
  }

  private flushQueuedOpen(): void {
    if (this.closed || this.planning || !this.iterations.canReleaseAnnotations) return;
    const agent = this.agentState();
    if (agent === 'none' || agent === 'ended') return;
    const { queued } = readSdpState(studioDirOf(this.options.root));
    if (!queued) return;
    try {
      this.activateFeature(queued);
    } catch (error) {
      this.queuedOpenError = `Cannot deliver queued open: ${String(error)}`;
      this.changed();
    }
  }

  async sdpStatus(input: unknown) {
    const feature = sdpFeature(input);
    const { root } = this.options;
    const dirty = this.dirtyPlan && value(await designDirty(root, this.controller));
    const agentState = this.agentState();
    const agent: 'none' | 'ended' | 'deaf' | 'running' =
      agentState === 'none' || agentState === 'waiting'
        ? 'none'
        : agentState === 'ended'
          ? 'ended'
          : this.delivery === 'failing'
            ? 'deaf'
            : 'running';
    const current = this.iterations.current;
    const state = current?.outcome;
    const { active, queued } = readSdpState(studioDirOf(root));
    const last = this.iterations
      .list()
      .findLast((record) => record.feature === feature && record.ended !== null);
    let awaiting: 'owner' | 'agent' | null = null;
    if (
      state === 'ready' ||
      state === 'failed' ||
      (state === 'refusing' && this.iterations.error) ||
      this.store.chat.some((item) => item.kind === 'ask' && !item.answer) ||
      (this.dirtyPlan && dirty)
    ) {
      awaiting = 'owner';
    } else if (
      agent !== 'ended' &&
      (state === 'planned' ||
        state === 'working' ||
        this.store.pending().some((event) => event.kind !== 'ping'))
    ) {
      awaiting = 'agent';
    }
    const result = this.options.findings?.();
    let findings = null;
    if (result && result.snapshot !== null) {
      const pages = featurePageIds(root, feature);
      const prefix = `design/pages/${feature}/`;
      let errors = 0;
      let warnings = 0;
      for (const finding of result.findings) {
        if (finding.file.startsWith(prefix) || (finding.page && pages.has(finding.page))) {
          if (finding.severity === 'error') errors++;
          else if (finding.severity === 'warning') warnings++;
        }
      }
      findings = { errors, warnings, snapshot: result.snapshot, outdated: result.outdated };
    }
    return {
      agent,
      starting: agentState === 'waiting',
      iteration: current
        ? { id: current.id, state: current.outcome, feature: current.feature }
        : null,
      awaiting,
      active,
      queued: queued?.feature ?? null,
      last: last ? { id: last.id, outcome: last.outcome } : null,
      findings,
    };
  }

  chat(body: { text?: unknown }): { id: number } {
    this.requireAgent();
    const message = text(body.text, 'text');
    // The chat first: a failure between the two leaves a message the owner sees and can send again,
    // never a request the art director gets that the page does not show.
    this.store.addChat({ from: 'owner', kind: 'message', text: message });
    const event = this.store.addEvent('message', { text: message }, this.iterations.current?.id);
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
    // The event journal also drives the pinned scope chooser, so its answer is one durable write.
    const event = this.store.addEvent(
      'answer',
      {
        ask: ask.n,
        question: ask.text,
        answer,
        ...(ask.annotation === undefined ? {} : { annotation: ask.annotation }),
      },
      this.iterations.current?.id,
    );
    if (ask.annotation === undefined) this.store.answer(ask.n, answer);
    else ask.answer = { text: answer, at: event.at };
    this.deliver(event);
    this.changed();
    return { accepted: true };
  }

  annotate(body: Record<string, unknown>): { id: number } {
    this.requireAgent();
    const pin = this.annotations.add(body);
    this.flushOwnerEvents();
    this.changed();
    return { id: pin.id };
  }

  async reference(body: Record<string, unknown>): Promise<{ id: number; queued?: true }> {
    this.requireAgent();
    fields(body, ['set', 'item', 'comment']);
    const { set, item } = body;
    if (
      typeof set !== 'string' ||
      typeof item !== 'string' ||
      !referenceSetId.test(set) ||
      !referenceItemId.test(item)
    ) {
      throw new ApiError('invalid-argument', 'invalid reference set or item id');
    }
    const stored = this.referenceSets.item(set, item);
    if (!stored) throw new ApiError('unknown-reference', 'This reference no longer exists', 404);
    const comment =
      body.comment === undefined || body.comment === '' ? undefined : text(body.comment, 'comment');
    const { title, app, platform, sourceUrl } = stored;
    const current = this.iterations.current;
    const record = this.referenceQueue.add({
      set,
      item,
      title,
      app,
      platform,
      sourceUrl,
      image: this.referenceSets.imagePath(set, item) ?? null,
      ...(comment === undefined ? {} : { comment }),
    });
    this.changed();

    if (current?.outcome === 'ready' && current.checkpoint) {
      const { id } = current.checkpoint;
      let revision = this.referenceRevision;
      if (revision?.id === id) {
        revision.queued.push(record);
      } else {
        const queued = [record];
        // Posts for the same card share a revision. A stale review can take the card
        // back to working even when the revision returns an error.
        const task = this.iterations
          .reviseCheckpoint(current.id)
          .then((result) => {
            const revised = this.iterations.current;
            if (
              (result.ok && result.value.applied) ||
              (!result.ok && revised?.id === current.id && revised.outcome === 'working')
            ) {
              this.flushOwnerEvents({ iteration: current.id, references: queued });
            }
          })
          .finally(() => {
            if (this.referenceRevision?.task === task) this.referenceRevision = undefined;
          });
        revision = this.referenceRevision = { id, queued, task };
      }
      await revision.task;
    } else {
      this.flushOwnerEvents();
    }
    return this.store.hasReferenceEvent(record.n)
      ? { id: record.n }
      : { id: record.n, queued: true };
  }

  async checkpointAnswer(body: Record<string, unknown>): Promise<{ applied: boolean }> {
    this.requireAgent();
    fields(body, ['checkpoint', 'action', 'comment', 'choice']);
    const id = integer(body.checkpoint, 'checkpoint');
    const action = oneOf(body.action, 'action', ['accept', 'choose', 'refuse']);
    if (
      (action !== 'choose' && body.choice !== undefined) ||
      (action === 'choose' && body.comment !== undefined)
    ) {
      throw new ApiError('invalid-argument', 'unexpected field for checkpoint action');
    }
    const current = this.iterations.current;
    const checkpoint = current?.checkpoint;
    if (current?.outcome !== 'ready' || checkpoint?.id !== id) return ignored;
    if (action === 'accept') {
      if (checkpoint.step !== 'IA') throw new ApiError('invalid-argument', 'choose a direction');
      const comment = body.comment === undefined ? undefined : text(body.comment, 'comment');
      const answer = { action, ...(comment === undefined ? {} : { comment }) };
      return value(await this.iterations.accept(current.id, current.snapshot, { id, answer }));
    }
    if (action === 'choose' && checkpoint.step !== 'Direction') {
      throw new ApiError('invalid-argument', 'choose is only available for Direction');
    }
    const answer: Exclude<CheckpointAnswer, { action: 'accept' }> =
      action === 'choose'
        ? { action, choice: integer(body.choice, 'choice') }
        : { action, comment: text(body.comment, 'comment') };
    if (answer.action === 'choose') {
      const chosen = checkpoint.artifacts.find(
        (artifact) => directionNumber(artifact.path) === answer.choice,
      );
      if (!chosen) throw new ApiError('invalid-argument', 'choice does not name a direction');
      if (!artifactExists(this.options.root, chosen.path)) {
        throw new ApiError(
          'invalid-artifact',
          'the direction artifact is no longer available',
          409,
        );
      }
    }
    return value(await this.iterations.reviseCheckpoint(current.id, { id, answer }));
  }

  async decide(action: (typeof decisions)[number], body: Record<string, unknown>) {
    if (action === 'retry' && this.iterations.current?.outcome !== 'refusing') this.requireAgent();
    if (action === 'commit' || action === 'discard') {
      fields(body, ['iteration']);
      // The dirty baseline has no open iteration and is presented with a null id.
      if (body.iteration !== null) {
        integer(body.iteration, 'iteration');
        return ignored;
      }
      const committed =
        action === 'commit'
          ? value(await this.iterations.commitBaseline())
          : value(await this.iterations.discard());
      this.dirtyPlan = false;
      return { applied: true, ...committed };
    }
    const id = integer(body.iteration, 'iteration');
    if (action === 'retry') {
      fields(body, ['iteration', 'comment']);
      const comment =
        body.comment === undefined || body.comment === '' ? '' : text(body.comment, 'comment');
      return value(await this.iterations.retry(id, comment));
    }
    if (action === 'abandon') {
      fields(body, ['iteration']);
      return value(await this.iterations.abandon(id));
    }
    fields(body, ['iteration', 'snapshot']);
    const snapshot = gitId(body.snapshot, 'snapshot');
    return value(await this.iterations[action](id, snapshot));
  }

  get iterationOpen(): boolean {
    return this.iterations.current !== null;
  }

  async undoDesignCommit(body: Record<string, unknown>): Promise<{ commit: string }> {
    fields(body, ['commit']);
    if (!isSha1(body.commit))
      throw new ApiError('invalid-argument', 'commit must be a 40-character Git object id');
    const result = await this.iterations.undoDesignCommit(body.commit.toLowerCase());
    if (!result.ok) {
      const { code, message, files } = result.error;
      if (code === 'undo-conflict' || code === 'undo-unavailable' || code === 'not-undoable')
        throw new ApiError(code, message, 409, files);
      throw new ApiError(code === 'undo-unsafe' ? code : 'git', message, 500);
    }
    this.changed();
    return result.value;
  }

  historySource() {
    const iterations = this.iterations.list();
    const completed = iterations.filter(({ ended }) => ended !== null);
    const membership = new Map<number, number>();
    for (const record of completed) {
      for (const id of record.annotations) if (!membership.has(id)) membership.set(id, record.id);
    }
    return {
      iterations,
      completed,
      annotations: this.annotations.pins.map(({ at: _at, ...pin }) => ({
        ...pin,
        queued: !this.publishedPins.has(pin.id),
        iteration: membership.get(pin.id) ?? null,
      })),
    } satisfies HistorySource & {
      completed: typeof completed;
      annotations: Snapshot['annotations'];
    };
  }

  reviewIteration(id?: number): IterationRecord | undefined {
    const record = this.iterations.current;
    if (
      record &&
      (id === undefined || record.id === id) &&
      ['ready', 'accepting', 'refusing'].includes(record.outcome)
    ) {
      return record;
    }
  }

  checkpointArtifact(id: number, index: number): { path: string; data: Buffer } | undefined {
    const artifact = this.iterations.checkpoints.get(id)?.card.artifacts[index - 1];
    if (!artifact) return;
    try {
      return { path: artifact.path, data: readArtifact(this.options.root, artifact.path) };
    } catch {
      // A file can disappear between a checkpoint and a request for its drawing.
    }
  }

  // ---- delivery ----

  private flushOwnerEvents(checkpoint?: {
    iteration: number;
    references: readonly QueuedReference[];
  }): void {
    if (this.closed || (!checkpoint && !this.iterations.canReleaseAnnotations)) return;
    const pins = checkpoint
      ? []
      : this.annotations.pins.filter((pin) => !this.publishedPins.has(pin.id));
    const references = checkpoint?.references ?? this.referenceQueue.pending.values();
    // Older annotation logs have no timestamp. They predate references, and a stable sort
    // preserves their pin order as well as putting annotations first on a timestamp tie.
    const pending = [
      ...pins.map(({ at, ...pin }) => ({ kind: 'annotation' as const, at: at ?? '', pin })),
      ...Array.from(references, (record) => ({
        kind: 'reference' as const,
        at: record.at,
        record,
      })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    let updated = false;
    for (const entry of pending) {
      try {
        if (entry.kind === 'annotation') {
          const event = this.store.addEvent('annotation', { ...entry.pin });
          this.publishedPins.add(entry.pin.id);
          this.deliver(event);
        } else {
          const { type: _type, n, at: _at, ...payload } = entry.record;
          if (!this.referenceQueue.pending.has(n)) continue;
          if (!this.store.hasReferenceEvent(n)) {
            this.deliver(this.store.addEvent('reference', payload, checkpoint?.iteration, n));
          }
          this.referenceQueue.markDelivered(n);
        }
        updated = true;
      } catch (error) {
        this.ownerQueueError = `Cannot deliver ${entry.kind}s: ${String(error)}`;
        this.changed();
        return;
      }
    }
    if (!checkpoint && this.ownerQueueError) {
      this.ownerQueueError = undefined;
      updated = true;
    }
    if (updated) this.changed();
  }

  private async resumeDelivery(): Promise<void> {
    await this.iterations.resumed;
    if (this.iterations.error?.code === 'log' || this.iterations.current?.outcome === 'accepting') {
      await this.iterations.resume();
    }
    this.sendResume();
    this.flushOwnerEvents();
    this.flushQueuedOpen();
  }

  private sendResume(): void {
    if (this.closed || !this.resumePending || this.iterations.error?.code === 'log') return;
    const current = this.iterations.current;
    try {
      const event =
        current && this.iterations.restored
          ? this.store.addEvent(
              'resume',
              { iteration: current.id, state: current.outcome },
              current.id,
            )
          : undefined;
      this.resumePending = false;
      this.resumeEventError = undefined;
      if (event) this.deliver(event);
    } catch (error) {
      this.resumeEventError = `Cannot deliver resume: ${String(error)}`;
    }
  }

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
    if (this.mode === 'detached') {
      this.eventSink?.(event);
      return;
    }
    for (const res of this.agentStreams) {
      if (this.options.mode === 'channel') writeSse(res, 'event', event);
    }
    for (const wake of this.waiters) wake();
  }

  /** Opens the art director's stream: the mode, then every event not acknowledged (channel mode). */
  async attachAgent(res: ServerResponse): Promise<void> {
    await this.resumeDelivery();
    if (this.closed || res.destroyed) return;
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
    if (this.mode === 'detached') return undefined;
    await this.resumeDelivery();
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

  private async pageSnapshot(): Promise<Snapshot> {
    const { root, product } = this.options;
    const [head, changes] = await Promise.all([
      gitHead(root, this.controller),
      designChanges(root, this.controller),
    ]);
    const branch = head.ok ? head.value.branch : null;
    const warnings: string[] = [];
    if (!head.ok) warnings.push(head.error.message);
    else if (branch === null) warnings.push('HEAD is detached.');
    if (!changes.ok) warnings.push(changes.error.message);
    if (this.iterations.warning) warnings.push(this.iterations.warning);
    if (this.ownerQueueError) warnings.push(this.ownerQueueError);
    if (this.queuedOpenError) warnings.push(this.queuedOpenError);
    if (this.referencesReadyError) warnings.push(this.referencesReadyError);
    if (this.resumeEventError) warnings.push(this.resumeEventError);
    const checked = this.iterations.current;
    const baseline =
      checked &&
      head.ok &&
      (await matchesBaseline(
        root,
        { branch: checked.branch, head: checked.baseline },
        head.value,
        this.controller,
      ));
    if (baseline && !baseline.ok) warnings.push(baseline.error.message);
    const current = this.iterations.current;
    const dirtyDesign =
      !current && changes.ok && changes.value.length
        ? { files: changes.value, canDiscard: head.ok && head.value.head !== null, iteration: null }
        : null;
    if (dirtyDesign) {
      warnings.push(
        'design/ has uncommitted changes: an iteration cannot start until they are committed or discarded.',
      );
    }
    const error = this.iterations.error;
    const iteration = current && {
      ...current,
      state: current.outcome,
      ...(error && { error }),
      ...(this.iterations.restored && { restored: true }),
      baselineMoved: current.id === checked?.id && !!baseline && baseline.ok && !baseline.value,
    };
    if (!iteration && this.iterations.error) warnings.push(this.iterations.error.message);
    const { completed, annotations } = this.historySource();
    const annotationAsks: Snapshot['annotationAsks'] = {};
    for (const item of this.store.chat) {
      if (item.kind === 'ask' && item.annotation !== undefined) {
        const asks = annotationAsks[item.annotation] ?? [];
        asks.push(item);
        annotationAsks[item.annotation] = asks;
      }
    }
    const chat: Snapshot['chat'] = [...this.store.chat];
    for (const { iteration: id, card } of this.iterations.checkpoints.values()) {
      chat.push({
        n: card.id,
        at: card.at,
        from: 'agent',
        kind: 'checkpoint',
        text: card.step,
        checkpoint: {
          ...card,
          iteration: id,
          active: current?.outcome === 'ready' && current.checkpoint?.id === card.id,
          artifacts: card.artifacts.map((artifact, index) => {
            const choice = card.step === 'Direction' ? directionNumber(artifact.path) : undefined;
            return {
              ...artifact,
              ...(choice !== undefined && { choice }),
              ...(artifactExists(root, artifact.path) && {
                href:
                  choice === undefined
                    ? `/draw/checkpoint/${card.id}/${index + 1}`
                    : `/draw/direction/${choice}`,
              }),
            };
          }),
        },
      });
    }
    chat.sort((left, right) => left.n - right.n);
    const queuedItems = new Set(
      Array.from(this.referenceQueue.pending.values(), ({ set, item }) => `${set}/${item}`),
    );
    return {
      product: product(),
      feature: readSdpState(studioDirOf(root)).active,
      branch,
      warnings,
      agent: { state: this.agentState(), mode: this.options.mode },
      delivery: this.delivery,
      findings: this.options.findings?.() ?? { snapshot: null, outdated: false, findings: [] },
      references: this.referenceSets.list().map(({ id: set, query, at, items }) => ({
        id: set,
        query,
        at,
        items: items.map(({ id, title, app, platform, sourceUrl, image, error }) => ({
          id,
          title,
          app,
          platform,
          sourceUrl,
          image: image === null ? null : `/api/references/${set}/${id}/image`,
          error,
          queued: queuedItems.has(`${set}/${id}`),
        })),
      })),
      chat,
      annotations,
      annotationAsks,
      iteration,
      recentIterations: completed
        .slice(-20)
        .reverse()
        .map((record) => ({ ...record, state: record.outcome })),
      revision:
        head.ok && changes.ok ? { head: head.value.head, dirty: changes.value.length > 0 } : null,
      dirtyDesign,
    };
  }

  snapshot(): Promise<Snapshot> {
    const read = this.readSnapshot();
    this.reads.add(read);
    return read.finally(() => this.reads.delete(read));
  }

  private async readSnapshot(): Promise<Snapshot> {
    await this.resumeDelivery();
    if (this.iterations.current?.outcome === 'ready') await this.iterations.designChanged();
    return this.pageSnapshot();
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

  findingsChanged(): void {
    this.changed();
  }

  designWritten(): void {
    if (this.closed) return;
    this.designWritePending = true;
    this.writing ??= Promise.resolve().then(async () => {
      try {
        while (!this.closed && this.designWritePending) {
          this.designWritePending = false;
          await this.iterations.designChanged();
          this.changed();
        }
      } finally {
        this.writing = undefined;
      }
    });
  }

  private changed(): void {
    if (this.closed || this.pageStreams.size === 0) return;
    this.snapshotPending = true;
    this.publishing ??= Promise.resolve().then(async () => {
      try {
        while (!this.closed && this.snapshotPending && this.pageStreams.size > 0) {
          this.snapshotPending = false;
          const snapshot = await this.pageSnapshot();
          if (!this.closed) {
            for (const res of this.pageStreams) writeSse(res, 'snapshot', snapshot);
          }
        }
      } finally {
        this.publishing = undefined;
      }
    });
  }

  /** Heartbeat comment on every stream, so a dead peer is noticed. */
  heartbeat(): void {
    for (const res of [...this.agentStreams, ...this.pageStreams]) res.write(': keep-alive\n\n');
  }

  async close(options?: { graceMs?: number }): Promise<void> {
    this.closed = true;
    if (options?.graceMs !== undefined) await this.iterations.settle(options.graceMs);
    this.controller.abort();
    clearTimeout(this.pingTimer);
    if (this.ping) clearTimeout(this.ping.timer);
    for (const wake of this.waiters) wake();
    for (const res of [...this.agentStreams, ...this.pageStreams]) res.end();
    this.agentStreams.clear();
    this.pageStreams.clear();
    await Promise.allSettled([
      this.iterations.close(),
      this.referenceSets.close(),
      this.writing,
      this.publishing,
      ...this.reads,
    ]);
  }
}

export function writeSse(res: ServerResponse, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
