import { expect, test } from 'vitest';
import { HELP } from './index';

test('help lists init and up', () => {
  expect(HELP).toContain('init');
  expect(HELP).toContain('up');
});
