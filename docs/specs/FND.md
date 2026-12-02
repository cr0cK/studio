---
code: FND
status: draft
tracking: "#3"
version: v0.1
created: 2026-12-02
---

# studio — FND specification

FND is the foundation of studio, from [`docs/architecture.md`](../architecture.md): the
platform-neutral design model under a product's `design/`, its schemas, the seed catalog, the web
renderer, the deterministic critic, the `studio` CLI, the instructions of the art director and the
workers, and a first run on herdr-anywhere that rebuilds its `NAV` mockup as one consistent system.
Everything runs from a terminal: the studio page is `LIV`, the handoff bundle is `HOF`, Mobbin and
the sdp interface are `MCP`.

## 1. Terms

- **Product repo**: the repository whose UI is designed. It holds the design model in `design/`.
- **Design model**: every file under `design/`, platform-neutral, versioned with the product.
  Builders read it and never write it.
- **Primitive**: a layout or content node that studio itself implements: `Stack`, `Inline`,
  `Grid`, `Section`, `Text`, `Icon`, `Entity`, `Collection`.
- **Kit component**: a component of the product, defined by a contract in `design/kit/` and one
  web implementation.
- **Entity**: a business object of the product (a host, an agent, a workspace), declared once in
  `design/entities.json` with its canonical views.
- **Archetype**: a page model (list-detail, form, dashboard, settings, auth) with its slots, its
  rules, and its adaptation per size class.
- **Page**: one JSON tree under `design/pages/<feature>/`, built on one archetype, with named
  states.
- **State**: one named configuration of a page: which fixtures feed its data, which flags are set,
  which overlay is open.
- **Size class**: compact (width < 600 px), medium (600 to 839 px), expanded (>= 840 px).
- **Finding**: one result of the critic, in JSON.
- **Provenance**: where a token, contract or decision comes from: `seed`, `extracted` (with its
  source locations), `proposed`, or `hand`.

## 2. The design model

### 2.1 Files

| Path | Content |
|---|---|
| `design/studio.json` | `{ "model": 1, "product": "<name>", "minTarget": 44 }`; `minTarget` is 44 or 48 (CSS px) |
| `design/DESIGN.md` | The intent, then the decisions, each a rule |
| `design/tokens/*.json` | Tokens in W3C DTCG format |
| `design/entities.json` | The entities and their canonical views |
| `design/data/<entity>.json` | The fixtures of each entity |
| `design/kit/<Name>.json` | A component contract |
| `design/kit/web/<Name>.tsx`, `.css` | Its web implementation |
| `design/archetypes/<name>.json` | An archetype |
| `design/patterns/<name>.md` | A usage guideline, or a family's decision table |
| `design/layers.json` | The layer stack |
| `design/layout/app.json` | The app skeleton, its zones and its navigation |
| `design/pages/<feature>/<page>.json` | A page tree and its states |
| `design/extract/` | What `studio init --extract` found, and the debt report (§6) |

- `packages/core` holds one zod schema per JSON file. Every schema is strict: an unknown field is
  an error. `model` is `1`; a model with another value is refused with the version it needs.
- A file that fails its schema is a `schema` finding with its path and the failing JSON pointer;
  the other checks skip that file and go on with the rest.
- Names: kit components are PascalCase, pages, archetypes, patterns and features are kebab-case,
  token paths are dot-separated lowercase.

### 2.2 `DESIGN.md`

- Two sections, `## Intent` (free prose) and `## Decisions`.
- Each decision is one bullet: `- **D<n>** (<YYYY-MM-DD>) <rule>`, numbered from 1, never
  renumbered. A decision that replaces an older one says `replaces D<k>`, and the older bullet
  stays, struck through with `~~`.
- `studio check` reports `design-md` when a section is missing or a decision bullet does not match
  that form.

### 2.3 Tokens

- Files: `color.light.json`, `color.dark.json`, `space.json`, `type.json`, `radius.json`,
  `elevation.json`, `size-class.json`. Each is a DTCG group. No other token file is read.
