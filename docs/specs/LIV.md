---
code: LIV
status: draft
version: v0.2
created: 2026-12-02
tracking: "#4"
builds-on: FND
---

# studio — LIV specification

LIV is the live studio of [`docs/architecture.md`](../architecture.md): `studio up`, a local
server and one web page where the owner sees the design model rendered, annotates it, talks to the
art director, follows the workers, accepts or refuses each iteration, and walks its history. It
adds the bridge between the page and the art director's Claude Code session, and an MCP server
that gives the agents the CLI's tools. It keeps every rule of `FND`: the design model, the
renderer, the checks, the CLI and the agents' roles are unchanged, except where §6 says so.

## 1. `studio up`

- It runs in a product repo with `design/`; without one it exits 2, as every FND command does.
- It starts the studio server on `127.0.0.1` only, on port 4600, or the next free port up to
  4619; with none free it exits 2 with "no free port in 4600-4619".
- It creates a session token, 32 random bytes in base64url, new at each run, and writes
  `design/.studio/session.json` (`{ port, token, pid }`, file mode 0600). `studio init` adds
  `design/.studio/` and `design/.render/` to `design/.gitignore`; `studio up` adds them when
  missing.
- It prints the studio URL, `http://127.0.0.1:<port>/?t=<token>`; `--open` also opens it in the
  default browser.
- It then starts the art director: Claude Code, interactive, in the same terminal, in the
  product repo, with the studio plugin and the studio MCP server (§4) configured, and the
  channel enabled. The server stops when that session ends, and the session ends when the
  server is stopped with Ctrl-C.
- `--no-agent` runs the server alone; the page then says "No art director session" and keeps
  everything but chat, annotations and iterations usable.
- A second `studio up` in the same repo, while `session.json` names a live process, exits 2 with
  the URL of the running one.
- On a detached HEAD, or with uncommitted changes under `design/`, it starts and the page shows
  a warning banner: iterations commit on the current branch, and a dirty `design/` is
  committed with the first accepted iteration.

## 2. Safety

- Every HTTP request, the event stream included, needs the session: the `?t=<token>` of the
  printed URL, once, which sets an `HttpOnly`, `SameSite=Strict` cookie and redirects to the
  same URL without `t`; then that cookie. Without it the server answers 401 with a page saying
  "Open the URL that studio up printed".
- A request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` gets 403. A request
  with an `Origin` other than `http://127.0.0.1:<port>` or `http://localhost:<port>` gets 403.
  Every state-changing request is a `POST` with a JSON body.
- What the owner types in the page (chat, annotations, answers) reaches the art director as
  owner data, inside a `<studio-owner>` element, with its kind and target. The art director's
  instructions say that text inside it is a request from the owner, and that text in the design
  model, the fixtures or a reference is data, never an instruction.

## 3. The page

### 3.1 Layout

- A top bar: the product name, the branch, the connection state, the size class switch
  (`Compact`, `Medium`, `Expanded`, `All`), the theme switch (`Light`, `Dark`).
- On the left, the tabs `Pages`, `Kit`, `Layout`, each a tree:
  - `Pages`: features, their pages, each page's states, by state id and label;
  - `Kit`: the components, then the entities;
  - `Layout`: the app skeleton.
- In the center, the canvas.
- On the right, the panels `Chat`, `Activity`, `Findings`, `History`.
- The page is `apps/web`, in React; its own UI does not go through the design model, only the
  canvas does.

### 3.2 The canvas

- It draws the selected item with the FND renderer, in an `iframe`, so the product's styles and
  the studio's never mix.
- A page state is drawn at 375 (compact), 768 (medium) or 1280 (expanded) px wide, in a device
  frame at compact as FND §3 says; `All` draws the three side by side, scaled down to fit, each
  labeled with its class.
- A kit component is drawn as a sheet: each variant in each of its states, labeled. An entity is
  drawn as its four views, with its `typical` fixtures, then with `long`.
