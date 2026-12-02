import { expect, test } from 'vitest';
import { parseSse, retryDelay } from './api';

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
