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
`studio compare`, which proves the result matches the reference screenshots. It follows `FND` with
the changes listed in §9. It reads the design model and never changes it, except
`design/.gitignore` (§1).

## 1. `studio export`

- `studio export <feature> [--out <dir>] [--commit <sha>]` writes the bundle of one feature (a
  directory of `design/pages/`) into `<dir>`, by default `design/.export/<feature>/`.
- It needs `stage: pages` (FND §2.8); at an earlier stage it exits 2 with the stage.
- Without `--commit` it reads the working tree, and adds `/.export/` to `design/.gitignore`
  when missing. With `--commit` it extracts `design/` at that commit into a temporary directory
  and checks, renders and exports from it alone. An unknown commit exits 2. There, the check runs
  on the extracted directory through studio's own modules, without git. The temporary directory
  is removed on exit, on error and on SIGINT.
- **Destination**: `<dir>`, resolved with `realpath` on its nearest existing ancestor, must not
  contain, nor be inside, `design/` (other than a directory under `design/.export/`), and must be
  missing, empty, or a previous bundle of the same feature, recognized by its `bundle.json`, that
  holds no file the export would not write. A refusal at this first check, made before the gate,
  exits 2 and writes nothing; later refusals exit 2 without publishing a new bundle.
- Export resolves the destination again and checks containment after the gate and reference renders,
  after creating any missing parent directories, and after taking the lock. A changed path exits
  2. Parent directories already created are left in place.
- Export checks the destination's contents before taking the lock and again under the lock after
  restoring any interrupted bundle. A refusal at the second check leaves the restored bundle in
  place.
- **Lock**: export creates `<dir>.lock` exclusively, holding its pid, and removes it at the end if
  it still names that pid. A lock with a dead pid is stale immediately. A lock that is empty
  after trimming whitespace is stale when it is older than 10 s. Any other content that cannot
  be read as a pid counts as a held lock and never becomes stale. A lock that is not stale makes
  export exit 2 at once, without waiting or retrying.
- To take over a stale lock, export creates `<dir>.lock.takeover` exclusively. It rereads the lock
  and removes it only if it is still stale and either has the same pid or is still empty. It then
  tries to create the lock exclusively and removes the takeover file it created. If another export
  took the lock first, that export's lock stays in place.
- An existing `<dir>.lock.takeover` blocks stale lock takeover. The file never expires. If the
  export that created it leaves it behind, it must be removed by hand.
- A lock refusal exits 2, names `<dir>.lock` and says whether the lock is held, is being taken
  over, or changed hands. A refusal due to an existing takeover file also names that file.
- A held lock and a lock that changed hands are a live export lock. An existing takeover file is
  not: retrying does not clear it.
- **Gate**: it runs the full `studio check` on the feature's pages and the shared files. With
  any error it exits 1 and prints the findings. It exits 2 when the check cannot run or the
  feature is unknown. In each case nothing is written. An extra
  viewport whose name does not match `[a-z0-9-]+`, or is `375`, `768` or `1280`, exits 2, since
  it names files.
- **Atomic**: the bundle is built in a sibling directory `<dir>.tmp-<pid>`. To publish it, the
  previous bundle is renamed to `<dir>.old-<pid>`, the new one renamed to `<dir>`, then the old
  one removed. A failure before the second rename renames the old bundle back. An export that
  finds `<dir>` missing renames back a `<dir>.old-<pid>` left by an interrupted run first. Only a
  `<dir>.tmp-<pid>` or `<dir>.old-<pid>` whose pid is not alive and which holds a `bundle.json`
  of the same feature is a leftover; among several `.old` leftovers the newest by modification
  time is renamed back; once `<dir>` exists, the leftovers are removed. Leftovers are touched only
  while holding the lock. A `<dir>.tmp-<pid>` or `<dir>.old-<pid>` named with export's own pid
  that is not a bundle of the feature makes export exit 2. A kill between the two renames leaves
  `<dir>` missing until the next export repairs it.
- **Writes**: besides temporary files under the system's temporary directory for checks and
  rendering, export writes only `<dir>`, its missing parent directories, its temporary and backup
  siblings, its lock and takeover file, the `/.export/` line of `design/.gitignore` (without
  `--commit`), and, with `--commit`, a temporary directory under the system's temporary directory.
- **Inputs**: `bundle.json` is `{ format: 1, feature, studioVersion, head, dirty }`: `head` is
  `HEAD`, or `--commit` when given, or `null` in a repository with no commit; `dirty` is whether
  `design/` differed from `head` before export wrote anything, `false` with `--commit`.
- **Determinism**: for the same inputs and the same studio version, every file but the PNGs is
  byte-identical. No timestamp is written; the lists export builds are sorted (`flows.json`
  states by id and edges by `from`, `via`, `kind`, `to`; `manifest.json` by state, theme,
  viewport), and lists copied from the model keep their order.
