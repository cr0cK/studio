import type { Model, PageEntry } from '../model.js';
import { own } from '../own.js';
import { SIZE_CLASSES } from '../schema/common.js';
import { FLUTTER_CAPTURE, SWIFT_CAPTURE, WEB_CAPTURE } from './capture.js';
import { type Closure, pageClosure } from './closure.js';
import {
  COMPARE_DEFAULT_MAX_DIFF,
  type Reference,
  referenceName,
  STANDARD_VIEWPORTS,
} from './references.js';

/** One measure of the renderer, per size class (`@studio/renderer-web`'s `shellMeasures`). */
export interface MeasureRow {
  name: string;
  compact: string;
  medium: string;
  expanded: string;
}

/** A font the type roles use, with its file in the bundle. */
export interface FontUse {
  family: string;
  weight: number;
  /** Bundle path, such as `tokens/fonts/Inter/Inter-Regular.ttf`. */
  file: string;
}

export interface HandoffInput {
  model: Model;
  feature: string;
  closure: Closure;
  measures: readonly MeasureRow[];
  fonts: readonly FontUse[];
  /** Every reference of the bundle (HOF §6). */
  references: readonly Reference[];
}

const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ');
const table = (head: string[], rows: string[][]): string =>
  [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
  ].join('\n');
const code = (text: string): string => `\`${text}\``;

// ---- DESIGN.md decisions ----------------------------------------------------------------------

export interface Decision {
  /** The bullet as written, struck through or not. */
  text: string;
  struck: boolean;
  tags: { kind: string; value: string }[];
}

/** The bullets of the `## Decisions` section of `DESIGN.md` (FND §2.2). */
export function decisionsOf(designMd: string): Decision[] {
  const lines = designMd.split('\n');
  const start = lines.findIndex((l) => /^##\s+Decisions\s*$/.test(l));
  if (start < 0) return [];
  const out: Decision[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    if (!line.startsWith('- ')) continue;
    const tags = [...line.matchAll(/\[(page|state|component|entity|token):([^\]]+)\]/g)].map(
      (m) => ({ kind: m[1] as string, value: m[2] as string }),
    );
    out.push({ text: line, struck: line.startsWith('- ~~'), tags });
  }
  return out;
}

// ---- the page intents -------------------------------------------------------------------------

function flagText(flags: Record<string, string | boolean> | undefined): string {
  const entries = Object.entries(flags ?? {});
  return entries.length === 0 ? '-' : entries.map(([k, v]) => `${k}=${v}`).join(', ');
}

/** `pages/<page>.md` (HOF §3): the page's title, route, archetype, intent, data, states, parts. */
export function pageMarkdown(
  model: Model,
  entry: PageEntry,
  designMd: string,
  held: Closure,
): string {
  const { page } = entry;
  const used = pageClosure(model, entry).components;
  const stateIds = new Set(page.states.map((s) => s.id));
  const decisions = decisionsOf(designMd).filter(
    (d) =>
      !d.struck &&
      d.tags.some(
        (t) =>
          (t.kind === 'page' && t.value === page.id) ||
          (t.kind === 'state' && stateIds.has(t.value)) ||
          (t.kind === 'component' && used.includes(t.value)),
      ),
  );
  const out: string[] = [`# ${page.title}`, ''];
  out.push(
    `Page ${code(page.id)} of the feature ${code(entry.feature)}. Route ${code(page.route)}, archetype ${code(page.archetype)}.`,
    '',
    '## Intent',
    '',
  );
  if (page.intent) {
    out.push(page.intent.summary, '');
    if (page.intent.patterns.length > 0) {
      out.push(
        table(
          ['Pattern', 'Why it was chosen'],
          page.intent.patterns.map((p) => [
            held.patterns.includes(`${p.pattern}.md`)
              ? `[${p.pattern}](../patterns/${p.pattern}.md)`
              : p.pattern,
            p.why,
          ]),
        ),
        '',
      );
    }
  } else out.push('The page states no intent.', '');
  out.push('## Data bindings', '');
  const bindings = Object.entries(page.data);
  out.push(
    bindings.length === 0
      ? 'The page binds no data.'
      : table(
          ['Binding', 'Entity', 'Cardinality', 'Local'],
          bindings.map(([name, b]) => [
            code(name),
            code(b.entity),
            b.cardinality,
            b.local ? 'yes' : 'no',
          ]),
        ),
    '',
    '## States',
    '',
    table(
      ['State', 'Label', 'Data', 'Flags', 'Overlays'],
      page.states.map((s) => {
        const overlays =
          s.overlay === undefined ? [] : Array.isArray(s.overlay) ? s.overlay : [s.overlay];
        return [
          code(s.id),
          s.label,
          Object.entries(s.data)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ') || '-',
          flagText(s.flags),
          overlays.map((o) => o.type).join(', ') || '-',
        ];
      }),
    ),
    '',
    '## Components',
    '',
    used.length === 0
      ? 'The page uses no kit component.'
      : used.map((c) => `- ${code(c)} (${`[contract](../kit/${c}.json)`})`).join('\n'),
    '',
    '## Decisions',
    '',
    decisions.length === 0
      ? 'No decision names this page, its states or its components.'
      : decisions.map((d) => d.text).join('\n'),
    '',
  );
  return out.join('\n');
}

