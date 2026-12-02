---
code: FND
status: draft
version: v0.1
created: 2026-12-02
tracking: "#3"
---

# studio — FND specification

FND is the foundation of studio, from [`docs/architecture.md`](../architecture.md): the
platform-neutral design model under a product's `design/`, its schemas, the seed catalog, the web
renderer, the deterministic critic, the `studio` CLI, the instructions of the art director and the
workers, and a first run on herdr-anywhere that rebuilds its `NAV` mockup as one consistent system.
Everything runs from a terminal: the studio page is `LIV`, the handoff bundle is `HOF`, Mobbin and
the sdp interface are `MCP`. §10 lists what FND changes or defers from the architecture.

## 1. Terms

- **Product repo**: the repository whose UI is designed. It holds the design model in `design/`.
- **Design model**: every file under `design/`, platform-neutral, versioned with the product.
  Builders read it and never write it.
- **Primitive**: a node that studio itself implements: `Stack`, `Inline`, `Grid`, `Section`,
  `Text`, `Icon`, `Entity`, `Collection`, and `Slot` in the layout only.
- **Kit component**: a component of the product, defined by a contract in `design/kit/` and one
  web implementation.
- **Entity**: a business object of the product (a host, an agent, a workspace), declared once in
  `design/entities.json` with its canonical views.
- **Archetype**: a page model (list-detail, form, dashboard, settings, auth) with its slots, its
  rules, and its adaptation per size class.
- **Page**: one JSON tree under `design/pages/<feature>/`, built on one archetype, with named
  states.
- **State**: one named configuration of a page: which records feed its data, which flags are set,
  which overlay is open.
- **Size class**: compact (width < 600 px), medium (600 to 839 px), expanded (>= 840 px). Size
  classes depend on the width only.
- **Viewport**: a width and a height at which a state is drawn.
- **Finding**: one result of the critic, in JSON.
- **Provenance**: where an item comes from: `seed`, `extracted` (with its source locations),
  `proposed`, or `hand`.

## 2. The design model

### 2.1 Files

| Path | Content |
|---|---|
| `design/studio.json` | `{ "model": 1, "product", "stage", "minTarget", "viewports" }` (§2.8) |
| `design/DESIGN.md` | The intent, then the decisions, each a rule |
| `design/tokens/*.json` | Tokens in DTCG format |
| `design/entities.json` | The entities and their canonical views |
| `design/data/<entity>.json` | The fixtures of each entity |
| `design/kit/<Name>.json` | A component contract |
| `design/kit/web/<Name>.tsx`, `.css` | Its web implementation |
| `design/icons/<name>.svg` | The kit's icon set: one SVG per icon, `viewBox` 0 0 24 24, drawn with `currentColor` |
| `design/archetypes/<name>.json` | An archetype |
| `design/patterns/<name>.md` | A usage guideline, or a family's decision table |
| `design/layers.json` | The layer stack |
| `design/layout/app.json` | The app skeleton, its zones and its navigation |
| `design/pages/<feature>/<page>.json` | A page tree and its states |
| `design/IA.md` | The information architecture, generated (§8) |
| `design/extract/` | What `studio init --extract` found, and the debt report (§6) |
| `design/.gitignore` | Lists `/.render/` and `/.export/`, written by `studio init` |

- `packages/core` holds one zod schema per JSON file. Every schema is strict: an unknown field is
  an error, except under a `$extensions` key, which any object of a token file may hold and which
  studio keeps as it is. `model` is `1`; a model with another value is refused, exit 2, with the
  version it needs.
- Every JSON file of studio's own (not tokens) and every pattern's front matter carries
  `provenance` (§6.3).
- Names: kit components are PascalCase, pages, archetypes, patterns and features are kebab-case,
  token paths are dot-separated lowercase, state ids are uppercase with dashes.

### 2.2 `DESIGN.md`

- Two sections, `## Intent` (free prose) and `## Decisions`.
- Each decision is one bullet: `- **D<n>** (<YYYY-MM-DD>) <rule>`, or `- **D<n>** (<YYYY-MM-DD>)
  (proposed) <rule>` for a decision the owner has not accepted yet (§8). Decisions are numbered
  from 1 and never renumbered. A decision that replaces an older one ends with `(replaces D<k>)`,
  and the older bullet stays, struck through with `~~`.
- A decision ends with the tags of what it concerns, when it concerns specific items:
  `[page:<id>]`, `[state:<ID>]`, `[component:<Name>]`, `[entity:<type>]`, `[token:<path>]`.
  A decision without a tag concerns the whole product.
- The owner accepts a proposed decision by asking the art director, who removes `(proposed)`.
- The art director is its only writer.
- `studio check` reports `design-md` when a section is missing or a decision bullet does not match
  one of those forms.

### 2.3 Tokens

- Format: DTCG 2025.10 (designtokens.org/tr/2025.10). Supported `$type`s: `color` (sRGB, written
  as hex `#rrggbb` or `#rrggbbaa`), `dimension` (`{ value, unit: "px" }`), `fontFamily`,
  `fontWeight`, `number`, `typography`, `shadow`. Aliases (`"{color.primary}"`) are resolved
  before any check; a cycle, a missing target, or an alias to a token of another `$type` is a
  `schema` finding. A group's `$type` is inherited by its tokens. One resolver in
  `packages/core` serves every reader of tokens.
