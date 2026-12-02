import { dirname } from 'node:path';
import { callStudio } from './client.js';
import { assertUntrackedStore } from './store-guard.js';

/** The longest one `studio inbox --wait` waits: below a shell tool's own time limit. */
export const INBOX_WAIT_S = 90;

export interface InboxIo {
  studioDir: string;
  /** Wait for an event instead of answering at once. */
  wait: boolean;
  /** Test seam: seconds to wait. */
  waitSeconds?: number;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/**
 * `studio inbox [--wait]` (LIV §4): prints the first event not acknowledged as one JSON line, or
 * nothing when none came in time. Exit 2 when no studio answers.
 */
export async function runInbox(io: InboxIo): Promise<number> {
  try {
    await assertUntrackedStore(dirname(dirname(io.studioDir)), 'studio inbox');
  } catch (error) {
    io.stderr(`studio: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const seconds = io.wait ? (io.waitSeconds ?? INBOX_WAIT_S) : 0;
  const result = await callStudio(
    io.studioDir,
    `/agent/next?wait=${seconds}`,
    undefined,
    AbortSignal.timeout((seconds + 15) * 1000),
  );
  if (!result.ok) {
    io.stderr(`studio: ${result.error.message}\n`);
    return 2;
  }
  if (result.value !== undefined) io.stdout(`${JSON.stringify(result.value)}\n`);
  return 0;
}
