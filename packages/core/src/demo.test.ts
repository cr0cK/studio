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

const COMPONENTS = [
  'AppBar',
  'Banner',
  'Button',
  'Card',
  'Chip',
  'Dialog',
  'IconButton',
  'ListItem',
  'Menu',
  'NavBar',
  'Progress',
  'Sheet',
  'Status',
  'Switch',
  'TextField',
  'Toast',
];
const ARCHETYPES = ['auth', 'dashboard', 'form', 'list-detail', 'settings'];

test('the seed has exactly the 16 components and 5 archetypes of the spec', () => {
  const names = (dir: string) =>
    Object.keys(seed)
      .filter((path) => new RegExp(`^${dir}/[^/]+\\.json$`).test(path))
      .map((path) => path.slice(dir.length + 1, -'.json'.length))
      .sort();
  expect(names('kit')).toEqual(COMPONENTS);
  expect(names('archetypes')).toEqual(ARCHETYPES);
  // The demo's navigation bar goes where the layout's navigation goes.
  const layout = JSON.parse(demo['design/layout/app.json'] as string);
  const items = layout.zones.footer[0].slots.items.map(
    (i: { props: { onPress: { to: string } } }) => i.props.onPress.to,
  );
  expect(items).toEqual(layout.navigation.map((n: { to: string }) => n.to));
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

test('the seed catalog has the six decision tables and one pattern per component', () => {
  for (const family of [
    'overlays',
    'feedback',
    'navigation',
    'forms',
    'data-display',
    'empty-states',
  ]) {
    expect(seed[`patterns/${family}.md`], family).toMatch(/^\| .* \|\n\| [-| ]+ \|\n\| /m);
  }
  const components = Object.keys(seed)
    .filter((path) => /^kit\/[A-Z][A-Za-z]*\.json$/.test(path))
    .map((path) => path.slice('kit/'.length, -'.json'.length));
  for (const name of components) {
    const file = `patterns/${name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}.md`;
    expect(seed[file], file).toMatch(new RegExp(`^component: ${name}$`, 'm'));
  }
});

test('the placeholder tokens carry their provenance', () => {
  const files = Object.keys(seed).filter((path) => /^tokens\/.*\.json$/.test(path));
  expect(files).toHaveLength(8);
  for (const path of files) {
    const file = JSON.parse(seed[path] as string) as Record<string, { $extensions?: unknown }>;
    for (const [group, value] of Object.entries(file)) {
      expect(value.$extensions, `${path} ${group}`).toEqual({
        studio: { provenance: { source: 'seed' } },
      });
    }
  }
});
