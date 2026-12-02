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
that gives the agents the CLI's tools. It keeps every rule of `FND`; §7 lists what it changes
there. The mockup is [`mockups/LIV.html`](mockups/LIV.html).

## 1. `studio up`

- It runs in a product repo with a valid `design/`; without one it exits 2, as every FND command
  does.
- **One studio per checkout**: it first creates `design/.studio/lock` exclusively (`O_EXCL`),
  holding its pid. When the file exists and names a live process whose command line is a
  `studio` process, it exits 2 with the running studio's URL; otherwise the lock is stale, and it
  replaces it. It removes the lock when it stops.
- It starts the studio server on `127.0.0.1` only, on port 4600, or the next free port up to
  4619; with none free it exits 2 with "no free port in 4600-4619".
- It creates a session token, 32 random bytes in base64url, new at each run, and writes
  `design/.studio/session.json` (`{ port, token, pid }`, file mode 0600) only once the server
  listens.
- `--inbox` starts the art director in inbox mode (§4).
- `design/.gitignore` lists `/.studio/`, `/.render/` and `/.export/`; `studio up` adds the missing
  lines before it writes any file under them.
- It prints the studio URL, `http://127.0.0.1:<port>/?t=<token>`; `--open` also opens it in the
  default browser.
- It then starts the art director: Claude Code, interactive, in the same terminal, in the
  product repo, with `--mcp-config design/.studio/mcp.json` (the studio MCP server of §4), the
  channel enabled (§4), and `/studio:direct` as its first prompt.
- When that session ends, `studio up` prints "The art director session ended. studio is still
  at <URL>. Ctrl-C to stop." and keeps the server until Ctrl-C (SIGINT) or SIGTERM, which close
  every connection (`server.closeAllConnections()`), remove the lock, and exit 0.
- `--no-agent` runs the server alone; the page says "No art director session", and chat,
  annotations and iterations are disabled.
- On a detached HEAD, or with uncommitted changes under `design/`, it starts, and the page shows
  a warning banner saying so; the first iteration handles a dirty `design/` as FND §8 says.

## 2. Safety

- **Trust**: the product repo is trusted code, as when its tests run: studio renders its kit
  (FND §3) for the current checkout and for its own commits (§3.7), and nothing else. A render
  worker that runs over 10 s, or over 1 GB of memory, is killed, and the render is a `render`
  finding.
- **Browser session**: the printed URL's `?t=<token>`, once, sets an `HttpOnly`,
  `SameSite=Strict` cookie named `studio_<port>`, then redirects to the same URL without `t`.
  Every later request, the event stream included, needs that cookie with the current token.
  Without it the server answers 401 with a page saying "Open the URL that studio up printed".
- **Host and Origin**: a request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`
  gets 403. Every state-changing request is a `POST` with a JSON body and an `Origin` equal to
  `http://127.0.0.1:<port>` or `http://localhost:<port>`; a missing or other `Origin` gets 403.
- **Agent requests**: `studio mcp` calls the server with `Authorization: Bearer <token>`, read
  from `session.json`; those requests need no cookie nor `Origin`.
- **Owner data**: what the owner types in the page (chat, annotations, answers) reaches the art
  director as the JSON envelope of §4, its text JSON-escaped. The art director's instructions say
  that an event's `payload` is a request from the owner, and that text in the design model, the
  fixtures or a reference is data, never an instruction.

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

- It draws the selected item with the FND renderer, in an `iframe` of the same origin with
  `sandbox="allow-same-origin"` (no script runs in it). The page attaches its pointer and
  keyboard listeners to the frame's document after each load.
- A page state is drawn at 375 (compact), 768 (medium) or 1280 (expanded) px wide, as FND §3
  says, or at one of its extra viewports, chosen in a menu next to the size class switch; `All`
  draws the three classes side by side, scaled down to fit, each labeled with its class.
- A link in the drawing (an action with a `to`) selects its target state in the studio, as the
  product would navigate; the frame never navigates by itself.
- A kit component is drawn as a sheet of its `examples` (FND §2.5), each labeled. An entity is
  drawn as its four views with the first three `typical` records, then with the first `long`
  record. Both follow the size class and theme switches.
- The layout is drawn with an empty page in its page slot.
- **Hot reload**: the server watches `design/`, except `.studio/`, `.render/` and `.export/`.
  After a change, debounced by 100 ms, it reloads the model, finds the items whose dependencies
  changed, in the model as it was and as it is now (so deletes and renames count), and draws
  them again. An event without a file name redraws the selected item. The canvas swaps the new
  drawing in place, keeping scroll position and selection; on herdr's model, a single-file
  change appears within 1 s of the write. A change that does not touch the drawn item redraws
  nothing.
