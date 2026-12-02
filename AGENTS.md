# AGENTS.md

Guidance for AI agents working on studio, a local design tool (see [docs/architecture.md](docs/architecture.md)).
Features are specified in `docs/specs/` and delivered with the sdp process.

## Stack

pnpm 11 workspace, Node >= 22, TypeScript strict, ESM only, Biome 2 (lint + format), Vitest,
React 19 + Vite, zod.

## Commands

| Command                     | Does                                           |
| --------------------------- | ---------------------------------------------- |
| `pnpm dev`                  | The studio UI on http://localhost:5173         |
| `pnpm build`                | `tsc -b`, then the Vite build of `apps/web`    |
| `pnpm lint` / `pnpm format` | `biome check` / `biome check --write`          |
| `pnpm typecheck`            | `tsc -b` over the project references           |
| `pnpm test`                 | `tsc -b`, then Vitest (2 workers max)          |
| `pnpm check`                | lint + typecheck + test; run it before pushing |

## Layout

| Path                    | Role                                                  |
| ----------------------- | ----------------------------------------------------- |
| `packages/core`         | Design model schemas (zod), linter, handoff bundle    |
| `packages/critic`       | Render worker, Chromium, axe and the render checks    |
| `packages/server`       | Studio server: dev server host, SSE, MCP, channel     |
| `packages/cli`          | The `studio` commands: check, render, export, compare |
| `packages/renderer-web` | Static web drawing of a page state                    |
| `apps/web`              | The studio UI                                         |
| `plugin`                | Claude Code plugin: `studio:direct`, worker agents    |
| `design/`               | (in a product repo, not here) the design model        |
| `docs/`                 | `architecture.md`, `specs/`                           |

Builders (`builders/*`: React, Flutter, Swift...) are out of scope for v1; do not create them.

## Conventions

- Conventional Commits, also for PR titles (squash merge); release-please cuts releases.
- Packages are TypeScript project references: a package imports another only through its
  `exports`, and lists it in its `tsconfig.json` `references`.
- Single quotes, 2 spaces, 100 columns: let Biome format (`pnpm format`).
- Tests sit next to the code as `*.test.ts(x)`. Keep `maxWorkers` low: machines share RAM.
- The design model is read by builders and never written by them.
