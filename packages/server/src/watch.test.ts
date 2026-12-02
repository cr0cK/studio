import { EventEmitter } from 'node:events';
import type { WatchListener, watch } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { watchDesign } from './watch.js';

function watching() {
  vi.useFakeTimers();
  const close = vi.fn();
  let events = new EventEmitter();
  let listener: WatchListener<string> | undefined;
  const watchFs = vi.fn((_path, _options, cb: WatchListener<string>) => {
    listener = cb;
    events = new EventEmitter();
    return Object.assign(events, { close });
  });
  const change = vi.fn();
  const error = vi.fn();
  const handle = watchDesign('/repo/design', change, error, watchFs as unknown as typeof watch);
  return {
    ...handle,
    emit: (name: string | null) => listener?.('change', name),
    fail: (reason: Error) => events.emit('error', reason),
    closeWatcher: close,
    watchFs,
    change,
    error,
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

test.each(['close', 'error'])(
  '%s cancels pending reports and closes the watcher once',
  (action) => {
    const handle = watching();
    handle.emit('page.json');
    expect(vi.getTimerCount()).toBe(1);
    const error = new Error('watch failed');
    if (action === 'error') {
      handle.fail(error);
      expect(handle.error).toHaveBeenCalledExactlyOnceWith(error);
    }
    handle.close();
    handle.emit(null);
    expect(handle.closeWatcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(handle.change).not.toHaveBeenCalled();
  },
);