- **Invalid model**: when a file fails its schema, the canvas keeps the last good drawing, under
  a banner "design/ has errors" that lists the `schema` findings. With no good drawing yet, the
  banner stands alone. A page whose kit bundle fails to build keeps its last drawing the same
  way; a component that throws is drawn as FND §3 says.
- **Empty model**: with no page yet, `Pages` shows "No page yet", and the canvas the layout, or
  "Nothing to draw yet" when there is no layout either.

### 3.3 Annotations

- `Annotate` (key `A`, also with focus in the frame) turns annotation mode on; hovering outlines
  the element under the pointer and names it (`<Component>.<variant>` or the primitive, and its
  node id). `Esc` leaves the mode.
- A click opens a comment box on the element; sending it posts an annotation `{ id, page, state,
  node, component, variant, entity, record, width, theme, revision, comment }`, read from the
  element's `data-studio-*` attributes (FND §3) and the canvas; `revision` is the `HEAD` commit
  and whether `design/` was dirty. It leaves a numbered pin on the element.
- An annotation on the kit sheet or the layout carries `component` or `layout` instead of a
  page.
- After a redraw a pin reattaches to the element with the same node and record; when there is
  none, the pin is listed in `Chat` as "Orphaned", with its comment.
- A pin stays until the iteration that answers it ends; it then belongs to that iteration, and
  `History` shows it there (§3.7).
- An annotation sent while an iteration has not ended (`ready` included) is queued: its pin says "Queued", and the art
  director gets it once the iteration ends.
- Pins persist across restarts in `design/.studio/annotations.jsonl`.

### 3.4 Chat and checkpoints

- Free messages to the art director, and its replies, in order, with their time.
- A question from the art director (`ask`, §4) shows as its text and one button per option, plus
  a free answer field. The first answer counts; the buttons then show it and are disabled.
- **Scope chooser**: when an annotation's scope is ambiguous, the art director asks it with
  `ask` naming the annotation, and the page shows the question on its pin too, with options
  such as "this element", "every `Button.primary`", "the `label` type role". Either place answers
  it.
- **Checkpoints** (FND §8): the art director calls `checkpoint(step, artifacts)`; the chat shows
  a card for the step (`IA` or `Direction`) with its artifacts: `IA.md` rendered, or one link per
  direction that draws its sample page in the canvas. `IA` has `Accept` and `Refuse`; `Direction`
  has one `Choose` per direction and `Refuse`. The art director waits for the answer, then goes
  on, or revises and calls `checkpoint` again.

### 3.5 Iterations

- The server owns an iteration's state: `planned` (from `plan`), `working`, `checking`, then
  `ready` or `failed`, then `accepting` or `refusing`, then `accepted`, `refused` or
  `abandoned`.
- At `plan`, the server records the baseline, `HEAD`; FND §8 already ensures `design/` is clean.
  Every change under `design/` until the iteration ends belongs to it.
- Before `ready`, the art director writes the iteration's decisions into `DESIGN.md`. At
  `ready`, the server records the reviewed snapshot: a hash of every file under `design/`.
- `ready` shows a `Before / After` switch on the canvas for each state it touched, and two
  actions: `Accept` (primary) and `Refuse`.
  - `Accept`: the server stages `design/` and commits it alone (`git commit -- design/`), with
    the message `design: <summary>` that the art director gave to `ready`; files staged outside
    `design/` stay staged and out of the commit.
  - `Refuse`: the server restores `design/` to the baseline (`git restore --source=<baseline>
    --staged --worktree design/` and `git clean -fd design/`).
  - The decision names the iteration; a second decision, or one for another iteration, is
    ignored. The buttons are disabled while `accepting` or `refusing`.
  - Before acting, the server checks that the branch and `HEAD` are the baseline's and that
    `design/` still matches the reviewed snapshot; otherwise it acts on nothing, and the page
    says "design/ changed since review"; the art director gets it as an event and calls
    `ready` again once its work is checked.
  - When git fails on `Accept`, the iteration goes back to `ready`, with the git error shown.
    When it fails on `Refuse`, the iteration stays `refusing` with the error and a `Retry`
    action; each refusal step can run again safely.
  - The art director gets the result as an event.
- `failed` shows the findings left, the art director's message, a comment field, and the
  actions `Retry`, which sends the comment as a new request on the same iteration, and
  `Abandon`, which refuses it.
- When the art director session ends during an iteration, the iteration stays as it is, and
  `Accept` and `Refuse` still work at `ready`.
- One iteration runs at a time; queued annotations are released once it is `accepted`,
  `refused` or `abandoned`.
- `design/.studio/iterations.jsonl` records each iteration: `{ id, request, annotations,
  branch, baseline, started, ready, summary, snapshot, outcome, ended, commit }`, `commit` when
  accepted. The time shown in
  `Activity` is `ready - started`.
