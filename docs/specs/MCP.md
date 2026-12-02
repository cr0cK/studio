---
code: MCP
status: draft
version: v0.4
created: 2026-12-02
tracking: "#8"
builds-on: LIV
---

# studio — MCP specification

MCP connects studio to what is outside it, from [`docs/architecture.md`](../architecture.md):
Mobbin references shown in the studio page, so the owner can say "start from this one", and the
MCP interface through which sdp opens a feature in studio, follows it, reads its decisions, and
exports its handoff bundle. It keeps every rule of `LIV` and, through it, of `FND`; it uses
`HOF`'s export unchanged. studio holds no Mobbin code: the art director queries Mobbin through
its own MCP server, and studio only shows what it is given.

## 1. References

- The art director searches Mobbin (screens, flows, sections) when it chooses an archetype in
  the IA step (FND §8), and when the owner asks for references. Its instructions say so; when no
  Mobbin MCP server is configured in its session, it says so once in chat and goes on without.
- It shows a set of references with the studio MCP tool `references(query, items)`: `query` is
  the text it searched, `items` at most 12 `{ title, app, platform, imageUrl, sourceUrl }`.
- The server downloads each `imageUrl` into `design/.studio/references/<set>/`, only over
  `https`, at most 5 MB, of type PNG, JPEG or WebP; the page loads images from the server only.
  An image that fails is shown as "Image unavailable", with its title and source link.
- The page gets a `References` panel, next to `Chat`: the sets, newest first, each with its
  query and its time, its items as thumbnails with app and title. A click opens the item large,
  with its source link (opened in a new tab) and the action `Start from this one`, which posts the
  event `{ kind: "reference", set, item, comment? }` to the art director, with an optional
  comment.
- On that event the art director answers in chat with the archetype and the patterns the
  reference maps to, then plans as for any request.
- With no set yet, the panel says "No references yet. Ask the art director for some."
- References persist across sessions in `design/.studio/references/`, which git ignores.

## 2. A detached studio

- `studio up --detach` starts the server in the background, prints its URL, and returns. The art
  director then runs as a headless Claude Code session, which the server starts and owns, with
  `--input-format stream-json --output-format stream-json`: the server writes each owner event
  to its input as a user message, wrapped as LIV §2 says.
- In a detached studio, chat replies and questions come only through the studio MCP tools, as in
  LIV; the session's own text output is written to `design/.studio/agent.log`.
- `studio down` stops a detached studio: the server and the art director session. Without one
  running it exits 0 with "no studio running".
- A detached studio stops by itself after 4 hours without an owner event, and says so in
  `agent.log`.

## 3. The sdp interface

- `studio mcp --sdp` is an MCP server on stdio for sdp's sessions, run in the product repo. It
  gives these tools:

| Tool | Does |
|---|---|
| `open(feature, spec)` | `spec` is the path of a spec file in the product repo. Creates `design/pages/<feature>/` when missing, starts a detached studio when none runs, tells the art director to work on that feature from that spec, and returns `{ url, feature }` |
| `status(feature)` | `{ url, running, iteration: { id, state } or null, pages, states, errors, warnings, proposed }`: the studio's state, the feature's counts, and its proposed decisions not yet accepted |
| `decisions(feature?)` | The decisions of `DESIGN.md` as `{ id, date, proposed, rule, replaces }`; with `feature`, only those that name one of its pages, states or components |
| `export(feature, out)` | Runs `studio export <feature> --out <out>` (HOF), and returns the bundle path and its `reference/` files, or the findings that refused it |

- `feature` is kebab-case. `open` on a feature while the studio works on another switches it,
  after the iteration in progress ends; the art director says so in chat.
- `open` gives the art director the spec path and these rules, which its instructions repeat:
  each screen the spec names becomes a page, each state the spec's rules call for becomes a state
  whose id starts with the spec's code, and the spec's rules are read as behavior, never as
  visuals.
- The tools never write outside `design/` and the `out` directory.
- `docs/sdp.md` in this repository is the contract for sdp: the tools, their inputs and outputs,
  and an example session.

## 4. Out of scope

- The change to sdp's skills that makes its mockup step call studio: the sdp repository specs it
  on its own, against `docs/sdp.md`.
- Any Mobbin code or account handling in studio; other reference sources.
- Several detached studios in one repo.

## 5. Changes to LIV

- `studio up --detach` and `studio down` (§2) join `studio up`.
- The page gets the `References` panel (§1).
- The studio MCP gets the `references` tool.

## Plans

### MCP-P1: References

- **Scope**: §1, the `references` tool, the panel, the art director's instructions on Mobbin.
- **Acceptance**: browser tests with screenshots in the PR: a set of items, a failed image, the
  empty panel, `Start from this one` posting its event; the download refuses `http`, more than
  5 MB and other types; the page makes no request outside the studio server (asserted on the
  browser's network log).

### MCP-P2: The detached studio

- **Prototype, first**: a headless Claude Code session with stream-json input receives two user
  messages written by a Node process, 30 s apart, and answers each through an MCP tool. Pass when
  both answers arrive. On failure the detached studio runs the art director with the LIV
  fallback (`studio inbox --wait` in a `claude -p` loop restarted by the server), and the PR says
  so.
- **Scope**: §2.
- **Acceptance**: `--detach` returns with the URL while the server runs; a chat message gets an
  answer from a stub session; `studio down` leaves no process; the idle stop, tested with a short
  timeout.

### MCP-P3: The sdp interface

- **Scope**: §3, `docs/sdp.md`.
- **Acceptance**: an end-to-end test drives `studio mcp --sdp` as sdp would, on a test repo with
  a two-screen spec: `open`, then `status` until an iteration is `ready` (stub art director),
  `decisions`, `export`; a switch of feature; a refused `export` returns its findings; no file
  written outside `design/` and `out`.
