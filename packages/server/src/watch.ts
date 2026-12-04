import {
  accessSync,
  constants,
  type FSWatcher,
  readdirSync,
  statSync,
  type WatchListener,
  watch,
} from 'node:fs';
import { join } from 'node:path';

const OUTPUT_DIRS = new Set(['.studio', '.render', '.export']);
const DEFAULT_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 5000] as const;

function probeDesignTree(design: string): void {
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isSymbolicLink()) {
        try {
          statSync(full);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        accessSync(full, constants.R_OK);
      } else {
        accessSync(full, constants.R_OK);
      }
    }
  };
  walk(design);
}

export type DesignChange = ReadonlySet<string> | 'all';

export interface WatchOptions {
  /** Called when a new watcher starts cleanly after an `fs.watch` failure. */
  onRecover?: () => void;
  /** Backoff schedule for re-creating the watcher after an error; empty disables retries. */
  retryDelaysMs?: readonly number[];
  /** Verifies `design/` is readable before treating a new watcher as healthy. */
  probe?: () => void;
}

/** Coalesce bursts, including an editor's temporary file and rename, into one model read. */
export function watchDesign(
  design: string,
  onChange: (change: DesignChange) => void,
  onError: (error: Error) => void,
  watchFs = watch,
  onWrite?: () => void,
  options?: WatchOptions,
): { close(): void } {
  const files = new Set<string>();
  const retryDelays = options?.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  // On Linux, recursive fs.watch can return a silent watcher for missing or unreadable paths.
  const probe =
    options?.probe ??
    (watchFs === watch
      ? () => {
          probeDesignTree(design);
        }
      : () => {});
  let ambiguous = false;
  let timer: NodeJS.Timeout | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  let attempt = 0;
  let closed = false;

  const clearPending = () => {
    clearTimeout(timer);
    timer = undefined;
    files.clear();
    ambiguous = false;
  };
  const closeWatcher = () => {
    const current = watcher;
    watcher = undefined;
    current?.close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearPending();
    clearTimeout(retryTimer);
    retryTimer = undefined;
    closeWatcher();
  };
  const scheduleRetry = () => {
    if (closed || retryDelays.length === 0 || retryTimer) return;
    const delay = retryDelays[Math.min(attempt++, retryDelays.length - 1)] ?? 250;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (closed) return;
      try {
        watcher = start();
      } catch (error) {
        failed(error as Error);
        return;
      }
      attempt = 0;
      options?.onRecover?.();
      onWrite?.();
      onChange('all');
    }, delay);
  };
  const failed = (error: Error) => {
    if (closed) return;
    clearPending();
    closeWatcher();
    onError(error);
    scheduleRetry();
  };
  const report: WatchListener<string> = (_event, file) => {
    if (closed) return;
    if (file) {
      const relative = file.replaceAll('\\', '/');
      if (OUTPUT_DIRS.has(relative.split('/')[0] ?? '')) return;
      files.add(relative);
    } else ambiguous = true;
    onWrite?.();
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const change = ambiguous ? 'all' : new Set(files);
      files.clear();
      ambiguous = false;
      if (process.platform === 'linux') {
        // On Linux the recursive watcher follows file inodes. An atomic replacement can leave
        // the path registered to the old inode and be reported as a change. Re-arm before
        // reading the new snapshot so the next save or deletion is also visible.
        try {
          const next = start();
          watcher?.close();
          watcher = next;
        } catch (error) {
          failed(error as Error);
          return;
        }
      }
      onChange(change);
    }, 100);
  };
  function start(): FSWatcher {
    probe();
    return watchFs(design, { recursive: true }, report).on('error', failed);
  }
  try {
    watcher = start();
  } catch (error) {
    failed(error as Error);
  }
  return { close };
}