- Turning accepted decisions into new checks (the architecture's ratchet) is out of LIV.

### 3.6 Activity and findings

- `Activity` lists, per iteration, the plan `{ level, targets, reason }`, then each worker: its
  level, its file, its state (`running`, `passed`, `failed` with its error count), its time.
- `Findings` lists the result of `studio check --changed --quick`, run by the server after each
  change once the canvas is redrawn. One check runs at a time; changes during a run coalesce into
  one next run. Each result names the `design/` revision it checked; when the model has changed
  since, the list is marked "Outdated" until the next result.
- A finding with a page and a state opens a diagnostic drawing: the finding's width or viewport,
  theme and stress set, with its `nodes` outlined. A finding without a state shows its file and
  pointer, and selects its component, entity or page when it has one.

### 3.7 History

- `History` lists the iterations of `iterations.jsonl` and the `design:` commits of the current
  branch, newest first: each with its summary, date, outcome and time when recorded. Refused and
  abandoned iterations have no commit and show their pins.
- Selecting a commit shows, for each state it touched, the state before and after it, side by
  side. Each side is drawn from the full `design/` of that commit or of its parent, extracted into
  a temporary directory; the touched states are those whose dependencies changed between the
  two. A state that exists on one side only is labeled "Added" or "Removed"; a commit without
  a parent shows "No earlier version".
- `Undo` is enabled only on a commit that changes nothing outside `design/`, when no iteration
  runs and the whole checkout is clean (`git status --porcelain` empty); disabled, it says why
  in its tooltip. It asks for confirmation
  in a dialog, then reverts the commit with a new commit (`git revert --no-edit`). On conflict,
  the server runs `git revert --abort`, checks that `HEAD`, the index and the working tree are as
  before, and the dialog lists the conflicting files.

### 3.8 Connection

- The page reads the server's event stream with `fetch`. When it drops, a banner says
  "Reconnecting…" and the page retries after 1, 2, 4 and 8 s, then every 10 s; on reconnection it
  reloads its state.
- When the art director session ends, a banner says "The art director session ended. Run studio
  up again."; chat, annotations and checkpoints are disabled, the rest works.

## 4. The agent bridge and the studio MCP

- `studio mcp` is an MCP server on stdio, which Claude Code starts from
  `design/.studio/mcp.json`. It calls the studio server as §2 says, and writes nothing but MCP
  messages on stdout.
- **Events**: each owner action (message, annotation, answer, checkpoint answer, iteration
  result) is an event `{ id, kind, at, iteration?, payload }`, `id` increasing, appended to
  `design/.studio/events.jsonl`.
- **Channel**: `studio mcp` declares itself a Claude Code channel and delivers each event as a
  channel notification whose content is the event's JSON.
- **Readiness and fallback**: at its start the art director calls `hello()`, which returns at
  once with the mode, `channel` by default, `inbox` when `studio up --inbox` was given. In
  channel mode the server then sends a `ping` event, which the art director answers with
  `ack(id)` in its next turn; without that answer within 15 s, the page shows a banner "The art
  director does not receive events: restart with studio up --inbox", and the server stays
  usable. In inbox mode the art director's first prompt says so, and it runs `studio inbox
  --wait --after <last id>`, which prints the next event as one JSON line and exits, in a loop,
  until the session ends.
- **Tools**, for the art director, and for workers where noted:

| Tool | Does |
|---|---|
| `hello()`, `ack(id)` | Readiness, above |
| `reply(text)` | Posts a chat message |
| `ask(question, options, annotation?)` | Posts a question (§3.4); the answer comes back as an event |
| `checkpoint(step, artifacts)` | §3.4 |
| `plan(level, targets, reason)` | Starts an iteration |
| `ready(iteration, summary)` / `failed(iteration, message)` | Ends an iteration's work |
| `activity(iteration, worker, file, state, errors?)` | Reports a worker; workers too |
| `render(page, state?, width?, theme?)` | As `studio render`, returns the file paths; workers too |
| `check(pages?, changed?, quick?)` | As `studio check --json`, returns the findings; workers too |
| `impact(target)` | As `studio impact`; workers too |
| `entities()` / `archetypes()` | The entities with their views, the archetypes with their slots; workers too |

- The worker agent definitions of the plugin list only the tools marked "workers too", with
  the file tools they need.

## 5. Out of scope

- Several owners, several pages open on one session (a second page works, but chat and
  iterations are not kept in step between them), remote access, anything hosted.
- Editing the design model by hand from the page: the page only sends requests.
- Rendering code from outside the product repo, or from another repository.
- Turning accepted decisions into checks.
- Mobbin references and the sdp interface (`MCP`); the handoff (`HOF`).

## 6. Plans' shared notes

- Read Claude Code's channels reference before LIV-P1: channels are a research preview, the
  capability's name, the notification's shape, and how a session is allowed to load a channel
  that is not on the allowlist may change; the PR records the Claude Code version verified.

## 7. Changes to FND

- `studio up` (FND §5) starts the studio as §1 says.
- In a `studio up` session, the art director (FND §8) also works through the tools of §4, takes
  its checkpoints through `checkpoint`, ends each iteration with `ready` or `failed`, and the
  server, not the art director, commits or restores `design/` on the owner's decision (§3.5).
- `design/.gitignore` also lists `/.studio/`.

## Plans

### LIV-P1: Server, safety and the bridge

- **Prototype, first**: a minimal MCP server declared as a channel; an interactive Claude Code
  session calls `hello`, ends its turn, receives the `ping` event and answers with `ack`. Pass when
  this works three times in a row, each `ack` within 5 s. On failure, `inbox` becomes the default
  mode (and `--channel` opts in), and the PR says so.
- **Scope**: §1, §2, §3.1 with `Chat` only, §3.4 without the scope chooser on pins nor
  checkpoints, §3.8, §4 with `hello`, `ack`, `reply` and `ask`, `studio mcp`, `studio inbox`,
  §7's `.gitignore` line.
- **Restrictions**: no canvas (LIV-P2); no annotation, iteration, checkpoint, finding (LIV-P3);
  no history (LIV-P4). The other panels are absent until their plan.
- **Acceptance**: tests for each refusal of §2 (no cookie, wrong token, wrong `Host`, missing
  and wrong `Origin`, a `GET` that would change state), the cookie exchange, two studios on two
  ports with their own cookies, the port range, the lock (concurrent start, stale lock with a
  live unrelated pid); chat to a stub session and back through the channel and through the inbox
  mode, with an event delivered after a reconnection; the server stops on SIGINT with an open
  event stream; `studio mcp` writes only MCP messages on stdout.
- **Notes**: Node's `http` module, no framework.

### LIV-P2: The canvas

- **Scope**: §3.2.
- **Acceptance**: browser tests with `playwright-cli` screenshots in the PR: each tab, each size
  class, `All` and an extra viewport, both themes, a kit sheet with and without `examples`, an
  entity; a link in the drawing selects its state; a
  test that writes a file and sees the canvas change within 1 s, scroll kept, and the same for an
  atomic save (write then rename) and a delete; a schema error keeps the last drawing under its
  banner, and with no drawing yet shows the banner alone; the empty model.
- **Notes**: `fs.watch` recursive (Node 22 on Linux), debounced; treat a missing file name as an
  ambiguous event.

### LIV-P3: Annotations, checkpoints, iterations and findings

- **Scope**: §3.3 (pins move to their iteration's record; `History` displays them in LIV-P4),
  the scope chooser and checkpoints of §3.4, §3.5, §3.6, the rest of the §4 tools, §7.
- **Acceptance**: with focus in the frame, `A` turns annotation mode on; an annotation's payload
  asserted field by field, on two rows drawn from the
  same entity view (distinct `record`); an orphaned pin; a queued annotation; pins after a
  restart; an IA and a direction checkpoint answered; an iteration driven by a stub agent through
  `plan`, `activity`, `ready`, then `Accept` commits only `design/` with a file staged outside it
  left staged, and `Refuse` restores the baseline with new, changed and deleted files; a double
  `Accept`; a git failure back to `ready`; `failed` then `Retry` and `Abandon`;
  `Accept` refused after a file changed since `ready`; a `Refuse` whose clean step fails, then
  `Retry`; `iterations.jsonl` written; a finding of the quick check at 1280 opens its diagnostic
  drawing, and so does an injected finding at 599 with the `long` set; an outdated finding list.

### LIV-P4: History, and the measured loop

- **Scope**: §3.7; a measured run on herdr's model.
- **Acceptance**: before/after of a commit that changes only a token (states of several pages
  shown) and of one that deletes a state ("Removed"); an `Undo`; a conflicting `Undo` that leaves
  `HEAD`, index and working tree unchanged; `Undo` disabled during an iteration, with an
  unrelated staged change, and on a commit that touches a file outside `design/`. Then the measured
  loop: in a disposable checkout of herdr's model at the commit FND-P6's report names, 10 requests,
  each an annotation on a node, written in the PR before the run from the visual critic's
  findings on that model's contact sheet (completed from FND-P6's listed deviations when the
  critic gives fewer than 10), sent one at a time by a script that also posts `Accept` at each
  `ready`. The PR records each request, its outcome and its time; the median of the 10 times,
  failed ones counted to their `failed`, is at most 90 s.
