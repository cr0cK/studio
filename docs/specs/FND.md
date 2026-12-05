---
code: FND
status: done
version: v0.1
created: 2026-12-02
tracking: "#3"
amended: [v0.2]
---

# studio — FND specification

FND is the foundation of studio, from [`docs/architecture.md`](../architecture.md): the
platform-neutral design model under a product's `design/`, its schemas, the seed catalog, the web
renderer, the deterministic critic, the `studio` CLI, the instructions of the art director and the
workers, and a first run on herdr-anywhere that rebuilds its `NAV` mockup as one consistent system.
Everything runs from a terminal: the studio page is `LIV`, the handoff bundle is `HOF`, Mobbin and
the sdp interface are `MCP`. §10 lists what FND changes or defers from the architecture, and §11
where the code goes.

## 1. Terms

- **Product repo**: the git repository whose UI is designed. It holds the design model in
  `design/`.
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
  which overlays are open.
- **Size class**: compact (width < 600 px), medium (600 to 839 px), expanded (>= 840 px). Size
  classes depend on the width only.
- **Viewport**: a width and a height at which a state is drawn.
- **Composed tree**: a state's page tree, layout and overlays after `when`, adaptation (§2.7) and
  `priority` are applied, for one size class. Every model check that reads a state reads it.
- **Finding**: one result of the critic, in JSON.
- **Provenance**: where an item comes from: `seed`, `extracted` (with its source locations),
  `proposed`, or `hand`.

## 2. The design model

### 2.1 Files

| Path | Content |
|---|---|
| `design/studio.json` | §2.8 |
| `design/DESIGN.md` | The intent, then the decisions, each a rule |
| `design/tokens/*.json` | Tokens in DTCG format |
| `design/fonts/` | The font files the type tokens name |
| `design/entities.json` | The entities and their canonical views |
| `design/data/<entity>.json` | The fixtures of each entity |
| `design/kit/<Name>.json` | A component contract |
| `design/kit/web/<Name>.tsx`, `.css` | Its web implementation |
| `design/icons/<name>.svg`, `design/icons/index.json` | The kit's icon set: one SVG per icon, `viewBox` 0 0 24 24, drawn with `currentColor`; `index.json` maps each icon to its provenance |
| `design/archetypes/<name>.json` | An archetype |
| `design/patterns/<name>.md` | A usage guideline, or a family's decision table |
| `design/layers.json` | The layer stack |
| `design/layout/app.json` | The app skeleton, its zones and its navigation |
| `design/pages/<feature>/<page>.json` | A page tree and its states |
| `design/IA.md` | The information architecture, generated (§5) |
| `design/extract/` | What the scanner found, and the debt report (§6) |
| `design/.gitignore` | Lists `/.render/` and `/.export/`, written by `studio init` |

- `packages/core` holds one zod schema per JSON file. Every schema is strict: an unknown field is
  an error, except under a `$extensions` key, which a token or a group of a token file may hold
  (never inside a `$value`) and which studio keeps as it is. `model` is `1`; a model with another value is refused, exit 2, with the
  version it needs.
- Every JSON file of studio's own (except tokens, `design/extract/` and fixture files) and every
  pattern's front matter carries `provenance` (§6.3). Fixture files contain only fixture sets.
- Names: kit components are PascalCase, pages, archetypes, patterns, icons and features are
  kebab-case, token paths are dot-separated lowercase, state ids are uppercase with dashes.
- Every JSON file studio writes is formatted with 2 spaces, keys in the order of its schema, and
  a final newline.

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

- **Format**: a subset of DTCG 2025.10 (designtokens.org/tr/2025.10). Supported `$type`s:
  `color`, `dimension`, `fontFamily`, `fontWeight`, `number`, `typography`, `shadow`.
  - A `color` value is the 2025.10 object `{ colorSpace: "srgb", components: [r, g, b], alpha?,
    hex }`, `hex` required (`#rrggbb`), `components` in 0 to 1 and matching `hex` within 1/255.
    studio reads `components` and `alpha`.
  - A `dimension` value is `{ value, unit: "px" }`.
  - Aliases (`"{color.primary}"`) are resolved before any check; a cycle, a missing target, or an
    alias to a token of another `$type` is a `schema` finding. A group's `$type` is inherited by
    its tokens. One resolver in `packages/core` serves every reader of tokens.
- **Files**: `color.light.json`, `color.dark.json`, `space.json`, `size.json`, `type.json`,
  `radius.json`, `elevation.json`, `size-class.json`. No other token file is read.
- **Color**: flat `color.<role>` paths for semantic roles only.
  - Required: `background`, `surface`, `surface-raised`, `primary`, `danger`, `warning`,
    `success`, `info`, each with its text role `on-<role>`, and `border`, `focus`.
  - A project may add roles: a surface role `X` with its `on-X`; a text variant
    `on-<role>-<variant>` (such as `on-surface-muted`); or a non-text role (no `on-` form, such as
    `border-strong`). An `on-` role is checked over the longest role `R` such that its name after
    `on-` is `R` or starts with `R-`.
  - An `on-` role without a matching base role is a `schema` finding.
  - `background` is opaque.
  - Both theme files hold exactly the same paths.
- **Contrast**: each `on-<role>` and `on-<role>-<variant>` over its `<role>`, and `on-surface`
  over `background`, is at least 4.5:1 in each theme; each non-text role over `surface` is at
  least 3:1, except `scrim` itself, which is neither text nor a boundary: the text drawn over an
  open overlay is left to the rendered `axe` check (§4.2). A color with alpha is composited over
  the role it is checked against, itself composited over `background` first. A pair below is a
  `token-contrast` finding.
- **Space**: `space.<n>` dimensions, where `<n>` is the value in px; each a multiple of 4, plus
  `space.0`. At most 10 steps. A value off the grid, or a name that differs from the value, is a
  `space-grid` finding.
- **Size**: `size.json` holds the dimensions that are not spacing: `size.border.<name>`,
  `size.focus-ring`, `size.icon.<name>`, `size.control.<name>`, `size.column.<name>`, each a
  `dimension`.
- **Type**: `type.<role>` for exactly the roles `display`, `title`, `heading`, `body`, `label`,
  `caption`, `code`. Each is a `typography` token with `fontFamily`, `fontSize`, `fontWeight`,
  `lineHeight` (a number, the multiplier of the size) and `letterSpacing` (a dimension). A
  missing or extra role is a `type-roles` finding.
  - By convention, font family tokens live under `type.family.*` and font weight tokens under
    `type.weight.*`. No check enforces it.
  - `type-roles` counts only `typography` tokens as roles.
  - A `fontFamily` token may carry `$extensions.studio.fontFiles`, mapping a weight to a file
    under `design/fonts/`. A missing file is an `asset` finding.
  - Fonts HOF's export would refuse are reported early. Before `stage: pages`, each is an `asset`
    warning; from `stage: pages`, `studio check` applies the export's own font selection (HOF
    §2), whose findings are errors. Two cases:
    - a family that is the first family of a type role, resolved in the light theme as the export
      resolves it, with no `fontFiles` entry for that family: one warning per family, at the
      `fontFamily` value of the first role that uses it in `type.json`;
    - a font file (`.ttf`, `.otf`, `.woff`, `.woff2`, in any case) under `design/fonts/` that no
      `fontFiles` entry maps, with the font file as `file`. A `direction-<n>/` folder none of
      whose files is mapped is an unchosen direction the owner may remove, and is not reported.
    A system font stack with no file therefore keeps a warning until font files are provided.
