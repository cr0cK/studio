---
code: HOF
status: active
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
- It needs `stage: pages` (FND §2.8); at an earlier stage it exits 2 with the stage.
- Without `--commit` it reads the working tree, and adds `/.export/` to `design/.gitignore`
  when missing. With `--commit` it extracts `design/` at that commit into a temporary directory
  and checks, renders and exports from it alone, writing nothing into `design/` but the
  destination; an unknown commit exits 2. There, the check runs on the extracted directory
  through studio's own modules, without git. The temporary directory is removed on exit, on error
  and on SIGINT.
- **Destination**: `<dir>`, resolved with `realpath` on its nearest existing ancestor, must not
  contain, nor be inside, `design/` (other than a directory under `design/.export/`), and must be
  missing, empty, or a previous bundle of the same feature, recognized by its `bundle.json`, that
  holds no file the export would not write. Otherwise export exits 2 and writes nothing.
- **Lock**: export creates `<dir>.lock` exclusively, holding its pid, and removes it at the end;
  a lock naming a live process exits 2; a stale one (a dead pid, or empty and older than 10 s) is
  taken over as LIV §1 takes over its lock.
- **Gate**: it runs the full `studio check` on the feature's pages and the shared files. With
  any error it exits 1 and prints the findings; when the check cannot run it exits 2; an unknown
  feature exits 2. In each case nothing is written. An extra viewport whose name does not match
  `[a-z0-9-]+`, or is `375`, `768` or `1280`, exits 2, since it names files.
- **Atomic**: the bundle is built in a sibling directory `<dir>.tmp-<pid>`. To publish it, the
  previous bundle is renamed to `<dir>.old-<pid>`, the new one renamed to `<dir>`, then the old
  one removed. A failure before the second rename renames the old bundle back. An export that
  finds `<dir>` missing renames back a `<dir>.old-<pid>` left by an interrupted run first. Only a
  `<dir>.tmp-<pid>` or `<dir>.old-<pid>` whose pid is not alive and which holds a `bundle.json`
  of the same feature is a leftover; among several `.old` leftovers the newest by modification
  time is renamed back; once `<dir>` exists, the leftovers are removed. Leftovers are touched only while holding the lock. A
  kill between the two renames leaves `<dir>` missing until the next export repairs it.
- **Writes**: export writes only `<dir>`, its lock and its two siblings, the `/.export/` line of
  `design/.gitignore`, and, with `--commit`, a temporary directory under the system's temporary
  directory.
- **Inputs**: `bundle.json` is `{ format: 1, feature, studioVersion, head, dirty }`: `head` is
  `HEAD`, or `--commit` when given, or `null` in a repository with no commit; `dirty` is whether
  `design/` differed from `head` before export wrote anything, `false` with `--commit`.
- **Determinism**: for the same inputs and the same studio version, every file but the PNGs is
  byte-identical. No timestamp is written; the lists export builds are sorted (`flows.json`
  states by id and edges by `from`, `via`, `kind`, `to`; `manifest.json` by state, theme,
  viewport), and lists copied from the model keep their order; the render worker runs with
  `TZ=UTC`, and before it loads the kit it replaces `Date` with a clock fixed at
  2026-01-01T12:00:00Z, `Intl.DateTimeFormat` with a version whose `format()` without a date
  formats that instant, and `Math.random`, `crypto.randomUUID` and `crypto.getRandomValues` with
  generators seeded with 1.
- Kit code runs as FND §3 and LIV §2 say: trusted product code, in the render worker. A kit
  component that throws or suspends during export is a `render` error, so export fails.

## 2. The bundle

