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

export interface Snapshot {
  product: string;
  branch: string | null;
  warnings: string[];
  agent: { state: 'none' | 'waiting' | 'connected' | 'ended'; mode: 'channel' | 'inbox' };
  delivery: 'ok' | 'failing';
  chat: ChatItem[];
  annotations: Annotation[];
  annotationAsks: Record<number, ChatItem[]>;
  revision: Revision | null;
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