- Files: `color.light.json`, `color.dark.json`, `space.json`, `type.json`, `radius.json`,
  `elevation.json`, `size-class.json`. No other token file is read.
- **Color**: semantic roles only, in pairs: each surface role `color.<role>` has its text role
  `color.on-<role>`. Required roles: `background`, `surface`, `surface-raised`, `primary`,
  `danger`, `warning`, `success`, `info`, and `border`, `focus` (no `on-` pair). Both theme
  files hold exactly the same paths.
- **Contrast**: each `on-<role>` over its `<role>`, and `on-surface` over `background`, is at
  least 4.5:1 in each theme; `border` and `focus` over `surface` are at least 3:1. A color with
  alpha is composited over its pair's surface first. A pair below is a `token-contrast` finding.
- **Space**: `space.<step>` dimensions, each a multiple of 4 px, plus `space.0` = 0. At most 10
  steps. A value off the grid is a `space-grid` finding.
- **Type**: exactly the roles `display`, `title`, `heading`, `body`, `label`, `caption`, `code`,
  each a `typography` token with `fontFamily`, `fontSize`, `fontWeight`, `lineHeight` (a number,
  the ratio to the size) and `letterSpacing`. A missing or extra role is a `type-roles` finding.
- **Radius** and **elevation**: free scales, each at most 6 steps; elevation is `shadow`.
- **Size classes**: `size-class.json` holds the three classes with the bounds of §1, and nothing
  else; it is written by `studio init`, and a different bound is a `schema` finding.
- The renderer turns tokens into CSS custom properties: `--<path, dots as dashes>`; a typography
  token becomes `--type-<role>-font-family`, `-font-size`, `-font-weight`, `-line-height`,
  `-letter-spacing`; a shadow becomes one `box-shadow` value. Kit code reads tokens only through
  these properties; studio's own code (checks, renderer, and generators such as HOF's) is the
  only code that reads token files.

### 2.4 Entities and fixtures

- `entities.json` maps each entity type to `{ label, icon, hue, fields, views, provenance }`.
  - `icon` is an icon of `design/icons/`; `hue` is a color role.
  - `fields` maps a field name to `{ type: "string" | "number" | "boolean" | "date" | "enum",
    values? (enum), optional?, key?, unique?, ref? }`. Every entity has an `id` field, `string`,
    `unique`. `unique` is allowed on `string`, `number` and `date` fields only. `key: true` marks a field used to join or group (a workspace id on an agent);
    `ref` names the entity a key points to.
  - `views` has `ref` (inline chip), `row`, `card` and `header`, each a node tree (§2.7) in which
    a prop value may be `{ "bind": "<field>" }`. Only entity views may bind fields.
- `data/<entity>.json` maps a fixture set name to a list of records. `typical` is written by hand
  or by an agent, with at least 3 records. The other sets are derived from it by
  `studio fixtures`, deterministically, and rewritten whole each time:
  - `empty`: no record;
  - `long`: each `string` field not `key`, not `unique` and not `id` is repeated, separated by
    spaces, until it is at least three times its length and at least 40 characters, then its
    first 40 characters have their spaces replaced by `-`;
  - `many`: 500 records, cycling through `typical`; `id` and each `unique` field get the suffix
    `-<n>`, or `+ n` for a `number` and `+ n` days for a `date`; other fields, `key` fields
    included, keep their values, so groups and joins hold;
  - `sparse`: every optional field removed;
  - `i18n`: each `string` field not `key`, not `unique` and not `id` made 30 % longer (rounded
    up) by appending `àéîõü` repeated, with its own words kept.
- A record that fails its entity's fields, or a `ref` key that names no record of the target
  entity's set of the same name (for a derived set, of its `typical` set), is a `fixture`
  finding.

### 2.5 Kit

- A contract `kit/<Name>.json`: `{ name, description, variants, states, slots, props, tokens,
  interactive, truncate, dismissible, adapt, layer, provenance }`.
  - `variants` maps an axis to its values, the first being the default.
  - `states` lists the component's own states (`default`, `pressed`, `disabled`, ...), the first
    being the default.
  - `slots` maps a slot to `{ accepts: [component or primitive names], required, many }`.
  - `props` maps a prop to `{ type, required }`, `type` being `string`, `number`, `boolean`, an
    enum list, `icon`, or `action`.
  - `interactive: true` makes its rendered root subject to the touch target check.
  - `truncate: true` allows its text to be truncated (§4.2).
  - `layer` names the layer of an overlay component (`modal`, `drawer`, `toast`, `popover`,
    `tooltip`); absent for others.
  - `dismissible: false` marks an overlay the user cannot dismiss, such as a credential prompt
    that must be answered or cancelled by its own action; the default is `true`.
  - `adapt` maps a size class to `{ as: <component> }` or `{ variant: {...} }`, the form it
    takes at that class.
  - `examples` lists `{ label, variant?, state?, props, slots? }`, the instances a kit sheet
    draws (LIV). Without it, a sheet draws each variant in each state, with string props set to
    their prop name, icon props to the kit's first icon, and each required slot holding a
    `Text` that names the slot.
