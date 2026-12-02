import { join } from 'node:path';
import { ApiError } from './arguments.js';
import type { ReferenceItem } from './references.js';
import { appendLine, readLines } from './store.js';

type ReferencePayload = Pick<
  ReferenceItem,
  'title' | 'app' | 'platform' | 'sourceUrl' | 'image'
> & {
  set: string;
  item: string;
  comment?: string;
};

export type QueuedReference = ReferencePayload & { type: 'queued'; n: number; at: string };
type ReferenceRecord = QueuedReference | { type: 'delivered'; n: number; at: string };

export class ReferenceQueue {
  readonly pending = new Map<number, QueuedReference>();
  private readonly file: string;
  private lastNumber: number;

  constructor(dir: string, lastPublished: number) {
    this.file = join(dir, 'references.jsonl');
    this.lastNumber = lastPublished;
    for (const record of readLines<ReferenceRecord>(this.file)) {
      if (record.type === 'queued') {
        this.pending.set(record.n, record);
        this.lastNumber = Math.max(this.lastNumber, record.n);
      } else if (record.type === 'delivered') {
        this.pending.delete(record.n);
        this.lastNumber = Math.max(this.lastNumber, record.n);
      }
    }
  }

  add(payload: ReferencePayload): QueuedReference {
    const record = {
      type: 'queued' as const,
      n: this.lastNumber + 1,
      at: new Date().toISOString(),
      ...payload,
    };
    try {
      appendLine(this.file, `${JSON.stringify(record)}\n`);
    } catch (error) {
      throw new ApiError('log', `cannot save reference: ${String(error)}`, 500);
    }
    this.lastNumber = record.n;
    this.pending.set(record.n, record);
    return record;
  }

  markDelivered(n: number): void {
    appendLine(
      this.file,
      `${JSON.stringify({ type: 'delivered', n, at: new Date().toISOString() })}\n`,
    );
    this.pending.delete(n);
  }
}
