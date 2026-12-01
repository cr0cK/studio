import { expect, test } from 'vitest';
import { tokenSchema } from './index';

test('accepts a DTCG color token', () => {
  expect(tokenSchema.safeParse({ $type: 'color', $value: '#ff0000' }).success).toBe(true);
});

test('rejects a token without a value', () => {
  expect(tokenSchema.safeParse({ $type: 'color' }).success).toBe(false);
});
