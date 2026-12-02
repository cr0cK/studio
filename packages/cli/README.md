# @studio/cli

The `studio` command.

- `studio init`: writes `design/` from the seed catalog, at `stage: ia`.
- `studio check [<page>...] [--changed] [--quick] [--json]`: the model checks, then the render checks in
  Chromium. `--changed` reads the pages `studio impact` gives for every file under `design/` that differs from
  `HEAD`; `--quick` draws the light theme at 360 and 1280 only.
- `studio render <page>[#<STATE>] [--viewport <id>] [--theme light|dark] [--out <dir>]` and `studio render --all`:
  the pictures (`<STATE>.<theme>.<viewport>.html` and `.png`) and, with `--all`, the `index.html` contact sheet.
  Default output: `design/.render/`.
- `studio impact <target> [--json]`: the pages that use a component, token path, entity, archetype, pattern, the
  layout, or a file of `design/`.
- `studio fixtures` (rewrites the derived fixture sets), `studio ia` (rewrites `design/IA.md`), `studio up`
  (arrives with LIV).

Exit codes: 0 no error, 1 at least one error, 2 studio could not run (no `design/`, not a git repository,
unsupported model, no browser). `init` reads the seed catalog from `packages/core/seed/`.