- Only the worker that draws export references starts with `TZ=UTC` and the product's locale set
  in its process environment. Before loading the kit, it fixes the clock at `2026-01-01T12:00:00Z`
  for `Date` and for `Intl.DateTimeFormat` calls to `format()` and `formatToParts()` without a date.
  It seeds `Math.random`, `crypto.randomUUID` and `crypto.getRandomValues` with 1. `studio render`
  and `studio check`, including the export gate, use the real clock.
- Kit code runs as FND §3 and LIV §2 say: trusted product code, in the render worker. A kit
  component that throws or suspends during export is a `render` error, so export fails.

## 2. The bundle

| Path | Content |
|---|---|
| `HANDOFF.md` | The entry point (§3) |
| `bundle.json` | §1 |
| `model.json` | `studio.json`'s `model`, `product`, `locale`, `minTarget`, `viewports`, `copy` |
| `tokens/source/` | The DTCG files from `design/tokens/`, with `fontFiles` adjusted (below) |
| `tokens/tokens.css`, `tokens/tokens.dart`, `tokens/Tokens.swift` | Generated (§4) |
| `tokens/fonts/` | The selected font files and their licenses (below) |
| `icons/` | The icons the bundle's nodes and navigation use |
| `kit/<Name>.json` | The contracts of the components in the closure (below) |
| `kit/web/` | Their web implementations, as a reference |
| `patterns/` | Patterns with a `component` in the closure, plus FND §2.6's six family files |
| `archetypes/`, `entities.json` | The feature's archetypes and entities |
| `layers.json`, `layout/` | All layers and the whole layout |
| `data/` | The feature's fixture sets (below), as `studio fixtures` wrote them |
| `pages/<page>.json`, `pages/<page>.md` | Each page tree, and its intent (§3) |
| `flows.json` | The navigation graph (§5) |
| `reference/` | Every state drawn (§6) |
| `DESIGN.md` | The decisions, as in `design/` |

- **The closure** of a feature: every node of its pages' trees, states and overlays, and of the
  layout, with the layout's navigation icons; for each node that is a component, its contract and
  the nodes and icons of its `examples`,
  and the components of its `adapt.as` and `adapt.overflow.into`, recursively; for each
  `Entity`, `Collection`, `groupBy`, `ref` target or page data binding, the entity, its icon, its
  four views and their nodes, recursively. For each kit implementation, the closure includes the
  files under `kit/web/` it imports.
- The feature's fixture sets include `typical` for each bundled entity and every set the feature's
  states name for a binding of that entity. A missing `typical` or explicitly named set is a
  `fixture` error.
- A custom set is any set other than `typical` or one of FND §2.4's five derived sets.
- A custom set also brings in a set of the same name on each entity reached through a `ref` field,
  wherever that set exists. This follows `ref` fields transitively through the included sets.
- Slot `accepts` lists are not followed: in the bundle's copies of the contracts they are
  narrowed to the names the bundle holds, and `HANDOFF.md` says so. The bundle holds no
  reference to a component, entity, icon or fixture outside it, except action targets outside
  the feature, which `flows.json` lists.
- Export uses the first family and the weight of each type role resolved in the light theme. For
  each family and weight, it chooses the first matching `fontFiles` entry whose file exists in
  `design/fonts/`, has a `.ttf` or `.otf` extension and starts with a TrueType, OpenType or font
  collection signature. A used family with no `fontFiles` or a used weight without a file meeting
  those conditions fails export with an `asset` error, which exits 1 like a gate error.
- `tokens/fonts/` includes the files next to the selected fonts whose names start with `LICENSE`
  or `OFL`.
- `tokens/source/` keeps only `fontFiles` entries for selected files and rewrites their paths to
  `tokens/fonts/`.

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
- The Flutter capture example in `HANDOFF.md` loads bundled fonts before pumping the widget, with
  one `FontLoader` per file, each named for the file's family and loaded inside `tester.runAsync`.
- `pages/<page>.md` holds the page's title, route and archetype, its `intent` (summary, and each
  pattern with why it was chosen), its data bindings, a table of its states (id, label, data,
  flags, overlays), and the components it uses.
- Each page's Markdown copies unstruck bullets from `DESIGN.md`'s `Decisions` section if a
  `[page:<page>]`, `[state:<STATE>]` or `[component:<Name>]` tag matches the page, one of its
  states or a component in the page's closure. That closure follows the dependencies of the
  page's tree, states and overlays (§2) and excludes the shared layout.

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
  takes that role in each theme. A `fontWeight` is a multiple of 100 from 100 to 900, otherwise
  `token-unsupported`.
- `tokens.css` keeps the full `fontFamily` list in order. Dart and Swift use its first family.
- Dart and Swift emit only six token groups: colors, space, size, radius, elevation and type
  roles. They omit `type.family.*`, `type.weight.*` and size-class tokens. Size-class tokens
  appear in `tokens.css` and `tokens/source/size-class.json`.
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
  after its `when` conditions, over the composed trees of the three size classes, duplicates
  removed: one edge per action drawn (page, overlay or layout), with `from` the state, `to` its
  target state or `null` and `kind` the action's kind. A `confirm` adds an edge of kind `confirm`
  to the confirm state.
