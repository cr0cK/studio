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
exports its handoff bundle. It keeps every rule of `LIV` and, through it, of `FND`, and uses
`HOF`'s export unchanged; §6 lists what it changes in LIV. studio holds no Mobbin code: the art
director queries Mobbin through its own MCP server, and studio only shows what it is given. The
mockup is [`mockups/MCP.html`](mockups/MCP.html).

## 1. References

### 1.1 From the art director

- The art director searches Mobbin when it chooses archetypes in the IA step (FND §8), and when
  the owner asks for references. When no Mobbin MCP server is available in its session, or a
  search fails (authentication expired, error), it says so once in chat, with the reason, and goes
  on without.
- It maps Mobbin's results to items: a screen gives one item; a flow gives one item, from its
  first screen that has an image; a section gives one item. An empty result gives no set: it says
  "No references found for `<query>`" in chat.
- It shows a set with the studio MCP tool `references(query, items)`: `query` is the text it
  searched, `items` 1 to 12 `{ title, app, platform?, imageUrl?, sourceUrl }`.

### 1.2 On the server

- The tool returns at once with the set's id; the server then downloads each `imageUrl`:
  `https` only; the host and every redirect's host (at most 3 redirects) must resolve to public
  addresses (no loopback, private, link-local or unique-local address), and each connection is
  made to the address that was checked (the request's `lookup` returns it), with TLS verified for
  the original host name; at most 10 s and 5 MB,
  counted while streaming; the bytes must start as PNG, JPEG or WebP. An item whose download fails
  keeps its error and no image.
- Once every download has ended, the server writes `design/.studio/references/<set>/set.json`
  (`{ id, query, at, items: [{ id, title, app, platform, sourceUrl, image, error }] }`) and the
  images next to it, then the page shows the set. A set directory without `set.json` is an
  interrupted set: the server removes it at start.
- `sourceUrl` must be `https`; an item with another is refused by the tool.

### 1.3 In the page

- A `References` panel, next to `Chat`: the sets, newest first, each with its query and its time,
  its items as thumbnails with app and title. Images load from the studio server only. An item
  without an image shows "Image unavailable", with its title and source link.
- A click opens the item large, with its source link, opened in a new tab (`rel="noopener
  noreferrer"`), and the action `Start from this one`, with an optional comment.
- `Start from this one` posts the event `{ kind: "reference", set, item, comment? }`, after the
  server checks the set and item exist (otherwise the page says "This reference no longer
  exists"). During an iteration the event is queued like an annotation; during a checkpoint it is
  delivered at once, for the art director to revise its checkpoint with it. Either way the item
  closes and the page shows `Chat`, where the answer arrives. A queued reference shows a `Queued`
  chip on its thumbnail until it is delivered; it cannot be cancelled, like an annotation.
- When the server says "This reference no longer exists", the item closes and the panel reloads
  its sets.
- The panel stays usable during an iteration.
- On that event the art director answers in chat with the archetype and the patterns the
  reference maps to, then plans as for any request.
- With no set, the panel says "No references yet. Ask the art director for some."

## 2. A detached studio

- `studio up --detach` starts the server and the art director in the background, in a new process
  group, detached from the terminal (`spawn` with `detached` and `unref()`, output to
  `design/.studio/agent.log`), and returns once the server listens and the art director's
  `hello` has returned, or after 60 s with an error and everything stopped. It prints the URL.
  `session.json` also records `{ mode: "detached", pgid }`.
- **The art director** runs as a headless Claude Code session, whose first message is
  `/studio:direct detached`, in the product repo, with the
  studio plugin, the user's settings and MCP servers (Mobbin included) as an interactive session
  would load them, `--mcp-config design/.studio/mcp.json`, and an `--allowedTools` list: the
  studio tools, the Mobbin tools, `Read`, `Edit` and `Write`, `Bash(studio *)`, `Bash(git
  status*)`, `Bash(git diff*)`. The product repo is trusted, as LIV §2 says.
- **Transport**: the server starts it with `claude -p --input-format stream-json
  --output-format stream-json --verbose`, and writes each event to its input as a user message
  whose text is the event's JSON. When that transport fails (MCP-P2's prototype), the server runs
  one `claude -p --resume <session id> "<event JSON>"` per event instead, in order, the session id
  taken from the first run's output; events are kept in `events.jsonl` with their id, and the art
  director `ack`s each, so a restart resumes after the last acknowledged one.
- In a detached studio, chat replies and questions come only through the studio MCP tools.
  `hello` returns `{ mode: "detached" }`: events come as user messages, with no channel nor
  inbox. The art director never waits inside a turn: after `ask`, `checkpoint`, `ready` or
  `failed` it ends its turn, and the next event starts the next one.
- **Stopping**: `studio down` reads `session.json`, checks its pid is a live `studio` process
  (as the LIV lock does), and sends SIGTERM to its process group, then SIGKILL after 10 s; it
  removes the lock. With no studio running it exits 0 with "no studio running". A foreground
  `studio up` is not stopped by `studio down`, which says so and exits 2.
- **Idle stop**: a detached studio stops after 4 hours without an owner event, a tool call or an
  iteration change, and only when no iteration is between `planned` and `checking`, nor
  `accepting` or `refusing`. A `ready` iteration stays recorded, and is restored at the next
  start (§6).

## 3. The sdp interface

- `studio mcp --sdp` is an MCP server on stdio for sdp's sessions, run in the product repo. It
  writes only MCP messages on stdout. Its inputs and outputs are zod 4 schemas; each result is a
  JSON object in `structuredContent`; each error is a result with `isError: true` and `{ code,
  message, findings? }`, `code` being `no-commit`, `invalid-model`, `unknown-feature`,
  `busy`, `invalid-path`, `check-failed`, or `studio-failed`.

| Tool | Input | Does |
|---|---|---|
| `open` | `{ feature, spec }` | §3.1 |
| `status` | `{ feature }` | §3.2 |
| `decisions` | `{ feature?, all? }` | §3.3 |
| `export` | `{ feature, out? }` | §3.4 |

- `feature` is kebab-case. `spec` and `out` are paths inside the product repo after `realpath`
  of their nearest existing ancestor; otherwise `invalid-path`. The tools write nothing outside
  `design/`, the export destination and its two staging siblings (HOF §1).

### 3.1 `open`

- In a repository with no commit it returns `no-commit` and writes nothing. With no `design/`, it
  runs `studio init`, then commits `design/` alone as `design: init`, which is the first
  iteration's baseline. With a `design/` that fails its schema, it returns `invalid-model` with
  the findings and writes nothing.
- When a studio runs for the repo without a running art director (`--no-agent`, or its session
  ended), it returns `studio-failed` with "studio runs without an art director: stop it and
  call open again"; it never restarts one itself.
- It creates `design/pages/<feature>/` when missing, starts a detached studio when none runs, and
  sends the art director the event `{ kind: "open", feature, spec }`. It returns `{ url,
  feature, active, queuedBehind }`.
- When the studio works on another feature with an iteration not ended, the switch is queued:
  `active` is false and `queuedBehind` names that iteration; the art director switches once it
  ends, which needs the owner's decision in the page: Accept or Refuse of that iteration. The
  page says the switch is queued in chat, naming the feature. A second `open` replaces a queued one; an
  `open` of the active feature changes nothing.
- The art director, on `open`, reads the spec and builds the feature from it: each screen the
  spec names becomes a page, each state its rules call for a state. A new state id starts with
  the spec's code; an existing id is kept. Routes, navigation, conditions and responsive behavior
  in the spec become pages, states, actions and adaptations; visual values written in the spec
  (sizes, colors, fonts) are not copied: the art director lists them in chat as "visual rules
  left to design/".

### 3.2 `status`

- Returns `{ running, url, agent, active, queued, iteration, pages, states, findings, proposed }`:
  - `running`: whether a studio runs for this repo; `url` the studio URL, or `null`;
  - `agent`: `running`, `ended`, or `none`;
  - `active`, `queued`: the active and queued feature, or `null`;
  - `iteration`: `{ id, state, feature }` of the current iteration, or `null`;
  - `pages`, `states`: the feature's counts, read from `design/`, also when no studio runs;
  - `findings`: `{ errors, warnings, revision, outdated }` from the studio's last
    `check --changed --quick` on the feature, or `null` when none ran; `status` never runs a
    check itself;
  - `proposed`: the count of the feature's proposed decisions.

### 3.3 `decisions`

- Returns `{ decisions: [{ id, date, proposed, rule, tags, replaces, struck }] }` from
  `DESIGN.md` (FND §2.2). Without `all`, struck-through decisions are left out.
- With `feature`, it keeps the decisions without tags and those whose tags name one of the
  feature's pages or states, or a component, entity or token in its export closure (HOF §2).

### 3.4 `export`

- Refused with `busy` while an iteration is between `planned` and `refusing`, and with
  `check-failed` and its findings when `design/` has uncommitted changes, so a bundle always
  matches a commit.
- Runs HOF's export with `--commit` set to `HEAD`, into `out`, by default HOF's, under HOF's
  destination rules, and returns
  `{ bundle, head, references: [paths of reference HTML and PNG] }`, or the findings that refused
  it.
- `docs/sdp.md` in this repository is the contract for sdp: the tools, their schemas, their
  errors, and an example session.

## 4. Out of scope

- The change to sdp's skills that makes its mockup step call studio: the sdp repository specs it
  on its own, against `docs/sdp.md`.
- Any Mobbin code or account handling in studio; other reference sources.
- Several studios in one repo; a detached studio for another user.

## 5. Prerequisites

- MCP-P1 and MCP-P2 start once LIV is done; MCP-P3 also needs HOF-P2 merged, for the
  references of `export`.

## 6. Changes to LIV

- `studio up --detach` and `studio down` (§2) join `studio up`.
- At start, the server restores an iteration that `iterations.jsonl` records as `ready`, with its
  `Accept` and `Refuse`.
- The page gets the `References` panel (§1.3); the studio MCP gets the `references` tool.

## Plans

### MCP-P1: References

- **Scope**: §1, the `references` tool, the panel, the art director's instructions on Mobbin.
- **Acceptance**: the downloader takes an injectable resolver, so tests reach a local server
  after a public address check, and a test asserts the connection goes to the checked address;
  unit tests of the item mapping from recorded Mobbin payloads (screens, flows,
  sections, empty); the downloader refuses `http`, a redirect to `127.0.0.1` and to a private
  address, more than 5 MB, a timeout, and bytes that are not an image, each tested against a
  local test server; an interrupted set is removed at start; a set survives a restart, with a
  failed image; browser tests with screenshots in the PR: a set, a failed image, the empty panel,
  `Start from this one` posting its event, during an iteration (queued) and for a missing item;
  browser-context request tracing shows that drawing, enlarging and choosing a reference make no
  request outside the studio server; the source link is tested on its own.

### MCP-P2: The detached studio

- **Prototype, first**: a headless Claude Code session started as §2 says receives two user
  messages written by a Node process, 30 s apart, and answers each through an MCP tool. Pass when
  both answers arrive. On failure, the server uses the `--resume` transport of §2, and the PR says
  so.
- **Scope**: §2, the restore of a `ready` iteration (§6).
- **Acceptance**: `--detach` returns with the URL while the server and the session run after the
  calling shell exits; a chat message gets an answer from a stub session, then an `ask`, its answer,
  a `ready` and an `Accept`, also across a restart of the session with the `--resume` transport; one
  real Claude Code session, resumed, processes an owner's answer; `studio down` leaves no process;
  `down` with a stale `session.json` and with a foreground studio; the idle stop with a short
  timeout, during `working` (it waits) and at `ready` (it stops, and the next start restores it).

### MCP-P3: The sdp interface

- **Scope**: §3, `docs/sdp.md`.
- **Acceptance**: an end-to-end test drives `studio mcp --sdp` through an MCP client, on a test repo
  without `design/` and a two-screen spec: `open` (which initializes), `status` until an iteration
  is `ready` (stub art director), the owner's `Accept` posted by the test, `decisions` with and
  without `feature`, `export` returning its references; `open` on a malformed model, in a repository
  with no commit, and with a studio running without an art director; a queued switch of feature
  while an iteration is `ready`; `export` refused while busy and with uncommitted changes; every
  error code; `invalid-path` for a `spec` and an `out` outside the repo, through a symlink; nothing
  written outside `design/` and the destination; nothing but MCP messages on stdout.
