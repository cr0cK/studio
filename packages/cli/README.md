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
  and exports from it alone. The bundle holds `reference/` (HOF §6): every state of the feature in both themes at
  `375`, `768`, `1280` and its extra viewports, as `<STATE>.<theme>.<viewport>.html` and `.png` (scale factor 2),
  with `manifest.json` and a contact sheet. The references are drawn by a worker with a fixed clock and seeded
  randomness, and checked at their size: an error fails the export. An export needs the font files of every
  weight the type roles use (`fontFiles`, `.ttf` or `.otf`): a missing one is an `asset` error.
- `studio compare <bundle> <shots> [--states <ids>] [--themes <list>] [--viewports <ids>] [--max-diff <percent>]
  [--json]`: compares screenshots named `<STATE>.<theme>.<viewport>.png` with the references of a bundle
  (pixelmatch, threshold 0.1, anti-aliased pixels ignored, both images flattened over white). A shot passes when
  at most `--max-diff` percent of its pixels differ, 5.1 by default (`evals/hof-prototype.md` says why). It needs
  no `design/` and no repository. Exit 0 when every selected reference passes, 1 when one does not, 2 when it
  cannot run (an unknown state, theme or viewport, an empty selection, a reference missing from the bundle, a
  shot that is not a PNG).
- `studio fixtures` (rewrites the derived fixture sets), `studio ia` (rewrites `design/IA.md`).
- `studio font-install <source> [--direction <n>]` installs a `.ttf`, `.otf`, `.woff`, or `.woff2`
  font, or a `LICENSE` or `OFL` file with no extension, `.txt`, or `.md`. It keeps the source file
  name and prints its installed path under `design/fonts/` or `design/fonts/direction-<n>/`.
  Relative source paths are resolved from the working directory.
- `studio up [--no-agent] [--inbox] [--open]` (LIV): the live studio. It takes `design/.studio/lock` (one studio per
  checkout), serves the page on `127.0.0.1`, port 4600 or the next free one up to 4619, prints
  `http://127.0.0.1:<port>/?t=<token>` and runs the art director's `claude` session in the same terminal:
  `claude "<prompt>" --mcp-config design/.studio/mcp.json --strict-mcp-config --settings design/.studio/settings.json
  --dangerously-load-development-channels server:studio` (verified on Claude Code 2.1.334; with `--inbox` the channel flag
  is left out and the art director polls `studio inbox --wait`). It needs `claude` and the `studio` plugin
  (`--no-agent` runs the server alone). Ctrl-C or SIGTERM stops it; Ctrl-C belongs to `claude` while its session runs.
  The art director session may not edit or read `design/.studio/`.
  `--open` opens the default browser through `design/.studio/open.html`, a private redirect file removed on shutdown.
- `studio mcp`: the MCP server `studio` on stdio, a Claude Code channel, started by `claude` from `design/.studio/mcp.json`.
- `studio inbox [--wait]`: prints the first event not acknowledged as one JSON line (inbox mode).

The page needs `pnpm build` first (`apps/web/dist`).

Exit codes: 0 no error, 1 at least one error, 2 studio could not run (no `design/`, not a git repository,
unsupported model, no browser). `export` also exits 2 for a stage before `pages`, an unknown feature or commit,
an extra viewport whose name cannot name a file, a forbidden destination and a live lock. `init` reads the seed catalog from `packages/core/seed/`.

`src/flutter.test.ts` runs `flutter analyze` on the generated `tokens.dart`; it is skipped, with a message, when
`flutter` is not on the `PATH` (the CI installs Flutter 3.50).
