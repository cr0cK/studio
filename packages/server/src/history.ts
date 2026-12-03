import { rmSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { own, STANDARD_VIEWPORTS } from '@studio/core';
import { describeThrown } from '@studio/renderer-web';
import type { Annotation } from './annotations.js';
import { ApiError, isSha1 } from './arguments.js';
import {
  compareReviewDesigns,
  type Drawing,
  drawReviewDesign,
  type ReviewDesign,
  type ReviewSide,
  readReviewDesign,
} from './canvas.js';
import { type DesignCommit, designCommitsAt, undoAvailability } from './history-git.js';
import { extractDesign, type GitHead, type GitResult, gitHead, result } from './iteration-git.js';
import type { IterationRecord } from './iterations.js';
import { studioDirOf } from './session.js';

type HistoryPin = Pick<Annotation, 'id' | 'component' | 'variant' | 'type' | 'node' | 'comment'>;

export interface HistoryEntry {
  id: string;
  summary: string;
  date: string;
  outcome: 'accepted' | 'refused' | 'abandoned' | null;
  seconds: number | null;
  commit: string | null;
  kind: DesignCommit['kind'] | null;
  iteration: number | null;
  pins: HistoryPin[];
}

export interface HistorySource {
  iterations: readonly Readonly<IterationRecord>[];
  annotations: readonly (Annotation & { iteration: number | null })[];
}

type Undo =
  | { offered: false }
  | { offered: true; enabled: true }
  | { offered: true; enabled: false; reason: string };

type CachedDesign = { loaded: Promise<ReviewDesign>; users: number };

// Keep both sides of two commits warm while limiting worker memory on shared machines.
const MAX_DESIGNS = 4;
const MAX_STATES = 24;
const empty: ReviewDesign = { snapshot: null, files: {}, fonts: {} };

function gitValue<T>(result: GitResult<T>): T {
  if (result.ok) return result.value;
  throw new ApiError('git', result.error.message, 500);
}

export class History {
  private readonly dir: string;
  private readonly controller = new AbortController();
  private listing: (GitHead & { loaded: Promise<DesignCommit[] | undefined> }) | undefined;
  private readonly cache = new Map<string, CachedDesign>();
  private evicting: Promise<void> | undefined;
  private evictionFailure: { reason: unknown } | undefined;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly root: string) {
    this.dir = join(studioDirOf(root), 'history');
    // A previous studio may have exited during extraction.
    rmSync(this.dir, { recursive: true, force: true });
  }

  private async commits() {
    const read = async () => {
      this.controller.signal.throwIfAborted();
      return gitValue(await gitHead(this.root, this.controller));
    };
    for (;;) {
      const { head, branch } = await read();
      const matches = (candidate?: GitHead) =>
        candidate?.head === head && candidate.branch === branch;
      let listing = this.listing;
      if (!listing || !matches(listing)) {
        const loaded = result(() => designCommitsAt(this.root, head, this.controller)).then(
          // A log runs against the captured hash. Recheck HEAD before any waiter uses it.
          async (logged) => (matches(await read()) ? gitValue(logged) : undefined),
        );
        listing = { head, branch, loaded };
        this.listing = listing;
      }
      try {
        const commits = await listing.loaded;
        if (commits !== undefined && this.listing === listing) return commits;
      } catch (error) {
        if (this.listing === listing) this.listing = undefined;
        throw error;
      }
      if (this.listing === listing) this.listing = undefined;
    }
  }

  private async listed(id: string | null): Promise<DesignCommit> {
    // Resolve only exact hashes against the branch's list, even on a cache hit.
    if (isSha1(id)) {
      const commit = id.toLowerCase();
      const entry = (await this.commits()).find((entry) => entry.commit === commit);
      if (entry) return entry;
    }
    throw new ApiError('unknown-commit', 'Unknown design commit', 404);
  }

  async entries({ iterations, annotations }: HistorySource): Promise<{ entries: HistoryEntry[] }> {
    const commits = new Map((await this.commits()).map((entry) => [entry.commit, entry]));
    const entries: HistoryEntry[] = [];
    // The stable date sort below keeps iteration ids descending and Git's log order on ties.
    for (const record of [...iterations].sort((a, b) => b.id - a.id)) {
      const { id, outcome, summary, request, started, ready, ended, commit } = record;
      if (outcome !== 'accepted' && outcome !== 'refused' && outcome !== 'abandoned') continue;
      const listed = outcome === 'accepted' && commit ? commits.get(commit) : undefined;
      if (listed) commits.delete(listed.commit);
      entries.push({
        id: `iteration:${id}`,
        summary: summary ?? request,
        date: ended ?? started,
        outcome,
        seconds: ready === null ? null : (Date.parse(ready) - Date.parse(started)) / 1000,
        commit: listed?.commit ?? null,
        kind: listed?.kind ?? null,
        iteration: id,
        pins: listed
          ? []
          : annotations
              .filter((pin) => pin.iteration === id)
              .map(({ id, component, variant, type, node, comment }) => ({
                id,
                type,
                node,
                comment,
                ...(component !== undefined && { component }),
                ...(variant !== undefined && { variant }),
              })),
      });
    }
    for (const { commit, subject, date, kind } of commits.values()) {
      entries.push({
        id: `commit:${commit}`,
        summary: subject,
        date,
        outcome: null,
        seconds: null,
        commit,
        kind,
        iteration: null,
        pins: [],
      });
    }
    return { entries: entries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)) };
  }

  private async undo(commit: DesignCommit, iterationOpen: boolean): Promise<Undo> {
    const result = await undoAvailability(this.root, commit, { iterationOpen }, this.controller);
    if (!result.ok && result.error.code === 'not-undoable') return { offered: false };
    return { offered: true, ...gitValue(result) };
  }

  async detail(id: string | null, iterationOpen: boolean) {
    const target = await this.listed(id);
    const { commit, subject, date, parents } = target;
    const parent = parents[0] ?? null;
    const [before, after, undo] = await Promise.all([
      this.read(parent),
      this.read(commit),
      this.undo(target, iterationOpen),
    ]);
    const { states, viewports } = compareReviewDesigns(before, after);
    return {
      commit,
      subject,
      date,
      parent,
      states: states.slice(0, MAX_STATES),
      more: Math.max(0, states.length - MAX_STATES),
      viewports,
      undo,
    };
  }

  async draw(id: string, side: ReviewSide, item: string, url: URL, signal: AbortSignal) {
    try {
      const { commit, parents } = await this.listed(id);
      signal.throwIfAborted();
      const before = parents[0] ?? null;
      const [source, other] = side === 'before' ? [before, commit] : [commit, before];
      const viewport = url.searchParams.get('viewport') ?? '1280';
      // Look up extra viewports on the other side without holding a second cache slot.
      const fallback =
        source === null || STANDARD_VIEWPORTS.some(({ id }) => id === viewport)
          ? undefined
          : (await this.read(other).catch(() => undefined))?.model;
      signal.throwIfAborted();
      const drawing = await this.use(source, (design) => {
        signal.throwIfAborted();
        return drawReviewDesign(
          design,
          fallback,
          side,
          item,
          url,
          (path) => new URLSearchParams({ commit, side, path }),
        );
      });
      return signal.aborted ? undefined : drawing;
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ApiError && error.code === 'unknown-commit' ? 404 : 500;
      const html =
        status === 404 ? 'Unknown design commit' : `Could not draw: ${describeThrown(error)}`;
      return { status, html } satisfies Drawing;
    }
  }

  async font(id: string, side: ReviewSide, name: string) {
    const { commit, parents } = await this.listed(id);
    return this.use(side === 'before' ? (parents[0] ?? null) : commit, (design) =>
      own(design.fonts, name),
    );
  }

  private async load(commit: string): Promise<ReviewDesign> {
    const dir = join(this.dir, commit);
    const marker = join(dir, '.complete');
    const { signal } = this.controller;
    try {
      let snapshot = await readFile(marker, { encoding: 'utf8', signal }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
          return undefined;
        },
      );
      if (snapshot === undefined) {
        await rm(dir, { recursive: true, force: true });
        signal.throwIfAborted();
        await mkdir(dir, { recursive: true });
        snapshot = (await extractDesign(this.root, { commit }, dir, { signal })) ?? '';
        await writeFile(marker, snapshot, { signal });
      }
      signal.throwIfAborted();
      return readReviewDesign(dir, snapshot || null);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      this.cache.delete(commit);
      this.wake();
      throw error;
    }
  }

  private async acquire(commit: string): Promise<CachedDesign> {
    while (true) {
      this.controller.signal.throwIfAborted();
      if (this.evicting) {
        await this.evicting;
        continue;
      }
      const cached = this.cache.get(commit);
      if (cached) {
        this.cache.delete(commit);
        this.cache.set(commit, cached);
        cached.users++;
        return cached;
      }
      if (this.cache.size < MAX_DESIGNS) {
        const entry = { loaded: this.load(commit), users: 1 };
        this.cache.set(commit, entry);
        return entry;
      }
      // A render holds its slot until it settles. Only idle designs can be evicted.
      const idle = [...this.cache].find(([, entry]) => entry.users === 0);
      if (!idle) {
        await new Promise<void>((ready) => this.waiters.add(ready));
        continue;
      }
      const [sha, entry] = idle;
      this.evicting = (async () => {
        const design = await entry.loaded.catch(() => undefined);
        try {
          design?.worker?.close();
        } catch (reason) {
          this.evictionFailure ??= { reason };
        }
        // Shutdown retries cleanup of the whole cache directory.
        await rm(join(this.dir, sha), { recursive: true, force: true }).catch(() => undefined);
      })().finally(() => {
        this.cache.delete(sha);
        this.evicting = undefined;
      });
    }
  }

  private wake() {
    for (const ready of this.waiters) ready();
    this.waiters.clear();
  }

  private read(commit: string | null) {
    return this.use(commit, (design) => design);
  }

  private async use<T>(commit: string | null, run: (design: ReviewDesign) => T | Promise<T>) {
    if (commit === null) return run(empty);
    const entry = await this.acquire(commit);
    try {
      const design = await entry.loaded;
      this.controller.signal.throwIfAborted();
      return await run(design);
    } finally {
      entry.users--;
      this.wake();
    }
  }

  async close() {
    this.controller.abort();
    this.wake();
    await this.evicting;
    const closed = await Promise.allSettled(
      [...this.cache.values()].map(({ loaded }) =>
        loaded.then(
          (design) => design.worker?.close(),
          () => undefined,
        ),
      ),
    );
    this.cache.clear();
    await rm(this.dir, { recursive: true, force: true });
    if (this.evictionFailure) throw this.evictionFailure.reason;
    const failure = closed.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}
