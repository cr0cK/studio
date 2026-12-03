# Specs

The specs of this repository, one file per spec code, follow the **spec delivery process** of the
`sdp` Claude Code plugin: `sdp:spec` designs a spec and its plans, `sdp:approve` gates them and
arbitrates the outbox, and `sdp:exec` implements the approved plans as stacked PRs. Each spec's
delivery is recorded as stamps in its tracking issue.

## Project settings

- **Owner**: `cr0cK`.
- **Releases**: release-please opens the release PR; each spec ships in one minor version, and its
  `version` is that series, vX.Y.
- **Commits and PR titles**: Conventional Commits; a spec PR is `docs:`, a plan PR is usually
  `feat:`. PRs are squash-merged.
- **Checks**: `pnpm check` (Biome, `tsc -b`, Vitest) and `pnpm build`, from the repository root, on
  Node 22 and pnpm 11; `pnpm check` needs Chromium, installed once with
  `pnpm --filter @studio/critic exec playwright install chromium` (a bare `pnpm exec playwright` at the root resolves another version). A visible change is looked at in the studio UI; screenshots are taken with
  `playwright-cli`.
  `pnpm check` runs `flutter analyze` via Vitest when `flutter` is on PATH. CI installs Flutter.
- **Live stack**: `pnpm dev` in the worktree starts the studio UI with hot reload on
  http://localhost:5173 (Vite; it moves to the next free port if taken, and prints the URL). Check
  with `ss -tlnp | grep :5173`; stop it with Ctrl-C or by killing the process it started.
- **Reviewers**: Codex read-only (`codex exec --sandbox read-only ... < /dev/null`), then a
  fresh-context agent.

## Specs

<!-- One line per spec, by `created`, oldest first: `CODE` (created): what it covers, and its
tracking issue. -->

- `FND` (2026-12-02): the design model, its schemas, seed catalog, web renderer, critic and CLI, the
  agents' instructions, and herdr-anywhere's `NAV` rebuilt; #3.
- `LIV` (2026-12-02): the studio page: server, canvas, annotations, iterations, history, and the
  agent bridge; #4.
- `HOF` (2026-12-02): the handoff bundle, tokens for Flutter and Swift, references, and visual
  comparison; #6.
- `MCP` (2026-12-02): Mobbin references in the studio, a detached studio, and the sdp interface;
  #8.
