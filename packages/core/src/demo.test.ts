import { expect, test } from 'vitest';
import { checkModel } from './index.js';
import { notesModel, seedCatalog } from './test-support.js';

test('the demo model checks clean', () => {
  const result = checkModel(notesModel());
  expect(result.fatal).toBeUndefined();
  expect(result.findings).toEqual([]);
});

const demo = notesModel();
const seed = seedCatalog();

test('the demo model uses the seed kit, icons, archetypes, patterns, layers and tokens as they are', () => {
  const owned = Object.keys(seed).filter((path) => path !== 'layout/app.json');
  for (const path of owned) {
    if (path === 'icons/index.json') continue;
    expect(demo[`design/${path}`], path).toBe(seed[path]);
  }
  // The demo adds its own entity icons to the index; the seed ones are unchanged.
  const index = JSON.parse(demo['design/icons/index.json'] as string);
  const seedIndex = JSON.parse(seed['icons/index.json'] as string);
  expect(index).toMatchObject(seedIndex);
  expect(Object.keys(index).filter((name) => !(name in seedIndex))).toEqual(['note', 'folder']);
  // Nothing of the seed catalog is missing from, or extra in, the demo's seed directories.
  const dirs = ['kit/', 'archetypes/', 'patterns/', 'tokens/'];
  const inDemo = Object.keys(demo)
    .map((path) => path.replace('design/', ''))
    .filter((path) => dirs.some((d) => path.startsWith(d)));
  expect(inDemo.sort()).toEqual(
    Object.keys(seed)
      .filter((p) => dirs.some((d) => p.startsWith(d)))
      .sort(),
  );
});

test('the demo model has a page per archetype and a use of each seed component', () => {
  const archetypes = Object.keys(seed)
    .filter((path) => path.startsWith('archetypes/'))
    .map((path) => path.slice('archetypes/'.length, -'.json'.length));
  expect(archetypes).toHaveLength(5);
  const pages = Object.entries(demo).filter(([path]) => path.startsWith('design/pages/'));
  expect(pages.map(([, text]) => JSON.parse(text).archetype).sort()).toEqual(
    [...archetypes].sort(),
  );

  const components = Object.keys(seed)
    .filter((path) => /^kit\/[A-Z][A-Za-z]*\.json$/.test(path))
    .map((path) => path.slice('kit/'.length, -'.json'.length));
  expect(components).toHaveLength(16);
  const used = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.type === 'string') used.add(record.type);
      Object.values(record).forEach(visit);
    }
  };
  for (const path of ['design/layout/app.json', 'design/entities.json']) {
    visit(JSON.parse(demo[path] as string));
  }
  for (const [, text] of pages) visit(JSON.parse(text));
  expect(components.filter((name) => !used.has(name))).toEqual([]);
});

test('the demo model has a typical, empty, long, many, sparse and i18n set for each entity', () => {
  for (const entity of ['folder', 'note']) {
    const sets = JSON.parse(demo[`design/data/${entity}.json`] as string) as Record<
      string,
      unknown[]
    >;
    expect(Object.keys(sets)).toEqual(['typical', 'empty', 'long', 'many', 'sparse', 'i18n']);
    expect(sets.many).toHaveLength(500);
  }
});
