import type { Finding } from '@studio/core';
import { describeThrown } from '@studio/renderer-web';
import { designTree, type GitHead, type GitResult, gitHead } from './iteration-git.js';

export interface FindingsSnapshot {
  snapshot: string | null;
  outdated: boolean;
  findings: Finding[];
  error?: string;
  noChange?: boolean;
}

export type CheckRunner = (signal: AbortSignal) => Promise<Finding[]>;

function value<T>(result: GitResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function sameHead(left: GitHead, right: GitHead): boolean {
  return left.head === right.head && left.branch === right.branch;
}

/** Serial background checks. Watch events invalidate immediately, redraws release the next check. */
export class Findings {
  private readonly abort = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private generation = 0;
  private headGeneration = 0;
  private waitingForCanvas = false;
  private pending = false;
  private checking: Promise<void> | undefined;
  private polling: Promise<void> | undefined;
  private head: GitHead | undefined;
  private result: FindingsSnapshot = { snapshot: null, outdated: false, findings: [] };
  private readonly renders = new Map<string, Finding[]>();

  constructor(
    private readonly root: string,
    private readonly run: CheckRunner,
    private readonly publish: () => void,
  ) {
    // HEAD can change without a file event (for example after Accept or an external commit).
    this.timer = setInterval(() => {
      this.polling ??= this.pollHead().finally(() => {
        this.polling = undefined;
      });
    }, 1000);
    this.timer.unref();
  }

  snapshot(): FindingsSnapshot {
    return { ...this.result, findings: this.result.findings.concat(...this.renders.values()) };
  }

  changed(): number {
    this.waitingForCanvas = true;
    this.invalidate();
    return ++this.generation;
  }

  redrawn(generation: number): void {
    if (generation !== this.generation) return;
    this.waitingForCanvas = false;
    this.request();
  }

  render(key: string, findings: Finding[]): void {
    if (this.abort.signal.aborted) return;
    if (JSON.stringify(this.renders.get(key) ?? []) === JSON.stringify(findings)) return;
    if (findings.length) this.renders.set(key, findings);
    else this.renders.delete(key);
    this.publish();
  }

  private invalidate(): void {
    if (
      !this.result.outdated &&
      (this.result.snapshot || this.result.noChange || this.result.error)
    ) {
      this.result = { ...this.result, outdated: true };
      this.publish();
    }
  }

  private request(): void {
    if (this.abort.signal.aborted) return;
    this.pending = true;
    if (this.waitingForCanvas || this.checking) return;
    this.checking = Promise.resolve().then(async () => {
      try {
        while (this.pending && !this.waitingForCanvas && !this.abort.signal.aborted) {
          this.pending = false;
          await this.check();
        }
      } finally {
        this.checking = undefined;
      }
    });
  }

  private observeHead(head: GitHead): void {
    if (this.head && !sameHead(this.head, head)) {
      this.headGeneration++;
      this.invalidate();
      this.request();
    }
    this.head = head;
  }

  private async pollHead(): Promise<void> {
    const observed = this.head;
    const head = await gitHead(this.root, { signal: this.abort.signal });
    if (!this.abort.signal.aborted && this.head === observed && head.ok) {
      this.observeHead(head.value);
    }
  }

  private async check(): Promise<void> {
    const generation = this.generation;
    const headGeneration = this.headGeneration;
    let snapshot: string | null = null;
    let findings: Finding[] = [];
    let noChange = false;
    let error: string | undefined;
    let moved = false;
    const { signal } = this.abort;
    try {
      const before = value(await gitHead(this.root, { signal }));
      this.head ??= before;
      const tree = value(await designTree(this.root, before.head, { signal }));
      snapshot = tree.snapshot;
      noChange = snapshot === tree.previous;
      if (!noChange && !signal.aborted) {
        try {
          findings = await this.run(signal);
        } catch (cause) {
          error = describeThrown(cause);
        }
      }
      const after = value(await gitHead(this.root, { signal }));
      moved = !sameHead(before, after);
      this.observeHead(after);
    } catch (cause) {
      error = describeThrown(cause);
    }
    if (signal.aborted) return;
    this.result = {
      snapshot,
      outdated: moved || this.generation !== generation || this.headGeneration !== headGeneration,
      findings,
      ...(error ? { error } : {}),
      ...(noChange && !error ? { noChange } : {}),
    };
    this.publish();
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    this.abort.abort();
    await Promise.allSettled([this.checking, this.polling]);
  }
}
