import { expect, test } from 'vitest';
import { checkModel } from './index.js';
import { notesModel } from './test-support.js';

test('the demo model checks clean', () => {
  const result = checkModel(notesModel());
  expect(result.fatal).toBeUndefined();
  expect(result.findings).toEqual([]);
});
