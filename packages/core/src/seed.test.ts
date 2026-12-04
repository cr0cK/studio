import { expect, test } from 'vitest';
import { checkModel, initFiles } from './index.js';
import { editJson, seedCatalog } from './test-support.js';

const seedFontWarnings = ['display', 'code'].map((role) =>
  expect.objectContaining({
    check: 'asset',
    severity: 'warning',
    file: 'design/tokens/type.json',
    pointer: `/type/${role}/$value/fontFamily`,
  }),
);

test('init gives an ia model whose only findings are font warnings', () => {
  const result = checkModel(initFiles(seedCatalog(), 'Acme'));
  expect(result.fatal).toBeUndefined();
  expect(result.findings).toEqual(seedFontWarnings);
});

test('the seed catalog passes the kit checks', () => {
  const files = initFiles(seedCatalog(), 'Acme');
  for (const stage of ['kit', 'layout']) {
    const staged = editJson(files, 'design/studio.json', (j) => {
      j.stage = stage;
    });
    // The sample check needs a page. The seed includes no pages.
    const findings = checkModel(staged).findings.filter((f) => f.check !== 'sample');
    expect(findings, stage).toEqual(seedFontWarnings);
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
