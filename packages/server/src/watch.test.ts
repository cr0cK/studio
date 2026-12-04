import { EventEmitter } from 'node:events';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  type WatchListener,
  type watch,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { type WatchOptions, watchDesign } from './watch.js';

function watching(options?: WatchOptions & { failStarts?: number }) {
  vi.useFakeTimers();
  const closes: ReturnType<typeof vi.fn>[] = [];
  let events = new EventEmitter();
  let listener: WatchListener<string> | undefined;
  let remainingFailures = options?.failStarts ?? 0;
  const watchFs = vi.fn((_path, _options, cb: WatchListener<string>) => {
    if (remainingFailures > 0) {
      remainingFailures--;
      throw new Error('watch start failed');
    }
    listener = cb;
    events = new EventEmitter();
    const close = vi.fn();
    closes.push(close);
    return Object.assign(events, { close });
  });
  const change = vi.fn();
  const error = vi.fn();
  const onWrite = vi.fn();
  const handle = watchDesign(
    '/repo/design',
    change,
    error,
    watchFs as unknown as typeof watch,
    onWrite,
    options,
  );
  return {
    ...handle,
    emit: (name: string | null) => listener?.('change', name),
    fail: (reason: Error) => events.emit('error', reason),
    closeCount: () => closes.reduce((sum, fn) => sum + fn.mock.calls.length, 0),
    watchFs,
    change,
    error,
    onWrite,
  };
}

afterEach(() => vi.useRealTimers());

test('coalesces reports, ignores only top-level output folders, and reports ambiguous events', () => {
  const handle = watching();
  expect(handle.watchFs).toHaveBeenCalledWith(
    '/repo/design',
    { recursive: true },
    expect.any(Function),
  );
  handle.emit('pages/old.json');
  vi.advanceTimersByTime(75);
  handle.emit('pages/new.json');
  handle.emit('pages/new.json');
  handle.emit('pages/.studio/example.json');
  vi.advanceTimersByTime(80);
  for (const dir of ['.studio', '.export', '.render']) handle.emit(`${dir}/output.html`);
  vi.advanceTimersByTime(19);
  expect(handle.change).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(handle.change).toHaveBeenCalledExactlyOnceWith(
    new Set(['pages/old.json', 'pages/new.json', 'pages/.studio/example.json']),
  );
  handle.emit('layout/layout.json');
  handle.emit(null);
  vi.advanceTimersByTime(100);
  expect(handle.change).toHaveBeenLastCalledWith('all');
  handle.close();
});

test('close cancels pending reports and closes the watcher once', () => {
  const handle = watching();
  handle.emit('page.json');
  expect(vi.getTimerCount()).toBe(1);
  handle.close();
  handle.emit(null);
  expect(handle.closeCount()).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(handle.change).not.toHaveBeenCalled();
});

test('error closes the broken watcher, cancels pending debounced work, and recovers with backoff', () => {
  const onRecover = vi.fn();
  const handle = watching({ onRecover, retryDelaysMs: [250, 500] });
  handle.emit('page.json');
  const firstError = new Error('watch failed');
  handle.fail(firstError);
  expect(handle.error).toHaveBeenCalledExactlyOnceWith(firstError);
  expect(handle.closeCount()).toBe(1);
  expect(handle.change).not.toHaveBeenCalled();

  // First retry at 250 ms succeeds, fires onRecover and requests a full refresh.
  vi.advanceTimersByTime(249);
  expect(handle.watchFs).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(handle.watchFs).toHaveBeenCalledTimes(2);
  expect(onRecover).toHaveBeenCalledTimes(1);
  expect(handle.onWrite).toHaveBeenCalledTimes(2);
  expect(handle.change).toHaveBeenCalledExactlyOnceWith('all');
  expect(handle.onWrite.mock.invocationCallOrder[1]).toBeLessThan(
    handle.change.mock.invocationCallOrder[0] as number,
  );

  // Subsequent file events work on the new watcher.
  handle.emit('pages/next.json');
  vi.advanceTimersByTime(100);
  expect(handle.change).toHaveBeenLastCalledWith(new Set(['pages/next.json']));
  handle.close();
});

test('retries back off across repeated start failures and stop when closed', () => {
  const onRecover = vi.fn();
  const handle = watching({ onRecover, retryDelaysMs: [250, 500], failStarts: 2 });
  // Initial start failed -> 1st error reported, 250 ms retry scheduled.
  expect(handle.error).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(250);
  // First retry failed -> 2nd error reported, 500 ms retry scheduled.
  expect(handle.error).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(499);
  expect(handle.watchFs).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  // Third attempt succeeds.
  expect(handle.watchFs).toHaveBeenCalledTimes(3);
  expect(onRecover).toHaveBeenCalledTimes(1);
  expect(handle.change).toHaveBeenCalledExactlyOnceWith('all');

  // Closing while another retry is pending cancels the retry timer.
  handle.fail(new Error('transient'));
  handle.close();
  vi.advanceTimersByTime(1000);
  expect(handle.watchFs).toHaveBeenCalledTimes(3);
});