| Path | Content |
|---|---|
| `HANDOFF.md` | The entry point (§3) |
| `bundle.json` | §1 |
| `model.json` | `studio.json`'s `model`, `product`, `locale`, `minTarget`, `viewports`, `copy` |
| `tokens/source/` | The DTCG files, as in `design/tokens/`, their `fontFiles` paths rewritten to `tokens/fonts/` |
| `tokens/tokens.css`, `tokens/tokens.dart`, `tokens/Tokens.swift` | Generated (§4) |
| `tokens/fonts/` | The font files of the weights the type roles use, TrueType or OpenType (`.ttf`, `.otf`), with the files next to them whose name starts with `LICENSE` or `OFL` |
| `icons/` | The icons the bundle's nodes and navigation use |
| `kit/<Name>.json`, `kit/web/` | The contracts of the components in the closure (below), and their web implementations, as a reference |
| `patterns/` | The patterns whose `component` is in the closure, and every family file |
| `archetypes/`, `layers.json`, `entities.json`, `layout/` | The feature's archetypes, all layers, its entities, the layout whole |
| `data/` | For each entity of the bundle, `typical`, and every set the feature's states name for a binding of that entity, as `studio fixtures` wrote them; a missing set is a `fixture` error |
| `pages/<page>.json`, `pages/<page>.md` | Each page tree, and its intent (§3) |
| `flows.json` | The navigation graph (§5) |
| `reference/` | Every state drawn (§6) |
| `DESIGN.md` | The decisions, as in `design/` |

- **The closure** of a feature: every node of its pages' trees, states and overlays, and of the
  layout, with the layout's navigation icons; for each node that is a component, its contract and
  the nodes and icons of its `examples`,
  and the components of its `adapt.as` and `adapt.overflow.into`, recursively; for each
  `Entity`, `Collection`, `groupBy` or `ref` target, the entity, its icon, its four views and
  their nodes, recursively; for each kit implementation, the files under `kit/web/` it imports.
- Slot `accepts` lists are not followed: in the bundle's copies of the contracts they are
  narrowed to the names the bundle holds, and `HANDOFF.md` says so. The bundle holds no
  reference to a component, entity, icon or fixture outside it, except action targets outside
  the feature, which `flows.json` lists.

## 3. `HANDOFF.md` and the page intents

- `HANDOFF.md` is generated from a template in `packages/core`, and holds, in this order:
  - how to read the bundle, file by file;
  - the implementation order: tokens, primitives, kit, layout, pages;
  - the mapping of each primitive to Flutter, SwiftUI and the web: `Stack` (`Column`,
    `VStack`, flex column), `Inline` (with `wrap`: `Wrap`, a wrapping `Layout` in SwiftUI whose
    contract the file gives (children placed left to right, wrapping when the next one does not
    fit, with the gap on both axes), a flex row with `flex-wrap: wrap`; without: `Row`, `HStack`,
    a flex row), `Grid` (columns of at least
    `minColumn`, as many as fit, of equal width), `Section` (a heading at its depth), `Text` (its
    type role), `Icon` (the SVG of `icons/`, sized by its type role or component), `Entity` and
    `Collection` (the entity's view), and the layout's `Slot` (where each page goes); and of each
    layer of `layers.json`;
  - the measures studio's renderer gives primitives and archetypes (paddings, gaps, heading type
    roles, the "More" disclosure, pane widths), per size class, generated from the renderer's own
    constants; where it and a reference differ, the reference HTML is right;
  - the naming rule: a widget or component of the implementation keeps the component, variant
    and node names of the bundle;
  - the size classes, the extra viewports, and how the layout, archetypes and components adapt
    (FND §2.7);
  - the state values: a fixture set name, `<set>/<id>`, `loading`, `error`;
  - the acceptance: how to capture screenshots on each platform (§6) and run `studio compare`
    (§7);
  - the list of pages and their states, each linked to its `pages/<page>.md` and its references.
- `pages/<page>.md` holds the page's title, route and archetype, its `intent` (summary, and each
  pattern with why it was chosen), its data bindings, a table of its states (id, label, data,
  flags, overlays), the components it uses, and every decision of `DESIGN.md` that is not struck
  through and names the page, one of its states, or one of its components.

## 4. Tokens for each platform

- Generated by studio's own code, through FND's token resolver; no external tool.
- **Names**: a token path without its first segment (`color`, `space`, `size`, `radius`,
  `elevation`, `type`) becomes lower camel case, each `.` or `-` starting a new word
  (`color.on-surface` is `onSurface`, `size.icon.md` is `iconMd`); a name that starts with a
  digit gets the segment's initial (`space.4` is `s4`, `radius.2` is `r2`, `elevation.1` is
  `e1`); a Dart or Swift keyword, `light`, `dark`, or a member of Dart's `Object` or of Swift's
  standard protocols (`hashCode`, `runtimeType`, `toString`, `noSuchMethod`, `hashValue`,
  `description`) gets a final `_`. Two paths that give the same name in one class
  are a `token-name` error, and export fails.