- **Radius** and **elevation**: free scales, each at most 6 steps. Elevation is `shadow`. A scale
  with more than 6 steps is a `schema` finding.
- **Size classes**: `size-class.json` holds exactly `size-class.compact`, `size-class.medium`
  and `size-class.expanded`. A missing or extra token is a `schema` finding.
  - Each is a `dimension` with the class's lower bound (0, 600 and 840 px, respectively).
    A different bound is a `schema` finding.
- **CSS**: the renderer turns tokens into CSS custom properties: `--<path, dots as dashes>`; a
  typography token becomes `--type-<role>-font-family`, `-font-size`, `-font-weight`,
  `-line-height`, `-letter-spacing`; a shadow becomes one `box-shadow` value. Kit code reads
  tokens only through these properties; studio's own code (checks, renderer, and generators such
  as HOF's) is the only code that reads token files.

### 2.4 Entities and fixtures

- `entities.json` maps each entity type to `{ label, icon, hue, fields, views, provenance }`.
  - `icon` is an icon of `design/icons/`; `hue` is a color role.
  - `fields` maps a field name to `{ type: "string" | "number" | "boolean" | "date" | "enum",
    values? (enum), optional?, key?, unique?, ref? }`. A `date` is written `YYYY-MM-DD`. Every
    entity has an `id` field, `string`, `unique`. `unique` is allowed on `string`, `number` and
    `date` fields only, never with `key`. `key: true` marks a field used to join or group (a workspace id on an
    agent); `ref` names the entity a key points to.
  - `views` has `ref` (inline chip), `row`, `card` and `header`, each a list of nodes (§2.7) in
    which a prop value may be `{ "bind": "<field>" }`. Only entity views may bind fields.
- `data/<entity>.json` maps a fixture set name to a list of records. `typical` is written by hand
  or by an agent, with at least 3 records (`fixture` finding otherwise). The five sets below are
  derived from it by `studio fixtures`, deterministically, and rewritten whole each time.
  Lengths count Unicode code points and text is NFC.
  - `empty`: no record;
  - `long`: each `string` field not `key`, not `unique` and not `id`, when not empty, is repeated,
    separated by spaces, until it is at least three times its length and at least 40 characters,
    then its first 40 characters have their spaces replaced by `-`; an empty string stays empty;
  - `many`: 500 records, record `n` (1 to 500) being `typical`'s record `(n - 1) mod count`;
    `id` and each `unique` `string` field get the suffix `-<n>`; a `unique` `number` becomes
    typical's largest value `+ n`, and a `unique` `date` typical's latest `+ n` days; other fields, `key` fields included, keep their values, so groups and joins hold;
  - `sparse`: every optional field removed;
  - `i18n`: each `string` field not `key`, not `unique` and not `id`, when not empty, gets a space
    and then `àéîõü` repeated and cut so the result is 30 % longer, rounded up.
- `studio fixtures` replaces the five derived sets without reading their old values. It keeps
  all other sets, writing `typical` first and the other kept sets after the derived ones.
- `studio fixtures` requires `typical` to pass the `fixture` check and every entity `ref` to name
  an entity. On failure it prints the findings, writes nothing and exits 1.
- If a unique number or date cannot take 500 more distinct values in its format, `studio fixtures`
  names the field, writes nothing and exits 1.
- A record that fails its entity's fields, or a `ref` key that names no record of the target
  entity's set of the same name (for a derived set, of its `typical` set), is a `fixture`
  finding.

### 2.5 Kit

- A contract `kit/<Name>.json`: `{ name, description, variants, states, slots, props, tokens,
  interactive, truncate, dismissible, adapt, layer, examples?, provenance }`.
  - `variants` maps an axis to its values, the first being the default.
  - `states` lists the component's own states (`default`, `pressed`, `disabled`, ...), the first
    being the default.
  - `slots` maps a slot to `{ accepts: [component or primitive names], required, many }`.
  - `props` maps a prop to `{ type, required }`, `type` being `string`, `number`, `boolean`, an
    enum list, `icon`, or `action`.
  - `tokens` lists the token paths its CSS uses; it must equal the set of `var(--…)` in its
    stylesheet, mapped back to paths (`kit-tokens`).
  - `interactive: true` makes its rendered root subject to the touch target check.
  - `truncate: true` allows its text to be truncated (§4.2).
  - `layer` names the layer of an overlay component (`modal`, `drawer`, `toast`, `popover`,
    `tooltip`); absent for others.
  - `dismissible: false` marks a `modal` or `drawer` overlay the user cannot dismiss, such as a
    credential prompt answered or cancelled by its own actions; the default is `true`.
  - `adapt` maps a size class to `{ as?: <component>, variant?: {...}, overflow?: { slot, keep,
    into: "Menu" } }`: the form it takes at that class. `as` draws another component in its place,
    with the same props and slots, on that component's layer; it excludes `variant` and
    `overflow`, the replacement is checked against its own contract, and it does not adapt again.
    The model checks that name a component (`destructive-confirmed`, `long-form-in-modal`) read
    the type the node was written with. `overflow` keeps the first `keep`
    nodes of a `many` slot and moves the others into a `Menu` drawn at the end of the slot, whatever
    the slot `accepts`.
  - `examples` lists `{ label, variant?, state?, props, slots? }`, the instances a kit sheet
    draws (LIV). Without it, a sheet draws each variant in each state, with string props set to
    their prop name, icon props to the first icon of `icons/index.json`, and each required slot
    holding a `Text` that names the slot.
- The web implementation `kit/web/<Name>.tsx` default-exports a React function component that
  receives `{ variant: Record<axis, value>, state, props, slots: Record<slot, ReactNode> }`, and
  `kit/web/<Name>.css`, which the renderer loads. It is trusted code of the product repo, run by
  studio's render worker (§3). Its rules, checked from the source (`studio check`, no render):
  - imports only `react` and files under `design/kit/web/` (`kit-import`);
  - renders synchronously: no `Suspense`, `lazy` or `use(` (`kit-suspense`);
  - no JSX `style` attribute (`kit-inline-style`);
  - CSS values: `var(--…)` with no fallback, `calc()` of those and unitless numbers, keywords
    (`none`, `auto`, `solid`, `inherit`, `currentColor`, ...), `0`, percentages, unitless numbers;
    any literal color, length, duration or z-index is `kit-literal`;
  - no `transition`, `animation`, `@media` or `@container` (`kit-literal`): adaptation lives in
    `adapt`, and v1 has no motion;
  - `position: absolute` or `fixed` only in a contract with a `layer` (`kit-position`);
  - the status roles (`danger`, `warning`, `success`, `info`, their `on-` forms) only in `Status`,
    `Banner`, `Toast`, or a variant named `destructive` (`status-role-scope`).
    - A CSS rule counts as destructive only when every selector alternative contains a class
      whose name ends in `destructive`, or a `[data-variant="destructive"]` or
      `[data-variant~="destructive"]` selector. Split alternatives at commas outside quotes and
      brackets, and ignore matches inside quoted values or `:not()`.
- A kit contract missing its `.tsx` or `.css` is a `schema` finding.
- A PascalCase kit file without a contract is an `unknown-ref` finding.
- A kit component draws an icon prop as an empty `<span data-icon="<name>" aria-hidden>` for the
  renderer to fill (§3).
