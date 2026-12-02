import { type FSWatcher, type WatchListener, watch } from 'node:fs';

const OUTPUT_DIRS = new Set(['.studio', '.render', '.export']);
export type DesignChange = ReadonlySet<string> | 'all';

/** Coalesce bursts, including an editor's temporary file and rename, into one model read. */
export function watchDesign(
  design: string,
  onChange: (change: DesignChange) => void,
  onError: (error: Error) => void,
  watchFs = watch,
  onWrite?: () => void,
): { close(): void } {
  const files = new Set<string>();
  let ambiguous = false;
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    files.clear();
    watcher.close();
  };
  const failed = (error: Error) => {
    if (closed) return;
    close();
    onError(error);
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
          watcher.close();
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
    return watchFs(design, { recursive: true }, report).on('error', failed);
  }
  watcher = start();
  return { close };
}