- **Values**: a color is read from `components` and `alpha` (FND §2.3), each channel scaled to
  0-255 and rounded half up for Dart; CSS and Swift keep the alpha as a number from 0 to 1, with
  at most 3 decimals. A shadow may be one layer or a list; an `inset` shadow is a
  `token-unsupported` error. A shadow whose color is an alias of a color role
  takes that role in each theme. A `fontFamily` that is a list uses its first family. A
  `fontWeight` is a multiple of 100 from 100 to 900, otherwise `token-unsupported`.
- `tokens.css`: the custom properties of FND §2.3, the light theme on `:root`, the dark one on
  `[data-theme="dark"]`; colors as `rgb(R G B / A)`, `R G B` from 0 to 255 and `A` from 0 to 1.
- `tokens.dart`: a `StudioColors` class with one `Color` field per role (`Color.fromARGB`) and two
  `static const` instances, `light` and `dark`; `StudioSpace`, `StudioSize` and `StudioRadius`
  with one `static const double` per token (logical pixels); `StudioElevation` with one
  `List<BoxShadow>` field per step and `light` and `dark` instances; `StudioType` with one
  `static const TextStyle` per type role: `fontFamily`, `fontSize`, `fontWeight` (`w100` to
  `w900`), `height` = the DTCG `lineHeight` multiplier as it is, `leadingDistribution:
  TextLeadingDistribution.even` (the half-leading of CSS), `letterSpacing` in logical pixels.
- `Tokens.swift`: plain value types that compile without SwiftUI: `struct StudioRGBA { r, g, b,
  a: Double }` (0 to 1), `struct StudioColors` with one field per role and `static let light`,
  `dark`; `enum StudioSpace`, `StudioSize`, `StudioRadius` with `static let` `Double` values;
  `struct StudioShadow { x, y, blur, spread: Double; color: StudioRGBA }` and `struct
  StudioElevation` with `[StudioShadow]` fields and `light`, `dark`; `struct StudioTextStyle {
  family: String; size, weight, lineHeight, tracking: Double }`, `lineHeight` the multiplier and
  `tracking` = `letterSpacing`, and `enum StudioType`. `HANDOFF.md` says that in SwiftUI the
  CSS line height is `lineSpacing` = `lineHeight × size` minus the font's own line height, plus a
  vertical padding of half that value on the text. A `#if
  canImport(SwiftUI)` block adds `Color` and `Font` accessors.

## 5. `flows.json`

- `{ "states": [<STATE ids>], "edges": [{ "from", "to", "via", "kind" }] }`, built per state,
  after its `when` conditions, over the composed trees of the three size classes and its extra
  viewports, duplicates removed: one edge per action drawn (page, overlay or layout), with `from`
  the state, `to` its target state or `null`, `via` the node path (inside an entity view drawn
  per record, the path of the `Entity` or `Collection` node, then `#<record id>`, then the path
  inside the view), and `kind` the action's kind; one edge of kind `confirm` per `confirm`, to the
  confirm state; and one edge of kind `navigate` per entry of the layout's navigation, `via`
  `layout.navigation.<index>`.
- A target outside the feature is kept, written `<page>#<STATE>`.

## 6. References

- Every state of the feature, in both themes, at the viewports `375`, `768`, `1280` and its
  extra viewports: a self-contained `reference/<STATE>.<theme>.<viewport id>.html` and its
  `.png` (FND §3), plus `reference/index.html`, a contact sheet, and `reference/manifest.json`,
  the list of every reference `{ state, theme, viewport, width, height }`.
- **Capture**: the viewport only, scrolled to the top, with no device frame: 375 × 812,
  768 × 1024, 1280 × 800, or the extra viewport's size; device scale factor 2; the fixtures each
  state names; animations, transitions and the caret off; the product's `locale` (Chromium's
  locale, and `lang`); the clock of §1.
- **Self-contained**: each HTML file embeds its CSS, its icons and the font files of the weights
  it uses (as data URLs), and loads nothing from the network. A family a type role uses with no
  `fontFiles`, a weight a type role uses with no file, a missing file, or a file neither `.ttf`
  nor `.otf`, fails the export with an `asset` error.
