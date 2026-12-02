# @studio/cli

The `studio` command. Today: `studio init` (writes `design/` from the seed catalog, at `stage: ia`),
`studio check [<page>...] [--json]` (the model checks, no rendering), `studio fixtures` (rewrites the derived
fixture sets) and `studio ia` (rewrites `design/IA.md`). Exit codes: 0 no error, 1 at least one error, 2 studio
could not run. `init` reads the seed catalog from `packages/core/seed/`.