- The web implementation `kit/web/<Name>.tsx` default-exports a React function component that
  receives `{ variant: Record<axis, value>, state, props, slots: Record<slot, ReactNode> }`, and
  `kit/web/<Name>.css`, which the renderer loads. It is trusted code of the product repo, run by
  studio's render process (§3). Its rules, checked from the source (`studio check`, no render):
  - imports only `react` and files under `design/kit/web/` (`kit-import`);
  - renders synchronously: no `Suspense`, `lazy` or `use(` (`kit-suspense`);
  - no JSX `style` attribute (`kit-inline-style`);
  - CSS values: `var(--…)` with no fallback, `calc()` of those and numbers, keywords, `0`,
    percentages, unitless numbers; any literal color, length, or z-index is `kit-literal`;
  - `position: absolute` or `fixed` only in a contract with a `layer` (`kit-position`);
  - the status roles (`danger`, `warning`, `success`, `info` and their `on-` pairs) only in
    `Status`, `Banner`, `Toast`, or a variant named `destructive` (`status-role-scope`).
- **Status cue**: every contract allowed the status roles has a required `label` prop of type
  `string` and a required `icon` prop, so a status is never shown by color alone
  (`status-cue`).
- An action prop is `{ kind, to?, confirm? }`, `kind` being `navigate`, `submit`, `dismiss`,
  `destructive`, or `custom`; `to` is a state id (§2.7).
- **The seed kit**, for mobile, has 16 components: `Button` (variants `primary`, `secondary`,
  `ghost`, `destructive`), `IconButton`, `TextField`, `Switch`, `Chip`, `Status`, `ListItem`,
  `Card`, `AppBar` (at compact, more than one action becomes one action plus a `Menu`), `NavBar`,
  `Menu`, `Dialog` (at compact, adapts to a full-screen `Sheet`), `Sheet`, `Toast`, `Banner`,
  `Progress`. Tables are not in the mobile seed.

### 2.6 Archetypes, patterns, layers, layout

- **Archetypes**: the seed has `list-detail`, `form`, `dashboard`, `settings`, `auth`. Each is
  `{ name, slots, rules: { primaryAction: "one" | "at-most-one" }, adapt, provenance }`. The
  archetype draws the page title as the only `h1`.
  - `list-detail`: slots `list`, `detail`, `actions`; two panes at expanded; at compact and
    medium one pane, the detail drawn instead of the list when the state selects a record
    (§2.7).
  - `form`: slots `fields`, `actions`; `primaryAction: "one"`.
  - `dashboard`: slots `summary`, `sections`.
  - `settings`: slots `groups`.
  - `auth`: slots `fields`, `actions`; `primaryAction: "one"`.
- **Patterns**: each `patterns/<name>.md` has a front matter `{ component?, provenance }` and the
  headings `Purpose`, `Use when`, `Do not use when`, `Anatomy`, `Variants`, `States`,
  `Behavior`, `Accessibility`, `Layer`, `Adaptation`. A family file (`overlays.md`,
  `feedback.md`, `navigation.md`, `forms.md`, `data-display.md`, `empty-states.md`) holds its
  decision table instead. A missing heading is a `pattern` finding. The pages that use a pattern
  are given by `studio impact <component>`, not written in the file.
- **Layers**: `layers.json` is `{ layers, provenance }`; `layers` lists, in order, `base`,
  `sticky`, `popover`, `drawer`, `modal`, `toast`, `tooltip`; each has `{ elevation (a token),
  scrim, focusTrap, over: [layers it may open over] }`. The renderer stacks overlays by layer,
  never by a free z-index.
- **Layout**: `layout/app.json` is `{ zones, navigation, adapt, provenance }`: `zones` are named
  node trees, exactly one holding the `Slot` where the page goes; `navigation` lists `{ label,
  icon, to }`; `adapt` gives the navigation form per size class (`sidebar`, `bottom-bar`,
  `drawer`).
- `studio init` copies the seed catalog (kit, archetypes, patterns, layers, layout) into
  `design/`, each item with `provenance: seed`. From then on it is the project's: a change to a
  seed item is a decision in `DESIGN.md`.

### 2.7 Pages and states

- A page is `{ id, archetype, title, route, data, tree, states, intent?, sample?, provenance }`.
  - `sample: true` marks the direction's sample page (§8): exactly one page has it from
    `stage: direction` on (`sample` finding otherwise); the flag then stays, with no other effect.
  - `intent` is `{ summary, patterns: [{ pattern, why }] }`: what the page is for, and why each
    pattern it uses was chosen, written by the page worker.
  - `route` is a path (`/keys/:id`); query and fragment are not part of a route.
  - `data` maps a binding name to `{ entity, cardinality: "one" | "many", local? }`; `local:
    true` marks data the product holds on the device, which is never loading nor in error.
  - `tree` maps each slot of the archetype to a list of nodes.
- A node is `{ type, id?, variant?, state?, props?, slots?, children?, when?, priority? }`:
  - `type` is a primitive or a kit component;
  - `variant` maps an axis of the component's contract to a value, `state` is one of its states;
  - `props` hold literal values of the contract's prop types; a required prop must be given;
  - `slots` maps a slot of the contract to a list of nodes; `children` is for primitives only;
  - `id` is unique in the page; a node without one is named by its path (`list.0.2`).
