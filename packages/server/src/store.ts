import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';

/** An event as the art director receives it (LIV §4). */
export interface StudioEvent {
  id: number;
  kind:
    | 'message'
    | 'answer'
    | 'annotation'
    | 'checkpoint'
    | 'ping'
    | 'resume'
    | 'open'
    | 'iteration'
    | 'references-ready'
    | 'reference';
  at: string;
  iteration?: number;
  payload: Record<string, unknown>;
}

// Keep the queue number in the journal so a failed delivery marker cannot duplicate an event.
type JournalEvent = StudioEvent & { referenceNumber?: number };

/** One line of the chat: the owner's message, the art director's reply or question. */
export interface ChatItem {
  n: number;
  at: string;
  from: 'owner' | 'agent';
  kind: 'message' | 'reply' | 'ask';
  text: string;
  /** `ask` only. */
  options?: string[];
  annotation?: number;
  answer?: { text: string; at: string };
}

type Record_ =
  | { type: 'item'; item: ChatItem }
  | { type: 'answer'; n: number; text: string; at: string };

/** Opens a log without following a link and only when it is a regular file: studio never writes through one. */
export function openLog(file: string, flags: number): number {
  const fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stats = fstatSync(fd);
    if (stats.isFile()) return fd;
    throw Object.assign(new Error(`${file} is not a regular file`), {
      code: stats.isDirectory() ? 'EISDIR' : undefined,
      path: file,
    });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function appendLine(file: string, text: string): void {
  const fd = openLog(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
  try {
    const start = fstatSync(fd).size;
    const bytes = Buffer.from(text);
    let written = 0;
    try {
      while (written < bytes.length) {
        const count = writeSync(fd, bytes, written, bytes.length - written);
        if (count === 0) throw new Error(`could not append to ${file}`);
        written += count;
      }
    } catch (error) {
      // Studio holds the checkout lock and is the log's only writer.
      if (written > 0) ftruncateSync(fd, start);
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

export function readLines<T>(file: string, options?: { repairTail: boolean }): T[] {
  let text: string;
  try {
    const fd = openLog(file, constants.O_RDONLY);
    try {
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    // A log that exists and cannot be read must not restart the ids at 1.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  // A record cut short by a crash is ended, so the next one starts on its own line.
  if (options?.repairTail !== false && text !== '' && !text.endsWith('\n')) appendLine(file, '\n');
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // a line cut short by a crash: it never reached the art director either
    }
  }
  return out;
}

/**
 * The events, their acknowledgements and the chat, kept in `design/.studio/` as JSON lines:
 * `events.jsonl` (whole), `acks.jsonl` and `chat.jsonl`. Everything is read back at start.
 */
export class Store {
  readonly events: StudioEvent[];
  private readonly acked: Set<number>;
  readonly chat: ChatItem[] = [];
  private readonly eventsFile: string;
  private readonly acksFile: string;
  private readonly chatFile: string;
  private readonly publishedReferences = new Set<number>();
  private lastChatId = 0;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.eventsFile = join(dir, 'events.jsonl');
    this.acksFile = join(dir, 'acks.jsonl');
    this.chatFile = join(dir, 'chat.jsonl');
    this.events = readLines<JournalEvent>(this.eventsFile).map(({ referenceNumber, ...event }) => {
      if (event.kind === 'reference' && referenceNumber !== undefined) {
        this.publishedReferences.add(referenceNumber);
      }
      return event;
    });
    this.acked = new Set(readLines<{ id: number }>(this.acksFile).map((a) => a.id));
    for (const record of readLines<Record_>(this.chatFile)) {
      if (record.type === 'item') {
        this.chat.push(record.item);
        this.lastChatId = record.item.n;
      } else {
        const ask = this.chat.find((c) => c.n === record.n);
        if (ask && !ask.answer) ask.answer = { text: record.text, at: record.at };
      }
    }
    const scopedAsks = new Map(
      this.chat
        .filter((item) => item.kind === 'ask' && item.annotation !== undefined)
        .map((item) => [item.n, item]),
    );
    for (const event of this.events) {
      if (event.kind !== 'answer') continue;
      const { ask: id, annotation, answer } = event.payload;
      if (typeof id !== 'number' || typeof annotation !== 'number' || typeof answer !== 'string') {
        continue;
      }
      const ask = scopedAsks.get(id);
      if (ask && ask.annotation === annotation) ask.answer ??= { text: answer, at: event.at };
    }
  }

  private nextEventId(): number {
    return (this.events.at(-1)?.id ?? 0) + 1;
  }

  addEvent(
    kind: StudioEvent['kind'],
    payload: Record<string, unknown>,
    iteration?: number,
    referenceNumber?: number,
  ): StudioEvent {
    const event: StudioEvent = {
      id: this.nextEventId(),
      kind,
      at: new Date().toISOString(),
      ...(iteration === undefined ? {} : { iteration }),
      payload,
    };
    const record = referenceNumber === undefined ? event : { ...event, referenceNumber };
    appendLine(this.eventsFile, `${JSON.stringify(record)}\n`);
    this.events.push(event);
    if (referenceNumber !== undefined) this.publishedReferences.add(referenceNumber);
    return event;
  }

  hasReferenceEvent(n: number): boolean {
    return this.publishedReferences.has(n);
  }

  get maxReferenceNumber(): number {
    let max = 0;
    for (const n of this.publishedReferences) max = Math.max(max, n);
    return max;
  }

  has(id: number): boolean {
    return this.events.some((e) => e.id === id);
  }

  /** Records an acknowledgement; false when no event has this id. */
  ack(id: number): boolean {
    if (!this.has(id)) return false;
    if (!this.acked.has(id)) {
      appendLine(this.acksFile, `${JSON.stringify({ id, at: new Date().toISOString() })}\n`);
      this.acked.add(id);
    }
    return true;
  }

  isAcked(id: number): boolean {
    return this.acked.has(id);
  }

  /** The events not acknowledged, in id order. */
  pending(): StudioEvent[] {
    return this.events.filter((e) => !this.acked.has(e.id));
  }

  observeChatId(id: number): void {
    this.lastChatId = Math.max(this.lastChatId, id);
  }

  reserveChatId(): number {
    return ++this.lastChatId;
  }

  addChat(item: Omit<ChatItem, 'n' | 'at'>): ChatItem {
    const full: ChatItem = {
      n: this.reserveChatId(),
      at: new Date().toISOString(),
      ...item,
    };
    appendLine(this.chatFile, `${JSON.stringify({ type: 'item', item: full })}\n`);
    this.chat.push(full);
    return full;
  }

  /** Records the answer of a question; false when it is unknown or already answered. */
  answer(n: number, text: string): boolean {
    const ask = this.chat.find((c) => c.n === n && c.kind === 'ask');
    if (!ask || ask.answer) return false;
    const at = new Date().toISOString();
    appendLine(this.chatFile, `${JSON.stringify({ type: 'answer', n, text, at })}\n`);
    ask.answer = { text, at };
    return true;
  }
}