- **Color**: semantic roles only, in pairs: each surface role `color.<role>` has its text role
  `color.on-<role>`. Required roles: `background`, `surface`, `surface-raised`, `primary`,
  `danger`, `warning`, `success`, `info`, and `border`, `focus` (no `on-` pair). Both theme
  files hold exactly the same paths.
- **Contrast**: each `on-<role>` over its `<role>`, and `on-surface` over `background`, is at
  least 4.5:1 in each theme; `border` and `focus` over `surface` are at least 3:1. A pair below
  is a `token-contrast` finding, when tokens are checked, before any render.
- **Space**: `space.<step>` dimensions in px, each a multiple of 4, plus `space.0` = 0. At most
  10 steps. A value off the grid is a `space-grid` finding.
- **Type**: exactly the roles `display`, `title`, `heading`, `body`, `label`, `caption`, `code`,
  each a DTCG `typography` token (family, size, line height, weight). A missing or extra role is
  a `type-roles` finding.
- **Radius** and **elevation**: free scales, each at most 6 steps.
- **Size classes**: `size-class.json` holds the three classes with the bounds of §1, and nothing
  else; it is written by `studio init` and a different bound is a `schema` finding.
- Every token may carry `$extensions.studio.provenance` (§6.3).
- Tokens become CSS custom properties, `--<path with dashes>`, generated by the renderer. Nothing
  else reads token values.

### 2.4 Entities and fixtures

- `entities.json` maps each entity type to `{ label, icon, hue, fields, views }`.
  - `icon` is an icon name of the kit's icon set; `hue` is a color role.
  - `fields` maps a field name to `{ type: "string" | "number" | "boolean" | "date" | "enum",
    values? (enum), optional? }`.
  - `views` has exactly `ref` (inline chip), `row`, `card` and `header`, each a node tree (§2.7)
    whose `bind` refer to the entity's fields.
- `data/<entity>.json` maps a fixture set name to a list of records. `typical` is written by hand
  or by an agent, with at least 3 records. The other sets are derived from it by
  `studio fixtures`, deterministically, and rewritten whole each time:
  - `empty`: no record;
  - `long`: each string field three times as long, with no break opportunity for its first 40
    characters;
  - `many`: 500 records, cycling through `typical`, with unique values for string fields;
  - `sparse`: every optional field removed;
  - `i18n`: each string 30 % longer, with accented characters.
- A record that fails its entity's fields is a `fixture` finding.

### 2.5 Kit

- A contract `kit/<Name>.json`: `{ name, description, variants, states, slots, props, tokens,
  interactive, truncate, adapt, provenance }`.
  - `variants` maps an axis to its values, the first being the default.
  - `slots` maps a slot to `{ accepts: [component or primitive names], required, many }`.
  - `props` maps a prop to a type (`string`, `number`, `boolean`, an enum list, or `action`).
  - `interactive: true` makes every rendered instance subject to the touch target check.
  - `truncate: true` allows its text to be truncated (§4.3).
  - `adapt` maps a size class to `{ as: <component> }` or `{ variant: {...} }`, the form it
    takes at that class.
- The web implementation is a React component `kit/web/<Name>.tsx` with a stylesheet
  `kit/web/<Name>.css`, which the renderer loads. It may only:
  - use `var(--…)` values for colors, lengths and z-index in its CSS (`kit-literal` otherwise;
    `0`, `100%`, `auto`, `none` and unitless line heights are allowed);
  - render no `style` attribute (`kit-inline-style`);
  - put no margin on its root element (`kit-margin`): only primitives space things;
  - use the status roles (`danger`, `warning`, `success`, `info`) only when the contract is
    `Status`, `Banner`, `Toast`, or a variant named `destructive` (`status-role-scope`).
- An action prop is `{ kind, to?, confirm? }`, `kind` being `navigate`, `submit`, `dismiss`,
  `destructive`, or `custom`; `to` is `<page>#<state>`.