- Primitives:
  - `Stack`, `Inline` (`gap`: a space step; `align`: `start`, `center`, `end`, `stretch`;
    `wrap`), `Grid` (`gap`; `minColumn`: a space step, times 10); no other node has a spacing
    prop, and no node takes a raw length, color, position, or CSS;
  - `Section` (`title`): its heading level is its depth, from `h2`;
  - `Text` (`role`: a type role; `text`): UI copy written in the page;
  - `Icon` (`name`);
  - `Entity` (`bind`: a `one` binding; `view`);
  - `Collection` (`bind`: a `many` binding; `view`; `layout`: `stack` or `grid`; `groupBy`: a
    `key` field, which draws one `Section` per value, titled with the `header` view of the
    record that key points to; `open`: a flag name, whose value is the id of the one record drawn
    with `openView` instead of `view`; `openView`).
- A state is `{ id, label, data, flags?, overlay?, viewports? }`.
  - `data` maps every binding to a fixture set name, `<set>/<record id>` for a `one` binding
    (the record), `<set>` for a `one` binding (its first record), or `loading` or `error`.
  - In a `list-detail` page, a `one` binding named `selected` selects the record whose detail is
    drawn (§2.6); absent or `empty`, no record is selected.
  - `flags` maps a flag name to a string or boolean.
  - `overlay` is one node whose component has a `layer`, drawn on that layer over the page.
  - `viewports` names extra viewports of `studio.json` this state is drawn at (§2.8).
  - A node's `when` maps flags, and bindings as `@<binding>`, to a value or a list of values;
    the node is drawn only when every entry holds. `"@hosts": "empty"` holds when the binding's
    set is `empty`; a binding's value for `when` is the set name the state gives, also while the
    critic substitutes a stress set (§4.2).
- State ids are unique across the whole model, so an action's `to` is a state id alone.
- Every page has, for each `many` binding not `local`, a state where it is `empty`, one where it
  is `loading`, and one where it is `error`; for each `one` binding not `local`, `loading` and
  `error`. A missing one is a `states-required` finding.
- `priority` is `primary` (default) or `secondary`. At compact, the `secondary` nodes of a
  `Section` leave the flow and are gathered at its end behind one disclosure labeled "More",
  drawn by the archetype.
- Adaptation composes in this order, each on the result of the previous: the layout's variant
  for the size class, then the archetype's, then each component's `adapt`, then `priority`.
  A page holds no other size-related field.

### 2.8 `studio.json`

- `product`: the product's name.
- `stage`: `ia`, `direction`, `kit`, `layout` or `pages`, the step of §8 the model is at;
  `studio init` writes `ia`. The checks that apply at each stage are in §4.4.
- `minTarget`: 44 or 48, in CSS px.
- `viewports`: named extra viewports, `{ "<name>": { width, height } }`, for products with
  layouts such as landscape phones or tablets. A viewport's size class comes from its width.

## 3. The renderer

- `packages/renderer-web` draws a page state, at a viewport and a theme, as static HTML: React
  rendered on the server (`renderToStaticMarkup`), the token CSS and each used kit stylesheet
  inlined, no script.
- **Default viewports**: compact is drawn in a device frame 375 px wide and 812 px high; medium
  and expanded at their width, full page height. An extra viewport is drawn at its width and
  height.
- Each element it draws carries `data-studio-page`, `data-studio-state`, `data-studio-node`,
  and, when they apply, `data-studio-component`, `data-studio-variant`,
  `data-studio-entity`, and `data-studio-record` (the record id, inside an `Entity` or a
  `Collection` item).
- The output is semantic HTML: landmarks from the layout zones, `button` and `a` for actions,
  labeled fields, headings from `Section` depth.
- **Viewport ids**: `375`, `768` and `1280` for the default viewports, the name for an extra
  viewport. Every rendered file is named `<STATE>.<theme>.<viewport id>.html` and `.png`.
- **Actions in a static preview**: every action with a `to` or a `confirm` carries
  `data-studio-to`. It is a link to its target's file at the same viewport and theme when that
  file is part of the same output, else to the target's `375` file when that one is, else an
  inert `a` with `aria-disabled="true"`. An action with no `to` is a `button` that does nothing.
- **Overlays**: an overlay is drawn open, on its layer, over the page, with the layer's scrim, as
  an element with `role="dialog"` and `aria-modal="true"` for the `modal` layer. Focus trapping,
  keyboard and dismissal behavior are not exercised in a static preview; they are specified by the
  patterns.
- **Kit code** runs in a separate Node child process, the render worker: esbuild bundles
  `design/kit/web/` with `react` and `react/jsx-runtime` marked external, and the worker resolves
  them to the same React instance as `react-dom/server`. No network access is needed.
- **Failures**: before a page renders, each kit component used by the state is rendered alone
  with its node's props; a component whose bundle fails to build, or which throws, is replaced by
  a labeled error box in the full render, and each such failure is a `render` finding. The rest
  of the page renders.

## 4. The critic

