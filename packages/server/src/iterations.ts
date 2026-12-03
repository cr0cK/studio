import { closeSync, constants, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Checkpoint, CheckpointAnswer } from './checkpoints.js';
import { undoCommit } from './history-git.js';
import {
  type AcceptIntent,
  acceptDesign,
  acceptedIntent,
  changedSinceReview,
  type DesignTree,
  designDirty,
  designTree,
  type GitError,
  type GitHead,
  type GitResult,
  gitHead,
  matchesBaseline,
  refuseDesign,
  resetDesignCommand,
  resetDesignIndex,
} from './iteration-git.js';
import { appendLine, openLog, readLines, type Store, type StudioEvent } from './store.js';

export type IterationState =
  | 'planned'
  | 'working'
  | 'ready'
  | 'failed'
  | 'accepting'
  | 'refusing'
  | 'accepted'
  | 'refused'
  | 'abandoned';

export const planLevels = ['token', 'entity', 'component', 'layout', 'page'] as const;
export const workerStates = ['running', 'passed', 'failed'] as const;
export interface Plan {
  level: (typeof planLevels)[number];
  targets: string[];
  reason: string;
}
export interface WorkerActivity {
  worker: string;
  file: string;
  state: (typeof workerStates)[number];
  errors?: number;
  at: string;
}
export interface IterationRecord {
  id: number;
  request: string;
  annotations: readonly number[];
  branch: string | null;
  baseline: string | null;
  feature: string | null;
  started: string;
  ready: string | null;
  summary: string | null;
  snapshot: string | null;
  outcome: IterationState;
  ended: string | null;
  commit?: string;
  plan?: Plan;
  activity?: WorkerActivity[];
  checkpoint?: Checkpoint;
}

export type IterationError = {
  code:
    | GitError['code']
    | 'busy'
    | 'dirty'
    | 'unknown-iteration'
    | 'not-open'
    | 'no-head'
    | 'closed';
  message: string;
  files?: GitError['files'];
};

type Failure = { ok: false; error: IterationError };
export type IterationResult<T> = { ok: true; value: T } | Failure;
type Decision = { applied: boolean };
type JournalRecord = Omit<IterationRecord, 'outcome' | 'feature'> & {
  outcome?: IterationState;
  feature?: string | null;
};

type OperationRecord =
  | { type: 'accept'; id: number; revision: number; intent: AcceptIntent }
  | { type: 'index'; id: number; revision: number; warning: string | null }
  | { type: 'restore'; id: number; protectedPaths: string[] }
  | { type: 'error'; id: number; revision: number; error: IterationError };

type PendingEvent = {
  iteration: number;
  kind: StudioEvent['kind'];
  payload: Record<string, unknown> & { transition: number };
};

export interface IterationOptions {
  now?: () => Date;
  sessionEnded?: () => boolean;
  onChange?: (event?: StudioEvent) => void;
}

const openStates = ['planned', 'working', 'ready', 'failed', 'accepting', 'refusing'];
const states = [...openStates, 'accepted', 'refused', 'abandoned'];
const canAbandon = ['planned', 'working', 'ready', 'failed'];
const isOpen = (record: IterationRecord) => openStates.includes(record.outcome);
const applied: IterationResult<Decision> = { ok: true, value: { applied: true } };
const ignored: IterationResult<Decision> = { ok: true, value: { applied: false } };
const success = { ok: true, value: undefined } as const;
const fail = (code: IterationError['code'], message: string): Failure => ({
  ok: false,
  error: { code, message },
});
const busy = () => fail('busy', 'an iteration is already open');
const uncertainIndex = `Accept was interrupted. Run \`${resetDesignCommand}\` if the design index needs updating.`;