- **The seed kit**, for mobile, has 15 components: `Button` (variants `primary`, `secondary`,
  `ghost`, `destructive`), `IconButton`, `TextField`, `Switch`, `Chip`, `Status`, `ListItem`,
  `Card`, `AppBar`, `NavBar`, `Dialog`, `Sheet`, `Toast`, `Banner`, `Progress`. `Status` requires a
  text `label` and an `icon`: a status is never shown by color alone.

### 2.6 Archetypes, patterns, layers, layout

- **Archetypes**: the seed has `list-detail`, `form`, `dashboard`, `settings`, `auth`. Each is
  `{ name, slots, rules, adapt }`. The archetype draws the page title as the only `h1`.
  - `list-detail`: slots `list`, `detail`, `actions`; two panes at expanded; at compact and
    medium, one pane, the detail pushed over the list when a state selects a record.
  - `form`: slots `fields`, `actions`; exactly one primary action.
  - `dashboard`: slots `summary`, `sections`.
  - `settings`: slots `groups`.
  - `auth`: slots `fields`, `actions`; exactly one primary action.
- **Patterns**: each `patterns/<name>.md` has the headings `Purpose`, `Use when`, `Do not use
  when`, `Anatomy`, `Variants`, `States`, `Behavior`, `Accessibility`, `Layer`, `Adaptation`,
  `Pages`. A family file (`overlays.md`, `feedback.md`, `navigation.md`, `forms.md`,
  `data-display.md`, `empty-states.md`) holds its decision table instead. A missing heading is a
  `pattern` finding. `Pages` is rewritten by `studio check --fix-index` from the pages that use
  the pattern's component.
- **Layers**: `layers.json` lists, in order, `base`, `sticky`, `popover`, `drawer`, `modal`,
  `toast`, `tooltip`; each has `{ elevation (a token), scrim, focusTrap, over: [layers it may
  open over] }`. The renderer stacks overlays by layer, never by a free z-index.
- **Layout**: `layout/app.json` is `{ zones, navigation, adapt }`: zones are named node trees
  with a `Slot` for the page; `navigation` lists `{ label, icon, to }`; `adapt` gives the
  navigation form per size class (`sidebar`, `bottom-bar`, `drawer`).
- `studio init` copies the seed catalog (kit, archetypes, patterns, layers, layout) into
  `design/`, each item with `provenance: seed`. From then on it is the project's: a change to a
  seed item is a decision in `DESIGN.md`.

### 2.7 Pages and states

- A page is `{ id, archetype, title, route, data, tree, states }`.
  - `data` maps a binding name to `{ entity, cardinality: "one" | "many", local? }`; `local:
    true` marks data the product holds on the device, which is never loading nor in error.
  - `tree` maps each slot of the archetype to a list of nodes.
- A node is a primitive or a kit component: `{ type, id?, props?, children? | slots?, when?,
  priority? }`.
  - `Stack`, `Inline` (`gap`: a space step; `align`: `start`, `center`, `end`, `stretch`;
    `wrap`), `Grid` (`gap`, `minColumn`: a space step multiple); no other node has a spacing
    prop, and no node takes a raw length, color, or CSS.
  - `Section` (`title`): its heading level is its depth, from `h2`.
  - `Text` (`role`: a type role; `text`): UI copy written in the page.
  - `Entity` (`bind`: a `one` binding; `view`), `Collection` (`bind`: a `many` binding; `view`;
    `layout`: `stack` or `grid`). Entity data reaches a page only through them: a page node
    has no field `bind`, only entity views do.
  - `id` is unique in the page; a node without one is named by its path (`list.0.2`).
- A state is `{ id, label, data, flags?, overlay? }`.
  - `data` maps every binding to a fixture set name, or to `loading` or `error`.
  - `flags` maps a flag name to a string or boolean.
  - `overlay` is a node tree (a `Dialog`, `Sheet`, `Toast`, or popover component) drawn on its
    layer over the page.
  - A node's `when` maps flags, and bindings as `@<binding>`, to a value or a list of values;
    the node is drawn only when every entry holds (`"@hosts": "empty"` holds when the binding's
    set is `empty`).
