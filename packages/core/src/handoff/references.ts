import type { Model } from '../model.js';

/** The viewports studio draws at (FND §3, HOF §6): id, width and height in logical pixels. */
export const STANDARD_VIEWPORTS: readonly { id: string; width: number; height: number }[] = [
  { id: '375', width: 375, height: 812 },
  { id: '768', width: 768, height: 1024 },
  { id: '1280', width: 1280, height: 800 },
];

/** The default `--max-diff` of `studio compare`, in percent of the pixels (HOF-P2's prototype). */
export const COMPARE_DEFAULT_MAX_DIFF = 5.1;

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** One reference of a bundle: a state, in a theme, at a viewport. */
export interface Reference {
  state: string;
  theme: Theme;
  viewport: string;
  width: number;
  height: number;
}

/** A reference with where it comes from, for the renderer. */
export interface PlannedReference extends Reference {
  page: string;
  stateIndex: number;
}

/** The files' name without extension: `<STATE>.<theme>.<viewport id>`. */
export const referenceName = (r: Pick<Reference, 'state' | 'theme' | 'viewport'>): string =>
  `${r.state}.${r.theme}.${r.viewport}`;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every state of a feature, in both themes, at `375`, `768`, `1280` and the extra viewports the
 * state lists (HOF §6), sorted by state, theme and viewport. A listed viewport the model does not
 * define is left out: `studio check` reports it.
 */
export function referencePlan(model: Model, feature: string): PlannedReference[] {
  const out: PlannedReference[] = [];
  for (const entry of model.pages) {
    if (entry.feature !== feature) continue;
    entry.page.states.forEach((state, stateIndex) => {
      const sizes = new Map<string, { width: number; height: number }>(
        STANDARD_VIEWPORTS.map((v) => [v.id, v]),
      );
      for (const name of state.viewports ?? []) {
        const extra = model.studio?.viewports[name];
        if (extra && !sizes.has(name)) sizes.set(name, extra);
      }
      for (const [viewport, size] of sizes) {
        for (const theme of THEMES) {
          out.push({
            state: state.id,
            theme,
            viewport,
            width: size.width,
            height: size.height,
            page: entry.id,
            stateIndex,
          });
        }
      }
    });
  }
  return out.sort(
    (a, b) =>
      compare(a.state, b.state) || compare(a.theme, b.theme) || compare(a.viewport, b.viewport),
  );
}

/** `reference/manifest.json`: the list of every reference. */
export function referenceManifest(plan: readonly Reference[]): string {
  const list = plan.map(({ state, theme, viewport, width, height }) => ({
    state,
    theme,
    viewport,
    width,
    height,
  }));
  return `${JSON.stringify(list, null, 2)}\n`;
}

const escapeHtml = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** `reference/index.html`: the contact sheet, each state with its references. */
export function referenceSheet(
  product: string,
  locale: string,
  feature: string,
  plan: readonly Reference[],
  /** The label of each state, by id. */
  labels: Readonly<Record<string, string>>,
): string {
  const states = new Map<string, Reference[]>();
  for (const r of plan) states.set(r.state, [...(states.get(r.state) ?? []), r]);
  const title = `${product} ${feature}: references`;
  const body = [...states].map(([state, list]) => {
    const figures = list.map((r) => {
      const name = escapeHtml(referenceName(r));
      return `<figure><a href="${name}.html"><img src="${name}.png" alt="${escapeHtml(`${state} ${r.theme} ${r.viewport}`)}" loading="lazy"></a><figcaption>${escapeHtml(`${r.viewport}, ${r.theme}`)}</figcaption></figure>`;
    });
    const label = labels[state];
    return `<article>\n<h2>${escapeHtml(state)}${label ? ` <small>${escapeHtml(label)}</small>` : ''}</h2>\n<div class="row">\n${figures.join('\n')}\n</div>\n</article>`;
  });
  return `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
body { font: 14px/1.4 system-ui, sans-serif; margin: 24px; background: #f4f4f6; color: #16161a; }
h1, h2 { margin: 24px 0 8px; }
small { font-weight: normal; color: #55555f; }
.row { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
figure { margin: 0; }
img { display: block; max-width: 320px; max-height: 480px; object-fit: contain; object-position: top left; background: #fff; border: 1px solid #c9c9d1; }
figcaption { color: #55555f; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${body.join('\n')}
</body>
</html>
`;
}
