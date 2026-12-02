---
code: MCP
status: active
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
`HOF`'s export unchanged; §6 lists what it changes in LIV and FND. studio holds no Mobbin code:
the art director queries Mobbin through its own MCP server, and studio only shows what it is
given. The mockup is [`mockups/MCP.html`](mockups/MCP.html).

## 1. References

### 1.1 From the art director

- The art director searches Mobbin when it chooses archetypes in the IA step (FND §8), and when
  the owner asks for references. When no Mobbin MCP server is available in its session, or a
  search fails (authentication expired, error), it says so once in chat, with the reason, and goes
  on without.
- It maps Mobbin's results to items, as its instructions say with recorded examples (MCP-P1): a
  screen gives one item; a flow gives one item, from its first screen that has an image; a
  section gives one item. An empty result gives no set: it says "No references found for
  `<query>`" in chat.
- It shows a set with the studio MCP tool `references(query, items)`: `query` is the text it
  searched, `items` 1 to 12 `{ title, app, platform?, imageUrl?, sourceUrl }`. The whole call is
  refused when the count is outside 1 to 12 or a `sourceUrl` is not `https`.

### 1.2 On the server

- The tool returns at once with the set's id, `s<n>`, increasing; items are `i1` to `i12`. The
  server then downloads each `imageUrl`, at most 4 at a time:
  - `https` on port 443 only, `Accept-Encoding: identity`, no proxy;
  - the host and every redirect's host (at most 3 redirects) must resolve only to global
    addresses: every address is checked against a `net.BlockList` holding every range of
    IANA's IPv4 and IPv6 special-purpose address registries whose "Globally Reachable" is not
    `True` (`False`, `N/A` or blank), each in full, even where a more specific entry is `True`,
    plus `224/4`, `240/4` and `ff00::/8`; an IPv6 address outside `2000::/3`, and an
    IPv4-mapped one, are refused too;
  - each connection is made to an address that was checked: a host that is an IP literal is
    checked directly; otherwise the request's `lookup` returns the checked addresses, in the
    form `options.all` asks for; requests use no keep-alive agent (`agent: false`), so no
    socket is reused; TLS is verified for the original host name;
  - at most 10 s per item in total and 5 MB, counted while streaming; the bytes must start as
    PNG, JPEG or WebP.
  An item whose download fails keeps its error and no image.
- Once every download has ended, the server writes `design/.studio/references/<set>/set.json`
  (`{ id, query, at, items: [{ id, title, app, platform, sourceUrl, image, error }] }`) and the
  images next to it, even when every download failed. It then sends the art director the event
  `{ kind: "references-ready", set, ok, failed }`, and the page shows the set. A set directory
  without `set.json` is an interrupted set: the server removes it at start. It keeps the 20
  newest sets and removes the others at start, except a set a queued reference names.
- Images are served by the studio server with the content type of their bytes and
  `X-Content-Type-Options: nosniff`.

### 1.3 In the page

- A `References` panel, next to `Chat`: the sets, newest first, each with its query and its time,
  its items as thumbnails with app and title. Images load from the studio server only. An item
  without an image shows "Image unavailable", with its title and source link.
- A click opens the item large, with its source link, opened in a new tab (`rel="noopener
  noreferrer"`), and the action `Start from this one`, with an optional comment.
- `Start from this one` posts the event `{ kind: "reference", set, item, title, app, platform,
  sourceUrl, image, comment? }`, `image` the image's path from the repo root (so the art director
  can `Read` it), after the server checks the set and item exist. Then the item closes and the
  page shows `Chat`, where the answer arrives.
  - With no open iteration it is delivered at once.
  - When the open iteration is `ready` through a `checkpoint` (LIV §3.4), it is delivered at once
    and puts the iteration back to `working`, as a checkpoint's `Refuse` does; the art director
    revises and calls `checkpoint` again.
  - Otherwise it is queued like an annotation (LIV §3.3), persisted in
    `design/.studio/references.jsonl`; its thumbnail shows a `Queued` chip until it is
    delivered; it cannot be cancelled.
- When the set or item no longer exists, the item closes, the panel reloads its sets and shows
  "This reference no longer exists" above them.
- The panel stays usable during an iteration.
- On that event the art director answers in chat with the archetype and the patterns the
  reference maps to, then plans as for any request.
- With no set, the panel says "No references yet. Ask the art director for some."

## 2. A detached studio