- State ids are uppercase and unique across the whole model, so a state is named
  `<page>#<STATE>` and its id alone.
- Every page has, for each `many` binding not `local`, a state where it is `empty`, one where it
  is `loading`, and one where it is `error`; for each `one` binding not `local`, `loading` and
  `error`. A missing one is a `states-required` finding.
- `priority` is `primary` (default) or `secondary`. At compact, the `secondary` nodes of a
  `Section` leave the flow and are gathered at its end behind one disclosure labeled "More",
  drawn by the archetype.
- Adaptation composes in this order, each on the result of the previous: the layout's variant
  for the size class, then the archetype's, then each component's `adapt`, then `priority`.
  A page holds no other size-related field.

## 3. The renderer

- `packages/renderer-web` draws a page state, at a width and a theme, as static HTML: React
  rendered on the server, the token CSS and each used kit stylesheet inlined, no script.
- Each element it draws carries `data-studio-page`, `data-studio-state`, `data-studio-node`,
  and, when they apply, `data-studio-component`, `data-studio-variant`,
  `data-studio-entity`.
- The output is semantic HTML: landmarks from the layout zones, `button` and `a` for actions by
  kind (`navigate` is a link), labeled fields, headings from `Section` depth.
- At compact, the page is drawn in a device frame of the given width (default 375) and a height
  of 812; medium and expanded render the bare page, height free.
- A kit implementation that throws is drawn as a labeled error box, and reported as a `render`
  finding; the rest of the page still renders.

## 4. The critic

`studio check` runs every check below and returns the findings. A finding is
`{ check, severity: "error" | "warning", file, page?, state?, width?, theme?, node?, component?,
message }`.

### 4.1 Model checks, without rendering

| Check | Error when |
|---|---|
| `schema`, `fixture`, `design-md`, `pattern` | §2 |
| `token-contrast`, `space-grid`, `type-roles` | §2.3 |
| `kit-literal`, `kit-inline-style`, `kit-margin`, `status-role-scope` | §2.5 |
| `unknown-ref` | A node, view, action `to`, or `confirm` names a component, entity, view, binding, page or state that does not exist |
| `states-required` | §2.7 |
| `primary-action` | More than one `Button` of variant `primary` can be drawn in one state on the base layer, or in one overlay; or a `form` or `auth` page has a state with none |
| `overlay-single` | A state opens more than one overlay on the `modal` layer |
| `overlay-dismiss` | An overlay holds more than one action of kind `dismiss`, or its primary action is a `dismiss` |
| `destructive-confirmed` | An action of kind `destructive` outside a `Dialog` has no `confirm`, or its `confirm` names a state whose overlay is not a `Dialog` holding a `destructive` action |
| `long-form-in-modal` | A `Dialog` holds more than 3 input components (`TextField`, `Switch`, and any contract whose `props` include `value`) |

### 4.2 Render checks

Each state is rendered at the widths 360, 599, 600, 839, 840 and 1280 (each class's narrowest
width, and both sides of each class boundary), in both themes, with its fixtures as written. A
state whose data uses `typical` is also rendered with `long`, `many`, `sparse` and `i18n` in its
place, at 360 and 1280, in the light theme.

| Check | Error when |
|---|---|
| `off-scale-spacing` | A computed padding, gap or margin of a drawn element is not 0 nor a `space` value |
| `alignment` | Two block children of one `Stack` have left edges 1 to 3 px apart |
| `touch-target` | An element of an `interactive` component, or a `button`, `a` or `input`, is smaller than `minTarget` × `minTarget` |
| `overflow` | The page scrolls horizontally, or an element's content overflows its box |
| `truncation` | Text is cut (ellipsis or clipped) in a component whose contract has no `truncate: true`, or a truncated text has no accessible full text |
| `line-length` | A `body` text block holds more than 75 characters per line (warning below 45, at medium and expanded only) |
| `heading-order` | Not exactly one `h1`, or a heading level skipped |
| `axe` | An axe-core violation of the `wcag2a`, `wcag2aa` or `wcag21aa` tags, each one a finding, contrast included |
| `render` | §3 |

