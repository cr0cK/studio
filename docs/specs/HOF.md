---
code: HOF
status: draft
version: v0.3
created: 2026-12-02
tracking: "#6"
builds-on: FND
---

# studio — HOF specification

HOF is the handoff of [`docs/architecture.md`](../architecture.md): `studio export`, which writes
a bundle from which an agent with no other context implements a feature in any stack, and
`studio compare`, which proves the result matches the reference screenshots. It keeps every rule
of `FND`; it reads the design model and never changes it, except `design/.gitignore` (§1). §9
lists what it changes from the architecture.

## 1. `studio export`

- `studio export <feature> [--out <dir>] [--commit <sha>]` writes the bundle of one feature (a
  directory of `design/pages/`) into `<dir>`, by default `design/.export/<feature>/`.
- Without `--commit` it reads the working tree, and adds `/.export/` to `design/.gitignore`
  when missing. With `--commit` it extracts `design/` at that commit into a temporary directory
  and checks, renders and exports from it alone, writing nothing into `design/` but the
  destination.
- **Destination**: `<dir>`, resolved with `realpath` on its nearest existing ancestor, must not
  contain, nor be inside, `design/` (other than `design/.export/`), and must be missing, empty, or
  a previous bundle, recognized by its `bundle.json`. Otherwise export exits 2 and writes nothing.
- **Gate**: it runs the full `studio check` on the feature's pages and the shared files. With
  any error it exits 1 and prints the findings; when the check cannot run it exits 2; an unknown
  feature exits 2. In each case nothing is written.
- **Atomic**: the bundle is built in a sibling directory `<dir>.tmp-<pid>`. To publish it, the
  previous bundle is renamed to `<dir>.old-<pid>`, the new one renamed to `<dir>`, then the old
  one removed. A failure before the second rename renames the old bundle back. An export that
  finds `<dir>` missing and a `<dir>.old-*` left by an interrupted run renames it back first. The
  two siblings are the only paths written outside `<dir>`.
- **Inputs**: `bundle.json` records `{ feature, studio version, head, dirty }` (`head` is `--commit`
  when given, and `dirty` then false). For the same inputs and the same studio version, every file
  but the PNGs is byte-identical: no timestamp is written, and the render worker's clock is fixed at
  2026-01-01T12:00:00Z, time zone UTC.
- Kit code runs as FND §3 and LIV §2 say: trusted product code, in the render worker. A kit
  component that throws or suspends during export is a `render` error, so export fails.

## 2. The bundle

| Path | Content |
|---|---|
| `HANDOFF.md` | The entry point (§3) |
| `bundle.json` | §1 |
| `model.json` | `studio.json`'s `model`, `product`, `minTarget`, `viewports` |
| `tokens/source/` | The DTCG files, as in `design/tokens/` |
| `tokens/tokens.css`, `tokens/tokens.dart`, `tokens/Tokens.swift` | Generated (§4) |
| `tokens/fonts/` | The font files of the type tokens, with the license files found next to them (§6) |
| `icons/` | The icons the bundle's nodes use |
| `kit/<Name>.json`, `kit/web/` | The contracts of the components in the closure (below), and their web implementations, as a reference |
| `patterns/` | The patterns whose `component` is in the closure, and every family file |
| `archetypes/`, `layers.json`, `entities.json`, `layout/` | The feature's archetypes, all layers, its entities, the layout whole |
| `data/` | Every fixture set the feature's states name, for its entities |
| `pages/<page>.json`, `pages/<page>.md` | Each page tree, and its intent (§3) |
| `flows.json` | The navigation graph (§5) |
| `reference/` | Every state drawn (§6) |
| `DESIGN.md` | The decisions, as in `design/` |

- **The closure** of a feature: every node of its pages' trees, states and overlays, and of the
  layout; for each node that is a component, its contract, and the components of its `adapt.as`,
  recursively; for each `Entity`, `Collection` or entity reference, the entity, its icon, its four
  views and their nodes, recursively; for each kit implementation, the files under
  `kit/web/` it imports. Slot `accepts` lists are not followed: in the bundle they are narrowed to
  the names the bundle holds. The bundle holds no reference to a component, entity, icon or
  fixture outside it, except action targets outside the feature, which `flows.json` lists.

## 3. `HANDOFF.md` and the page intents

