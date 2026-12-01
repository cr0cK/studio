# Architecture

studio is a local design tool, external to sdp, that sdp calls for its mockup step. It runs as one
web page: every interaction happens there, and agents underneath do the creative work.

## Principle: quality by construction, not by prompt

Interfaces must be good and consistent from the first iteration, without the owner iterating
toward it. A long prompt does not get there: agents drift, and fixes do not spread. So the industry's
common-sense rules are made structural, in three places, and the prompts stay short:

1. **The model makes wrong choices unwritable**: scales instead of values, roles instead of sizes,
   pages as data.
2. **Tools make the right path the easy one**: an agent plans, renders and checks through the
   studio's MCP.
3. **Deterministic checks measure the result** in seconds, at no token cost, and send findings back
   until they pass.

studio codes the mechanics (page, overlay, channel bridge, schemas, renderer, checks). Design
reasoning (init, directions, classifying a request) lives in the agents' instructions.

## Two layers

- **Creative layer**: tokens, assets, design system, layout, pages. This repository.
- **Builder layers**: per-language or per-platform implementers (React, Flutter, Swift...). Out
  of scope for v1; they will live in `builders/*`.

The contract between them is a platform-neutral **design model** stored in the product repo
under `design/`, versioned, read by builders and never written by them:

| Path | Content |
|---|---|
| `design/DESIGN.md` | Intent, and the decisions taken, each written as a rule |
| `design/tokens/` | Tokens in W3C DTCG format: scales and semantic roles |
| `design/entities.json` | Business entities and their canonical visuals |
| `design/kit/` | Component contracts: name, variants, states, slots, tokens |
| `design/layout/` | App skeleton, navigation, zones |
| `design/pages/<feature>/` | Pages as data: a JSON tree, one archetype per page |

Layout, kit and entities are project-level, shared by every feature.

## Industry rules, made structural

| Rule | How it holds |
|---|---|
| Consistent spacing | A spacing scale (4/8 grid). Components have no outer margin; only the layout primitives (`Stack`, `Inline`, `Grid`) space things, with a step of the scale. A free value cannot be written. |
| Alignment, centering | From the primitives' axis alignment; no absolute positioning. Checked on render: left edges cluster. |
| Information hierarchy | Type is chosen by role (display, title, heading, body, caption, label), each binding size, line height and weight. A `Section` derives its heading level from nesting: one H1 per page, no skipped level. |
| Line height, line length | Bound to the type role; measured line length 45-75 characters. |
| Touch targets | Kit minimum 44 pt / 48 dp, measured on render. |
| Contrast | Colors are semantic pairs (surface / on-surface); 4.5:1 is checked when tokens are written. |
| One entity, one visual | `entities.json` gives each business entity an icon, a hue, and canonical views: `ref` (inline chip), `row`, `card`, `header`. A page shows an entity only through `Entity {type, view}`. |
| Patterns that work | A catalog of page archetypes (list-detail, form, dashboard, settings, wizard, auth), each with its slots and rules: one primary action per view; empty, loading and error states required. A page starts by choosing one. |

**Pages are data, not code.** A page is a JSON tree of primitives, kit components and entities,
validated by a schema and interpreted by the renderer. A page cannot hold CSS or a free value: the
schema rejects it. The tree is platform-neutral too (`Stack` is a Flutter `Column`, a SwiftUI
`VStack`). Only kit components are code, and they may use tokens only, which the linter enforces.

## The first version: system before pages

```
spec ─▶ 1. IA: entities, pages, navigation, an archetype per page   ◀ owner checkpoint
     ─▶ 2. direction: tokens (extracted or proposed) + one sample page ◀ owner checkpoint
     ─▶ 3. kit: primitives, components, entity views
     ─▶ 4. layout: skeleton, navigation
     ─▶ 5. pages: archetypes filled in, one worker per page, in parallel
     each step ─▶ checks ─▶ fixes ─▶ next step
```