### 4.3 Behavior

- `studio check` with no argument checks the whole model; with pages, only those pages and the
  tokens; with `--changed`, the pages that use a file changed since `HEAD`, through `impact`.
- It writes findings as text, or as one JSON array with `--json`. It exits 0 with no error, 1
  with at least one error, 2 when it could not run (no `design/`, no browser).
- It renders in one headless Chromium, at most 4 pages at a time, and closes it on exit, on
  error and on Ctrl-C.
- Time: the whole herdr model of §7 is checked in at most 120 s on the reference machine (the
  owner's workstation), and one page in at most 10 s; FND-P6 records both.

## 5. The CLI

`studio` finds `design/` in the current directory or its nearest parent; without one, every
command but `init` exits 2 with "no design/ found; run studio init".

| Command | Does |
|---|---|
| `studio init [--extract <path>...]` | Writes `design/` with `studio.json`, the seed catalog and empty tokens to fill; refuses (exit 2) when `design/` exists. With `--extract`, also runs the scanner of §6 on each path |
| `studio fixtures` | Rewrites the derived fixture sets of §2.4 |
| `studio check [<page>...] [--changed] [--json]` | §4 |
| `studio render <page>[#<STATE>] [--width <px>] [--theme light\|dark] [--out <dir>]` | Writes `<STATE>.<theme>.<width>.html` and `.png` per state; by default every state of the page, at 375, 768 and 1280, in both themes, into `design/.render/` (ignored by git) |
| `studio render --all [--out <dir>]` | Every state of every page, plus an `index.html` contact sheet, grouped by feature and page, that shows each state at the three widths |
| `studio impact <Component\|token path\|entity>` | The pages that use it, one per line, or JSON with `--json` |
| `studio up` | Prints "studio up arrives with LIV" and exits 2 |

## 6. Extraction from an existing product

### 6.1 The scanner

- `studio init --extract <path>` scans source files and writes `design/extract/inventory.json`:
  every literal it finds, with its kind (`color`, `length`, `text-style`, `radius`,
  `component`), its value, and each `file:line` where it occurs.
- It reads Dart (`Color(0x…)`, `Colors.*`, `fontSize`, `fontWeight`, `fontFamily`, `height`,
  `TextStyle(...)`, `EdgeInsets.*`, `SizedBox(width|height)`, `BorderRadius.*`, `static const`
  numbers and colors, and every `class … extends StatelessWidget|StatefulWidget` as a
  component, with its constructor parameters) and CSS (custom properties and literal values).
  Other languages are out of scope.
- It never runs the product's code; a file it cannot parse is listed under `skipped` with the
  reason.

### 6.2 The debt report

`design/extract/debt.md`, computed from the inventory by code:

- distinct text styles (size, weight, family) and their count;
- spacing values, those off the 4 px grid marked;
- near-duplicate colors (CIEDE2000 distance below 3), grouped;
- components whose constructor parameters are the same set, or a subset of one another.

### 6.3 Provenance and hand work

- The art director maps the inventory to tokens and contracts (§8). Each token and contract it
  writes from the inventory carries `provenance: { source: "extracted", from: ["file:line", …] }`.
- Anything written by hand or by an agent without a source is `hand` or `proposed`. A hand
  correction of an extracted item turns it into `hand` and keeps its `from`.
- Pages are never extracted: they are rebuilt by the page workers from the product's mockup and
  spec.

## 7. The first run: herdr-anywhere's `NAV`

- Input: herdr-anywhere's `NAV` mockup with its 57 states as measured on 2026-12-02 (screens:
  hosts, form and auth; SSH key vault; agents, shells and workspaces; list inline and
  fullscreen; landscape and tablet), herdr's `docs/specs/` (`SSH`, `AUT`, `NAV`), and its
  `app/lib/src/design_system/`. FND-P6 snapshots the mockup into `evals/herdr-nav/input/`.