- **Checks**: the render checks of FND §4.2 also run on each reference, at its size and scale
  factor 1: geometry on the light references, `axe` on the light ones and the dark `1280`. An
  error fails the export, with the findings in FND's format.
- A width, in the bundle, is in logical pixels: CSS px on the web, logical pixels in Flutter,
  points in SwiftUI. `HANDOFF.md` repeats the capture conditions for each platform.
- **Flutter capture**, which `HANDOFF.md` gives: a widget test wraps the page in a
  `RepaintBoundary`, sets `tester.view.physicalSize` to the logical size × 2 and
  `tester.view.devicePixelRatio` to 2 (reset with `addTearDown`), loads the bundled fonts with
  `FontLoader` before pumping (or the test font is drawn), then, inside `tester.runAsync`, calls
  `toImage(pixelRatio: 2)` and `toByteData(format: ImageByteFormat.png)` and writes the shot; it
  asserts the image's physical size.

## 7. `studio compare`

- `studio compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>]
  [--max-diff <percent>] [--json]` runs without a `design/`: like `init`, it is exempt from FND
  §5's search for one.
- The selection is the references of `manifest.json` that match the filters. An empty selection,
  an unknown state, theme or viewport, or a reference file missing from the bundle exits 2.
- Each selected reference is compared with `<shots>/<STATE>.<theme>.<viewport id>.png`. A missing
  shot has the outcome `missing`; a shot of another size, `size`.
- Both images are flattened over opaque white first. The comparison is pixelmatch with
  `threshold` 0.1, anti-aliased pixels ignored; a shot passes when at most `--max-diff` percent
  of its pixels differ, 2 by default. HOF-P2's prototype may change the default, or make the
  comparison tiled, in which case `ratio` and `--max-diff` count tiles, as HOF-P2 says. A failed
  comparison writes `<shots>/compare/<STATE>.<theme>.<viewport id>.diff.png`. A shot not
  selected is ignored.
- It prints one line per selected reference (name, percent differing, outcome) and a total, or
  with `--json` `{ results: [{ state, theme, viewport, ratio, outcome }], passed, failed }`,
  `ratio` a percent, `null` when the images were not compared, `outcome` one of `pass`, `fail`,
  `missing`, `size`; it exits 0 when every selected reference passes, 1 otherwise.

## 8. Out of scope

- Builders, and any generated implementation code other than tokens.
- GTK CSS and other token outputs.
- Changing the design model, and exporting several features at once.
- Checking the generated Swift with a compiler (no Swift toolchain here): golden files only.
- How sdp uses the bundle (`MCP`).

## 9. Changes from the architecture

- Tokens are generated by studio's own code, not Style Dictionary; GTK CSS is deferred.
- References capture the viewport, not the full page.

## 10. Plans' order and prerequisites

- HOF-P1 starts once FND-P3 is merged (it needs the full `studio check`), HOF-P2 once FND-P3 is
  merged, HOF-P3 once FND-P6 is merged, on the herdr model commit its report names.
- HOF-P1 adds Flutter to the CI (`subosito/flutter-action`, Flutter 3.50) and its `flutter
  analyze` check to the project settings.

## Plans

### HOF-P1: The bundle, without references

- **Scope**: §1 to §5, `HANDOFF.md` without its acceptance section until HOF-P2.
- **Restrictions**: no `reference/` (HOF-P2); `HANDOFF.md` says "references: not produced yet".
- **Acceptance**: export of FND's demo model gives the files of §2; closure tests with a
  component used only in an overlay, one reached only through `adapt.as`, one through
  `overflow`, a navigation icon, a nested entity view, a `groupBy` target, and an unused
  component (absent); a state using `long` exports that set; two exports are byte-identical;
  export refuses a stage before `pages`, a check error, a check that cannot run, an unknown
  feature, a bad viewport name, each forbidden destination and a live lock, leaving a previous
  bundle intact; a failure injected between the two renames leaves the previous bundle at
  `<dir>`, and a run killed there leaves it at `<dir>.old-<pid>`, from where the next export
  restores it; `--commit` exports a commit while the working tree differs, and
  leaves `design/` untouched; golden-file tests for the three token files, with an alpha color,
  a layered shadow, a shadow aliasing a role, a keyword name and a name collision; `tokens.dart`
  passes `flutter analyze` in a small Flutter package that uses each class, generated into a
  temporary directory by a test in `packages/cli`, in CI; the test is skipped with a message when
  `flutter` is missing.

