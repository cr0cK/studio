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
| `design/patterns/` | Usage guidelines: when to use each component and pattern, and how it adapts per size class |
| `design/layers.json` | The stack of layers: base, sticky, popover, drawer, modal, toast, and their rules |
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

## Patterns: when to use what

A component is defined once and reused everywhere; its contract says what it is, its pattern says
**when to use it**. Each `design/patterns/<name>.md` has: purpose, use when, do not use when (and
what to use instead), anatomy, variants, states, behavior (focus, dismissal, keyboard),
accessibility, its layer, and the pages that use it.

Families of look-alike patterns carry a decision table, so a new use case gets the same answer each
time. Overlays, for example:

| Need | Pattern |
|---|---|
| Confirm or decide, blocking, short | Modal dialog |
| Create or edit with context kept visible, longer form | Drawer |
| Choose or act on one element, light | Popover, menu |
| Report an outcome, no action needed | Toast |
| A whole task with its own URL | Page |

The art director picks patterns through these tables, and the checks enforce what a machine can:
one modal at a time, a destructive action confirmed by a dialog, no long form in a modal.

studio ships a seed catalog of industry-standard patterns and decision tables (overlays, feedback,
navigation, forms, data display, empty states); a project adopts it, then amends it, and each
amendment is a decision in `DESIGN.md`.

**Layers.** `layers.json` orders the stack (base, sticky, popover, drawer, modal, toast, tooltip)
with what may open over what, focus trapping, scrim, and the elevation token of each. The renderer
places overlays by layer, never by a free z-index.

## Responsive by construction

Every screen is designed for every size from the start, without per-page media queries:

- **Size classes are tokens**: compact (< 600), medium (600-839), expanded (>= 840), the same
  classes as Android window size classes and close to iOS size classes, so native builders map
  them directly.
- **Intrinsic primitives**: `Stack` and `Inline` wrap, `Grid` sets a minimum column width and fits
  as many as the space allows. Most of a page adapts with no rule at all.
- **Adaptation lives in the layout, archetypes and patterns, not in pages.** Each declares its
  variant per size class, once, for every page that uses it:

| At compact | Becomes |
|---|---|
| Sidebar navigation | Bottom bar or drawer navigation |
| List-detail, two panes | One pane, the detail pushed on top |
| Modal dialog | Full-screen sheet |
| Drawer | Bottom sheet |
| Table | List of the entity's `row`, or `card` views |
| Toolbar with many actions | Primary action plus an overflow menu |

- **Content priority**: a page node may carry `priority`; at compact, secondary content collapses
  or moves behind a disclosure. It is the only size-related field a page may hold.
- **Checked at every size**: the critic renders each page at the three classes (375, 768 and 1280
  px wide) and checks overflow, touch targets, line length and truncation in each.
- The studio canvas switches size class, or shows the three side by side; the handoff's
  `reference/` has every state at each class, and each pattern's guideline has an "adaptation"
  section.

## Output quality

The rendered DOM is meant to be implemented one to one, so it is held to production standards:

- No inline style, no hard-coded value: kit styles reference tokens only (CSS custom properties
  generated from the DTCG tokens), and the checks reject a literal color, length or z-index.
- Semantic HTML: landmarks, real buttons and links, labeled fields, headings in order; axe-core runs
  in the deterministic critic.
- Stable names: every element carries its component, variant and page node, the same names as in
  the handoff.

## Handoff: for an agent that knows nothing

`export(feature)` writes a bundle that lets a fresh agent implement the feature in one shot, in any
stack, and apply the same design to use cases the mockup does not show:

| File | For |
|---|---|
| `HANDOFF.md` | The entry point: how to read the bundle, implementation order (tokens, primitives, kit, layout, pages), mapping rules, acceptance |
| `tokens/` | DTCG source, plus generated CSS, Dart and Swift |
| `kit/`, `patterns/`, `layers.json`, `entities.json` | What each piece is, and when to use it |
| `pages/<page>.json` + `.md` | The page tree, and its intent: states, archetype, patterns chosen and why |
| `flows.json` | The navigation graph between states |
| `reference/` | Static HTML and screenshots of every state, per theme and size class |

Acceptance is visual: the implementation's screenshots must match `reference/` within a perceptual
threshold. sdp can use it as the acceptance of a UI plan.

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

sdp interface, an MCP: `open(feature, spec)`, `status`, `decisions()`, `export(feature)` (the
handoff bundle, whose `reference/` HTML goes in the spec PR).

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
packages/core          design model schemas (zod), linter, deterministic checks, seed patterns
packages/server        dev server host, SSE, MCP + channel
packages/cli           studio init / studio up
packages/renderer-web  React renderer of the page trees, and the kit
apps/web               studio UI (Layout / Kit / Pages)
builders/*             future: React, Flutter, Swift implementers
docs/specs/            sdp specs
```