- Output: herdr's `design/`, with `minTarget` 48, its tokens and contracts extracted from its
  design system, a page per route, and each of the 57 mockup states as a state with the same id.
  It is proposed to herdr-anywhere as a pull request that adds `design/` and changes nothing
  else.
- It must remove the measured drift: at most the 7 type roles; every spacing on the scale; each
  entity (host, key, agent, shell, workspace, pane) drawn only through its views; a status
  never by color alone; one dismissal control per overlay; zero error findings over every state,
  width and theme.

## 8. The agents

- The instructions ship in this repository as a Claude Code plugin under `plugin/`: a skill
  `studio:direct` for the art director, one agent per worker level (`tokens`, `entities`, `kit`,
  `layout`, `page`), and the rubric of the visual critic. Each worker's instructions fit in about
  one page.
- The owner runs the art director in a Claude Code session opened in the product repo, with the
  plugin installed. It works through the CLI only: `studio render`, `studio check --json`,
  `studio impact`, `studio fixtures`.
- **The art director** turns each request into a change plan `{ level, targets, reason }`,
  `level` being `token`, `entity`, `component`, `layout` or `page`, at the highest level that
  explains the request. It never edits `design/` itself; it dispatches workers, one file each,
  never two workers on one file, and runs independent workers in parallel.
- **A worker** edits only its file, then runs `studio check` on what it touched (a kit or token
  change: on every page `studio impact` lists), fixes its findings, and returns only once none is
  an error, or after 5 rounds, with the findings left.
- **First version, system before pages**: on an empty `design/`, the art director runs, in
  order: 1. IA (entities, pages, navigation, one archetype per page), then stops for the owner;
  2. direction (tokens extracted or proposed, one sample page drawn with the seed kit), then
  stops for the owner; 3. kit; 4. layout; 5. pages, one worker per page. Each step ends with
  `studio check` clean. No page beyond the sample is written before step 5.
- At each owner checkpoint it gives the contact sheet of `studio render --all`, and runs the
  visual critic, an agent that reads only the screenshots and the rubric and returns at most 10
  findings.
- On the owner's acceptance it appends the decisions to `DESIGN.md` and commits `design/` as
  `design: <summary>`; a refusal reverts the iteration's files.
- **Unattended run**: when the brief says no owner is present, the art director takes the two
  checkpoints itself (brownfield: the extracted tokens as they are; greenfield: the first
  direction), writes each such decision as `- **D<n>** (<date>) (proposed) <rule>`, commits, and
  ends with the list of proposed decisions for the owner to accept or change later.

## 9. Out of scope

- The studio page, the server, annotations and the channel (`LIV`); the handoff bundle and token
  export to Dart or Swift (`HOF`); Mobbin and the sdp interface (`MCP`); an MCP server for the
  agents (`LIV`).
- Builders, project-kit renderers, scanners for languages other than Dart and CSS, multi-user,
  anything hosted.
- The eval suite of reference briefs from the architecture's "Measuring studio's quality": a later
  spec. FND-P6 is its first measurement, by hand.

## Plans

### FND-P1: Model schemas, loader and model checks

- **Scope**: §2 schemas in `packages/core` (every file of §2.1), the loader that reads a
  `design/` into a typed model with its `schema` findings, the model checks of §4.1, and
  `studio check` (§4.3, §5) without rendering.
- **Restrictions**: no render check (FND-P3); `studio check --changed` and `impact` arrive with
  FND-P3; no seed catalog yet, so tests use fixture models.
- **Acceptance**: a valid fixture model checks clean; one invalid fixture model per check id of
  §4.1 raises exactly that finding, with its file and node; `studio check --json` output parses
  against the finding schema; exit codes 0, 1 and 2 are tested.
- **Notes**: zod 4 strict objects (`z.strictObject`). DTCG `typography` and `dimension` values
  follow the 2025 format (`{ value, unit }`); check the DTCG spec's current draft first. Contrast
  uses the WCAG 2 relative luminance formula. State ids are global: build an index of them first.