// ---- HANDOFF.md -------------------------------------------------------------------------------

/** How each layer is implemented, by layer name. */
const LAYER_HINTS: Record<string, [string, string, string]> = {
  base: ['the page', 'the page', 'the page'],
  sticky: [
    'a pinned bar (`SliverAppBar`, `Stack` with `Positioned`)',
    '`safeAreaInset`, a pinned `ToolbarItem`',
    '`position: sticky`',
  ],
  popover: [
    '`OverlayPortal` or `MenuAnchor`, no scrim',
    '`popover`, `Menu`',
    'an absolutely positioned element, no scrim',
  ],
  drawer: [
    '`showModalBottomSheet`, or `Drawer` at expanded',
    '`sheet` with detents, or a sidebar at expanded',
    'a fixed panel with a scrim',
  ],
  modal: [
    '`showDialog`, a `Dialog` route',
    '`sheet` or `fullScreenCover`, an alert for a `Dialog`',
    '`role="dialog"` with `aria-modal="true"`, and a scrim',
  ],
  toast: [
    '`ScaffoldMessenger` or an `Overlay` entry',
    'an overlay at the bottom, announced to VoiceOver',
    'an element with `role="status"`',
  ],
  tooltip: ['`Tooltip`', '`help`, an accessibility hint', '`title`, `aria-describedby`'],
};

const VIEWPORTS: [string, number, number][] = STANDARD_VIEWPORTS.map((v) => [
  v.id,
  v.width,
  v.height,
]);

