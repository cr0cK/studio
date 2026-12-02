# @studio/core

The design model: zod schemas for every file of `design/`, the token resolver, the loader (a map of
`design/…` paths to contents, no Node API), and the model checks of FND §4.1, which return findings.

- `checkModel(files, { pages? })`: the checks that need no rendering, gated by the model's stage.
- `loadModel(files)`: parses and validates every file; a file that fails is reported once, as a `schema` finding.
- `renderIA(model)`: the text of `design/IA.md`.
- `deriveFixtureSets(entity, typical)`, `renderFixtureFile(entity, sets)`: the derived fixture sets of FND §2.4.
- `buildBundle({ model, fonts, feature, ... })`: the files of a feature's handoff bundle (HOF §2) as a map of bundle
  paths to contents: the closure (`closureOf`), `flows.json` (`buildFlows`), the tokens for CSS, Dart and Swift
  (`generateTokenFiles`), `HANDOFF.md` (with its acceptance section) and the page intents, `reference/manifest.json` and
  the contact sheet (`referencePlan` lists the references: every state, both themes, three viewports and the extra
  ones). It fails with `asset` findings when a type role's font has no file. No file system: `studio export` writes
  it, with the pictures `@studio/critic` draws.
- `initFiles(seed, product)`: the files `studio init` writes, from the seed catalog.
- `scanSources(files)`, `renderDebt(inventory)`: the scanner of FND §6.1 (Dart and CSS, regex and a light
  tokenizer, no analyzer) and the debt report of §6.2; `ciede2000` is its color distance.

`seed/` is the seed catalog (16 kit components, icons, 5 archetypes, patterns, layers, a layout, placeholder
tokens) that `studio init` copies into `design/`. Its JSON, SVG and Markdown are written as `studio` writes them,
so Biome skips them; the demo model carries identical copies, which a test keeps in step.

`fixtures/notes/` is the demo model the tests run on. It is deliberately not formatted by Biome.