No page is generated before the system exists. The owner takes the two structural decisions; the
checks make the rest converge.

- **Brownfield** (`studio init` on an existing project): step 2 starts from what exists: tokens
  (CSS variables, Tailwind config, Flutter ThemeData, Swift xcassets), components and layout,
  extracted with their provenance, plus a debt report (near-duplicate colors, redundant
  components).
- **Greenfield**: step 2 offers 2-3 directions.

## Agents

| Role | Does | Context |
|---|---|---|
| **Art director**: the orchestrator, a Claude session on the channel | Turns each message or annotation into a typed change plan `{layer, targets, reason}`, choosing the highest layer that explains the request. Never edits. | `DESIGN.md`, entities, kit index, archetypes |
| **Layer workers**: tokens, kit, page | One locked file each, in parallel; about one page of instructions per layer. | The targeted contract and its layer's rules only |
| **Deterministic critic**: code | Renders every touched page headless and measures: off-scale spacing, alignment, contrast, touch targets, overflow, heading order, primary actions, line length. Returns JSON findings in seconds. | None |
| **Visual critic**: an LLM with a rubric | Reviews screenshots, at checkpoints only. | Screenshots |

The studio's MCP, for the agents: `plan(change)`, `impact(component)` (the pages that use it),
`render(page)`, `check(page)` (the findings), `entities()`, `archetypes()`. A worker returns only
once `check` passes; a kit change reruns `check` on every page `impact` lists.

**References**: the art director uses the Mobbin MCP to find screens and layouts, mostly to choose
an archetype; the studio shows what it returns, so the owner can say "start from this one". studio
has no Mobbin code.

## Iterating

- **Scope chosen in the page**: when an annotation is ambiguous, the studio asks "apply to: this
  element / every primary button / this type role". One click instead of a round trip, and no
  guessing about propagation.
- **A ratchet of decisions**: each accepted change becomes a rule in `DESIGN.md`; when a machine can
  check it, it becomes a check. The design does not regress on a settled point.
- Target: 30-90 s per iteration: the critic is code, workers run in parallel, the visual critic
  waits for checkpoints.

## The studio

A local server and one web page: Layout / Kit / Pages tabs, live canvas with hot reload,
annotations bound to elements, chat, worker activity feed. Server to browser over SSE.

The renderer tags each element it draws with its page, node, component and entity, so an
annotation reaches the agent as `{page, node, component, entity, comment}`: no screenshot, no
guessing the target.

The bridge to the agent is a Claude Code channel (an MCP server declared as a channel, research
preview): `studio up` launches the art director's session with `--channels`.

One neutral web renderer (React + Vite) previews the model for every target, with mobile profiles
(device frame, Material/Cupertino-like kit built from tokens). Native apps get tokens (Style
Dictionary to Dart/Swift), the component contracts and the page trees.

sdp interface, an MCP: `open(feature, spec)`, `status`, `decisions()`, `export(feature)` (a static,
self-contained HTML for the spec PR).

## Diagram

```
 sdp ──MCP──┐                        ┌── art director (channel) ── layer workers
            ▼                        │        │ MCP: plan, impact,     (one file each)
 browser ◀─SSE─▶ packages/server ────┤        │ render, check
 (apps/web)           │              └── critics: deterministic (each change),
                      ▼                            visual (checkpoints)
          packages/core  (schemas, linter, checks)
                      │ reads / writes
                      ▼
                 design/  (platform-neutral model)
                      │ read only
        ┌─────────────┴──────────────┐
 renderer-web (preview)      builders/* (future)
```

## Folder map

```
packages/core          design model schemas (zod), linter, deterministic checks
packages/server        dev server host, SSE, MCP + channel
packages/cli           studio init / studio up
packages/renderer-web  React renderer of the page trees, and the kit
apps/web               studio UI (Layout / Kit / Pages)
builders/*             future: React, Flutter, Swift implementers
docs/specs/            sdp specs
```