- **Status cue**: `Status`, `Banner` and `Toast` have a required `label` prop of type `string`
  and a required `icon` prop (`status-cue`), so a status is never shown by color alone. A field
  in error shows it with a `Status` in its `error` slot, and uses no status role itself; a
  `destructive` variant may use `danger` and needs no cue.
- An action prop is `{ kind, to?, confirm? }`, `kind` being `navigate`, `submit`, `dismiss`,
  `destructive`, or `custom`; `to` is a state id (§2.7). An overlay component never draws a
  dismissal control of its own: its dismiss action is a node of its tree.
- **The seed kit**, for mobile, has 16 components: `Button` (variants `primary`, `secondary`,
  `ghost`, `destructive`), `IconButton`, `TextField` (slot `error`), `Switch`, `Chip`, `Status`,
  `ListItem`, `Card`, `AppBar` (at compact, `overflow` of its `actions` slot, keeping 1), `NavBar`,
  `Menu`, `Dialog` (at compact, `as: Sheet`), `Sheet`, `Toast`, `Banner`, `Progress`. Tables are
  not in the mobile seed.
- `NavBar` requires a `label` prop and an `items` slot that accepts `IconButton`.
- **The seed icons**: about 24 simple icons drawn for studio (navigation, actions, status), with
  `provenance: seed`. The kit worker may add icons; each new one is listed in `index.json`.
- A missing or unlisted icon SVG is an `asset` finding.
- An icon SVG must have `viewBox="0 0 24 24"`. Any `fill` or `stroke` attribute must be
  `currentColor` or `none`. Violations are `asset` findings.

### 2.6 Archetypes, patterns, layers, layout

- **Archetypes**: `{ name, slots: { <slot>: { required, many } }, rules: { primaryAction: "one" |
  "at-most-one" }, adapt: { <size class>: { panes: 1 | 2 } }, provenance }`. The archetype draws
  the page title as the only `h1`. The seed has:
  - `list-detail`: slots `list`, `detail`, `actions`; two panes at expanded; at compact and
    medium one pane, the detail drawn instead of the list when the state selects a record
    (§2.7);
  - `form`: slots `fields`, `actions`; `primaryAction: "one"`;
  - `dashboard`: slots `summary`, `sections`;
  - `settings`: slots `groups`;
  - `auth`: slots `fields`, `actions`; `primaryAction: "one"`.
- **Patterns**: each `patterns/<name>.md` has a front matter `{ component?, provenance }` and the
  headings `Purpose`, `Use when`, `Do not use when`, `Anatomy`, `Variants`, `States`,
  `Behavior`, `Accessibility`, `Layer`, `Adaptation`. A family file (`overlays.md`,
  `feedback.md`, `navigation.md`, `forms.md`, `data-display.md`, `empty-states.md`) holds its
  decision table instead. A missing heading is a `pattern` finding. The pages that use a pattern
  are those of its `component`, given by `studio impact`.
  - Front matter uses a YAML subset with scalars, flow lists and maps, and one indented block.
    The parser splits flow entries at commas outside quotes and nested brackets or braces.
  - An unterminated quote in pattern front matter is a `schema` finding.
- **Layers**: `layers.json` is `{ layers, provenance }`; `layers` lists, in order, `base`,
  `sticky`, `popover`, `drawer`, `modal`, `toast`, `tooltip`; each is `{ name, elevation (an
  elevation token path, or null for `base`), scrim (boolean), focusTrap (boolean), over: [layer
  names it may open over] }`. The renderer stacks overlays by layer, never by a free z-index.
- **Layout**: `layout/app.json` is `{ zones: { <zone>: [nodes] }, navigation: [{ label, icon, to
  }], adapt: { <size class>: "sidebar" | "bottom-bar" | "drawer" }, provenance }`: exactly one
  zone holds the `Slot` where the page goes; `to` is a state id.
  - At `stage: ia`, a navigation `to` may remain unresolved while the model has no state. Once
    the model has a state, every navigation `to` must resolve.
  - The seed layout has an empty `navigation` list.
- `studio init` copies the seed catalog (kit, icons, archetypes, patterns, layers, layout) into
  `design/`, each item with `provenance: seed`. From then on it is the project's: a change to a
  seed item is a decision in `DESIGN.md`.

### 2.7 Pages and states

- A page is `{ id, archetype, title, route, data, tree, states, intent?, sample?, provenance }`.
  - `route` is a path (`/keys/:id`); query and fragment are not part of a route.
  - `data` maps a binding name to `{ entity, cardinality: "one" | "many", local? }`; `local:
    true` marks data the product holds on the device, which is never loading nor in error.
  - `tree` maps each slot of the archetype to a list of nodes.
  - `intent` is `{ summary, patterns: [{ pattern, why }] }`: what the page is for, and why each
    pattern it uses was chosen, written by the page worker.
  - `sample: true` marks the direction's sample page (§8): exactly one page has it from
    `stage: direction` on (`sample` finding otherwise); the flag then stays, with no other effect.
- A node is `{ type, id?, variant?, state?, props?, slots?, children?, when?, priority? }`:
  - `type` is a primitive or a kit component;
  - `variant` maps an axis of the component's contract to a value, `state` is one of its states;
  - `props` hold literal values of the contract's prop types; a required prop must be given;
  - `slots` maps a slot of the contract to a list of nodes; `children` is for primitives only;
  - `id` is unique in the page; a node without one is named by its path (`list.0.2`).
- Primitives:
  - `Stack`, `Inline` (`gap`: a space token path; `align`: `start`, `center`, `end`, `stretch`;
    `wrap`: boolean), `Grid` (`gap`; `minColumn`: a `size.column` token path); no other node has
    a spacing prop, and no node takes a raw length, color, position, or CSS;
  - `Section` (`title`): its heading level is its depth, from `h2`;
  - `Text` (`role`: a type role; `text`): UI copy written in the page;
  - `Icon` (`name`);
  - `Entity` (`bind`: a `one` binding; `view`: a view name);
  - `Collection` (`bind`: a `many` binding; `view`; `layout`: `stack` or `grid`; `groupBy`: a
    `key` field with a `ref`, which draws one `Section` per value, titled with the `header` view
    of the record that key points to, or with no title when there is none; `open`: a flag name,
    whose value is the id of the one record drawn with `openView` instead of `view`; `openView`:
    a view name).
- A state is `{ id, label, data, flags?, overlay?, viewports? }`.
  - `data` maps every binding to `<set>` (a `many` binding: all its records; a `one` binding: its
    first record), `<set>/<record id>` (a `one` binding: that record), `loading`, or `error`.
  - An `Entity` or a `Collection` whose binding is `empty`, `loading` or `error`, or a `one`
    binding with no record, draws nothing; the page shows those cases with nodes under `when`.
  - In a `list-detail` page, a `one` binding named `selected` selects the record whose detail is
    drawn (§2.6); absent or `empty`, no record is selected.
  - `flags` maps a flag name to a string or boolean.
  - `overlay` is a node, or a list of nodes ordered by layer, at most one per layer, whose
    components have a `layer`, each drawn on its layer over the page. Each one must be allowed
    over the one before it in that order, the first over `base`.
  - `viewports` names extra viewports of `studio.json` this state is drawn at (§2.8).
  - A node's `when` maps flags, and bindings as `@<binding>`, to a value or a list of values;
    the node is drawn only when every entry holds. A binding's value for `when` is the set name
    the state gives (`typical` for `typical/h1`), `loading` or `error`, also while the critic
    substitutes a stress set (§4.2).
