import { expect, test } from 'vitest';
import { checkModel, initFiles } from './index.js';
import { editJson, seedCatalog } from './test-support.js';

test('init gives a model that checks clean at stage ia', () => {
  const result = checkModel(initFiles(seedCatalog(), 'Acme'));
  expect(result.fatal).toBeUndefined();
  expect(result.findings).toEqual([]);
});

test('the seed catalog passes the kit checks', () => {
  const files = initFiles(seedCatalog(), 'Acme');
  for (const stage of ['kit', 'layout']) {
    const staged = editJson(files, 'design/studio.json', (j) => {
      j.stage = stage;
    });
    // A seed has no page, so no sample page: the one finding left is `sample`.
    const findings = checkModel(staged).findings.filter((f) => f.check !== 'sample');
    expect(findings, stage).toEqual([]);
  }
});

test('the kit checks do read the seed catalog', () => {
  const files = editJson(initFiles(seedCatalog(), 'Acme'), 'design/studio.json', (j) => {
    j.stage = 'kit';
  });
  const broken = editJson(files, 'design/kit/Button.json', (j) => {
    j.tokens.pop();
  });
  expect(checkModel(broken).findings.map((f) => f.check)).toContain('kit-tokens');
});
