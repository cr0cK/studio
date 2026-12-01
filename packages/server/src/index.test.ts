import { expect, test } from 'vitest';
import { DEFAULT_PORT, serverUrl } from './index';

test('builds the local url', () => {
  expect(serverUrl()).toBe(`http://localhost:${DEFAULT_PORT}`);
});