- `HANDOFF.md` is generated from a template in `packages/core`, and holds, in this order:
  - how to read the bundle, file by file;
  - the implementation order: tokens, primitives, kit, layout, pages;
  - the mapping of each primitive to Flutter, SwiftUI and the web: `Stack` (`Column`,
    `VStack`, flex column), `Inline` (`Wrap`; a wrapping `Layout` in SwiftUI, whose contract
    the file gives: children placed left to right, wrapping when the next one does not fit,
    with the gap on both axes; flex row with wrap), `Grid` (columns of at least `minColumn`),
    `Section` (a heading at its depth), `Text` (its type role), `Icon` (the SVG of `icons/`, sized
    by its type role or component), `Entity` and `Collection` (the entity's view), and the
    layout's `Slot` (where each page goes); and of each layer of `layers.json`;
  - the naming rule: a widget or component of the implementation keeps the component, variant
    and node names of the bundle;
  - the size classes, the extra viewports, and how the layout, archetypes and components adapt
    (FND §2.7);
  - the state values: a fixture set name, `<set>/<id>`, `loading`, `error`;
  - the acceptance: how to capture screenshots (§6) and run `studio compare` (§7).
  - the list of pages and their states, each linked to its `pages/<page>.md` and its references.
- `pages/<page>.md` holds the page's title, route and archetype, its `intent` (summary, and each
  pattern with why it was chosen), its data bindings, a table of its states (id, label, data,
  flags, overlay), the components it uses, and every decision of `DESIGN.md` that is not struck
  through and names the page, one of its states, or one of its components.

## 4. Tokens for each platform

- Generated by studio's own code, through FND's token resolver; no external tool.
- `tokens.css`: the custom properties of FND §2.3, the light theme on `:root`, the dark one on
  `[data-theme="dark"]`.
- `tokens.dart`: a `StudioColors` class with one `Color` field per role (sRGB ARGB, alpha kept)
  and two `static const` instances, `light` and `dark`; `StudioSpace` and `StudioRadius` with one
  `static const double` per step (logical pixels); `StudioElevation` with one
  `static const List<BoxShadow>` per step; `StudioType` with one `static const TextStyle` per type
  role: `fontFamily`, `fontSize`, `fontWeight`, `height` = the DTCG `lineHeight` multiplier as
  it is, `letterSpacing` in logical pixels.
- `Tokens.swift`: plain value types that compile without SwiftUI: `struct StudioRGBA { r, g, b,
  a: Double }`, `struct StudioColors` with one field per role and `static let light`, `dark`;
  `enum StudioSpace`, `StudioRadius` with `static let` `Double` values; `struct StudioShadow`
  and `enum StudioElevation`; `struct StudioTextStyle { family, size, weight, lineSpacing,
  tracking }` with `lineSpacing` = (`lineHeight` − 1) × `fontSize` and `tracking` =
  `letterSpacing`, and `enum StudioType`. A `#if canImport(SwiftUI)` block adds `Color` and
  `Font` accessors.
- Names: a token path becomes lower camel case, each `.` or `-` starting a new word
  (`color.on-surface` is `onSurface`, `space.4` is `s4`). Two paths that give the same name are
  a `token-name` error, and export fails.

## 5. `flows.json`

- `{ "states": [<STATE ids>], "edges": [{ "from", "to", "via", "kind" }] }`, built per state,
  after its `when` conditions: one edge per action drawn in that state (page, overlay or
  layout), with `from` the state, `to` its target state or `null`, `via` the node path, with
  `#<record id>` for a node drawn per record, and `kind` the action's kind; and one edge of kind
  `confirm` per `confirm`.
- A target outside the feature is kept, written `<page>#<STATE>`.

## 6. References

- Every state of the feature, in both themes, at the viewports `375`, `768`, `1280` and its
  extra viewports: a self-contained `reference/<STATE>.<theme>.<viewport id>.html` and its
  `.png` (FND §3), plus `reference/index.html`, a contact sheet, and `reference/manifest.json`,
  the list of every reference `{ state, theme, viewport, width, height }`.
- **Capture**: the viewport only, scrolled to the top, with no device frame: 375 × 812,
  768 × 1024, 1280 × 800, or the extra viewport's size; device scale factor 2; the fixtures each
  state names; animations, transitions and the caret off; locale `en`; the clock of §1.
- **Self-contained**: each HTML file embeds its CSS, its icons and its fonts (as data URLs), and
  loads nothing from the network. A font file a type token names (`$extensions.studio.fontFiles`,
  weight to path) that is missing fails the export with an `asset` error.
- The render checks of FND §4.2 also run on each reference, at its size; an error fails the
  export.
- A width, in the bundle, is in logical pixels: CSS px on the web, logical pixels in Flutter,
  points in SwiftUI. `HANDOFF.md` repeats the capture conditions, for each platform.

## 7. `studio compare`

- `studio compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>]
  [--max-diff <percent>] [--json]` runs without a `design/`.
- The selection is the references of `manifest.json` that match the filters. An empty selection,
  an unknown state, theme or viewport, or a reference file missing from the bundle exits 2.
- Each selected reference is compared with `<shots>/<STATE>.<theme>.<viewport id>.png`. A missing
  shot fails as "missing". A shot of another size fails as "size".
- The comparison is pixelmatch with `threshold` 0.1, anti-aliased pixels ignored; a shot passes
  when at most `--max-diff` percent of its pixels differ, 2 by default (§10 prototype). Each
  comparison writes `<shots>/compare/<name>.diff.png`. A shot not selected is ignored.
- It prints one line per selected reference (name, differing ratio, pass or fail) and a total,
  or with `--json` `{ results: [{ state, theme, viewport, ratio, outcome }], passed, failed }`;
  it exits 0 when every selected reference passes, 1 otherwise.