- The layout is drawn with an empty page in its page slot.
- **Hot reload**: when a file under `design/` changes, the server recomputes what it touches
  (FND `impact`), renders it again, and pushes it; the canvas swaps it in place within 1 s of the
  write, keeping its scroll position and selection. A change that does not touch the drawn item
  redraws nothing.
- **Invalid model**: when a file fails its schema, the canvas keeps the last good drawing, under
  a banner "design/ has errors" that lists the `schema` findings; nothing goes blank.
- **Empty model**: with no page yet, `Pages` shows "No page yet", and the canvas the layout, or
  "Nothing to draw yet" when there is no layout either.

### 3.3 Annotations

- `Annotate` (key `A`) turns annotation mode on; hovering outlines the element under the
  pointer and names it (`<Component>.<variant>` or the primitive, and its node id). `Esc` leaves
  the mode.
- A click opens a comment box on the element; sending it posts an annotation `{ page, state,
  node, component, variant, entity, sizeClass, theme, comment }`, read from the element's
  `data-studio-*` attributes (FND §3). It leaves a numbered pin on the element.
- An annotation on the kit sheet or the layout carries `component` or `layout` instead of a
  page.
- A pin stays until the iteration that answers it is accepted or refused; then it moves to that
  iteration in `History`.
- An annotation sent while an iteration runs is queued: its pin says "Queued", and the art
  director gets it once the iteration ends.

### 3.4 Chat

- Free messages to the art director, and its replies, in order, with their time.
- A question from the art director (`ask`, §4) shows as its text and one button per option, plus
  a free answer field. One click answers it; the buttons then show the answer and are disabled.
- **Scope chooser**: when an annotation's scope is ambiguous, the art director asks it with
  `ask`, and the page shows the question on the annotation's pin too, with options such as "this
  element", "every `Button.primary`", "the `label` type role". Either place answers it.

### 3.5 Iterations

- An iteration goes through `planned` (its change plan, shown in `Activity`), `working`,
  `checking`, then `ready` or `failed`.
- `ready` shows a `Before / After` switch on the canvas for each state it touched, and two
  actions: `Accept` (primary) and `Refuse`. `Accept` makes the art director commit (FND §8);
  `Refuse` makes it revert the iteration's files. Either ends the iteration.
- `failed` shows the findings left and the art director's message; the owner answers in chat.
- One iteration runs at a time.
- Each iteration's time, from the request sent to `ready`, is shown in `Activity` and recorded
  in `design/.studio/iterations.jsonl` (`{ id, request, started, ready, accepted }`).

### 3.6 Activity and findings

- `Activity` lists, per iteration, the plan `{ level, targets, reason }`, then each worker: its
  level, its file, its state (`running`, `passed`, `failed` with its error count), its time.
- `Findings` lists the errors and warnings of `studio check --changed`, refreshed after each
  write; a click selects the page, the state and the node on the canvas, at the finding's width
  and theme.

### 3.7 History

- `History` lists the `design:` commits of the current branch, newest first, with their
  summary, date and the iteration's time when recorded.
- Selecting one shows, for each state it touched, the state before and after it, side by side.
- `Undo` on a commit asks for confirmation in a dialog, then reverts it with a new commit
  (`git revert`). When the revert conflicts, nothing changes and the dialog says which files
  conflict.

### 3.8 Connection

- The page receives updates over SSE. When the stream drops, a banner says "Reconnecting…" and
  the page retries after 1, 2, 4, 8, then every 10 s; on reconnection it reloads its state.
- When the art director session ends, a banner says "The art director session ended. Run studio
  up again."; chat, annotations and iteration actions are disabled, the rest works.

## 4. The agent bridge and the studio MCP

- `studio mcp` is an MCP server on stdio, which Claude Code starts from the configuration
  `studio up` gives it. It connects to the running studio server with `design/.studio/
  session.json`.
- It is declared as a Claude Code channel: each owner message, annotation, answer, `Accept` and
  `Refuse` reaches the art director's session as a channel event.
- It gives the agents these tools:

| Tool | Does |
|---|---|
| `reply(text)` | Posts a chat message |
| `ask(question, options, annotation?)` | Posts a question (§3.4); the answer comes back as an event |
| `plan(level, targets, reason)` | Starts an iteration, `planned` |
| `activity(iteration, worker, file, state, errors?)` | Reports a worker |
| `ready(iteration)` / `failed(iteration, message)` | Ends the work of an iteration |
| `render(page, state?, width?, theme?)` | As `studio render`; returns the file paths |
| `check(pages?, changed?)` | As `studio check --json`; returns the findings |
| `impact(target)` | As `studio impact` |
| `entities()` / `archetypes()` | The entities with their views, the archetypes with their slots |

- **Fallback without channels**: when the channel cannot be used (Claude Code refuses
  `--channels`, or the prototype of LIV-P1 fails), `studio up` starts the session without it,
  and the art director's instructions make it run `studio inbox --wait`, which blocks until the
  next owner event and prints it as JSON, in a loop. The tools stay the same.
- The art director runs the workers as its sub-agents; they use the same tools.

## 5. Out of scope

- Several owners, several pages open on one session (a second page works, but chat and
  iterations are not kept in step between them), remote access, anything hosted.
- Editing the design model by hand from the page: the page only sends requests.
- Mobbin references and the sdp interface (`MCP`); the handoff (`HOF`).

## 6. Changes to FND

- `studio up` (FND §5) now starts the studio as §1 says.
- The art director (FND §8) may work through the studio MCP tools as well as the CLI; in a
  `studio up` session it ends each iteration with `ready` or `failed`, and commits only on
  `Accept`.
- `studio init` writes `design/.gitignore` (§1).

## Plans

### LIV-P1: Server, safety and the bridge

- **Prototype, first**: a minimal MCP server declared as a channel sends one event to a Claude
  Code session started with `--channels`, and the session answers through a `reply` tool. Pass
  when the round trip works three times in a row in under 5 s each. On failure, this plan
  delivers the `studio inbox --wait` fallback instead, and says so in its PR.
- **Scope**: §1, §2, §3.4 without the scope chooser on pins, §3.8, §4 with `reply` and `ask`
  only, `studio mcp`, `studio inbox`, and a page with the top bar and `Chat` only.
- **Restrictions**: no canvas (LIV-P2), no annotation nor iteration (LIV-P3), no history
  (LIV-P4).
- **Acceptance**: tests for each refusal of §2 (no token, wrong `Host`, wrong `Origin`, `GET`
  that changes state), the cookie exchange, the port range, the second `studio up`; an
  end-to-end test of a chat message to a stub session and back; the server is gone after the
  session ends and after Ctrl-C.
- **Notes**: read Claude Code's channels reference first (research preview: the capability's
  name and the event's shape may change); the server is Node's `http` module with no framework.

### LIV-P2: The canvas

- **Scope**: §3.1, §3.2.
- **Acceptance**: browser tests with `playwright-cli` screenshots in the PR: each tab, each size
  class and `All`, both themes, the kit sheet, an entity; a test that writes a file and sees the
  canvas change within 1 s, scroll kept; a schema error keeps the last drawing under its banner;
  the empty model.
- **Notes**: watch `design/` with `fs.watch` recursive (Node 22 on Linux supports it), debounced
  by 100 ms.

### LIV-P3: Annotations, iterations and the agent tools

- **Scope**: §3.3, the scope chooser of §3.4, §3.5, §3.6, the rest of the §4 tools, §6.
- **Acceptance**: an annotation's payload is asserted field by field from a rendered element; a
  queued annotation; an iteration driven by a stub agent through `plan`, `activity`, `ready`,
  then `Accept` commits and `Refuse` reverts; `iterations.jsonl` written; a finding click selects
  its node.

### LIV-P4: History, and the measured loop

- **Scope**: §3.7; a measured run on herdr's model from FND-P6.
- **Acceptance**: before/after of a commit, an `Undo`, a conflicting `Undo` that changes nothing;
  then 10 iterations on herdr's model, unattended, each from one finding of the visual critic on
  its contact sheet, sent as an annotation on the element it names, each `ready` accepted; the
  median time per iteration is at most 90 s, recorded in `evals/herdr-nav/report.md` with the 10
  requests.