function activeFeature(dir: string): string | null {
  try {
    const fd = openLog(join(dir, 'state.json'), constants.O_RDONLY);
    try {
      const state = JSON.parse(readFileSync(fd, 'utf8'));
      const active = state?.active;
      return typeof active === 'string' && active.length > 0 ? active : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function interrupted(record: IterationRecord | null): boolean {
  return record?.outcome === 'planned' || record?.outcome === 'working';
}

function baselineOf(record: IterationRecord): GitHead {
  return { head: record.baseline, branch: record.branch };
}

function eventFor(
  previous: IterationRecord | undefined,
  record: IterationRecord,
  transition: number,
): PendingEvent | undefined {
  const { id: iteration, outcome, commit } = record;
  if (!isOpen(record)) {
    return {
      iteration,
      kind: 'iteration',
      payload: { transition, outcome, ...(commit && { commit }) },
    };
  }
  if (previous?.outcome === 'failed' && outcome === 'working') {
    return {
      iteration,
      kind: 'iteration',
      payload: {
        transition,
        outcome: 'retry',
        text: record.request.slice(previous.request.length + 2),
      },
    };
  }
  if (previous?.outcome === 'ready' && outcome === 'working' && record.ready !== null) {
    return {
      iteration,
      kind: 'iteration',
      payload: { transition, outcome: 'changed-since-review', ...changedSinceReview },
    };
  }
}

function eventsFor(
  previous: IterationRecord | undefined,
  record: IterationRecord,
  transition: number,
): PendingEvent[] {
  const checkpoint = record.checkpoint;
  const result = eventFor(previous, record, transition);
  const events: PendingEvent[] = [];
  if (
    checkpoint?.answer &&
    ((previous?.outcome === 'ready' && record.outcome === 'working') ||
      (previous?.outcome === 'accepting' && record.outcome === 'accepted'))
  ) {
    events.push({
      iteration: record.id,
      kind: 'checkpoint',
      payload: {
        transition,
        checkpoint: checkpoint.id,
        step: checkpoint.step,
        ...checkpoint.answer,
      },
    });
  }
  if (result) events.push(result);
  return events;
}

/**
 * LIV §3.5. The last full record for each id is authoritative. A separate operation log holds the
 * ref update intent, restore exclusions and Git diagnostics, outside the iteration record format.
 */
export class Iterations {
  private readonly file: string;
  private readonly operations: string;
  private readonly records = new Map<number, IterationRecord>();
  readonly checkpoints = new Map<number, { iteration: number; card: Checkpoint }>();
  private readonly revisions = new Map<number, number>();
  private readonly intents = new Map<number, Extract<OperationRecord, { type: 'accept' }>>();
  private readonly protectedPaths = new Map<number, string[]>();
  private readonly events: PendingEvent[] = [];
  private readonly controller = new AbortController();
  private startupRecord: IterationRecord | null;
  private task: Promise<unknown> | undefined;
  private pendingRecord: { record: IterationRecord; recovery?: boolean } | undefined;
  private currentRecord: IterationRecord | null = null;
  private problem: IterationError | undefined;
  private logProblem: IterationError | undefined;
  private indexWarning: string | undefined;
  private recoveredIndex: Extract<OperationRecord, { type: 'index' }> | undefined;
  private closing = false;
  private closed = false;

  /** Resolves after restoring the open iteration and publishing durable events missing from Store. */
  readonly resumed: Promise<IterationResult<void>>;

  constructor(
    private readonly root: string,
    private readonly store: Store,
    private readonly options: IterationOptions = {},
  ) {
    const dir = join(root, 'design', '.studio');
    this.file = join(dir, 'iterations.jsonl');
    this.operations = join(dir, 'iteration-operations.jsonl');
    const delivered = new Set(
      store.events.map(
        (event) => `${event.kind}:${event.iteration}:${String(event.payload.transition)}`,
      ),
    );
    for (const record of readLines<JournalRecord | null>(this.file)) {
      if (!record || !Number.isSafeInteger(record.id)) continue;
      const { outcome, feature, ...fields } = record;
      for (const event of this.remember({
        ...fields,
        feature: feature ?? null,
        // Treat legacy and unknown states as unfinished work, without replaying a terminal event.
        outcome: outcome && states.includes(outcome) ? outcome : 'planned',
      })) {
        const key = `${event.iteration}:${event.payload.transition}`;
        // Runs of the earlier engine delivered Retry as a message with the same transition.
        if (
          !delivered.has(`${event.kind}:${key}`) &&
          !(event.payload.outcome === 'retry' && delivered.has(`message:${key}`))
        ) {
          this.events.push(event);
        }
      }
    }
    this.startupRecord = this.currentRecord;
    const latest = [...this.records.values()].at(-1);
    const latestRevision = latest && this.revisions.get(latest.id);
    for (const entry of readLines<OperationRecord>(this.operations)) {
      if (latest?.id !== entry.id) continue;
      if (latest.outcome === 'accepted') {
        if (entry.type === 'accept' && entry.intent.commit === latest.commit) {
          this.indexWarning = uncertainIndex;
        } else if (entry.type === 'index' && entry.revision === latestRevision) {
          this.indexWarning = entry.warning ?? undefined;
        }
        continue;
      }
      if (entry.type === 'restore') {
        this.protectedPaths.set(entry.id, entry.protectedPaths);
      } else if (
        entry.type === 'index' &&
        latest.outcome === 'accepting' &&
        entry.revision === (latestRevision ?? 0) + 1
      ) {
        this.recoveredIndex = entry;
      } else if (entry.revision === this.revisions.get(entry.id)) {
        if (entry.type === 'accept') this.intents.set(entry.id, entry);
        else if (entry.type === 'error') this.problem = entry.error;
      }
    }
    this.resumed =
      this.events.length > 0 ||
      interrupted(this.currentRecord) ||
      this.currentRecord?.outcome === 'accepting' ||
      this.currentRecord?.outcome === 'refusing'
        ? this.resume()
        : Promise.resolve(success);
  }

  get current(): Readonly<IterationRecord> | null {
    return this.currentRecord;
  }

  get restored(): boolean {
    return this.currentRecord !== null && this.currentRecord.id === this.startupRecord?.id;
  }

  get canReleaseAnnotations(): boolean {
    return !this.currentRecord && !this.pendingRecord && this.events.length === 0;
  }

  get error(): IterationError | undefined {
    return this.logProblem ?? this.problem;
  }

  get warning(): string | undefined {
    return this.indexWarning;
  }

  list(): Readonly<IterationRecord>[] {
    return [...this.records.values()];
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private changed(event?: StudioEvent): void {
    if (!this.closed) this.options.onChange?.(event);
  }

  private remember(record: IterationRecord): PendingEvent[] {
    const previous = this.records.get(record.id);
    const revision = (this.revisions.get(record.id) ?? 0) + 1;
    this.revisions.set(record.id, revision);
    this.records.set(record.id, record);
    this.currentRecord = isOpen(record) ? record : null;
    if (record.checkpoint && record.outcome !== 'accepting') {
      this.checkpoints.set(record.checkpoint.id, { iteration: record.id, card: record.checkpoint });
    }
    return eventsFor(previous, record, revision);
  }

  private sendEvents(): IterationResult<void> {
    for (let next = this.events[0]; next; next = this.events[0]) {
      let event: StudioEvent;
      try {
        event = this.store.addEvent(next.kind, next.payload, next.iteration);
      } catch (error) {
        return this.logFailed(error);
      }
      this.events.shift();
      this.changed(event);
    }
    return success;
  }

  private logFailed(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.logProblem = { code: 'log', message };
    this.changed();
    return { ok: false, error: { code: 'log', message } } as const;
  }

  private save(record: IterationRecord, recovery = false): IterationResult<void> {
    try {
      appendLine(this.file, `${JSON.stringify(record)}\n`);
    } catch (error) {
      return this.logFailed(error);
    }
    this.logProblem = undefined;
    this.problem = undefined;
    // Abandon remains available through startup recovery until a new transition is saved.
    if (!recovery) this.startupRecord = null;
    this.events.push(...this.remember(record));
    if (!isOpen(record)) {
      this.intents.delete(record.id);
      this.protectedPaths.delete(record.id);
    }
    this.changed();
    return success;
  }

  private saveOperation(entry: OperationRecord): GitResult<void> {
    try {
      appendLine(this.operations, `${JSON.stringify(entry)}\n`);
      return success;
    } catch (error) {
      return this.logFailed(error);
    }
  }

  private recordError(error: IterationError): Failure {
    this.problem = error;
    if (this.closed) return { ok: false, error };
    const current = this.currentRecord;
    if (current) {
      const saved = this.saveOperation({
        type: 'error',
        id: current.id,
        revision: this.revisions.get(current.id) ?? 0,
        error,
      });
      if (!saved.ok) return saved;
    }
    this.changed();
    return { ok: false, error };
  }

  /** Flush a completed Git action before allowing the next decision or plan. */
  private flush(): IterationResult<void> {
    if (this.pendingRecord) {
      const { record, recovery } = this.pendingRecord;
      const saved = this.save(record, recovery);
      if (!saved.ok) return saved;
      this.pendingRecord = undefined;
    }
    const sent = this.sendEvents();
    if (sent.ok && this.logProblem) {
      this.logProblem = undefined;
      this.changed();
    }
    return sent;
  }

  private run<T>(action: () => Promise<IterationResult<T>>): Promise<IterationResult<T>> {
    if (this.closing || this.closed)
      return Promise.resolve(fail('closed', 'iterations are closed'));
    const execute = async () => {
      if (this.closing || this.closed) return fail('closed', 'iterations are closed');
      const flushed = this.flush();
      if (!flushed.ok) return flushed;
      return action();
    };
    // Let each action check the state left by the preceding one, even if it failed.
    const task = (this.task ?? Promise.resolve()).then(execute, execute);
    this.task = task;
    return task.finally(() => {
      if (this.task === task) this.task = undefined;
    });
  }

  private async recover(): Promise<IterationResult<void>> {
    const current = this.currentRecord;
    if (current && current === this.startupRecord && interrupted(current)) {
      return this.save(
        { ...current, outcome: 'failed', summary: 'interrupted', ended: null },
        true,
      );
    }
    if (current?.outcome === 'refusing' && !this.problem) {
      return this.recordError({
        code: 'git',
        message: 'Refuse was interrupted. Retry to finish restoring design/.',
      });
    }
    if (current?.outcome !== 'accepting') return success;
    return this.recoverAccept(current, { code: 'git', message: 'Accept was interrupted' });
  }

  /** Recheck a prior operation when the startup recovery itself was blocked. */
  resume(): Promise<IterationResult<void>> {
    return this.run(() => this.recover());
  }

  private async recoverAccept(
    record: IterationRecord,
    error: IterationError,
  ): Promise<IterationResult<void>> {
    if (this.closed) return { ok: false, error };
    const intent = this.intents.get(record.id)?.intent;
    if (intent) {
      const moved = await acceptedIntent(this.root, intent, this.controller);
      if (!moved.ok) return this.recordError(moved.error);
      if (moved.value) return this.finishAccept(record, moved.value, intent.commit);
    }
    const checkpoint = record.checkpoint;
    const ready = { ...record, outcome: 'ready' as const };
    if (checkpoint?.answer) {
      const { answer: _answer, ...unanswered } = checkpoint;
      ready.checkpoint = unanswered;
    }
    this.pendingRecord = { record: ready, recovery: record === this.startupRecord };
    const saved = this.flush();
    return saved.ok ? this.recordError(error) : saved;
  }

  plan(input: {
    request: string;
    annotations?: readonly number[];
    plan?: Plan;
  }): Promise<IterationResult<number>> {
    return this.run(async () => {
      if (this.currentRecord) return busy();
      const head = await gitHead(this.root, this.controller);
      if (!head.ok) return head;
      const dirty = await designDirty(this.root, this.controller);
      if (!dirty.ok) return dirty;
      if (dirty.value) return fail('dirty', 'design/ has uncommitted changes');
      const record: IterationRecord = {
        id: (this.list().at(-1)?.id ?? 0) + 1,
        request: input.request,
        annotations: [...(input.annotations ?? [])],
        branch: head.value.branch,
        baseline: head.value.head,
        feature: activeFeature(join(this.root, 'design', '.studio')),
        started: this.now(),
        ready: null,
        summary: null,
        snapshot: null,
        outcome: 'planned',
        ended: null,
        ...(input.plan && { plan: input.plan }),
      };
      this.indexWarning = undefined;
      const saved = this.save(record);
      return saved.ok ? { ok: true, value: record.id } : saved;
    });
  }

  private agentIteration(id: number): IterationResult<IterationRecord> {
    if (!this.records.has(id)) return fail('unknown-iteration', `no iteration ${id}`);
    const record = this.currentRecord;
    if (record?.id !== id || !['planned', 'working'].includes(record.outcome)) {
      return fail('not-open', `iteration ${id} is not working`);
    }
    return { ok: true, value: record };
  }

  async activity(id: number, entry?: Omit<WorkerActivity, 'at'>): Promise<IterationResult<void>> {
    return this.run(async () => {
      const iteration = this.agentIteration(id);
      if (!iteration.ok) return iteration;
      const record = iteration.value;
      if (entry) {
        const activity = [...(record.activity ?? [])];
        const at = activity.findIndex((a) => a.worker === entry.worker && a.file === entry.file);
        activity[at === -1 ? activity.length : at] = { ...entry, at: this.now() };
        return this.save({ ...record, outcome: 'working', activity });
      }
      return record.outcome === 'planned' ? this.save({ ...record, outcome: 'working' }) : success;
    });
  }

  /** Called by the design watcher, including changes that do not require a redraw. */
  async designChanged(): Promise<IterationResult<void>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.outcome === 'planned') {
        const dirty = await designDirty(this.root, this.controller);
        if (!dirty.ok) return this.recordError(dirty.error);
        if (dirty.value) return this.save({ ...record, outcome: 'working' });
      } else if (record?.outcome === 'ready') {
        const checked = await this.review(record);
        if (!checked.ok) return this.invalidate(record, checked.error);
      }
      return success;
    });
  }

  /** Checkpoint creation uses the same transition and snapshot as ready. */
  ready(id: number, summary: string, checkpoint?: Checkpoint): Promise<IterationResult<void>> {
    return this.run(async () => {
      const found = this.agentIteration(id);
      if (!found.ok) return found;
      const head = await this.currentBaseline(found.value);
      if (!head.ok) return this.recordError(head.error);
      const tree = await designTree(this.root, head.value.head, this.controller);
      if (!tree.ok) return this.recordError(tree.error);
      const { checkpoint: _previous, ...record } = found.value;
      return this.save({
        ...record,
        ...(checkpoint && { checkpoint }),
        outcome: 'ready',
        ready: this.now(),
        summary,
        snapshot: tree.value.snapshot,
      });
    });
  }

  failed(id: number, message: string): Promise<IterationResult<void>> {
    return this.run(async () => {
      const found = this.agentIteration(id);
      if (!found.ok) return found;
      return this.save({ ...found.value, outcome: 'failed', summary: message });
    });
  }

  reviseCheckpoint(
    id: number,
    response?: { id: number; answer: Exclude<CheckpointAnswer, { action: 'accept' }> },
  ): Promise<IterationResult<Decision>> {
    const checkpointId = response?.id ?? this.currentRecord?.checkpoint?.id;
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.id !== id || record.outcome !== 'ready') return ignored;
      const checkpoint = record.checkpoint;
      if (checkpoint?.id !== checkpointId) return ignored;
      const reviewed = await this.review(record);
      if (!reviewed.ok) return this.invalidate(record, reviewed.error);
      const saved = this.save({
        ...record,
        ...(checkpoint &&
          response && {
            checkpoint: { ...checkpoint, answer: { ...response.answer, at: this.now() } },
          }),
        outcome: 'working',
        ready: null,
        summary: null,
        snapshot: null,
      });
      if (!saved.ok) return saved;
      const sent = this.flush();
      return sent.ok ? applied : sent;
    });
  }

  private async currentBaseline(record: IterationRecord): Promise<IterationResult<GitHead>> {
    const head = await gitHead(this.root, this.controller);
    if (!head.ok) return head;
    const same = await matchesBaseline(this.root, baselineOf(record), head.value, this.controller);
    if (!same.ok) return same;
    return same.value ? head : { ok: false, error: changedSinceReview };
  }

  private async review(
    record: IterationRecord,
  ): Promise<IterationResult<{ head: GitHead; tree: DesignTree }>> {
    const head = await this.currentBaseline(record);
    if (!head.ok) return head;
    const tree = await designTree(this.root, head.value.head, this.controller);
    if (!tree.ok) return tree;
    if (record.snapshot !== tree.value.snapshot) return { ok: false, error: changedSinceReview };
    return { ok: true, value: { head: head.value, tree: tree.value } };
  }

  private invalidate(record: IterationRecord, error: IterationError): IterationResult<never> {
    if (error.code === 'changed-since-review') {
      const saved = this.save({ ...record, outcome: 'working' });
      if (!saved.ok) return saved;
      const sent = this.flush();
      if (!sent.ok) return sent;
    }
    return this.recordError(error);
  }

  private finish(
    record: IterationRecord,
    outcome: 'accepted' | 'refused' | 'abandoned',
    commit?: string,
  ): IterationResult<void> {
    this.pendingRecord = {
      record: { ...record, outcome, ended: this.now(), ...(commit && { commit }) },
    };
    return this.flush();
  }

  accept(
    id: number,
    snapshot?: string | null,
    response?: { id: number; answer: Extract<CheckpointAnswer, { action: 'accept' }> },
  ): Promise<IterationResult<Decision>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.id !== id || record.outcome !== 'ready') return ignored;
      const checkpoint = record.checkpoint;
      if (checkpoint?.id !== response?.id) return ignored;
      const review = await this.review(record);
      if (!review.ok) return this.invalidate(record, review.error);
      if (snapshot !== undefined && snapshot !== record.snapshot)
        return { ok: false, error: changedSinceReview };
      const accepting: IterationRecord = {
        ...record,
        ...(checkpoint &&
          response && {
            checkpoint: { ...checkpoint, answer: { ...response.answer, at: this.now() } },
          }),
        outcome: 'accepting',
      };
      const stored = this.save(accepting);
      if (!stored.ok) return stored;
      const { head, tree } = review.value;
      const accepted = await acceptDesign(
        this.root,
        head,
        tree,
        record.snapshot,
        record.summary ?? '',
        {
          signal: this.controller.signal,
          beforeUpdate: (intent) => {
            const entry = {
              type: 'accept',
              id,
              revision: this.revisions.get(id) ?? 0,
              intent,
            } as const;
            const saved = this.saveOperation(entry);
            if (!saved.ok) return saved;
            this.intents.set(id, entry);
            return success;
          },
        },
      );
      if (!accepted.ok) {
        const recovered = await this.recoverAccept(accepting, accepted.error);
        return recovered.ok ? applied : recovered;
      }
      const { commit } = accepted.value;
      const saved = await this.finishAccept(
        accepting,
        { ...head, head: commit ?? head.head },
        commit,
      );
      return saved.ok ? applied : saved;
    });
  }

  private async finishAccept(
    record: IterationRecord,
    head: GitHead,
    commit?: string,
  ): Promise<IterationResult<void>> {
    const { id } = record;
    const revision = (this.revisions.get(id) ?? 0) + 1;
    if (this.recoveredIndex?.id === id && this.recoveredIndex.revision === revision) {
      this.indexWarning = this.recoveredIndex.warning ?? undefined;
    } else {
      await this.resetIndex(head);
      // Journal the reset against the terminal revision so a restart can finish the record.
      const index = this.saveOperation({
        type: 'index',
        id,
        revision,
        warning: this.indexWarning ?? null,
      });
      if (!index.ok) return index;
    }
    return this.finish(record, 'accepted', commit);
  }

  private async resetIndex(head: GitHead): Promise<void> {
    if (head.head !== null) {
      const reset = await resetDesignIndex(this.root, head, this.controller);
      this.indexWarning = reset.ok ? undefined : reset.error.message;
    }
  }

  private async restore(record: IterationRecord, head: GitHead): Promise<IterationResult<void>> {
    const restored = await refuseDesign(this.root, record.baseline, head, {
      signal: this.controller.signal,
      protectedPaths: this.protectedPaths.get(record.id) ?? [],
      beforeRestore: (paths) => {
        if (paths.length === 0) return success;
        const saved = this.saveOperation({ type: 'restore', id: record.id, protectedPaths: paths });
        if (!saved.ok) return saved;
        this.protectedPaths.set(record.id, paths);
        return success;
      },
    });
    return restored.ok ? restored : this.recordError(restored.error);
  }

  refuse(id: number, snapshot?: string | null): Promise<IterationResult<Decision>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.id !== id || record.outcome !== 'ready' || record.checkpoint) return ignored;
      const reviewed = await this.review(record);
      if (!reviewed.ok) return this.invalidate(record, reviewed.error);
      if (snapshot !== undefined && snapshot !== record.snapshot)
        return { ok: false, error: changedSinceReview };
      const working: IterationRecord = { ...record, outcome: 'refusing' };
      const stored = this.save(working);
      if (!stored.ok) return stored;
      const restored = await this.restore(working, reviewed.value.head);
      if (!restored.ok) return restored;
      const finished = this.finish(working, 'refused');
      return finished.ok ? applied : finished;
    });
  }

  retry(id: number, comment = ''): Promise<IterationResult<Decision>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.id !== id) return ignored;
      if (record.outcome === 'refusing') {
        const head = await this.currentBaseline(record);
        if (!head.ok) return this.recordError(head.error);
        const restored = await this.restore(record, head.value);
        if (!restored.ok) return restored;
        const finished = this.finish(record, 'refused');
        return finished.ok ? applied : finished;
      }
      if (record.outcome !== 'failed') return ignored;
      const saved = this.save({
        ...record,
        outcome: 'working',
        request: `${record.request}\n\n${comment}`,
      });
      if (!saved.ok) return saved;
      const sent = this.flush();
      return sent.ok ? applied : sent;
    });
  }

  abandon(id: number): Promise<IterationResult<Decision>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (
        record?.id !== id ||
        (!canAbandon.includes(record.outcome) && record.outcome !== 'refusing')
      )
        return ignored;
      const head = await this.currentBaseline(record);
      if (head.ok) {
        if (record.outcome !== 'failed' && !this.restored && !this.options.sessionEnded?.()) {
          return ignored;
        }
        if (record.outcome === 'refusing' && !this.error) return ignored;
        const restored = await this.restore(record, head.value);
        if (!restored.ok) return restored;
      } else if (head.error.code !== 'changed-since-review') {
        return this.recordError(head.error);
      }
      const finished = this.finish(record, 'abandoned');
      return finished.ok ? applied : finished;
    });
  }

  commitBaseline(): Promise<IterationResult<{ commit?: string }>> {
    return this.run(async () => {
      if (this.currentRecord) return busy();
      this.indexWarning = undefined;
      const head = await gitHead(this.root, this.controller);
      if (!head.ok) return head;
      const tree = await designTree(this.root, head.value.head, this.controller);
      if (!tree.ok) return tree;
      const committed = await acceptDesign(
        this.root,
        head.value,
        tree.value,
        tree.value.snapshot,
        'baseline',
        this.controller,
      );
      if (!committed.ok) return committed;
      await this.resetIndex({
        branch: head.value.branch,
        head: committed.value.commit ?? head.value.head,
      });
      this.changed();
      return committed;
    });
  }

  undoDesignCommit(commit: string): Promise<IterationResult<{ commit: string }>> {
    return this.run(() =>
      undoCommit(
        this.root,
        commit,
        { iterationOpen: this.currentRecord !== null },
        this.controller,
      ),
    );
  }

  discard(): Promise<IterationResult<void>> {
    return this.run(async () => {
      if (this.currentRecord) return busy();
      const head = await gitHead(this.root, this.controller);
      if (!head.ok) return head;
      if (head.value.head === null) return fail('no-head', 'Discard requires a HEAD commit');
      const restored = await refuseDesign(this.root, head.value.head, head.value, this.controller);
      this.changed();
      return restored;
    });
  }

  /** Give a running Git action time to finish before shutdown aborts it. */
  async settle(ms: number): Promise<void> {
    this.closing = true;
    const task = this.task;
    if (!task) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        task.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stop new actions and wait for Git to close before its temporary index can be removed. */
  async close(): Promise<void> {
    this.closed = true;
    this.controller.abort();
    await this.task;
  }
}
