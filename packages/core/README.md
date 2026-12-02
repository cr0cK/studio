# @studio/core

The design model: zod schemas for every file of `design/`, the token resolver, the loader (a map of
`design/…` paths to contents, no Node API), and the model checks of FND §4.1, which return findings.

- `checkModel(files, { pages? })`: the checks that need no rendering, gated by the model's stage.
- `loadModel(files)`: parses and validates every file; a file that fails is reported once, as a `schema` finding.
- `renderIA(model)`: the text of `design/IA.md`.

`fixtures/notes/` is the demo model the tests run on. It is deliberately not formatted by Biome.
