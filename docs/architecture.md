# Architecture

studio is a local design tool, external to sdp, that sdp calls for its mockup step.

## Principle: code for the mechanics, instructions for the design

studio stays light. It codes only what an agent cannot do: the studio page, the annotation
overlay, the channel bridge, and the composition linter. Everything that is design reasoning
(init, directions, classifying a request by layer, using references) lives in the orchestrator's
instructions, not in code.

## Two layers

- **Creative layer**: tokens, assets, design system, layout, pages.
- **Builder layers**: per-language or per-platform implementers (React, Flutter, Swift...). Out
  of scope for v1; they will live in `builders/*`.

The contract between them is a platform-neutral **design model** stored in the product repo
under `design/`, versioned, read by builders and never written by them:

| Path | Content |
|---|---|
| `design/DESIGN.md` | Intent and decisions |
| `design/tokens/` | Tokens in W3C DTCG format |
| `design/kit/` | Component contracts: name, variants, states, slots, tokens; nothing React-specific |
| `design/layout/` | App skeleton, navigation, zones |
| `design/pages/<feature>/` | Pages per feature, composed only from layout + kit |

Layout and kit are project-level, shared by every feature.

## Composition linter

Pages may use only layout and kit: no raw styles, no class or markup outside the kit. A fix to a
component therefore propagates everywhere. Lives in `packages/core`.

## Init

- **Brownfield** (`studio init` on an existing project): extracts tokens (CSS variables, Tailwind
  config, Flutter ThemeData, Swift xcassets), components and layout into a draft `design/` with
  provenance, plus a debt report.
- **Greenfield**: an interview, then 2-3 directions.

## Rendering

One neutral web renderer (React + Vite) previews the model for every target, with mobile
profiles (device frame, Material/Cupertino-like kit built from tokens). Native apps get tokens
(Style Dictionary to Dart/Swift) and component contracts.

## The studio

A local server and one web page: Layout / Kit / Pages tabs, live canvas with hot reload,
annotations bound to elements (`{page, state, component, comment}` JSON), chat, worker activity
feed. Server to browser over SSE.

The bridge to the agent is a Claude Code channel (an MCP server declared as a channel, research
preview): `studio up` launches a dedicated orchestrator Claude session with `--channels`. It
classifies each request by layer (token, component, layout, page) and dispatches parallel Claude
subagent workers, one locked file each; Codex reviews at checkpoints only. Target: 30-90 s per
iteration.

References: the orchestrator session uses the Mobbin MCP to find screens and layouts; the studio
only shows what it returns, so the owner can say "start from this one". studio has no Mobbin code.

sdp interface, an MCP: `open(feature, spec)`, `status`, `decisions()`, `export(feature)` (a
static, self-contained HTML for the spec PR).

## Diagram

```
 sdp ──MCP──┐                     ┌── Claude orchestrator ── subagent workers
            ▼                     │        (channel, --channels)   (one file each)
 browser ◀─SSE─▶ packages/server ─┤
 (apps/web)           │           └── Codex review (checkpoints)
                      ▼
          packages/core  (schemas, linter)
                      │ reads / writes
                      ▼
                 design/  (platform-neutral model)
                      │ read only
        ┌─────────────┴──────────────┐
 renderer-web (preview)      builders/* (future)
```

## Folder map

```
packages/core          design model schemas (zod) and composition linter
packages/server        dev server host, SSE, MCP + channel
packages/cli           studio init / studio up
packages/renderer-web  React preview of the model
apps/web               studio UI (Layout / Kit / Pages)
builders/*             future: React, Flutter, Swift implementers
docs/specs/            sdp specs
```
