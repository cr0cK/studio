import { join } from 'node:path';
import type { Checkpoint, CheckpointAnswer } from './checkpoints.js';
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
import { appendLine, readLines, type Store, type StudioEvent } from './store.js';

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
};

type Failure = { ok: false; error: IterationError };
export type IterationResult<T> = { ok: true; value: T } | Failure;
type Decision = { applied: boolean };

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
  private task: Promise<unknown> | undefined;
  private checkingDesign = false;
  private pendingRecord: IterationRecord | undefined;
  private currentRecord: IterationRecord | null = null;
  private problem: IterationError | undefined;
  private logProblem: IterationError | undefined;
  private indexWarning: string | undefined;
  private recoveredIndex: Extract<OperationRecord, { type: 'index' }> | undefined;
  private closed = false;

  /** Resolves after recovering a prior Accept and publishing any durable events missing from Store. */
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
    for (const record of readLines<IterationRecord>(this.file)) {
      for (const event of this.remember(record)) {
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
      this.currentRecord?.outcome === 'accepting' ||
      this.currentRecord?.outcome === 'refusing'
        ? this.resume()
        : Promise.resolve(success);
  }

  get current(): Readonly<IterationRecord> | null {
    return this.currentRecord;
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

  private save(record: IterationRecord): IterationResult<void> {
    try {
      appendLine(this.file, `${JSON.stringify(record)}\n`);
    } catch (error) {
      return this.logFailed(error);
    }
    this.logProblem = undefined;
    this.problem = undefined;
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
      const saved = this.save(this.pendingRecord);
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

  private run<T>(
    action: () => Promise<IterationResult<T>>,
    whenBusy: IterationResult<T>,
    checkingDesign = false,
  ): Promise<IterationResult<T>> {
    if (this.closed) return Promise.resolve(fail('closed', 'iterations are closed'));
    if (this.task) {
      if (this.checkingDesign) {
        return this.task.then(() => this.run(action, whenBusy, checkingDesign));
      }
      return Promise.resolve(whenBusy);
    }
    const task = Promise.resolve().then(async () => {
      if (this.closed) return fail('closed', 'iterations are closed');
      const flushed = this.flush();
      if (!flushed.ok) return flushed;
      return action();
    });
    this.task = task;
    this.checkingDesign = checkingDesign;
    return task.finally(() => {
      this.task = undefined;
      this.checkingDesign = false;
    });
  }

  private async recover(): Promise<IterationResult<void>> {
    const current = this.currentRecord;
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
    return this.run(async () => this.recover(), busy());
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
      if (moved.value) {
        // Since the ref moved, keep any index and working-tree edits made after the interruption.
        const index = this.recoveredIndex;
        this.indexWarning =
          index?.id === record.id && index.revision === (this.revisions.get(record.id) ?? 0) + 1
            ? (index.warning ?? undefined)
            : uncertainIndex;
        return this.finish(record, 'accepted', intent.commit);
      }
    }
    const checkpoint = record.checkpoint;
    const ready = { ...record, outcome: 'ready' as const };
    if (checkpoint?.answer) {
      const { answer: _answer, ...unanswered } = checkpoint;
      ready.checkpoint = unanswered;
    }
    this.pendingRecord = ready;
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
    }, busy());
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
    while (this.task) await this.task;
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
    }, busy());
  }

  /** Called by the design watcher, including changes that do not require a redraw. */
  async designChanged(): Promise<IterationResult<void>> {
    // The watcher may see a change during snapshot creation. Check again after that operation.
    while (this.task) await this.task;
    if (!this.currentRecord || !['planned', 'ready'].includes(this.currentRecord.outcome))
      return success;
    return this.run(
      async () => {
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
      },
      success,
      true,
    );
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
    }, busy());
  }

  failed(id: number, message: string): Promise<IterationResult<void>> {
    return this.run(async () => {
      const found = this.agentIteration(id);
      if (!found.ok) return found;
      return this.save({ ...found.value, outcome: 'failed', summary: message });
    }, busy());
  }

  reviseCheckpoint(
    id: number,
    response?: { id: number; answer: Exclude<CheckpointAnswer, { action: 'accept' }> },
  ): Promise<IterationResult<Decision>> {
    return this.run(async () => {
      const record = this.currentRecord;
      if (record?.id !== id || record.outcome !== 'ready') return ignored;
      const checkpoint = record.checkpoint;
      if (response && checkpoint?.id !== response.id) return ignored;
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
    }, ignored);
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
    this.pendingRecord = { ...record, outcome, ended: this.now(), ...(commit && { commit }) };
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
      const saved = this.finish(accepting, 'accepted', commit);
      await this.resetIndex({ branch: head.branch, head: commit ?? head.head });
      // The record may still be queued if its log is unavailable. The reset belongs to that
      // terminal revision either way, so recovery can tell if the reset already finished.
      const index = this.saveOperation({
        type: 'index',
        id,
        revision: (this.revisions.get(id) ?? 0) + (this.pendingRecord ? 1 : 0),
        warning: this.indexWarning ?? null,
      });
      if (!saved.ok) return saved;
      return index.ok ? applied : index;
    }, ignored);
  }

  private async resetIndex(head: GitHead): Promise<void> {
    if (head.head !== null) {
      const reset = await resetDesignIndex(this.root, head, this.controller);
      if (!reset.ok) this.indexWarning = reset.error.message;
    }
    // Let observers refresh dirtiness after the temporary index has become the Git baseline.
    this.changed();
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
    }, ignored);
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
    }, ignored);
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
        if (record.outcome !== 'failed' && !this.options.sessionEnded?.()) return ignored;
        if (record.outcome === 'refusing' && !this.error) return ignored;
        const restored = await this.restore(record, head.value);
        if (!restored.ok) return restored;
      } else if (head.error.code !== 'changed-since-review') {
        return this.recordError(head.error);
      }
      const finished = this.finish(record, 'abandoned');
      return finished.ok ? applied : finished;
    }, ignored);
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
      return committed;
    }, busy());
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
    }, busy());
  }

  /** Stop new actions and wait for Git to close before its temporary index can be removed. */
  async close(): Promise<void> {
    this.closed = true;
    this.controller.abort();
    await this.task;
  }
}