- An extra viewport composes as its size class and adds no edge of its own.
- `via` uses the node path even when the node has an id. In an entity view drawn per record it is
  `<Entity or Collection path>#<record id>.<path in view>`.
- Each entry of the layout's navigation gives an edge of kind `navigate` with `via`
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
- Reference HTML sets `.studio-screen` to the viewport height and clips its overflow.
- **Self-contained**: each HTML file embeds its CSS, its icons and the font files of the weights
  it uses (as data URLs), and loads nothing from the network.
- Chromium tries to load every embedded font face, even when it is unused in the reference.
  A face that fails to load is a `render` error.
- An `http://` or `https://` address in an embedded style block is a `render` error, except for
  `www.w3.org` addresses such as the SVG namespace. Scheme-relative addresses in `url()` or
  `@import` are also errors, even when capture does not request them.
- HTTP and HTTPS requests made during capture are blocked and reported as `render` errors.
- In references, links to states outside the feature override FND §3's inert
  `aria-disabled="true"` anchor. Their `href` is `<STATE>.<theme>.<viewport id>.html` beside the
  current reference, for the target state in the same theme. The filename keeps the current
  viewport for `375`, `768` and `1280`, and uses `375` for an extra viewport. The bundle does not
  hold that target file.
  `flows.json` lists the target (§5).
- **Checks**: the render checks of FND §4.2 also run on each reference, at its size and scale
  factor 1: geometry on the light references, `axe` on the light ones and the dark `1280`. An
  error fails the export with exit 1, with the findings in FND's format.
- The truncation check exempts vertical clipping on `.studio-screen` when its height is within
  1 px of the viewport height. Horizontal clipping, ellipsis and line clamping are still checked.
- A width, in the bundle, is in logical pixels: CSS px on the web, logical pixels in Flutter,
  points in SwiftUI. `HANDOFF.md` repeats the capture conditions for each platform.
- **Flutter capture**, which `HANDOFF.md` gives: a widget test wraps the page in a
  `RepaintBoundary`, sets `tester.view.physicalSize` to the logical size × 2 and
  `tester.view.devicePixelRatio` to 2 (reset with `addTearDown`), loads the bundled fonts before
  pumping (§3), since otherwise the test font is drawn. Inside `tester.runAsync` the test then calls
  `toImage(pixelRatio: 2)` and `toByteData(format: ImageByteFormat.png)` and writes the shot.
  It asserts the image's physical size.

## 7. `studio compare`

- `studio compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>]
  [--max-diff <percent>] [--json]` runs without a `design/`: like `init`, it is exempt from FND
  §5's search for one.
- Before building image paths, compare validates the manifest's state ids against
  `[A-Z][A-Z0-9]*(-[A-Z0-9]+)*`, viewport ids against `[a-z0-9-]+`, and themes against `light`
  and `dark`. The manifest's `width` and `height` must be integers. An invalid entry exits 2.
- The selection is the references of `manifest.json` that match the filters. An empty selection or
  an unknown state, theme or viewport exits 2.
- A selected reference must be a readable regular file with a PNG header. A missing or unreadable
  reference, a symbolic link, or a header that declares more than 100 million pixels causes
  exit 2.
- Each selected reference is compared with `<shots>/<STATE>.<theme>.<viewport id>.png`. Compare
  follows symbolic links for shots. A missing or unreadable shot, a directory, or a dangling
  symbolic link has outcome `missing`.
- A shot whose PNG header gives a different size has outcome `size` without decoding, including
  a shot whose header declares more than 100 million pixels.
- A readable shot without a PNG header or an image that fails to decode during comparison causes
  exit 2.
- Both images are flattened over opaque white first. The comparison is pixelmatch with
  `threshold` 0.1 and anti-aliased pixels ignored. A shot passes when at most `--max-diff` percent
  of the whole image's pixels differ. The default is 5.1 percent.
- An outcome of `fail` writes `<shots>/compare/<STATE>.<theme>.<viewport id>.diff.png`. A symbolic
  link at `<shots>/compare` causes exit 2 when there is a diff to write and is left alone otherwise.
- For a passing shot, compare deletes its stale diff if present, unless `<shots>/compare` is a
  symbolic link. A deletion error leaves the passing outcome in place.
- A shot outside the selection is ignored.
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

## 9. Changes from FND and the architecture

- Tokens are generated by studio's own code, not Style Dictionary; GTK CSS is deferred.
- References capture the viewport, not the full page.
- Export references link to states outside the feature, overriding FND §3's inert anchor (§6).
- FND §4.2's shared truncation check exempts viewport-height `.studio-screen` clipping (§6)
  in `studio check` as well as export references.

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
