/** What the studio server sends the page (LIV §3.1, §3.4). */
export interface ChatItem {
  n: number;
  at: string;
  from: 'owner' | 'agent';
  kind: 'message' | 'reply' | 'ask';
  text: string;
  options?: string[];
  annotation?: number;
  answer?: { text: string; at: string };
}

export type Revision = { head: string | null; dirty: boolean };

export interface AnnotationTarget {
  page: string | null;
  state: string | null;
  layout?: true;
  node: string;
  type: string;
  component?: string;
  variant?: Record<string, string>;
  entity?: string;
  record?: string;
  fixture?: 'typical' | 'long';
  width: number;
  theme: 'light' | 'dark';
}

export interface Annotation extends AnnotationTarget {
  id: number;
  revision: Revision;
  comment: string;
  queued: boolean;
  iteration: number | null;
}

export interface CheckpointArtifact {
  label: string;
  path: string;
  href?: string;
  choice?: number;
}

export type CheckpointAnswer =
  | { action: 'accept' }
  | { action: 'choose'; choice: number }
  | { action: 'refuse'; comment: string };

export interface CheckpointItem extends Omit<ChatItem, 'kind'> {
  kind: 'checkpoint';
  checkpoint: {
    id: number;
    iteration: number;
    step: 'IA' | 'Direction';
    active: boolean;
    artifacts: CheckpointArtifact[];
    answer?: CheckpointAnswer & { at: string };
  };
}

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

export interface Iteration {
  id: number;
  state: IterationState;
  request: string;
  snapshot: string | null;
  summary: string | null;
  started: string;
  ready: string | null;
  baselineMoved?: boolean;
  restored?: boolean;
  error?: { code: string; message: string };
  checkpoint?: { id: number; answer?: CheckpointAnswer };
  plan?: { level: string; targets: string[]; reason: string };
  activity?: {
    worker: string;
    file: string;
    state: 'running' | 'passed' | 'failed';
    at: string;
    errors?: number;
  }[];
}

export interface DirtyDesign {
  files: string[];
  canDiscard: boolean;
  iteration: null;
}

export interface Finding {
  check: string;
  severity: 'error' | 'warning';
  message: string;
  file: string;
  pointer?: string;
  line?: number;
  page?: string;
  state?: string;
  component?: string;
  width?: number;
  viewport?: string;
  theme?: 'light' | 'dark';
  fixture?: string;
  nodes?: string[];
}

export interface FindingsSnapshot {
  snapshot: string | null;
  outdated: boolean;
  findings: Finding[];
  noChange?: boolean;
  error?: string;
}

export type Side = 'before' | 'after';
export interface Review {
  snapshot: string | null;
  states: { id: string; label: string }[];
  viewports: Record<Side, ModelSnapshot['viewports']>;
}

export interface HistoryEntry {
  id: string;
  summary: string;
  date: string;
  outcome: 'accepted' | 'refused' | 'abandoned' | null;
  seconds: number | null;
  commit: string | null;
  kind: 'design' | 'revert' | null;
  iteration: number | null;
  pins: Pick<Annotation, 'id' | 'component' | 'variant' | 'type' | 'node' | 'comment'>[];
}

export type HistoryUndo =
  | { offered: false }
  | { offered: true; enabled: true }
  | { offered: true; enabled: false; reason: string };

export interface HistoryCommit {
  commit: string;
  subject: string;
  date: string;
  parent: string | null;
  states: { id: string; label: string; status: 'changed' | 'added' | 'removed' }[];
  more: number;
  viewports: Review['viewports'];
  undo: HistoryUndo;
}

export interface HistoryUndoError {
  code: string;
  message: string;
  files?: string[];
}

export interface ReferenceItem {
  id: string;
  title: string;
  app: string;
  platform: string | null;
  sourceUrl: string;
  image: string | null;
  error: string | null;
  queued: boolean;
}

export interface ReferenceSet {
  id: string;
  query: string;
  at: string;
  items: ReferenceItem[];
}

export interface ReferenceSelection {
  set: string;
  item: string;
}

export interface Snapshot {
  product: string;
  feature: string | null;
  branch: string | null;
  warnings: string[];
  agent: {
    state: 'none' | 'waiting' | 'connected' | 'ended';
    mode: 'channel' | 'inbox' | 'detached';
  };
  delivery: 'ok' | 'failing';
  chat: (ChatItem | CheckpointItem)[];
  annotations: Annotation[];
  annotationAsks: Record<number, ChatItem[]>;
  revision: Revision | null;
  iteration: Iteration | null;
  recentIterations: Iteration[];
  dirtyDesign: DirtyDesign | null;
  findings: FindingsSnapshot;
  references: ReferenceSet[];
}