### HOF-P2: References and `compare`

- **Prototype, first**: a test page with text in two type roles, an icon and a list of 20 rows
  with a status chip each, and a second state with a dialog open over it, drawn by the FND
  renderer and, by hand, as a Flutter widget test captured as §6 says, at the `375` viewport in
  the light theme. Measured on the list state: the faithful pair, and three regressions (row 3
  missing, `primary` swapped with `danger`, the list shifted down by 8 px); and the faithful pair
  of the dialog state. Pass when the faithful pair differs by at most
  2 % and each regression by more; "the faithful pair" is the larger of the two faithful
  measures. Otherwise, when the faithful pair is below every regression by at least 0.5 point,
  the default `--max-diff` becomes the midpoint between the faithful pair and the smallest
  regression. Otherwise the comparison becomes tiled: pixelmatch runs once on the whole image,
  its differing pixels are counted per tile of 16 × 16 image pixels (an edge tile counts against
  its own size), a tile differs when more than 25 % of its pixels differ, and `ratio` and
  `--max-diff` count the percent of tiles; the prototype runs again with the same rules; when that does not separate them
  either, the plan is blocked. The PR and `evals/hof-prototype.md` record every measurement.
- **Scope**: §6, §7, the acceptance section of `HANDOFF.md`.
- **Acceptance**: references produced for the demo model with the sizes of §6; an HTML file
  loads with the network disabled and its fonts applied; a state whose render check fails only
  at 768 fails the export; `compare` of the references with themselves passes at 0 %; the three
  regressions fail; a reference whose white pixels are made transparent passes at 0 %; a missing
  shot, a size mismatch, an empty selection and a missing reference each give their outcome and
  exit code; `--json` output matches §7.
- **Notes**: `pixelmatch` and `pngjs`; the capture reuses FND's Chromium pool.

### HOF-P3: A fresh agent implements one herdr page

- **Scope**: export herdr's feature holding the page whose route is `/feed`, at the herdr commit
  FND-P6's report names. The agent works in a new git repository holding herdr's files at that
  commit without `design/` (`git archive`, then one commit), so no history holds the model, and
  the bundle next to it. It is a fresh headless Claude Code session:
  `claude -p --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources ""
  --tools "Read,Write,Edit,Glob,Grep,Bash" --permission-mode dontAsk --allowedTools
  "Read,Write,Edit,Glob,Grep,Bash(flutter:*),Bash(dart:*),Bash(studio compare:*)"`, so any other
  call is refused; herdr's `CLAUDE.md` loads, as in any session in that repository,
  with `studio` on its `PATH`, stopped after 90 minutes, at most 2 attempts. Its
  instruction: "implement the page of `FEED-BY-WS` as `HANDOFF.md` says, with its states
  `FEED-BY-WS`, `FEED-SHELLS`, `FEED-SYNC-ERR` and `NAV-HOME-EMPTY`, in a new directory
  `app/lib/src/studio_eval/`, using only the Flutter SDK, herdr's dependencies and the bundle;
  do not use herdr's existing widgets; capture the four states at the `375` viewport in both
  themes and run `studio compare` until it passes". It works on a branch of herdr-anywhere.
- `evals/herdr-nav/hof-report.md` records the bundle's `bundle.json`, the export's time, the
  Claude Code version and model, the agent's time and turns, the Flutter branch's commit, and
  the `compare` output.
- **Acceptance**: this plan runs the agent's widget tests at the recorded Flutter commit to
  produce the 8 shots, then `studio compare --states
  FEED-BY-WS,FEED-SHELLS,FEED-SYNC-ERR,NAV-HOME-EMPTY --viewports 375` passes on them. The Flutter
  branch is a measurement: it is not merged into herdr. Defects of the bundle found by the run
  are fixed in this plan's PR, and the run counts as one of the two attempts.