## 8. Out of scope

- Builders, and any generated implementation code other than tokens.
- GTK CSS and other token outputs.
- Changing the design model, and exporting several features at once.
- Checking the generated Swift against SwiftUI's own types (no macOS machine).
- How sdp uses the bundle (`MCP`).

## 9. Changes from the architecture

- Tokens are generated by studio's own code, not Style Dictionary; GTK CSS is deferred.
- References capture the viewport, not the full page.

## 10. Plans' order and prerequisites

- HOF-P1 starts once FND-P3 is merged (it needs the full `studio check`), HOF-P2 once FND-P3 is
  merged, HOF-P3 once FND-P6 is merged, on the herdr model commit its report names.

## Plans

### HOF-P1: The bundle, without references

- **Scope**: §1 to §5, `HANDOFF.md` without its acceptance section until HOF-P2.
- **Restrictions**: no `reference/` (HOF-P2); `HANDOFF.md` says "references: not produced yet".
- **Acceptance**: export of FND's demo model gives the files of §2; closure tests with a
  component used only in an overlay, one reached only through `adapt.as`, a nested entity view,
  and an unused component (absent); a state using `long` exports that set; two exports are
  byte-identical; export refuses a check error, a check that cannot run, an unknown feature, and
  each forbidden destination, leaving a previous bundle intact; a failure injected between the two
  renames, and an interrupted run, leave the previous bundle in place; `--commit` exports a commit
  while the working tree differs, and leaves `design/` untouched; golden-file tests for the three
  token files, with an alpha color, a shadow and a name collision; `tokens.dart` passes
  `flutter analyze` inside a small Flutter package under `packages/core/test/flutter-smoke/` that
  uses each class, and `Tokens.swift` passes `swiftc -typecheck` when those tools are present; a
  test skipped for a missing tool says so, and the PR records both results from a machine that
  has them.

### HOF-P2: References and `compare`

- **Prototype, first**: a test page with text in two type roles, an icon, a list of 5 rows and a
  dialog, drawn by the FND renderer and, by hand, as a Flutter widget test captured as §6 and
  HOF-P3 say. Pass when the faithful pair differs by at most 2 %, and each of three regressions
  (a row missing, a color role swapped, the list shifted by 8 px) differs by more. When it fails
  but the faithful pair is strictly below every regression, the default `--max-diff` is set
  halfway between them. When it is not, the comparison becomes tiled: 16 × 16 px tiles, a tile
  differs when more than 25 % of its pixels differ, and `--max-diff` counts tiles; the prototype
  runs again with it. When the tiled comparison does not separate them either, the plan is
  blocked. The PR records every measurement.
- **Scope**: §6, §7, the acceptance section of `HANDOFF.md`.
- **Acceptance**: references produced for the demo model with the sizes of §6; an HTML file
  loads with the network disabled and its fonts applied; a state whose render check fails only
  at 768 fails the export; `compare` of the references with themselves passes at 0 %; the three
  regressions fail; a missing shot, a size mismatch, an empty selection and a missing reference
  each give their outcome and exit code; `--json` output matches §7.
- **Notes**: `pixelmatch` and `pngjs`; the capture reuses FND's Chromium pool.

### HOF-P3: A fresh agent implements one herdr page

- **Scope**: export herdr's feature holding `/feed`. A fresh headless Claude Code session, with no
  plugin, no MCP server (`--strict-mcp-config` with an empty configuration) and no user or project
  settings, gets the bundle, herdr's repository at the commit FND-P6's report names, and the
  instruction "implement the page of `FEED-BY-WS` and its states as `HANDOFF.md` says, in a new
  directory `app/lib/src/studio_eval/`, using only the Flutter SDK, herdr's dependencies and the
  bundle; do not use herdr's existing widgets". It implements it in Flutter on a branch of
  herdr-anywhere, with widget tests that capture `FEED-BY-WS`, `FEED-SHELLS`, `FEED-SYNC-ERR` and
  `NAV-HOME-EMPTY` at the `375` viewport in both themes, as §6 says.
- `evals/herdr-nav/hof-report.md` records the bundle's `bundle.json`, the Claude Code version
  and model, the agent's time and turns, the Flutter branch's commit, and the `compare` output.
- **Acceptance**: `studio compare --states FEED-BY-WS,FEED-SHELLS,FEED-SYNC-ERR,NAV-HOME-EMPTY
  --viewports 375` passes for the 8 shots. The Flutter branch is a measurement: it is not merged
  into herdr. Defects of the bundle found by the run are fixed in this plan's PR.
- **Notes**: capture by wrapping the page in a `RepaintBoundary`, setting the test view to the
  logical size and a device pixel ratio of 2, `toImage(pixelRatio: 2)`, then
  `toByteData(format: ImageByteFormat.png)` written to the shot's path; assert the physical size.
  Load the bundled fonts with `FontLoader` before pumping, or the test font is drawn.
