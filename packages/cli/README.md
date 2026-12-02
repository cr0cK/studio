# @studio/cli

The `studio` command.

- `studio init [--extract <path>...]`: writes `design/` from the seed catalog, at `stage: ia`; with `--extract`,
  also scans the paths (Dart and CSS) into `design/extract/`.
- `studio extract <path>...`: scans again; writes only `design/extract/inventory.json` (every color, length, text
  style, radius and widget class found, with its raw expression, resolved value and `file:line`) and
  `design/extract/debt.md` (distinct text styles, off-grid spacing, near-duplicate colors, redundant components,
  unresolved expressions). Locations are relative to the directory holding `design/`. `build/`, `.dart_tool/`,
  `node_modules/`, `.git`, `*.g.dart`, `*.freezed.dart`, links and `design/` itself are not read; a file that
  does not parse is listed under `skipped`.
- `studio check [<page>...] [--changed] [--quick] [--json]`: the model checks, then the render checks in
  Chromium. `--changed` reads the pages `studio impact` gives for every file under `design/` that differs from
  `HEAD`; `--quick` draws the light theme at 360 and 1280 only.
- `studio render <page>[#<STATE>] [--viewport <id>] [--theme light|dark] [--out <dir>]` and `studio render --all`:
  the pictures (`<STATE>.<theme>.<viewport>.html` and `.png`) and, with `--all`, the `index.html` contact sheet.
  Default output: `design/.render/`.
- `studio impact <target> [--json]`: the pages that use a component, token path, entity, archetype, pattern, the
  layout, or a file of `design/`.
- `studio export <feature> [--out <dir>] [--commit <sha>]`: the handoff bundle of a feature (HOF), by default in
  `design/.export/<feature>/`. It needs `stage: pages`, runs the full check of the feature's pages as a gate
  (exit 1 on an error, 2 when it cannot run), builds the bundle beside the destination and swaps it in with two
  renames, under `<dir>.lock`. With `--commit` it extracts `design/` at that commit into a temporary directory
  and exports from it alone. References and `compare` arrive with HOF-P2.
- `studio fixtures` (rewrites the derived fixture sets), `studio ia` (rewrites `design/IA.md`), `studio up`
  (arrives with LIV).

Exit codes: 0 no error, 1 at least one error, 2 studio could not run (no `design/`, not a git repository,
unsupported model, no browser). `export` also exits 2 for a stage before `pages`, an unknown feature or commit,
an extra viewport whose name cannot name a file, a forbidden destination and a live lock. `init` reads the seed catalog from `packages/core/seed/`.

`src/flutter.test.ts` runs `flutter analyze` on the generated `tokens.dart`; it is skipped, with a message, when
`flutter` is not on the `PATH` (the CI installs Flutter 3.50).