/** `HANDOFF.md` (HOF §3). */
export function handoffMarkdown(input: HandoffInput): string {
  const { model, feature, closure, measures, fonts, references } = input;
  const product = model.studio?.product ?? '';
  const minTarget = model.studio?.minTarget ?? 44;
  const more = model.studio?.copy.more ?? 'More';
  const out: string[] = [];
  const add = (...lines: string[]) => out.push(...lines);

  add(
    `# Handoff: ${feature} (${product})`,
    '',
    'Generated by `studio export`. Implement the feature from this bundle alone. The reference is the design model, and the pages are its state machines.',
    '',
    '## How to read the bundle',
    '',
    table(
      ['Path', 'What it is'],
      [
        ['`HANDOFF.md`', 'This file: the entry point.'],
        [
          '`bundle.json`',
          'The feature, the studio version, the commit the bundle was exported from, and whether `design/` differed from it.',
        ],
        [
          '`model.json`',
          'The product, its locale, the minimum touch target, the extra viewports and the studio copy.',
        ],
        [
          '`tokens/source/`',
          'The design tokens, in the DTCG format, as the design model holds them. Read them for values.',
        ],
        [
          '`tokens/tokens.css`, `tokens/tokens.dart`, `tokens/Tokens.swift`',
          'The same tokens, generated for the web, Flutter and SwiftUI. Use these files, never retype a value.',
        ],
        ['`tokens/fonts/`', 'The font files the type roles use, with their licenses.'],
        [
          '`icons/`',
          'The icons the feature draws, as SVG on a 24 by 24 grid, drawn with `currentColor`.',
        ],
        [
          '`kit/<Name>.json`',
          'The contract of each component the feature uses: variants, states, slots, props, adaptation. A slot lists in `accepts` only the names this bundle holds.',
        ],
        [
          '`kit/web/`',
          'The web implementation of those components, as a reference of their structure.',
        ],
        [
          '`patterns/`',
          'How and when to use each component, and the decision tables of each family.',
        ],
        [
          '`archetypes/`, `layers.json`, `layout/`',
          'The page models, the layer stack and the app skeleton with its navigation.',
        ],
        [
          '`entities.json`, `data/`',
          'The business objects with their views, and their fixture sets: `typical`, and each set a state names.',
        ],
        ['`pages/<page>.json`', 'The tree and the states of a page.'],
        [
          '`pages/<page>.md`',
          'What the page is for, its data, its states, its components and the decisions about them.',
        ],
        [
          '`flows.json`',
          'The navigation graph: every state, and every action that leads from one to another.',
        ],
        ['`DESIGN.md`', 'The intent of the design, and its decisions.'],
      ],
    ),
    '',
    '## Implementation order',
    '',
    '1. **Tokens.** Add `tokens/tokens.css`, `tokens/tokens.dart` or `tokens/Tokens.swift` to the project, with the fonts of `tokens/fonts/`. Nothing below uses a literal color, length or font.',
    '2. **Primitives.** Implement the primitives of the next section once.',
    '3. **Kit.** Implement each component of `kit/`, from its contract. `kit/web/` shows its structure on the web.',
    '4. **Layout.** Implement `layout/app.json`: its zones, its navigation, and where the page goes.',
    '5. **Pages.** Implement each page of `pages/`, with its states.',
    '',
    '## Primitives and layers',
    '',
    'Every node of a page, of the layout and of an entity view is a primitive or a kit component. A node holds no raw length, color or position: spacing is a `space` token.',
    '',
    table(
      ['Primitive', 'Flutter', 'SwiftUI', 'Web'],
      [
        ['`Stack`', '`Column`', '`VStack`', 'a flex column'],
        [
          '`Inline`, with `wrap`',
          '`Wrap`',
          'a wrapping `Layout`: children are placed left to right, wrapping when the next one does not fit, with the gap on both axes',
          'a flex row with `flex-wrap: wrap`',
        ],
        ['`Inline`, without `wrap`', '`Row`', '`HStack`', 'a flex row'],
        [
          '`Grid`',
          'columns of at least `minColumn`, as many as fit, of equal width',
          'the same, with a `LazyVGrid` of adaptive items',
          'the same, with `grid-template-columns: repeat(auto-fill, minmax(min(100%, <minColumn>), 1fr))`',
        ],
        [
          '`Section`',
          'a heading at its depth, then its children',
          'the same',
          'a `section` with a heading at its depth: `h2` for a top-level one, one level deeper for each nesting',
        ],
        [
          '`Text`',
          'a `Text` with the type role of the `role` prop',
          'the same',
          'a paragraph of that type role',
        ],
        [
          '`Icon`',
          'the SVG of `icons/`, sized by its type role or its component',
          'the same',
          'the SVG of `icons/` inline, sized the same',
        ],
        [
          '`Entity`, `Collection`',
          'the view of the entity (`entities.json`), once per record',
          'the same',
          'the same',
        ],
        ['`Slot` (layout only)', 'where the page goes', 'the same', 'the same'],
      ],
    ),
    '',
    'An `Inline` aligns its children to the center by default; a `Stack` stretches them. A `Collection` with `groupBy` draws one section per value of the key, titled with the `header` view of the record the key points to, or untitled when there is none. A node under a `when` is drawn only when every entry holds: a flag equals a value, or a binding `@<name>` is in the set the state gives it.',
    '',
    'Each layer of `layers.json` stacks over the ones it may open over, by layer and never by a free z-index:',
    '',
    table(
      ['Layer', 'Elevation', 'Scrim', 'Focus trap', 'Opens over', 'Flutter', 'SwiftUI', 'Web'],
      (model.layers?.layers ?? []).map((l) => {
        const hint = LAYER_HINTS[l.name] ?? ['', '', ''];
        return [
          code(l.name),
          l.elevation === null ? '-' : code(l.elevation),
          l.scrim ? 'yes' : 'no',
          l.focusTrap ? 'yes' : 'no',
          l.over.map(code).join(', ') || '-',
          hint[0],
          hint[1],
          hint[2],
        ];
      }),
    ),
    '',
    '## Tokens',
    '',
    'Names follow the path of the token without its first segment, in lower camel case: `color.on-surface` is `onSurface` and `size.icon.md` is `iconMd`. A name that starts with a digit takes the initial of the first segment (`space.4` is `s4`), and a name that is a keyword of Dart or Swift ends with `_`. The classes are `StudioColors`, `StudioSpace`, `StudioSize`, `StudioRadius`, `StudioElevation` and `StudioType`, each with the light and dark instances where the values differ by theme. `tokens.css` holds the light theme on `:root` and the dark one on `[data-theme="dark"]`.',
    '',
    'The size classes are not a token class: compact is a width under 600, medium from 600 to 839, expanded from 840 (`tokens/source/size-class.json`).',
    '',
    "In SwiftUI the CSS line height is `lineSpacing` = `lineHeight × size` minus the font's own line height, plus a vertical padding of half that value on the text. In Flutter `TextStyle.height` is the multiplier as it is, with `leadingDistribution: even`, the half-leading of CSS.",
    '',
  );
  if (fonts.length === 0) add('No type role names a font family.', '');
  else {
    add(
      table(
        ['Font family', 'Weight', 'File in the bundle'],
        fonts.map((f) => [f.family, String(f.weight), code(f.file)]),
      ),
      '',
    );
  }

  add(
    '## Measures of the studio renderer',
    '',
    'The primitives and the archetypes have measures the design model does not state; these are the ones studio draws with, per size class. Where an implementation and a reference differ, the reference is right.',
    '',
    table(
      ['Measure', 'Compact', 'Medium', 'Expanded'],
      measures.map((m) => [m.name, m.compact, m.medium, m.expanded]),
    ),
    '',
    '## Naming',
    '',
    'A widget or component of the implementation keeps the component, variant and node names of the bundle: `Button` with the variant `kind=primary` is a `Button` that takes `kind: primary`, and the node `list.0.2` or `save` is findable by that name.',
    '',
    '## Size classes, viewports and adaptation',
    '',
    table(
      ['Viewport', 'Width', 'Height', 'Size class'],
      [
        ...VIEWPORTS.map(([id, w, h]) => [
          code(id),
          String(w),
          String(h),
          w < 600 ? 'compact' : w < 840 ? 'medium' : 'expanded',
        ]),
        ...Object.entries(model.studio?.viewports ?? {}).map(([id, v]) => [
          code(id),
          String(v.width),
          String(v.height),
          v.width < 600 ? 'compact' : v.width < 840 ? 'medium' : 'expanded',
        ]),
      ],
    ),
    '',
    'A size class depends on the width only. The extra viewports are widths of a class drawn at another height, for products whose layout depends on it. Adaptation composes in this order, each step on the result of the previous one:',
    '',
    `1. The layout takes its navigation form: ${SIZE_CLASSES.map((c) => `${c} ${code(model.layout?.adapt[c] ?? 'none')}`).join(', ')}.`,
    `2. The archetype adapts: ${
      closure.archetypes
        .map((a) => {
          const adapt = own(model.archetypes, a)?.archetype.adapt ?? {};
          return `${code(a)} (${SIZE_CLASSES.map((c) => `${c} ${adapt[c]?.panes ?? 1} pane${(adapt[c]?.panes ?? 1) === 1 ? '' : 's'}`).join(', ')})`;
        })
        .join(', ') || 'none'
    }. With one pane, a \`list-detail\` page draws the detail instead of the list when the state selects a record.`,
    '3. Each component adapts as its contract says in `adapt`: `as` draws another component in its place with the same props and slots (and does not adapt again), `variant` sets variants, `overflow` keeps the first `keep` nodes of a slot and moves the others into a `Menu` drawn at the end of the slot.',
    `4. At compact, the nodes of a \`Section\` with \`priority: secondary\` leave the flow and are gathered at its end behind one disclosure labeled "${more}".`,
    '',
    `Every interactive target is at least ${minTarget} by ${minTarget} logical pixels. A width is in logical pixels: CSS pixels on the web, logical pixels in Flutter, points in SwiftUI.`,
    '',
    '## State values',
    '',
    'A state gives each binding of its page a value: a fixture set name (`typical`, `long`, `empty`, ...), `<set>/<id>` for the record with that id, `loading` or `error`. A `many` binding reads every record of its set; a `one` binding that names only a set reads its first record. The sets are in `data/<entity>.json`. `loading` and `error` hold no record: the page shows those cases with nodes under `when`. A binding marked `local` is data the device holds, never loading nor in error. An `Entity` or a `Collection` whose binding is `empty`, `loading` or `error` draws nothing. `flags` set the flags that `when` reads, and an overlay is drawn open, on its layer, over the page.',
    '',
    '## References',
    '',
    ...referencesSection(model, references),
    '## Pages and states',
    '',
  );
  const byState = new Map<string, Reference[]>();
  for (const r of references) byState.set(r.state, [...(byState.get(r.state) ?? []), r]);
  for (const entry of closure.pages) {
    add(`### [${entry.page.title}](pages/${entry.id}.md)`, '');
    for (const state of entry.page.states) {
      const links = [...(byState.get(state.id) ?? [])]
        .sort((a, b) => (a.theme === b.theme ? a.width - b.width : a.theme === 'light' ? -1 : 1))
        .map((r) => `[${r.theme} ${r.viewport}](reference/${referenceName(r)}.png)`);
      add(`- ${code(state.id)}: ${state.label}. References: ${links.join(', ')}`);
    }
    add('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

// ---- references and the acceptance ------------------------------------------------------------

/** The `## References` section of `HANDOFF.md` (HOF §3, §6, §7). */
function referencesSection(model: Model, references: readonly Reference[]): string[] {
  const locale = model.studio?.locale ?? 'en';
  const extra = Object.entries(model.studio?.viewports ?? {});
  const ids = [...new Set(references.map((r) => r.viewport))];
  const sizes = ids.map((id) => {
    const r = references.find((x) => x.viewport === id) as Reference;
    return `${code(id)} ${r.width} by ${r.height}`;
  });
  return [
    `\`reference/\` holds every state of the feature, in both themes, at ${sizes.join(', ')}${extra.length > 0 ? ' (the last ones are extra viewports of the model)' : ''}: \`<STATE>.<theme>.<viewport id>.html\` and \`.png\`, \`manifest.json\`, the list of every reference \`{ state, theme, viewport, width, height }\`, and \`index.html\`, a contact sheet.`,
    '',
    'The reference HTML is self-contained: it embeds its CSS, its icons and its fonts. Open it to read a measure, and where it and a measure of this file differ, the reference HTML is right. The PNG is what the HTML draws.',
    '',
    '### Capture conditions',
    '',
    `Each reference is the viewport only, scrolled to the top, with no device frame. The size is the one of the manifest, in logical pixels; the device scale factor is 2, so a PNG is twice as wide and as high. A state is drawn with the fixtures it names, with animations, transitions and the caret off, in the locale ${code(locale)} (\`model.json\`), with the clock fixed at 2026-01-01T12:00:00Z: a screen that shows the current date or time shows that instant. A layer (a dialog, a sheet, a menu) is anchored to the viewport, not to the page.`,
    '',
    'A width is in logical pixels: CSS pixels on the web, logical pixels in Flutter, points in SwiftUI.',
    '',
    '## Acceptance',
    '',
    'The implementation is accepted when its screenshots match the references. Each platform captures the conditions above as follows.',
    '',
    "**Flutter.** A widget test wraps the page in a `RepaintBoundary`, sets `tester.view.physicalSize` to the logical size times 2 and `tester.view.devicePixelRatio` to 2 (reset with `addTearDown`), loads the bundled fonts with `FontLoader` before pumping (or the test font is drawn), then, inside `tester.runAsync`, calls `toImage(pixelRatio: 2)` and `toByteData(format: ImageByteFormat.png)`, writes the shot and asserts the image's physical size:",
    '',
    '```dart',
    FLUTTER_CAPTURE,
    '```',
    '',
    '**SwiftUI.** `ImageRenderer` at scale 2 on the page framed at the logical size, with the fonts of `tokens/fonts/` registered for the process (this snippet is not compiled by studio):',
    '',
    '```swift',
    SWIFT_CAPTURE,
    '```',
    '',
    '**Web.** Chromium through Playwright, with the same conditions:',
    '',
    '```js',
    WEB_CAPTURE,
    '```',
    '',
    `Capture each state of the pages you implemented, in both themes, at each viewport of the manifest, into one directory named \`<STATE>.<theme>.<viewport id>.png\`. Then run:`,
    '',
    '```',
    'studio compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>] [--max-diff <percent>] [--json]',
    '```',
    '',
    `\`<bundle>\` is the directory that holds this file. \`compare\` flattens both images over opaque white, runs pixelmatch (threshold 0.1, anti-aliased pixels ignored) and passes a shot when at most ${COMPARE_DEFAULT_MAX_DIFF} percent of its pixels differ (\`--max-diff\` changes it). It prints one line per reference: the percent that differ and \`pass\`, \`fail\`, \`missing\` (no shot of that name) or \`size\` (a shot of another size, which means the device scale factor or the viewport is wrong). A failed shot writes \`<shots>/compare/<STATE>.<theme>.<viewport id>.diff.png\`: the differing pixels are red. \`--json\` prints \`{ results: [{ state, theme, viewport, ratio, outcome }], passed, failed }\`. The exit code is 0 when every selected reference passes, 1 when one does not, 2 when \`compare\` cannot run (an unknown state, theme or viewport, an empty selection, a reference missing from the bundle).`,
    '',
    'The feature is done when `studio compare` passes on every state of every page, in both themes, at every viewport. Fix the code, never the shot or the threshold.',
    '',
  ];
}