### FND-P2: Seed catalog, `init` and fixtures

- **Scope**: the seed kit of §2.5 (15 contracts and their web implementations), the 5
  archetypes, the patterns and decision tables of §2.6, `layers.json`, a seed `layout/app.json`,
  `studio init` without `--extract`, `studio fixtures` (§2.4).
- **Restrictions**: the seed is checked by the model checks only, until FND-P3 renders it.
- **Acceptance**: `studio init` in an empty directory, then filling the tokens with a test set,
  gives a model that `studio check` passes; `init` refuses an existing `design/`; `fixtures`
  output is byte-identical across two runs and each derived set matches §2.4.
- **Notes**: the seed lives in `packages/core/seed/`, copied as is. Its web implementations use
  only the token custom properties; the token file names fix the custom property names.

### FND-P3: Web renderer, `render` and render checks

- **Scope**: §3, the render checks of §4.2, `studio render`, `render --all` and its contact
  sheet, `studio impact`, `studio check --changed`.
- **Acceptance**: the seed catalog renders with zero error finding at every width and theme; one
  fixture page per render check id raises exactly that finding; the `data-studio-*` attributes of
  §3 are asserted on a rendered page; a throwing kit component yields a `render` finding and the
  rest of the page; Chromium is gone after exit, Ctrl-C and a thrown error.
- **Notes**: the kit `.tsx` of the product repo is bundled with esbuild at render time, with
  `react` resolved from studio. Playwright drives Chromium (`playwright` package; the browser is
  installed by `pnpm exec playwright install chromium`, documented in the README). axe-core runs
  in the page through `@axe-core/playwright`. Measure computed styles with
  `getComputedStyle`, line length with the role font's average character width. Keep the pool at
  4 pages.

### FND-P4: Extraction and debt report

- **Scope**: §6.1 and §6.2, `studio init --extract`.
- **Acceptance**: on a test tree of Dart and CSS files with known literals, the inventory lists
  each one with its `file:line`; an unparsable file is in `skipped`; the debt report finds the
  planted near-duplicate colors, off-grid spacings and redundant components. On herdr's
  `app/lib/src/design_system/`, the run finishes and its counts are recorded in the PR.
- **Notes**: regex and a light tokenizer are enough; no Dart analyzer. CIEDE2000 from a small
  tested function, no dependency.

### FND-P5: Agent instructions

- **Prototype, first**: on 5 states of herdr's `NAV` (one per mockup screen), a page worker
  writes each page as JSON, then as a restricted JSX (primitives and kit tags only, compiled to the
  same JSON). Pass when JSON reaches a clean `studio check` in at most 1.5 times the time and the
  rounds of JSX. On failure, the page worker writes restricted JSX, and this plan adds its
  compiler to `packages/core`; the model stays JSON.
- **Scope**: §8, the `plugin/` directory and its README, `AGENTS.md`'s layout table updated.
- **Acceptance**: the plugin loads in Claude Code (`claude plugin validate`); each worker's
  instructions are at most 80 lines; on a greenfield brief (a two-page notes app), unattended,
  the art director runs steps 1 to 5 and ends with `studio check` clean, transcript and contact
  sheet in the PR.

### FND-P6: herdr's `NAV`, rebuilt

- **Scope**: §7, run with the plugin on herdr-anywhere; `evals/herdr-nav/` in this repository
  holds the input snapshot and `report.md`: the drift metrics before and after, the check times
  of §4.3, the time per page worker, and the defects of studio found during the run. Defects in
  studio's code or instructions found by the run are fixed in this PR.
- **Acceptance**: every one of the 57 state ids is a state of herdr's model; `studio check` on it
  returns no error; the metrics of §7 hold; the herdr pull request is open, with the contact sheet
  and the proposed decisions in its description.
- **Notes**: the run is unattended (§8): the owner judges the contact sheet and the proposed
  decisions on the herdr pull request, outside this plan.