- When the critic substitutes a stress set, `<set>/<record id>`, and an `open` flag naming a
  record, become the record at the same index modulo the stress set's length; with `empty`,
  no record.
- State ids are unique across the whole model, so an action's `to` is a state id alone.
- Every page has, for each `many` binding not `local`, a state where it is `empty`, one where it
  is `loading`, and one where it is `error`; for each `one` binding not `local`, `loading` and
  `error`. A missing one is a `states-required` finding.
- `priority` is `primary` (default) or `secondary`. At compact, the `secondary` nodes of a
  `Section` leave the flow and are gathered at its end behind one disclosure labeled with
  `studio.json`'s `copy.more`, drawn by the archetype.
- Adaptation composes in this order, each on the result of the previous: the layout's variant
  for the size class, then the archetype's, then each component's `adapt`, then `priority`.
  A page holds no other size-related field.

### 2.8 `studio.json`

- `{ model: 1, product, locale, stage, minTarget, viewports, copy, provenance }`.
- `product` holds the product's name (§5). `locale` is a BCP 47 tag, `en` by default, used for
  `lang`.
- `stage`: `ia`, `direction`, `kit`, `layout` or `pages`, the step of §8 the model is at;
  `studio init` writes `ia`. The checks that apply at each stage are in §4.4.
- `minTarget`: 44 or 48, in CSS px.
- `viewports`: named extra viewports, `{ "<name>": { width, height } }`, for products with
  layouts such as landscape phones or tablets. A viewport's size class comes from its width.
- `copy`: the studio-drawn copy: `{ more: "More" }` by default.

## 3. The renderer

- `packages/renderer-web` draws a page state, at a viewport and a theme, as static HTML: React
  rendered on the server (`renderToStaticMarkup`), the token CSS, the fonts (`@font-face`) and each
  used kit stylesheet inlined, no script. The document has `lang` from `locale` and the state id as
  its `<title>`.
- **Viewports**: `375` (375 × 812), `768` (768 × 1024), `1280` (1280 × 800), or an extra
  viewport's size. **Viewport ids** are `375`, `768` and `1280`, and the name of an extra one.
  The critic also draws at the widths of §4.2, with the height of the default viewport of that
  width's class.
- **Pictures for people** (`studio render`): the compact class drawn in a device frame, scale
  factor 2; every file is named `<STATE>.<theme>.<viewport id>.html` and `.png`, full page
  height. The critic measures unframed, scale factor 1, with `prefers-reduced-motion: reduce`,
  after `document.fonts.ready`.
- Each element it draws carries `data-studio-page`, `data-studio-state`, `data-studio-node`,
  and, when they apply, `data-studio-component`, `data-studio-variant`, `data-studio-entity`,
  and `data-studio-record` (the record id, inside an `Entity` or a `Collection` item), and
  `data-studio-type`, the node's type. `data-studio-variant` holds the node's variant as
  `axis=value` pairs in the contract's axis order, joined by `;`.
- The output is semantic HTML: landmarks from the layout zones, `button` and `a` for actions,
  labeled fields, headings from `Section` depth; an overlay's title is an `h2`, and the
  `Section`s inside an overlay start at `h3`.
- The layout's zones supply the navigation nodes. The shell's `data-studio-nav` is the value of
  the layout's `adapt` for the size class.
- The renderer inlines its shell CSS and a universal reset. `.studio-screen` uses
  `transform: translateZ(0)` to keep fixed layers inside the drawn screen.
- The renderer substitutes each bound value from the record whose view it draws.
- The renderer fills empty `data-icon` spans with the SVG from `design/icons/<name>.svg`.
  When an icon name is bound to a record field, the renderer uses the field's value.
- The shell CSS caps `Text` at `65ch` for line length.
- At compact, the `AppBar` overflow `Menu` is drawn open and inline so its items are checked.
- An action's `data-studio-to` is its `confirm` if given, otherwise its `to`. An action with
  neither is a `button` that does nothing.
- A targeted action links to the target's file at the same viewport and theme in the same
  output, falling back to the target's `375` file in that theme. Without either file, the
  action is an inert `a` with `aria-disabled="true"`.
- For a targeted action, the renderer turns a kit root `button` or `div` into an `a` and
  rewrites the link on a kit root that is already an `a`.
- **Overlays**: an overlay is drawn open, on its layer, over the page, with the layer's scrim, as
  an element with `role="dialog"` and `aria-modal="true"` for the `modal` layer. Focus trapping,
  keyboard and dismissal behavior are not exercised in a static preview; they are specified by the
  patterns.
- **Kit code** runs in a separate Node child process, the render worker: esbuild bundles
  `design/kit/web/` with `react` and `react/jsx-runtime` marked external, and the worker resolves
  them to the same React instance as `react-dom/server`, from studio's own installation. No
  network access is needed.
- A kit render is the server-side React render of one state. Within `studio check` or `studio
  render`, kit renders run one at a time in a single worker process.
- In the `studio check` and `studio render` commands, a kit render that exceeds 30 s kills the
  worker and fails only that state. The studio's canvas and review renders follow LIV §2.
- The parent removes the temporary kit directory on exit, including on SIGINT.
- **Failures**: before a page renders, each kit component used by the state is rendered alone
  with its node's props; a component whose bundle fails to build, or which throws, is replaced by
  a labeled error box in the full render, and each such failure is a `render` finding. The rest
  of the page renders. If the full render still throws, the state is drawn from its instances
  rendered alone, and a `render` finding gives the error.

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
| `schema` | A file is not valid JSON (with its line), fails its schema (one finding per issue, with each unknown key reported at its own pointer), or violates a `schema` rule in §2 |
| `fixture`, `design-md`, `pattern` | §2.4, §2.2, §2.6 |
| `asset` | §2.3 and §2.5, except §2.3's early font findings, which are warnings |
| `token-contrast`, `space-grid`, `type-roles` | §2.3 |
| `kit-import`, `kit-suspense`, `kit-inline-style`, `kit-literal`, `kit-position`, `kit-tokens`, `status-role-scope`, `status-cue` | §2.5 |
| `sample` | §2.7 |
| `unknown-ref` | A node, view, action `to`, `confirm`, `groupBy`, `ref`, `viewports` entry, icon, `accepts` entry, `hue`, layer name, or token path names something that does not exist, or a PascalCase kit file has no contract (§2.5) |
| `states-required` | §2.7 |
| `entity-text` | A page `Text` holds a value of a `string` field of a fixture record of an entity the page binds: entity data reaches a page only through its views |
| `primary-action` | In a state's composed tree, more than one `Button` of variant `primary` on the base layer or in one overlay (a `Collection`'s view counts once), or, for an archetype with `primaryAction: "one"`, none in a state where no binding is `loading` or `error` |
| `overlay-single` | A state opens more than one overlay on one layer, or an overlay over one it may not open over, by `layers.json` and §2.7 |
| `overlay-dismiss` | A `dismissible` `modal` or `drawer` overlay does not hold exactly one action of kind `dismiss`, a non-`dismissible` one holds any, or an overlay's primary action is a `dismiss` |
| `destructive-confirmed` | An action of kind `destructive` outside a `Dialog` has no `confirm`, or its `confirm` names a state whose overlay is not a `Dialog` holding a `destructive` action |
| `long-form-in-modal` | A `Dialog` holds more than 3 input components (`TextField`, `Switch`, and any contract with a `value` prop) |