- `studio up --detach` starts the server and the art director in the background, in a new process
  group, detached from the terminal (`spawn` with `detached` and `unref()`, output to
  `design/.studio/agent.log`). It polls the server's status endpoint (with the bearer token) and
  returns once the art director's `hello` has been received, or after 120 s with an error and
  everything stopped. It prints the URL. The server leads its own process group, its git
  commands included; it starts the art director in a second one. `session.json` also records
  `{ mode: "detached", pgid, agentPgid, sessionId }`. `--detach` with `--no-agent`, `--inbox` or
  `--open` exits 2.
- **The art director** runs as a headless Claude Code session in the product repo, launched as
  LIV §1 says (its `mcp.json`, `--strict-mcp-config`, its `settings.json`), with
  `--permission-mode dontAsk` so that a tool call the settings do not allow is refused instead of
  prompting, `--tools "Read,Glob,Grep,Edit,Write,Bash,Agent,Skill"` so that no other built-in tool
  exists, and the first message "Use the studio:direct skill: a detached studio." Read-only
  commands that Claude Code runs without asking stay possible: the product repo is trusted (LIV
  §2). The plugin's worker agents list their own tools (LIV §4).
- **Transport**: the server starts it with `claude -p --input-format stream-json
  --output-format stream-json --verbose`, reads its output continuously into `agent.log`, records
  the session id from its first message, and writes each event to its input as a user message
  whose text is the event's JSON, also while a turn runs. When that transport fails (MCP-P2's
  prototype), the server runs one `claude -p --resume <session id> "<event JSON>"` per event
  instead, one at a time, in order; events arriving meanwhile wait. There, a run that exits 0
  after its turn is normal, and the art director is `running` while the last run exited 0.
- **Restart**: when the stream-json process exits, or a `--resume` run exits non-zero, the
  server restarts it once with `--resume <session id>` and delivers the events not acknowledged
  (LIV §4); when it fails again, the art director is `ended` (LIV §3.8).
- In a detached studio, chat replies and questions come only through the studio MCP tools.
  `hello` returns `{ mode: "detached", ... }`: events come as user messages, with no channel nor
  inbox. The art director never waits inside a turn: after `ask`, `checkpoint`, `ready` or
  `failed` it ends its turn, and the next event starts the next one.
- **Stopping**: `studio down` finds `design/` as every command does, reads `session.json`, checks
  its pid is a live `studio` process (as the LIV lock does), and sends SIGTERM to that pid only.
  The server then sends SIGTERM to `agentPgid`, lets a git step of `accepting` or `refusing`
  finish (at most 10 s), and removes its lock and `session.json`, as LIV §1 says. After 10 s
  without exit, `down` sends SIGKILL to `agentPgid` and `pgid`, removes the lock and
  `session.json` itself, and exits 1 saying so. Once the server has exited, `down` sends SIGKILL
  to `agentPgid` when a process is still in that group. With no studio running it exits 0 with "no studio running". A
  foreground `studio up` is not stopped by `studio down`, which says so and exits 2.
