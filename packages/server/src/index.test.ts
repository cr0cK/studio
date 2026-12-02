import { expect, test } from 'vitest';
import { PORT_FIRST, PORT_LAST, serverUrl } from './index';

test('the studio ports, and the url with and without the token', () => {
  expect([PORT_FIRST, PORT_LAST]).toEqual([4600, 4619]);
  expect(serverUrl(4601)).toBe('http://127.0.0.1:4601/');
  expect(serverUrl(4601, 'abc')).toBe('http://127.0.0.1:4601/?t=abc');
});