`studio check` runs the checks below and returns the findings. A finding is `{ check, severity:
"error" | "warning", file, pointer?, line?, page?, state?, width?, viewport?, theme?, fixture?,
nodes?, component?, message }`: `pointer` is the JSON Pointer (RFC 6901) of the failing value,
`line` its line in a non-JSON file or in malformed JSON, `width` and `viewport` where it was
rendered, `fixture` the stress set substituted, if any, and `nodes` the `data-studio-node` values
of the elements at fault.

### 4.1 Model checks, without rendering

| Check | Error when |
|---|---|
| `schema` | A file is not valid JSON (with its line), fails its schema (one finding per issue; an unknown key is reported at the key's pointer), or an alias does not resolve |
| `fixture`, `design-md`, `pattern` | §2.4, §2.2, §2.6 |
| `token-contrast`, `space-grid`, `type-roles` | §2.3 |
| `kit-import`, `kit-suspense`, `kit-inline-style`, `kit-literal`, `kit-position`, `status-role-scope`, `status-cue` | §2.5 |
| `sample` | §2.7 |
| `unknown-ref` | A node, view, action `to`, `confirm`, `groupBy`, `ref`, or `viewports` entry names something that does not exist |
| `states-required` | §2.7 |
| `primary-action` | More than one `Button` of variant `primary` can be drawn in one state on the base layer, or in one overlay; or an archetype with `primaryAction: "one"` has a state with none |
| `overlay-single` | A state opens an overlay whose layer may not open over the layer below it, by `layers.json` |
| `overlay-dismiss` | A `dismissible` overlay does not hold exactly one action of kind `dismiss`, a non-`dismissible` one holds any, or an overlay's primary action is a `dismiss` |
| `destructive-confirmed` | An action of kind `destructive` outside a `Dialog` has no `confirm`, or its `confirm` names a state whose overlay is not a `Dialog` holding a `destructive` action |
| `long-form-in-modal` | A `Dialog` holds more than 3 input components (`TextField`, `Switch`, and any contract with a `value` prop) |

- A check that needs a file that failed `schema` skips what depends on it, and says so in one
  `warning` finding per skipped check.

### 4.2 Render checks

- Each state is rendered in the light theme at the widths 360, 599, 600, 839, 840 and 1280 (each
  class's narrowest width, and both sides of each class boundary), and at each extra viewport it
  names; and in the dark theme at 360 and 1280. A state whose data uses `typical` is also rendered
  with `long`, `many`, `sparse` and `i18n` in its place, at 360 and 1280, light.
- Geometry checks run on the light renders, `axe` on every render.

| Check | Error when |
|---|---|
| `off-scale-spacing` | A computed padding, gap or margin of a drawn element is not 0 nor a `space` value |
| `kit-margin` | The root element of a kit component has a non-zero computed margin |
| `alignment` | Two block children of one `Stack` with `align` `start` or `stretch` have left edges 1 to 3 px apart |
| `touch-target` | The root of an `interactive` component, or a `button`, `a`, `input`, `select`, `textarea` or `[role=button]`, has a bounding box smaller than `minTarget` × `minTarget` |
| `overflow` | The document scrolls horizontally, or an element whose computed `overflow` is `visible` has content wider than its box; an element with `overflow` `auto` or `scroll` is a scroll container and never a finding |
| `truncation` | Text is cut (ellipsis or clipped) in a component whose contract has no `truncate: true`, or a truncated text has no accessible full text (`title` or `aria-label`) |
| `line-length` | A `body` text block of two lines or more averages more than 75 characters per line, lines counted from its `Range.getClientRects()` grouped by top; a warning below 45, at medium and expanded only |
| `heading-order` | Not exactly one `h1`, or a heading level skipped |
| `axe` | axe-core with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`: one error per violated rule and node; one warning per `incomplete` rule and node |
| `render` | §3 |

### 4.3 Behavior

- `studio check` with no argument checks the whole model; with pages, only those pages and the
  shared files; with `--changed`, the pages `impact` gives for every file under `design/` that
  differs from `HEAD`, untracked, renamed and deleted files included. A change to a token, layer,
  layout, archetype, `studio.json`, or a kit file used everywhere reaches every page.
- `--quick` limits the render checks to the light theme at 360 and 1280, without stress sets;
  LIV uses it for live feedback, and a worker never ends on it.
- It writes findings as text, or as one JSON array with `--json`. It exits 0 with no error, 1
  with at least one error, 2 when it could not run (no `design/`, unsupported model, no browser).
- It renders in one headless Chromium, at most 4 pages at a time, and closes it on exit, on
  error and on SIGINT.
- **Time**: on the owner's workstation, with Chromium installed and after one warm-up run,
  `studio check` of herdr's model (§7) takes at most 120 s, and `studio check <page>` of its
  largest page at most 30 s. FND-P6 records both, with the machine's CPU and RAM.

### 4.4 Checks by stage

| Stage | Checked |
|---|---|
| `ia` | `schema` (entity `views` and page `tree` may be empty, pages may have no state), `unknown-ref` between pages, entities and navigation |
| `direction` | as `ia`, plus every token check, and every check on the one page flagged `"sample": true` |
| `kit` | as `direction`, plus every `kit-*`, `status-*` check, and entity views required |
| `layout` | as `kit`, plus the layout |
| `pages` | everything |

## 5. The CLI

`studio` finds `design/` in the current directory or its nearest parent; without one, every
command but `init` exits 2 with "no design/ found; run studio init".

| Command | Does |
|---|---|
| `studio init [--extract <path>...]` | Writes `design/` with `studio.json` (`stage: ia`, `minTarget: 44`), `.gitignore`, `size-class.json`, the seed catalog, and token files to fill; refuses (exit 2) when `design/` exists. With `--extract`, also runs the scanner of §6 on each path |
| `studio fixtures` | Rewrites the derived fixture sets of §2.4 |
| `studio ia` | Rewrites `design/IA.md` from the model: entities with their fields, pages with route, archetype and bindings, navigation |
| `studio check [<page>...] [--changed] [--quick] [--json]` | §4 |
| `studio render <page>[#<STATE>] [--viewport <id>] [--theme light\|dark] [--out <dir>]` | Writes `<STATE>.<theme>.<viewport id>.html` and `.png` per state (§3); by default every state of the page, at 375, 768 and 1280 and its extra viewports, in both themes, into `design/.render/` |
| `studio render --all [--out <dir>]` | Every state of every page, plus an `index.html` contact sheet, grouped by feature and page, each state at its widths |
| `studio impact <target> [--json]` | The pages that use a component, a token path, an entity, an archetype, a pattern, the layout, or a file under `design/`, one per line |
| `studio up` | Prints "studio up arrives with LIV" and exits 2 |

## 6. Extraction from an existing product

### 6.1 The scanner

- `studio init --extract <path>` scans source files and writes `design/extract/inventory.json`:
  every value it finds, with its kind (`color`, `length`, `text-style`, `radius`, `component`),
  its raw expression, its resolved value when it can compute one (`null` otherwise), and each
  `file:line` where it occurs.
- It reads Dart: `Color(0x…)`, `Color.fromARGB`, `Colors.*`, `.withValues(alpha:)`,
  `.withOpacity()`, `Color.alphaBlend` of two resolved colors, `fontSize`, `fontWeight`,
  `fontFamily`, `height`, `letterSpacing`, `TextStyle(...)`, `EdgeInsets.*`,
  `SizedBox(width|height)`, `BorderRadius.*`, `static const` numbers and colors (followed when
  another file names them), and every `class … extends StatelessWidget|StatefulWidget` as a
  component with its constructor parameters. It reads CSS: custom properties and literal values.
  Other languages are out of scope.
- It never runs the product's code; a file it cannot parse is listed under `skipped` with the
  reason.

### 6.2 The debt report

`design/extract/debt.md`, computed from the inventory by code:

- distinct text styles (size, weight, family) and their count;
- spacing values, those off the 4 px grid marked;
- near-duplicate colors: alpha within 0.05 and CIEDE2000 distance below 3, grouped;
- components whose constructor parameters are the same set, or a subset of one another;
- expressions it could not resolve.

### 6.3 Provenance and hand work

- `provenance` is `{ source: "seed" | "extracted" | "proposed" | "hand", from?: ["file:line"] }`.
  Tokens carry it in `$extensions.studio.provenance`.
- The art director maps the inventory to tokens and contracts (§8). What it writes from the
  inventory is `extracted`, with `from`. A value it changes to pass a check, such as a border
  too pale for 3:1, becomes `hand` and keeps `from`, and the change is a decision in
  `DESIGN.md`.
- Pages and the layout are never extracted: the page and layout workers rebuild them from the
  product's mockup and spec.

## 7. The first run: herdr-anywhere's `NAV`

- **Input**, pinned in this repository under `evals/herdr-nav/input/`: herdr-anywhere's `NAV`
  mockup with its 57 states as of 2026-12-02 (`NAV.html`), and `SOURCES.md`, which names the
  herdr-anywhere commit whose `docs/specs/` (`SSH`, `AUT`, `NAV`) and
  `app/lib/src/design_system/` the run reads (`11665d2`).
- **Mapping**: one page per distinct route path of the mockup's states (`/machines`,
  `/machines/new`, `/machines/:id/edit`, `/machines/:id/diagnostics`, `/keys`, `/keys/generate`,
  `/keys/import`, `/keys/:id`, `/feed`); a query or fragment becomes a state of that page. Each
  of the 57 mockup states becomes a state with the same id. The mockup's landscape (844 × 390) and
  tablet (1024 × 768) states use the extra viewports `landscape` and `tablet`.
- **Output**: herdr's `design/`, with `minTarget` 48 (herdr's dense controls grow to it; no
  exception), its tokens and contracts extracted from its design system, and its pages, on a
  herdr-anywhere branch that adds `design/` and changes nothing else.
- **What it must remove**: at most the 7 type roles; every spacing on the scale; each entity
  (host, key, agent, shell, workspace, pane) drawn only through its views; a status never by color
  alone; one dismissal control per overlay; zero error findings over every state and viewport.
- **Fidelity**: the visual critic compares each rebuilt state with the same state of the input
  mockup, and lists content or actions the rebuild dropped. Each one is restored, or kept as a
  deviation with its reason in the run's report.

## 8. The agents

- The instructions ship in this repository as a Claude Code plugin under `plugin/`: a skill
  `studio:direct` for the art director, one agent per worker level (`tokens`, `entities`, `kit`,
  `layout`, `page`), and the visual critic, whose agent definition gives it the `Read` tool only.
  Each worker's instructions fit in about one page.
- The owner runs the art director in a Claude Code session opened in the product repo, with the
  plugin installed. It works through the CLI only: `studio render`, `studio check --json`,
  `studio impact`, `studio fixtures`, `studio ia`.
- **The art director** turns each request into a change plan `{ level, targets, reason }`,
  `level` being `token`, `entity`, `component`, `layout` or `page`, at the highest level that
  explains the request. It never edits `design/` itself, except `DESIGN.md` and
  `studio.json`'s `stage`; it dispatches workers, one file each, never two workers on one file,
  and runs independent workers in parallel.
- **A worker** edits only its file, then runs `studio check` on what it touched (a kit or token
  change: on every page `studio impact` lists), fixes its findings, and returns once none is an
  error, or after 5 rounds with the findings left.
- **An iteration** starts only when `design/` has no uncommitted change. When it has some, the art
  director asks the owner to commit or discard them; in an unattended run it commits them first
  as `design: baseline`. Accepting commits `design/` only, as `design: <summary>`; refusing
  restores `design/` to `HEAD` (`git restore --staged --worktree design/` and `git clean -fd
  design/`). Nothing outside `design/` is touched.
- **First version, system before pages**, on an empty `design/`:
  1. **IA**: entities with their fields, pages with route, archetype and bindings, the
     navigation; `stage: ia`. It shows `studio ia`'s `IA.md` and stops for the owner.
  2. **Direction**: tokens, extracted (brownfield) or proposed (greenfield: two or three
     directions, each with its tokens), and one page flagged `"sample": true`, drawn with the
     seed kit; `stage: direction`. It shows the sample's contact sheet per direction and stops
     for the owner, who picks one.
  3. **Kit**, then 4. **layout**, then 5. **pages**, one worker per page; the stage moves on at
     each step.
  Each step ends with `studio check` clean for its stage (§4.4). No page beyond the sample is
  filled before step 5.
- At each owner checkpoint after step 1 it gives the contact sheet of `studio render --all`, and
  runs the visual critic on its screenshots and rubric; the critic returns at most 10 findings.
- On the owner's acceptance it appends the decisions to `DESIGN.md` and commits.
- **Unattended run**: when the brief says no owner is present, the art director takes the two
  checkpoints itself (brownfield: the extracted tokens as they are, corrected only to pass the
  checks; greenfield: the first direction), writes each such decision as `(proposed)`, commits
  each step, and ends with the list of proposed decisions for the owner to accept or change.

## 9. Out of scope

- The studio page, the server, annotations and the channel (`LIV`); the handoff bundle and token
  export to Dart or Swift (`HOF`); Mobbin and the sdp interface (`MCP`); an MCP server for the
  agents (`LIV`).
- Builders, project-kit renderers, scanners for languages other than Dart and CSS, multi-user,
  anything hosted.
- Exercising focus, keyboard and dismissal behavior in a running preview.
- The eval suite of reference briefs, from the architecture's "Measuring studio's quality": a
  later spec. FND-P6 is its first measurement.

## 10. Changes from the architecture

- Size classes depend on the width only; layouts that depend on height (herdr's landscape phone)
  are drawn at extra viewports of their width's class.
- The critic renders at six widths plus extra viewports, not only at 375, 768 and 1280; screenshots
  for people stay at 375, 768 and 1280.
- Brownfield extraction reads tokens and components; the layout is rebuilt, not extracted.
- The seed kit adds `Menu`, for the toolbar-to-overflow adaptation; tables are not in the mobile
  seed.
- `design/archetypes/`, `design/IA.md`, `design/extract/` and `studio.json` are added to the
  model's files.

## Plans

### FND-P1: Model schemas, loader and model checks

- **Scope**: §2 schemas in `packages/core` (every file of §2.1), the loader that reads a
  `design/` into a typed model with its `schema` findings, alias resolution, the model checks of
  §4.1, the stages of §4.4 for those checks, `studio check` without rendering, `studio ia`. A
  complete demo model, `packages/core/fixtures/notes/` (a two-page notes app at `stage: pages`,
  whose kit is a copy of the components it uses, written for the tests), is its first user.
- **Restrictions**: no render check (FND-P3); `--changed` and `impact` arrive with FND-P3; the
  seed catalog arrives with FND-P2.
- **Acceptance**: the demo model checks clean; one invalid variant of it per model check id
  raises exactly that finding, with its file and pointer; malformed JSON gives its line; an
  unsupported `model` exits 2; `studio check --json` output parses against the finding schema;
  exit codes 0, 1 and 2 tested.
- **Notes**: zod 4 `z.strictObject`, with `$extensions` allowed by a catchall where §2.1 says;
  map zod's `unrecognized_keys` issue to one finding per key. Contrast uses the WCAG 2 relative
  luminance formula. Build the global index of state ids first. The kit source checks parse TSX
  with the TypeScript compiler API and CSS with a small tokenizer.

### FND-P2: Seed catalog, `init` and fixtures

- **Scope**: the seed kit of §2.5 (16 contracts and their web implementations), the 5
  archetypes, the patterns and decision tables of §2.6, `layers.json`, a seed `layout/app.json`,
  `studio init` without `--extract`, `studio fixtures` (§2.4). The demo model switches to the
  seed kit and gets a page per archetype and a use of each seed component.
- **Restrictions**: the seed is checked by the model checks only, until FND-P3 renders it.
- **Acceptance**: `studio init` in an empty directory gives a model that passes `studio check` at
  `stage: ia`; `init` refuses an existing `design/`; `fixtures` output is byte-identical across
  two runs, and tests cover each derived set of §2.4 with short, optional, `key`, `unique` and
  `ref` fields.

### FND-P3: Web renderer, `render` and render checks

- **Prototype, first**: the render worker of §3 renders a page whose kit has a component with a
  hook, a component that throws at render and one whose module fails to build, from a product
  directory outside this repository. Pass when the hook works, both failures become error boxes,
  and the healthy siblings render. Fallback: render each kit instance on its own and assemble
  the page from the pieces, keeping the same findings.
- **Scope**: §3, the render checks of §4.2, `studio render`, `render --all` and its contact
  sheet, `studio impact`, `studio check --changed`.
- **Acceptance**: the demo model renders with zero error finding at every width, viewport and
  theme; one variant of it per render check id raises exactly that finding, and one legitimate
  exception per geometric check raises none (a centered `Stack`, a scroll container, an allowed
  truncation); the `data-studio-*` attributes are asserted on a rendered page; action links lead
  to existing files; Chromium is gone after a normal exit, a thrown error and SIGINT, asserted in
  a subprocess test; the time of a full `studio check` of the demo model is printed.
- **Notes**: Playwright drives Chromium (`playwright` package; installed by `pnpm exec
  playwright install chromium`, documented in the README); `@axe-core/playwright`'s
  `AxeBuilder.withTags()`. Measure computed styles with `getComputedStyle`. Keep the pool at 4
  pages.

### FND-P4: Extraction and debt report

- **Scope**: §6.1 and §6.2, `studio init --extract`.
- **Acceptance**: on a test tree of Dart and CSS files with known values, the inventory lists
  each one with its raw expression, resolved value and `file:line`; an alpha-blended and a
  `withValues` color resolve; an unresolvable expression is listed with `null`; an unparsable file
  is in `skipped`; the debt report finds the planted near-duplicates, off-grid spacings and
  redundant components. On herdr's `app/lib/src/design_system/` at the commit of
  `SOURCES.md`, the inventory holds `HerdrTokens`' spacing constants and its two font families,
  asserted in a test that reads a copy under `evals/herdr-nav/input/`.
- **Notes**: regex and a light tokenizer; no Dart analyzer. CIEDE2000 from a small tested
  function, no dependency.

### FND-P5: Agent instructions

- **Prototype, first**: on 5 states of the pinned input (`SSH-MACHINES`, `AUT-KEYS-LIST`,
  `FEED-BY-WS`, `TERM-FULL-PREVIEW`, `AUT-DELETE-KEY-CONFIRM`), with the demo model's tokens and
  kit, a page worker on the same model writes each page as JSON, then, in a fresh session, as a
  restricted JSX (primitives and kit tags only), alternating which goes first. Measured per page:
  time from brief to clean `studio check`, and check rounds. Pass when JSON's totals are at most
  1.5 times JSX's. On failure, this plan also delivers a compiler from that JSX to the JSON model
  in `packages/core`, tested by round trips on the demo model, and page workers write JSX; the
  model stays JSON.
- **Scope**: §8, the `plugin/` directory and its README (with the Claude Code version it was
  verified on), `AGENTS.md`'s layout table updated.
- **Acceptance**: `claude plugin validate plugin/` passes; each worker's instructions are at most
  80 lines; in a fresh directory, a headless Claude Code session started with `--plugin-dir` and
  an explicit `--allowedTools` list runs the art director on a greenfield brief (a two-page notes
  app), unattended, through steps 1 to 5, and ends with `studio check` clean; its transcript shows
  each worker and the visual critic running; the contact sheet and the transcript are in the PR.

### FND-P6: herdr's `NAV`, rebuilt

- **Scope**: §7, run unattended with the plugin on a herdr-anywhere branch. This plan's PR, in
  this repository, holds `evals/herdr-nav/report.md`: the drift metrics before and after, the
  times of §4.3, the time per page worker, the fidelity deviations, and the defects of studio
  found by the run. A defect that blocks this acceptance is fixed in this PR; any other is a new
  issue. herdr's `design/` is the run's output: it is committed on a herdr-anywhere branch
  `studio/nav-model`, pushed, and the report names that branch and its commit, which LIV-P4 and
  HOF-P3 use. Proposing it to herdr-anywhere as a pull request is a step outside this plan.
- **Acceptance**: every one of the 57 state ids is a state of herdr's model; `studio check` on it
  returns no error; the metrics of §7 hold; every dropped content is restored or listed as a
  deviation; the times of §4.3 hold; the report names the pushed herdr commit, the contact sheet
  and the proposed decisions.