- **Idle stop**: a detached studio stops after 4 hours without an owner event or an art director
  tool call (sdp's calls do not count), and only when no iteration is open, or the open one is
  `ready` or `failed`.
- `studio url` prints the studio URL with its token, for the owner.

## 3. The sdp interface

- `studio mcp --sdp` is an MCP server on stdio for sdp's sessions, run in the product repo. It
  writes only MCP messages on stdout. Its inputs and outputs are zod 4 schemas, with the MCP
  TypeScript SDK version that supports zod 4, named in the PR. Each result is a JSON object in
  `structuredContent`, and the same JSON as text. Each error is a result with `isError: true`
  whose `structuredContent` and text are `{ code, message, findings? }`, `code` being
  `invalid-input`, `no-commit`, `invalid-model`, `unknown-feature`, `stage`, `busy`,
  `invalid-path`, `check-failed`, or `studio-failed`. The tools are served through the SDK's
  low-level `Server` handler for `tools/call`, not `McpServer.registerTool`, and validate their
  arguments with zod themselves, so a malformed argument is an `invalid-input` result in that
  shape; a malformed request stays an MCP protocol error.
- When the request carries a `progressToken`, `open` and `export` send a progress notification
  every 5 s while they run. `docs/sdp.md` says a client sends one, resets its timeout on
  progress, and allows at least 300 s.

| Tool | Input | Does |
|---|---|---|
| `open` | `{ feature, spec, code? }` | §3.1 |
| `status` | `{ feature }` | §3.2 |
| `decisions` | `{ feature?, all? }` | §3.3 |
| `export` | `{ feature, out? }` | §3.4 |

- `feature` is kebab-case. `spec` is an existing regular file, and `out` a path, inside the
  product repo after `realpath` (of `out`'s nearest existing ancestor); otherwise
  `invalid-path`.
- The tools write nothing outside `design/`, the export destination with its lock and siblings,
  the temporary directory of HOF's `--commit`, and the `design:` commits of §3.1.
- `status`, `decisions` and `export` return `unknown-feature` when `design/pages/<feature>/` is
  missing.

### 3.1 `open`

- In a repository with no commit it returns `no-commit` and writes nothing. With a `design/` that
  fails its schema, it returns `invalid-model` with the findings and writes nothing.
- With no `design/`, it runs `studio init`, adds LIV's `.gitignore` lines, and commits `design/`
  alone as `design: init`; with a `design/` whose `.gitignore` lacks them, it adds them and
  commits that file alone as `design: ignore studio files`. Both commits are made as LIV §3.5's
  `Accept` makes them (temporary index, `commit-tree`, `update-ref`, every git command with
  `-c core.hooksPath=/dev/null`), on the current branch; a git failure returns `studio-failed` with the git error.
- When a studio runs for the repo without a running art director (`--no-agent`, or its session
  ended), it returns `studio-failed` with "studio runs without an art director: stop it and
  call open again"; it never restarts one itself. When the lock is held by a studio starting at
  the same moment, it waits for it once.
- It creates `design/pages/<feature>/` when missing, starts a detached studio when none runs, and
  hands the server `{ kind: "open", feature, spec, code }`, `code` from the input, else the
  spec's front matter `code:`, else its file name without extension, in upper case. It returns
  `{ url, feature, active, queuedBehind }`, `url` without its token. `code` is upper-cased, every
  character other than `A`-`Z` and `0`-`9` is dropped, and it must then be 2 to 8 characters
  starting with a letter, else `invalid-input`; a new state id is `<code>-` followed by the
  rest.
- The server keeps `{ active, queued }` in `design/.studio/state.json`. With no open iteration,
  it makes the feature active, delivers the event, and the page selects the feature's first page.
  With an open iteration of another feature, the switch is queued: `active` is false and
  `queuedBehind` names that iteration; the server delivers the event once the iteration ends
  (accepted, refused or abandoned, by the owner in the page), and says in chat that the switch is
  queued, naming the feature. A second `open` replaces a queued one; an `open` of the active
  feature changes nothing.
- The art director, on that event, builds the feature as FND §8 builds a first version, the owner
  present in the page: an IA checkpoint for the feature's pages, always, since it extends the
  IA; the Direction checkpoint while `stage` is `ia` or `direction`; the Kit and Layout steps
  while `stage` is before `pages`; then the feature's pages, in iterations the owner accepts or
  refuses. When `stage` is already `pages` it never goes back: the IA checkpoint is a proposal
  (pages, states, navigation) that writes nothing to `design/`, and once the owner accepts it the
  art director writes the pages at full detail. It reads the spec:
  each screen the spec names becomes a page, each state its rules call for a state. A new state id
  starts with `code`; an existing id is kept. Routes, navigation, conditions and responsive
  behavior in the spec become pages, states, actions and adaptations; visual values written in
  the spec (sizes, colors, fonts) are not copied: the art director lists them in chat as "visual
  rules left to design/".

### 3.2 `status`

- Returns `{ running, url, agent, stage, dirty, awaiting, active, queued, iteration, last,
  pages, states, findings, proposed }`:
  - `running`: the lock names a live studio and `session.json`'s pid is alive; `url` the studio
    URL without its token, or `null`;
  - `agent`: `running` (its `hello` was received, and its process is alive, or, in the
    `--resume` transport, its last run exited 0), `deaf` (LIV §4's banner is shown), `ended`, or
    `none`;
  - `stage`: `studio.json`'s stage;
  - `dirty`: whether `design/` has changes not committed, as `export` reads them (§3.4);
  - `active`, `queued`: the active and queued feature, or `null`;
  - `awaiting`: `"owner"` when the open iteration is `ready` or `failed`, or `refusing` after a
    failed step, when an `ask` waits for its answer, or when a `plan` refused as `dirty` waits
    for Commit or Discard; `"agent"` while the art director handles an event; `null` otherwise;
  - `iteration`: `{ id, state, feature }` of the open iteration, or `null`;
  - `last`: `{ id, outcome }` of the feature's last ended iteration, or `null`;
  - `pages`, `states`: the feature's counts, read from `design/`, also when no studio runs;
  - `findings`: `{ errors, warnings, snapshot, outdated }` from the studio's last
    `check --changed --quick` (LIV §3.6) on the feature, or `null` when none ran; `status` never
    runs a check itself;
  - `proposed`: the count of the feature's proposed decisions.
- A feature is ready to export when `stage` is `pages`, no iteration is open, and `dirty` is
  false. `docs/sdp.md`
  says that while `awaiting` is `"owner"`, sdp tells the user to open the studio (`studio url`).

### 3.3 `decisions`

- Returns `{ decisions: [{ id, date, proposed, rule, tags, replaces, struck }], partial }` from
  `DESIGN.md` in the working tree (FND §2.2). Without `all`, struck-through decisions are left
  out.
- With `feature`, it keeps the decisions without tags, those tagged with a token, and those whose
  tags name one of the feature's pages or states, or a component or entity of its export closure
  (HOF §2). When the closure cannot be built (stage before `pages`, invalid model), it keeps the
  page and state tags only, and `partial` is true.

### 3.4 `export`

- Refused with `busy` while an iteration is open, and with `check-failed` and a message listing
  the files when `design/` has uncommitted changes (`git status --porcelain
  --untracked-files=all -- design/`, ignored files left out), so a bundle always matches a
  commit.
- Runs HOF's export with `--commit` set to `HEAD`, into `out`, by default HOF's, under HOF's
  destination rules, and returns `{ bundle, head, references: { count, index, manifest } }`, the
  paths from the repo root, `count` the entries of HOF's manifest. HOF's refusals map to codes: a stage before `pages` to `stage`, an
  unknown feature to `unknown-feature`, a destination to `invalid-path`, a live export lock to
  `busy`, check errors to `check-failed` with the findings, anything else to `studio-failed`.
- `docs/sdp.md` in this repository is the contract for sdp: the tools, their schemas, their
  errors, the timeouts, and an example session.

## 4. Out of scope

- The change to sdp's skills that makes its mockup step call studio: the sdp repository specs it
  on its own, against `docs/sdp.md`.
- Any Mobbin code or account handling in studio; other reference sources; downloads through a
  proxy.
- Several studios in one repo; a detached studio for another user; accepting an iteration
  without the owner.

## 5. Prerequisites

- MCP-P1 and MCP-P2 start once LIV-P3 is merged; MCP-P3 needs MCP-P2 and HOF-P2 merged.

## 6. Changes to LIV and FND

- `studio up --detach`, `studio down` and `studio url` (§2) join `studio up`.
- In every mode, `design/.studio/mcp.json` also holds the user's MCP server named `mobbin`, copied
  from their Claude Code configuration when it has one, and `settings.json` allows its tools.
- The server appends a record to `iterations.jsonl` at each transition of LIV §3.5, holding the
  state, and the checkpoint, the error or the failed step when there is one. Before `update-ref`,
  `accepting` records the commit it is about to set; `accepted` is recorded once `design/` is
  reset in the index.
- **Restore at start**, in every mode: for each iteration whose latest record has no outcome,
  the server restores it with `Abandon` offered: `ready` and `failed` from that record, with LIV
  §3.5's checks before `Accept` or `Refuse`; `planned` and `working` as `failed` with
  "interrupted"; `accepting` as `accepted` when the recorded commit is reachable from the
  branch's tip (`git merge-base --is-ancestor`), resetting `design/` in the index first as LIV
  does, else `ready`; `refusing` with its `Retry`. A
  record with no state, written before MCP-P2, is restored as `failed` with "interrupted". The
  art director gets a `resume` event naming the iteration.
- An iteration record also holds its `feature`: the active one at `plan`, or `null` when none is
  active.
- LIV's own `Accept` runs its git commands with `-c core.hooksPath=/dev/null` too.
- The page gets the `References` panel (§1.3); the studio MCP gets the `references` tool; a
  `reference` event can put a checkpoint's iteration back to `working` (§1.3).
- The art director's instructions (FND §8, the plugin of FND-P5) learn Mobbin and `references`
  (MCP-P1), the detached mode (MCP-P2), and the `open` event (MCP-P3), each in the plan that adds
  it.

## Plans

### MCP-P1: References

- **Prototype, first**: a Claude Code session calls Mobbin's `search_screens`, `search_flows`
  and `search_sections` once each; their payloads are recorded under
  `packages/server/fixtures/mobbin/`, and the downloader fetches one image of each kind with no
  credentials. Pass when the three downloads succeed. Otherwise the plan is blocked.
- **Scope**: §1, the `references` tool, the panel, the art director's instructions on Mobbin with
  the recorded payloads as examples, the `mobbin` entry of §6.
- **Acceptance**: the downloader takes an injectable resolver and an injectable connect
  function: tests resolve hosts to public addresses, and the connect function, given the checked
  address, records it and connects to a local test server, so a test asserts the connection goes
  to the checked address;
  the `lookup` with `options.all`; the tool refuses 0 or 13 items and an `http` `sourceUrl`; the
  downloader refuses `http`, another port, a redirect to `127.0.0.1`, to `::ffff:127.0.0.1` and to
  a private address, more than 5 MB, a timeout, and bytes that are not an image, each tested
  against a local test server; an IP-literal host; an interrupted set is removed at start, and
  the 21st oldest set too, unless a queued reference names it; a set survives a restart, with a
  failed image; `references-ready` is delivered; browser tests with screenshots in the PR: a set,
  a failed image, the empty panel, `Start from this one` posting its event, at once, during a
  checkpoint (back to `working`), and during an iteration (queued), and for a missing item; browser-context request
  tracing shows that drawing, enlarging and choosing a reference make no request outside the
  studio server; the source link is tested on its own.

### MCP-P2: The detached studio

- **Prototype, first**: a headless Claude Code session started as §2 says, with the plugin
  installed, gets 5 user messages written by a Node process: two of them while a turn runs, one
  after 10 minutes idle. Pass when the skill loads from the first message, the session answers
  each message through a studio MCP tool and calls `ack` for each, the process stays alive
  between turns, and its output is drained without blocking. On failure, the server uses the
  `--resume` transport of §2, and the PR says so. The PR records the Claude Code version and the
  command line.
- **Scope**: §2, the journal, the restore at start and the iteration's `feature` (§6),
  `core.hooksPath` in LIV's `Accept`, `studio url`, the art director's detached mode.
- **Acceptance**: `--detach` returns with the URL while the server and the session run after the
  calling shell exits, and refuses `--no-agent`; a chat message gets an answer from a stub
  session, then an `ask`, its answer, a `ready` and an `Accept`; the session killed once is
  resumed with the events not acknowledged, and killed twice is `ended`; `studio down` leaves no
  process, and escalates to SIGKILL for a server that ignores SIGTERM; `down` with a stale
  `session.json` and with a foreground studio; the idle stop with a short timeout, during
  `working` (it waits) and at `ready` (it stops, and the next start restores it, with a
  reference still queued); the restore of each open state of §6, of a record with no state, and
  of an `accepting` whose commit a later commit outside `design/` follows; `Accept` with a
  failing `reference-transaction` hook runs no hook;
  in the `--resume` transport, a run exiting 0 is not restarted. A manual run with a real Claude Code session, resumed, processing an
  owner's answer, is recorded in the PR (version, transcript, `agent.log`).

### MCP-P3: The sdp interface

- **Scope**: §3, `docs/sdp.md`, the art director's `open` instructions.
- **Acceptance**: an end-to-end test, in the CI job with Chromium, drives `studio mcp --sdp`
  through an MCP client with a 300 s timeout and a progress token, on a test repo without `design/` and a two-screen
  spec: `open` (which initializes and commits), an IA `checkpoint` from a stub art director that
  the test accepts, then `status` until an iteration is `ready` (the stub then writes FND's demo
  model at `stage: pages`), the owner's `Accept` posted by the
  test, `status` showing `awaiting: "owner"` before it and `last` after it, `decisions` with and without `feature`, `export`
  returning its references. Each error code is triggered: `invalid-input` (a feature not in
  kebab-case), `no-commit` (no commit), `invalid-model`
  (a malformed model), `unknown-feature` (`status` of a missing feature), `stage` (`export` at
  `ia`), `busy` (`export` during an iteration), `invalid-path` (a `spec` and an `out` outside the
  repo, through a symlink), `check-failed` (uncommitted changes, and a check error),
  `studio-failed` (a studio running without an art director). Also: a queued switch of feature
  while an iteration is `ready`, delivered after `Accept`; a second feature opened in that
  `pages` model gets its IA checkpoint before any write to `design/`, and `stage` stays
  `pages`; `awaiting: "owner"` while an `ask` waits with no iteration open; progress notifications during
  `export`; nothing written outside the paths of §3; nothing but MCP messages on stdout.