export interface DesignEvent {
  version: number;
  items: string[] | 'all';
  errors: { file: string; message: string }[];
}

export interface ModelState {
  id: string;
  label: string;
  viewports: string[];
}

export interface ModelSnapshot {
  version: number;
  product: string | null;
  stage: string | null;
  tree: {
    features: { name: string; pages: { id: string; title: string; states: ModelState[] }[] }[];
    kit: { name: string; hasExamples: boolean }[];
    entities: { name: string; label: string }[];
    hasLayout: boolean;
  };
  viewports: Record<string, { width: number; height: number }>;
  errors: DesignEvent['errors'];
}

/** The wait before the nth retry of a dropped stream: 1, 2, 4 and 8 s, then every 10 s (LIV §3.8). */
export function retryDelay(attempt: number): number {
  return [1000, 2000, 4000, 8000][attempt] ?? 10_000;
}

/** Splits a server-sent events text into its complete messages; the rest is returned unread. */
export function parseSse(buffer: string): {
  messages: { event: string; data: string }[];
  rest: string;
} {
  const messages: { event: string; data: string }[] = [];
  let rest = buffer;
  for (;;) {
    const end = rest.indexOf('\n\n');
    if (end < 0) break;
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data.push(line.slice(6));
    }
    if (data.length > 0) messages.push({ event, data: data.join('\n') });
  }
  return { messages, rest };
}

export interface StreamHandlers {
  onSnapshot: (snapshot: Snapshot) => void;
  onOpen?: () => void;
  onDesign?: (event: DesignEvent) => void;
  onConnection: (connected: boolean) => void;
}

/**
 * Reads the server's event stream with `fetch`, and reconnects as LIV §3.8 says. Every
 * connection starts with a snapshot, which is how the page reloads its state. Returns a stop function.
 */
export function watchStudio(handlers: StreamHandlers, fetcher: typeof fetch = fetch): () => void {
  const stop = new AbortController();
  void (async () => {
    for (let attempt = 0; !stop.signal.aborted; ) {
      try {
        const res = await fetcher('/api/stream', { signal: stop.signal });
        if (!res.ok || !res.body) throw new Error(`stream answered ${res.status}`);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        let opened = false;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          const parsed = parseSse(buffer);
          buffer = parsed.rest;
          for (const message of parsed.messages) {
            if (message.event === 'snapshot') {
              attempt = 0;
              if (!opened) {
                opened = true;
                handlers.onConnection(true);
                handlers.onOpen?.();
              }
              handlers.onSnapshot(JSON.parse(message.data) as Snapshot);
            } else if (message.event === 'design') {
              handlers.onDesign?.(JSON.parse(message.data) as DesignEvent);
            }
          }
        }
      } catch {
        if (stop.signal.aborted) return;
      }
      if (stop.signal.aborted) return;
      handlers.onConnection(false);
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          stop.signal.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, retryDelay(attempt++));
        stop.signal.addEventListener('abort', wake, { once: true });
      });
    }
  })();
  return () => stop.abort();
}

/** A POST the studio accepts from the page: JSON, same origin (the browser adds `Origin`). */
export async function post(path: string, body: unknown): Promise<boolean> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Git and persistence failures have actionable messages in the response envelope. */
export async function postDecision(path: string, body: unknown): Promise<string | undefined> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    if (!res.ok) return result.error?.message ?? `Studio answered ${res.status}.`;
    if (result.applied === false) return 'This action is no longer available.';
  } catch {
    return 'Couldn’t confirm the action with studio.';
  }
}

export async function postHistoryUndo(
  commit: string,
): Promise<{ commit: string } | { error: HistoryUndoError }> {
  try {
    const res = await fetch('/api/history/undo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ commit }),
    });
    const result = await res.json().catch(() => undefined);
    if (res.ok && typeof result?.commit === 'string') return { commit: result.commit };
    return {
      error: result?.error ?? { code: 'response', message: `Studio answered ${res.status}.` },
    };
  } catch {
    return { error: { code: 'network', message: 'Couldn’t confirm the undo with studio.' } };
  }
}

export async function postReference({
  set,
  item,
  comment,
}: ReferenceSelection & { comment?: string }): Promise<
  { ok: true } | { gone: true } | { error: string }
> {
  const trimmed = comment?.trim();
  try {
    const res = await fetch('/api/reference', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set, item, ...(trimmed ? { comment: trimmed } : {}) }),
    });
    if (res.ok) return { ok: true };
    const result = await res.json().catch(() => undefined);
    if (res.status === 404 && result?.error?.code === 'unknown-reference') return { gone: true };
    return { error: result?.error?.message ?? `Studio answered ${res.status}.` };
  } catch {
    return { error: 'Couldn’t confirm the reference with studio.' };
  }
}
