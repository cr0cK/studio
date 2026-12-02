import type { Model, PageEntry } from './model.js';

/** The id of the page the layout is drawn around at stage `layout` (FND §4.4). */
export const LAYOUT_PAGE_ID = 'layout';

/** An empty `settings` page titled with the product's name: the layout's own page. */
export function layoutPage(model: Model): PageEntry {
  return {
    id: LAYOUT_PAGE_ID,
    feature: LAYOUT_PAGE_ID,
    file: 'design/layout/app.json',
    page: {
      id: LAYOUT_PAGE_ID,
      archetype: 'settings',
      title: model.studio?.product ?? '',
      route: '/',
      data: {},
      tree: { groups: [] },
      states: [{ id: 'LAYOUT', label: 'Layout', data: {} }],
      provenance: { source: 'hand' },
    },
  };
}