- A check that needs a file that failed `schema` skips what depends on it, and says so in one
  `warning` finding per skipped check.
- If a page fails `schema`, tree checks still run on the other pages.
- A page that fails `schema` suspends existence checks for all action and navigation targets.
- From `stage: direction` onward, one `unknown-ref` warning lists the pages that failed
  `schema`.
- Composed-tree checks produce findings per state and size class. Identical findings are merged
  and their message ends with `(at <size classes>)` when they apply to fewer than all three.

### 4.2 Render checks

- Each state is rendered in the light theme at the widths 360, 599, 600, 839, 840 and 1280 (each
  class's narrowest width, and both sides of each class boundary), and at each extra viewport it
  names; and in the dark theme at 1280 only. A state whose data uses `typical` is also rendered
  with `long`, `many`, `sparse` and `i18n` in its place, at 360 and 1280, light.
- Geometry checks run on the light renders. `axe` runs on the light renders at 360, 840 and 1280,
  on the dark render at 1280, and never on stress sets.

| Check | Error when |
|---|---|
| `off-scale-spacing` | A computed padding, gap or non-`auto` margin of a drawn element is not 0 nor a `space` value |
| `kit-margin` | The root element of a kit component has a non-zero computed margin |
| `alignment` | Two block children of one `Stack` with `align` `start` or `stretch` have left edges 1 to 3 px apart |
| `touch-target` | The root of an `interactive` component, or a visible `button`, `a`, `input`, `select`, `textarea` or `[role=button]`, has a bounding box smaller than `minTarget` × `minTarget`; an input hidden inside a `label` is measured by its label |
| `overflow` | The document scrolls horizontally, or an element whose computed `overflow` is `visible` has content wider than its box; an element with `overflow` `auto` or `scroll` is a scroll container and never a finding |
| `truncation` | Text is cut (ellipsis or clipped) in a component whose contract has no `truncate: true`, or a truncated text has no accessible full text (`title` or `aria-label`) |
| `line-length` | A `body` text block of two lines or more averages more than 75 characters per line, lines counted from its `Range.getClientRects()` grouped by top; a warning below 45, at medium and expanded only |
| `heading-order` | Not exactly one `h1`, or a heading level skipped |
| `axe` | axe-core with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`: one error per violated rule and node; one warning per `incomplete` rule and node |
| `render` | §3 |

### 4.3 Behavior

- `studio check` with no argument checks the whole model; with pages, only those pages and the
  shared files; with `--changed`, the pages `impact` (§5) gives for every file under `design/`
  that differs from `HEAD`, untracked, renamed and deleted files included; without a `HEAD`,
  every file counts as changed.
- `--quick` limits the render checks to the light theme at 360 and 1280, without stress sets;
  LIV uses it for live feedback, and a worker never ends on it.
- It writes findings as text, or as one JSON array with `--json`. It exits 0 with no error, 1
  with at least one error, 2 when it could not run (no `design/`, not a git repository,
  unsupported model, no browser).
- The page pool runs in one headless Chromium launched without the session D-Bus.
- The critic closes Chromium on exit, on error and on SIGINT.
- The page pool holds at most 4 Chromium pages and replaces each page after 16 uses. One use
  is one state drawn at one viewport, theme and fixture set.
- **Time**: on the owner's workstation, with Chromium installed and after one warm-up run,
  `studio check` of herdr's model (§7) takes at most 180 s, and `studio check <page>` of its
  largest page at most 45 s. FND-P6 records both, with the machine's CPU and RAM.

### 4.4 Checks by stage

| Stage | Checked |
|---|---|
| `ia` | `schema` (entity `views` and page `tree` may be empty, pages may have no state), `unknown-ref` between pages, entities and navigation, `design-md`, `pattern`, `fixture`, every token check |
| `direction` | as `ia`, plus `sample`, and every check on the page flagged `"sample": true` |
| `kit` | as `direction`, plus every `kit-*` and `status-*` check, and entity views required |
| `layout` | as `kit`, plus every check on the layout drawn around the synthetic `@layout` page |
| `pages` | everything |

- Page-level checks run on the sample at `direction`, `kit` and `layout`, and on every page at
  `pages`. The layout joins page composition from `stage: layout` onward.
- The synthetic `@layout` page is an empty `settings` page titled with the product's name.

## 5. The CLI

`studio` finds `design/` in the current directory or its nearest parent, in a git repository;
without one, every command but `init` exits 2 with "no design/ found; run studio init".

| Command | Does |
|---|---|
| `studio init [--extract <path>...]` | Creates the design model in the working directory |
| `studio extract <path>...` | Runs the scanner again; writes only `design/extract/` |
| `studio fixtures` | Rewrites the derived fixture sets of §2.4 |
| `studio ia` | Rewrites `design/IA.md` from the model: entities with their fields, pages with route, archetype and bindings, navigation |
| `studio check [<page>...] [--changed] [--quick] [--json]` | §4 |
| `studio render <page>[#<STATE>] [--viewport <id>] [--theme light\|dark] [--out <dir>]` | Writes the pictures of §3 per state; by default every state of the page, at 375, 768 and 1280 and its extra viewports, in both themes, into `design/.render/` |
| `studio render --all [--out <dir>]` | Every state of every page, plus an `index.html` contact sheet, grouped by feature and page, each state at its viewports |
| `studio impact <target> [--json]` | The pages that use a component, a token path, an entity, an archetype, a pattern, the layout, or a file under `design/`, one per line |
| `studio up` | Starts the studio (LIV §1 and §7) |

- Outside a git work tree, `studio init` exits 2 and prints `studio: not a git repository` to
  standard error.
- `studio init` exits 2 if `design` already exists in the working directory as a directory,
  file or link, including a dangling link, or if a model exists in an ancestor directory of
  the same work tree.
- `studio init` names the product after the basename of the repository's main checkout, the
  parent of the path from `git rev-parse --path-format=absolute --git-common-dir`.
- `studio init` reads the seed before creating `design/`. It writes `studio.json` with
  `stage: ia` and `minTarget: 44`, `.gitignore`, `DESIGN.md` with the product name on one title
  line and its two empty sections, the seed catalog, and placeholder tokens with a neutral
  palette and scales that pass every token check.
- With `--extract`, `studio init` also runs the scanner of §6 on each path.
- **Impact** is a graph: a page uses its archetype, the components and entities of its composed
  trees at every size class, their views, contracts, implementations, icons and fixtures, and
  the layout. A component, entity or icon used by the layout reaches every page. A token reaches
  the components whose contract lists it, and the pages of the layers it is the elevation of; any
  other token (color, space, size, type) reaches every page; `studio.json`, `layers.json`, `size-class.json` and the layout reach
  every page. A pattern reaches the pages of its `component`; a kit file imported by a component
  reaches that component's pages. A deleted or renamed file's impact is computed on `HEAD`'s
  model.

## 6. Extraction from an existing product

### 6.1 The scanner

- `studio init --extract <path>` and `studio extract <path>` write
  `design/extract/inventory.json` with `items` and `skipped: [{ file, reason }]`.
- An inventory item has `{ kind, raw, value, locations, unit?, name?, fontFamily?, fontWeight?,
  height?, letterSpacing?, unresolved?, params? }`. Its `kind` is `color`, `length`,
  `text-style`, `radius`, or `component`. Its `value` is the resolved value (`#rrggbbaa` for a
  color, a number for a length), or `null`.
  - `unit` is a string naming the unit of a numeric value, such as `px`.
  - `name` is a string identifying a declaration, such as a constant, a theme-tokens instance's
    color, a CSS custom property or a component class.
  - `fontFamily` is a string naming the resolved font family, the first family for CSS.
  - `fontWeight` is the resolved numeric font weight.
  - `height` is the numeric line height multiplier of a text style.
  - `letterSpacing` is the numeric letter spacing of a text style, in px.
  - `unresolved` maps unresolved text style property names to their source expressions as
    strings.
  - `params` is a list of the component's constructor parameter names as strings, excluding
    `key`.
- Each location is `file:line`. Paths are relative to the directory holding `design/`, and
  absolute for files outside it.
- The scanner skips directories named `build`, `.dart_tool`, `node_modules` and `.git`, and the
  model's own `design/`.
- The scanner skips `*.g.dart`, `*.freezed.dart` and symbolic links.
- An explicit input goes in `skipped` if it is a link, a generated file, or a file of an
  unsupported type.
- An explicit input also goes in `skipped` if a path component below the directory holding
  `design/` is an ignored directory or a link. Components above that directory are ignored.
- An explicit input named like an ignored directory goes in `skipped` wherever it lies.
- It reads Dart: `Color(0x…)`, `Color.fromARGB`, `Colors.white`, `black`, `transparent` (other
  `Colors.*` stay `null`), `.withValues(alpha:)`, `.withOpacity()`, `Color.alphaBlend` of two
  resolved colors, constructor arguments of a theme-tokens class instance (each instance's
  colors listed with the instance's name), `fontSize`, `fontWeight`, `fontFamily`, `height`,
  `letterSpacing`, `TextStyle(...)`, `EdgeInsets.*`, `SizedBox(width|height)`, `BorderRadius.*`,
  `static const` numbers, strings and colors (followed when another file names them), and every
  `class … extends StatelessWidget|StatefulWidget` as a component with its constructor
  parameters. It reads CSS: custom properties and literal values. Other languages are out of
  scope.
- Public Dart `static const` numbers are `length` items. Private ones are used only to resolve
  expressions.
- Public Dart string constants whose qualified name contains `font` or `family`, matched
  case-insensitively, are `text-style` items with `fontFamily`.
- `TextStyle` and `copyWith` produce `text-style` items only when they set, or for `copyWith`
  keep from the copied style, at least one of the font keys `fontFamily`, `fontSize`,
  `fontWeight`, `height` or `letterSpacing`.
- A Dart text style's `value` is its font size.
- Dart lengths use `px`.
- The scanner resolves `Color.alphaBlend` with Flutter's floating-point blend on normalized
  channels and rounds them when writing the hex value.
- CSS named colors are listed with a `null` value.
- It never runs the product's code; a file it cannot parse is listed under `skipped` with the
  reason.

### 6.2 The debt report

`design/extract/debt.md`, computed from the inventory by code:

- the total of distinct text styles (size, weight, family) and the number of uses of each style.
  - A style with weight or family and no specified size is `inherited`.
- spacing values from uses, with values off the 4 px grid marked;
- near-duplicate colors grouped into connected components, joining pairs with alpha within 0.05
  and CIEDE2000 distance below 3;
- components whose non-empty sets of constructor parameters are equal or one is a subset of the
  other, with `key` excluded from the sets;
- expressions it could not resolve.

### 6.3 Provenance and hand work

- `provenance` is `{ source: "seed" | "extracted" | "proposed" | "hand", from?: ["file:line"] }`.
  Tokens carry it in `$extensions.studio.provenance`.
- The art director maps the inventory to tokens and contracts (§8). What it writes from the
  inventory is `extracted`, with `from`. A value it changes to pass a check, such as a border
  too pale for 3:1, becomes `hand` and keeps `from`, and the change is a decision in
  `DESIGN.md`.
- Pages and the layout are never extracted: the page and layout workers rebuild them from the
  product's mockup and spec. Icons are drawn by the kit worker, after the product's.

## 7. The first run: herdr-anywhere's `NAV`

- **Input**, pinned in this repository under `evals/herdr-nav/input/`: herdr-anywhere's `NAV`
  mockup with its 57 states as of 2026-12-02 (`NAV.html`), its design system's Dart files, and
  `SOURCES.md`, which names the herdr-anywhere commit whose `docs/specs/` (`SSH`, `AUT`, `NAV`)
  and `app/lib/src/design_system/` the run reads (`11665d2`).
- **Mapping**: one page per distinct route path of the mockup's states (`/machines`,
  `/machines/new`, `/machines/:id/edit`, `/machines/:id/diagnostics`, `/keys`, `/keys/generate`,
  `/keys/import`, `/keys/:id`, `/feed`); a query or fragment becomes a state of that page. Each
  of the 57 mockup states becomes a state with the same id. The mockup's landscape (844 × 390) and
  tablet (1024 × 768) states use the extra viewports `landscape` and `tablet`. States that
  `states-required` asks for and the mockup lacks are added as `<PAGE ID, uppercase>-LOADING`,
  `-EMPTY` and `-ERROR`, drawn and checked, and left out of fidelity.
- **Output**: herdr's `design/`, with `minTarget` 48 (herdr's dense controls grow to it; no
  exception), its tokens and contracts extracted from its design system, its fonts (Inter and
  JetBrains Mono, from herdr's assets with their licenses), and its pages, on a herdr-anywhere
  branch `studio/nav-model` from `11665d2` that adds `design/` and changes nothing else.
- **What it must remove**: at most the 7 type roles; every spacing on the scale; each entity
  (host, key, agent, shell, workspace, pane) drawn only through its views (`entity-text`); a
  status never by color alone (`status-role-scope`, `status-cue`); one dismissal control per
  dismissible overlay, none in a non-dismissible one (`overlay-dismiss`); zero error finding from
  `studio check`.
- The same in-page function counts distinct text styles and spacing values in the input mockup
  and the rebuilt model in the dark theme.
- A text style is the tuple of the first family in the computed font stack, size, weight, style,
  line height, letter spacing and text transform.
- A spacing value is a computed margin, padding or gap greater than 0 and at most 64 px after
  rounding to hundredths of a pixel.
- The spacing count excludes `auto` margins, including when layout resolves them to a length
  within that range.
- **Fidelity**: after the steps in §8, the eval brief has the visual critic compare each rebuilt
  state with the same state of the input mockup, three states per call. It lists dropped content
  and actions.
- One restore pass handles the critic's findings. Any remaining deviation is recorded with its
  reason in the run's report and in `DESIGN.md` as a proposed decision.

## 8. The agents

- The instructions ship in this repository as a Claude Code plugin under `plugin/`: a skill
  `studio:direct` for the art director, one agent per worker level (`tokens`, `entities`, `kit`,
  `layout`, `page`), and the visual critic.
  Each worker's instructions fit in about one page.
- The repository's `.claude-plugin/marketplace.json` lists the plugin at `./plugin`.
- Workers have `Read`, `Write`, `Edit`, `Glob`, `Grep` and `Bash`, plus the `mcp__studio__*`
  tools marked for workers in LIV §4.
- The visual critic has `Read` only.
- **Prerequisite**: the `studio` command on the `PATH`: in this repository, `pnpm build`, then
  `pnpm link --global` in `packages/cli`; the plugin's README says so. `studio` resolves React,
  esbuild and Playwright from its own installation, never from the product repo.
- The owner runs the art director in a Claude Code session opened in the product repo, with the
  plugin installed. It works through the CLI only: `studio render`, `studio check --json`,
  `studio impact`, `studio fixtures`, `studio ia`, `studio extract`.
- **The art director** turns each request into a change plan `{ level, targets, reason }`,
  `level` being `token`, `entity`, `component`, `layout` or `page`, `targets` the items it
  changes (token paths, entity types, component names, `layout`, page ids), at the highest level
  that explains the request.
- The art director's direct edits under `design/` are limited to `DESIGN.md` and the `stage`,
  `minTarget`, `viewports`, `locale` and `copy` fields of `studio.json`, and the direction
  snapshots in step 2.
- The art director applies `minTarget`, `viewports`, `locale` and `copy` as the brief specifies
  them.
- The art director assigns one item per worker, with one worker per item, and runs independent
  workers in parallel. An item is a component (its contract, implementation, stylesheet and
  pattern file), the icon set, a theme pair (both color files), one other token file (with
  `design/fonts/` owned by the tokens worker for `type.json`), the entities (`entities.json`
  with every fixture file), the layout, or a page.
- The art director runs at most 3 subagents at once, workers and visual critic counted together,
  wherever a step or a brief asks for calls in parallel: a larger batch runs in waves of 3, each
  sent once the previous one has returned. The workers sent back with their errors run once every
  item of the batch has had its first run, in waves of 3 as well.
- **A worker** edits only its item, then runs `studio check` on what it touched (a kit or token
  change: on every page `studio impact` lists), fixes its findings, and returns once none is an
  error, or after 5 rounds with the findings left. The art director sends a worker that returns
  with errors back once with them; after a second failure it stops the step and reports the
  findings (in an unattended run, it lists them at the end and goes on with the next step).
- **An iteration** starts only when `design/` has no uncommitted change. When it has some, the art
  director asks the owner to commit or discard them; in an unattended run it commits them first
  as `design: baseline`. Accepting commits `design/` only, as `design: <summary>`; refusing
  restores `design/` to `HEAD` (`git restore --staged --worktree design/` and `git clean -fd
  design/`). Nothing outside `design/` is touched.
- **First version, system before pages**, on an empty `design/`:
  1. **IA** (`stage: ia`): the entities worker writes entities with their fields. Then one
     page worker per page writes an IA skeleton with its route, archetype, bindings, one state
     and an empty tree. The layout worker writes the navigation after those states exist. The
     art director runs `studio ia`, shows `IA.md` and stops for the owner.
  2. **Direction**: tokens, extracted (brownfield) or proposed (greenfield: two or three
     directions), and one page flagged `"sample": true`, drawn with the seed kit; `stage:
     direction`. For several directions, a tokens worker writes each in turn into
     `design/tokens/`. `studio render --all --out design/.render/direction-<n>` writes its contact
     sheet with the sample and the IA skeleton pages. After rendering, the art director uses
     `Read` and `Write` to copy `design/tokens/` to `design/.render/direction-<n>/tokens/`.
     The art director shows the sheets and stops for the owner, then a tokens worker writes the
     chosen direction back.
  3. **Kit** (`stage: kit`): assign one kit worker per component that the pages use or need and
     one for icons. A new component gets its pattern file. An entities worker writes the entity
     views. A worker with nothing to change leaves its item untouched.
  4. **Layout** (`stage: layout`): the layout worker builds the app skeleton.
  5. **Pages** (`stage: pages`): one worker per page.
  Each step ends with `studio check` clean for its stage (§4.4). No page beyond the sample is
  filled before step 5.
- The owner has two checkpoints, at IA and direction. Acceptance ends the interactive run.
- At direction and at the end, the art director gives the contact sheet of `studio render
  --all` and runs the visual critic on its screenshots and rubric. The critic returns at most
  10 findings, which the art director turns into one more change plan and runs once.
- On the owner's acceptance it appends the decisions to `DESIGN.md` and commits.
- **Unattended run**: when the brief says no owner is present, the art director takes the two
  checkpoints itself (brownfield: the extracted tokens as they are, corrected only to pass the
  checks; greenfield: the first direction), writes each such decision as `(proposed)`, commits
  each step, and ends with the list of proposed decisions and of findings left for the owner.

## 9. Out of scope

- The studio page, the server, annotations and the channel (`LIV`); the handoff bundle and token
  export to Dart or Swift (`HOF`); Mobbin and the sdp interface (`MCP`); an MCP server for the
  agents (`LIV`).
- Builders, project-kit renderers, scanners for languages other than Dart and CSS, multi-user,
  anything hosted, publishing studio to a registry.
- Exercising focus, keyboard and dismissal behavior in a running preview; motion.
- The eval suite of reference briefs, from the architecture's "Measuring studio's quality": a
  later spec. FND-P6 is its first measurement.

## 10. Changes from the architecture

- Size classes depend on the width only; layouts that depend on height (herdr's landscape phone)
  are drawn at extra viewports of their width's class.
- The critic renders at six widths plus extra viewports, not only at 375, 768 and 1280; pictures
  for people stay at 375, 768 and 1280.
- Brownfield extraction reads tokens and components; the layout is rebuilt, not extracted.
- The seed kit adds `Menu`, for the toolbar-to-overflow adaptation; tables are not in the mobile
  seed. Kit stylesheets have no media queries and no motion.
- `design/archetypes/`, `design/fonts/`, `design/icons/`, `design/IA.md`, `design/extract/`,
  `size.json` and `studio.json` are added to the model's files.

## 11. Code layout

- `packages/core`: pure TypeScript, no Node or DOM API: schemas, token resolver, model loader from
  a map of file paths to contents, model checks, fixture derivation, the scanner's parsers, the
  seed catalog under `packages/core/seed/`, and the test fixtures under
  `packages/core/fixtures/`. It replaces its placeholder `tokenSchema`.
- The seed catalog consists of plain files included in `@studio/core`'s package files. The
  workspace CLI reads `../../core/seed` relative to its module in `src/` or `dist/` and passes
  core a map of file paths to contents.
- `packages/renderer-web`: the React drawing of a composed tree with a kit (its placeholder
  `Preview` is replaced).
- `packages/critic` (new): the render worker, esbuild, Playwright, axe and the render checks;
  it depends on `core` and `renderer-web`.
- `@studio/critic` pins Playwright to `1.65.1`. Install its Chromium with
  `pnpm --filter @studio/critic exec playwright install chromium`.
- `packages/cli`: file system access, git, the commands of §5; it depends on `core`, and on
  `critic` from FND-P3.
- Relative imports carry their `.js` extension. A package that uses Node APIs lists
  `@types/node` and `"types": ["node"]` in its `tsconfig.json`; `core` and `renderer-web` do not.
- TypeScript 7 has no compiler API: the kit source checks parse TSX with `typescript@5` (as the
  dependency alias `typescript5`), and CSS with a small tokenizer.
- Biome skips `packages/*/fixtures/`, which holds deliberately invalid files.

## Plans

### FND-P1: Model schemas, loader and model checks

- **Scope**: §2 schemas in `packages/core` (every file of §2.1), the token resolver, the loader,
  the model checks of §4.1, the stages of §4.4 for those checks, `studio check` without rendering,
  `studio ia`, the package layout of §11 for `core` and `cli`. A complete demo model,
  `packages/core/fixtures/notes/` (a two-page notes app at `stage: pages`, whose kit is a copy of
  the components it uses, written for the tests), is its first user.
- **Restrictions**: no render check (FND-P3); `--changed` and `impact` arrive with FND-P3; the
  seed catalog arrives with FND-P2.
- **Acceptance**: the demo model checks clean; one invalid variant of it per model check id
  raises exactly that finding, with its file and its pointer (JSON) or line (TSX, CSS, Markdown);
  malformed JSON gives its line; an
  unsupported `model` exits 2; `studio check --json` output parses against the finding schema;
  exit codes 0, 1 and 2 tested.
- **Notes**: zod 4 `z.strictObject`, with `$extensions` allowed by a catchall where §2.1 says;
  map zod's `unrecognized_keys` issue to one finding per key. Contrast uses the WCAG 2 relative
  luminance formula. Build the global index of state ids first.

### FND-P2: Seed catalog, `init` and fixtures

- **Scope**: the seed kit of §2.5 (16 contracts and their web implementations) and its icons, the
  5 archetypes, the patterns and decision tables of §2.6, `layers.json`, a seed
  `layout/app.json`, the placeholder tokens, `studio init` without `--extract`, `studio
  fixtures` (§2.4). The demo model switches to the seed kit and gets a page per archetype and a
  use of each seed component.
- **Restrictions**: the seed is checked by the model checks only, until FND-P3 renders it.
- **Acceptance**: `studio init` in an empty git repository gives a model that passes `studio
  check` at `stage: ia`; `init` refuses an existing `design/`; `fixtures` output is
  byte-identical across two runs, and tests cover each derived set of §2.4 with empty, short,
  optional, `key`, `unique` (string, number, date) and `ref` fields; the demo model's `many` set
  passes the `fixture` check.

### FND-P3: Web renderer, `render` and render checks

- **Prototype, first**: the render worker of §3 renders a page whose kit has a component with a
  hook, a component that throws at render and one whose module fails to build, from a product
  directory outside this repository. Pass when the hook works, both failures become error boxes,
  and the healthy siblings render. Fallback: render each kit instance on its own and assemble
  the page from the pieces, keeping the same findings.
- **Scope**: §3, the render checks of §4.2, `studio render`, `render --all` and its contact
  sheet, `studio impact`, `studio check --changed` and `--quick`, `packages/critic`; the CI installs Chromium
  (`pnpm --filter @studio/critic exec playwright install --with-deps chromium`) before `pnpm check`, and the browser tests
  get a 60 s timeout.
- **Acceptance**: the demo model renders with zero error finding at every width, viewport and
  theme; one variant of it per render check id raises exactly that finding, and one legitimate
  exception per geometric check raises none (a centered `Stack`, a scroll container, an allowed
  truncation, a hidden input in its label); the `data-studio-*` attributes, `lang` and `<title>`
  are asserted on a rendered page; action links lead to existing files; Chromium is gone after a
  normal exit, a thrown error and SIGINT, asserted in a subprocess test; impact tests for a
  token, a layout component and a pattern; CI is green with the browser tests; the time of a full
  `studio check` of the demo model is printed; `--quick` does not report a variant whose only
  error appears at 600, in the dark theme or with a stress set.
- **Notes**: Playwright drives Chromium (`playwright` package, documented in the README);
  `@axe-core/playwright`'s `AxeBuilder.withTags()`. Measure computed styles with
  `getComputedStyle`. Keep the pool at 4 pages; Vitest keeps its 2 workers.

### FND-P4: Extraction and debt report

- **Scope**: §6.1 and §6.2, `studio init --extract`, `studio extract`.
- **Acceptance**: on a test tree of Dart and CSS files with known values, the inventory lists
  each one with its raw expression, resolved value and `file:line`; an alpha-blended, a
  `withValues` and a theme-instance color resolve; an unresolvable expression is listed with
  `null`; an unparsable file is in `skipped`; ignored directories are skipped; the debt report
  finds the planted near-duplicates, off-grid spacings and redundant components. On the copy of
  herdr's design system under `evals/herdr-nav/input/design_system/`, a test asserts the
  inventory holds `HerdrSpacing`'s constants, `HerdrTypography`'s two font families, and the
  light and dark `HerdrThemeTokens` colors.
- **Notes**: regex and a light tokenizer; no Dart analyzer. CIEDE2000 from a small tested
  function, no dependency.

### FND-P5: Agent instructions

- **Prototype, first**: a throwaway script compiles a restricted JSX (one element per node, the
  node's fields as attributes, slots as `<slot name>` children, no expression but string and
  number literals; an object or list value, such as an action or a `when`, is one attribute
  holding its JSON as a string) to the JSON page model. On a scratch model with the seed kit and the entities
  host, key and agent, for 5 states of the pinned input (`SSH-MACHINES`, `AUT-KEYS-LIST`,
  `FEED-BY-WS`, `TERM-FULL-PREVIEW`, `AUT-DELETE-KEY-CONFIRM`), a page worker writes each page as
  JSON, then, in a fresh session, as that JSX checked through the script, alternating which goes
  first. Measured per page: time from brief to clean `studio check`, and check rounds. Pass when
  JSON's total time and total rounds are each at most 1.5 times JSX's. On failure, the compiler
  becomes part of `packages/core`, tested by round trips on the demo model, and page workers
  write JSX; the model stays JSON.
- **Scope**: §8, the `plugin/` directory and its README (with the Claude Code version it was
  verified on), `AGENTS.md`'s layout table updated.
- **Acceptance**: `claude plugin validate plugin/` passes; each worker's instructions are at most
  80 lines; in a fresh git directory, `claude -p --plugin-dir <plugin> --allowedTools <list>
  --max-turns 400 "Use the studio:direct skill, unattended: <brief>"` on a greenfield brief (a
  two-page notes app), within 60 minutes and at most 2 attempts, runs steps 1 to 5 and ends with
  `studio check` clean; its transcript shows a call to each worker agent and to the visual critic;
  the command, the contact sheet and the transcript are in the PR.

### FND-P6: herdr's `NAV`, rebuilt

- **Scope**: §7, run unattended with the plugin on herdr-anywhere's branch `studio/nav-model`
  (pushed with the owner's credentials; `design/` only). This plan's PR, in this repository,
  holds `evals/herdr-nav/`: a script that captures each state of the input mockup at its viewport
  and counts its distinct text styles and spacing values (the "before" metrics), the same counts
  on the rebuilt model (the "after"), and `report.md`: both metrics, the times of §4.3, the time
  per page worker, the fidelity deviations (the landscape and tablet states listed when they
  differ), the herdr branch and commit, and the defects of studio found by the run. A defect
  that blocks this acceptance is fixed in this PR; any other is a new issue. At most 2
  unattended runs. Proposing the branch to herdr-anywhere as a pull request is a step outside
  this plan.
- **Acceptance**: every one of the 57 state ids is a state of herdr's model; `studio check` on it
  returns no error; the metrics of §7 hold; every dropped content is restored or listed as a
  deviation; the times of §4.3 hold; the report names the pushed herdr commit, the contact sheet
  and the proposed decisions.
