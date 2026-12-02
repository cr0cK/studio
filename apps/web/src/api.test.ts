import { expect, test, vi } from 'vitest';
import { parseSse, retryDelay, watchStudio } from './api';

test('retries after 1, 2, 4 and 8 s, then every 10 s', () => {
  expect([0, 1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([
    1000, 2000, 4000, 8000, 10_000, 10_000, 10_000,
  ]);
});

test('parses complete server-sent messages and keeps the rest', () => {
  const parsed = parseSse(': open\n\nevent: snapshot\ndata: {"a":1}\n\nevent: sna');
  expect(parsed.messages).toEqual([{ event: 'snapshot', data: '{"a":1}' }]);
  expect(parsed.rest).toBe('event: sna');
});

test('delivers design updates and opens each reconnected snapshot stream once', async () => {
  const snapshot = { product: 'Notes' };
  const update = { version: 3, items: ['kit:Button'], errors: [] };
  const snapshots = vi.fn();
  const designs = vi.fn();
  const onOpen = vi.fn();
  const connections = vi.fn();
  const fetcher = vi.fn<typeof fetch>();
  const first =
    `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` +
    `event: design\ndata: ${JSON.stringify(update)}\n\n` +
    `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
  fetcher.mockResolvedValueOnce(new Response(first));
  fetcher.mockResolvedValueOnce(new Response(first));
  vi.useFakeTimers();
  const stop = watchStudio(
    { onSnapshot: snapshots, onOpen, onDesign: designs, onConnection: connections },
    fetcher,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots.mock.calls).toEqual([[snapshot], [snapshot]]);
    expect(designs).toHaveBeenCalledExactlyOnceWith(update);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(connections.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(connections.mock.calls).toEqual([[true], [false], [true], [false]]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