test('keeps retrying if probe fails even when watchFs itself does not throw', () => {
  const onRecover = vi.fn();
  let blocked = true;
  const handle = watching({
    onRecover,
    retryDelaysMs: [250],
    probe: () => {
      if (blocked) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  });
  expect(handle.error).toHaveBeenCalledTimes(1);
  expect(handle.watchFs).not.toHaveBeenCalled();
  expect(onRecover).not.toHaveBeenCalled();

  blocked = false;
  vi.advanceTimersByTime(250);
  expect(handle.watchFs).toHaveBeenCalledTimes(1);
  expect(onRecover).toHaveBeenCalledTimes(1);
  expect(handle.change).toHaveBeenCalledExactlyOnceWith('all');
  handle.close();
});

test('real fs.watch defers recovery while any directory, file, or symlink target under design is unreadable', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'studio-watch-'));
  const root = join(outer, 'design');
  const pages = join(root, 'pages');
  const studio = join(root, '.studio');
  const blocked = join(root, 'blocked.json');
  const linkedTarget = join(outer, 'private.json');
  mkdirSync(pages, { recursive: true });
  mkdirSync(studio);
  writeFileSync(blocked, '{}');
  writeFileSync(linkedTarget, '{}');
  symlinkSync(linkedTarget, join(root, 'linked.json'));
  let handle: ReturnType<typeof watchDesign> | undefined;
  try {
    chmodSync(pages, 0o000);
    chmodSync(studio, 0o000);
    chmodSync(blocked, 0o000);
    chmodSync(linkedTarget, 0o000);
    // Only enforce EACCES probe check when running as a non-root user that cannot bypass 000.
    if (process.getuid?.() !== 0) {
      const changes: unknown[] = [];
      const errors: Error[] = [];
      let recovered = 0;
      handle = watchDesign(
        root,
        (c) => changes.push(c),
        (e) => errors.push(e),
        undefined,
        undefined,
        {
          retryDelaysMs: [50],
          onRecover: () => {
            recovered++;
          },
        },
      );
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(recovered).toBe(0);

      // Unblocking pages/ alone must not recover while .studio/, blocked.json, or linkedTarget remain unreadable.
      chmodSync(pages, 0o755);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(recovered).toBe(0);

      chmodSync(studio, 0o755);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(recovered).toBe(0);

      chmodSync(blocked, 0o644);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(recovered).toBe(0);

      chmodSync(linkedTarget, 0o644);
      await vi.waitFor(() => expect(recovered).toBe(1), { timeout: 2000 });
      expect(changes).toContain('all');

      writeFileSync(join(pages, 'a.json'), '{}');
      await vi.waitFor(
        () => expect(changes.some((c) => c instanceof Set && c.has('pages/a.json'))).toBe(true),
        {
          timeout: 2000,
        },
      );
    }
  } finally {
    handle?.close();
    chmodSync(pages, 0o755);
    chmodSync(studio, 0o755);
    chmodSync(blocked, 0o644);
    chmodSync(linkedTarget, 0o644);
    rmSync(outer, { recursive: true, force: true });
  }
});

test('real fs.watch blocks recovery on ELOOP symlinks and allows directory symlinks with unreadable children', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'studio-watch-sym-'));
  const root = join(outer, 'design');
  const pages = join(root, 'pages');
  const loop = join(root, 'loop');
  const linkedDir = join(outer, 'linked-dir');
  const linkedChild = join(linkedDir, 'private');
  mkdirSync(pages, { recursive: true });
  mkdirSync(linkedDir);
  writeFileSync(linkedChild, '');
  symlinkSync(linkedDir, join(root, 'linked'));
  symlinkSync(loop, loop);
  let handle: ReturnType<typeof watchDesign> | undefined;
  try {
    chmodSync(linkedChild, 0o000);
    if (process.getuid?.() !== 0) {
      const errors: Error[] = [];
      let recovered = 0;
      handle = watchDesign(
        root,
        () => {},
        (e) => errors.push(e),
        undefined,
        undefined,
        {
          retryDelaysMs: [50],
          onRecover: () => {
            recovered++;
          },
        },
      );
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(recovered).toBe(0);

      // Removing the ELOOP symlink lets recovery succeed even though linkedChild is unreadable.
      rmSync(loop);
      await vi.waitFor(() => expect(recovered).toBe(1), { timeout: 2000 });
    }
  } finally {
    handle?.close();
    chmodSync(linkedChild, 0o644);
    rmSync(outer, { recursive: true, force: true });
  }
});
