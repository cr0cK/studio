---
code: LIV
status: active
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
- **Preflight**: unless `--no-agent` is given, it checks that `claude` is on the `PATH` and that
  the `studio` plugin is installed (`claude plugin list`); otherwise it exits 2 naming what is
  missing and how to install it (FND §8).
- **One studio per checkout**: it first creates `design/.studio/lock` exclusively (`O_EXCL`),
  holding its pid. When the file exists and names a live process (`kill(pid, 0)`) whose command
  line holds studio's entry script (`/proc/<pid>/cmdline` on Linux; elsewhere liveness alone), it
  exits 2 with the running studio's URL. Otherwise the lock is stale: it renames it to
  `lock.stale-<own pid>`, deletes that file when it still names the stale pid (and renames it
  back and exits 2 otherwise), then creates the lock exclusively again; losing that race exits 2.
  Once the server listens, it reads the lock again and exits 2 when it no longer holds its pid.
  It removes the lock when it stops.
- It starts the studio server on `127.0.0.1` only, on port 4600, or the next free port up to
  4619; with none free it exits 2 with "no free port in 4600-4619". This replaces the
  placeholder `DEFAULT_PORT` of `packages/server`.
- It creates a session token, 32 random bytes in base64url, new at each run, and writes
  `design/.studio/session.json` (`{ port, token, pid }`, file mode 0600) only once the server
  listens; it removes it when it stops. `studio mcp` refuses a `session.json` whose pid is not
  alive.
- `--inbox` starts the art director in inbox mode (§4).
- `design/.gitignore` lists `/.studio/`, `/.render/` and `/.export/`; `studio up` adds the missing
  lines before it writes any file under them.
- It prints the studio URL, `http://127.0.0.1:<port>/?t=<token>`; `--open` also opens it in the
  default browser, and prints a warning when it cannot.
- **The art director session**: it writes `design/.studio/mcp.json` (one MCP server named
  `studio`, command `studio mcp`) and `design/.studio/settings.json`, whose `permissions.allow`
  lists `mcp__studio__*`, `Bash(studio:*)`, `Read`, `Glob`, `Grep`, and `Edit` and `Write` under
  `design/`, then runs, in the same terminal and the product repo, `claude --mcp-config
  design/.studio/mcp.json --strict-mcp-config --settings design/.studio/settings.json`, plus the
  channel flag verified by LIV-P1 in channel mode, with the prompt "Use the studio:direct skill:
  a studio up session." (and "in inbox mode" with `--inbox`).
- When that session ends, `studio up` prints "The art director session ended. studio is still
  at <URL>. Ctrl-C to stop." and keeps the server until Ctrl-C (SIGINT) or SIGTERM, which close
  every connection (`server.closeAllConnections()`), remove the lock and `session.json`, and
  exit 0.
- `--no-agent` runs the server alone; the page says "No art director session", and chat,
  annotations and iterations are disabled.
- On a detached HEAD, or with uncommitted changes under `design/`, it starts, and the page shows
  a warning banner saying so; an iteration cannot start on a dirty `design/` (§3.5).

## 2. Safety

- **Trust**: the product repo is trusted code, as when its tests run: studio renders its kit
  (FND §3) for the current checkout and for the commits `History` lists (§3.7), and nothing
  else, and the parents of those commits. A canvas or review render that runs over 10 s is
  killed (the `studio check` its tools run follows FND §3), and the render
  worker runs with V8's old space capped at 1 GB (`--max-old-space-size=1024`); a killed or
  crashed render is a `render` finding.
- **Browser session**: the printed URL's `?t=<token>`, once, sets an `HttpOnly`,
  `SameSite=Strict` cookie named `studio_<port>`, then redirects to the same URL without `t`.
  Every later request, the event stream and the drawings included, needs that cookie with the
  current token. Without it the server answers 401 with a page saying "Open the URL that studio
  up printed". A browser sends the cookies of every studio on `127.0.0.1`; each studio reads only
  its own.
- **Host and Origin**: a request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`
  gets 403. Every state-changing request is a `POST` with a JSON body and an `Origin` equal to
  `http://127.0.0.1:<port>` or `http://localhost:<port>`; a missing or other `Origin` gets 403.
- **Agent requests**: `studio mcp` calls the server with `Authorization: Bearer <token>`, read
  from `session.json`; a request with a valid bearer needs no cookie nor `Origin`.
- **Drawings** are served from `/draw/...` with `Content-Security-Policy: default-src 'none';
  style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:`, and shown in an `iframe`
  with `sandbox="allow-same-origin"`: no script of the drawing runs.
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

- It draws the selected item, served by the studio server from `packages/critic`'s render
  worker (FND §11), in the `iframe` of §2. The page attaches its pointer and keyboard listeners
  to the frame's document after each load.
- A page state is drawn at 375 (compact, in the device frame), 768 (medium) or 1280 (expanded)
  px wide, as FND §3 draws pictures for people, at scale 1, or at one of its extra viewports,
  chosen in a menu next to the size class switch; `All` draws the three classes side by side,
  scaled down to fit, each labeled with its class.
- A link in the drawing (an action with a `to`) selects its target state in the studio, as the
  product would navigate; the frame never navigates by itself.
- A kit component is drawn as a sheet of its `examples` (FND §2.5), each labeled. An entity is
  drawn as its four views with the first three `typical` records, then with the first `long`
  record. Both follow the size class and theme switches.
- The layout is drawn around an empty page, as FND §4.4 draws it at the `layout` stage.
- **Empty model**: with no page yet, `Pages` shows "No page yet", and the canvas the layout, or
  "Nothing to draw yet" when there is no layout either; it stays so during the IA step.
- **Hot reload**: the server watches `design/`, except `.studio/`, `.render/` and `.export/`.
  After a change, debounced by 100 ms, it reloads the model, finds the items whose dependencies
  changed, in the model as it was and as it is now (so deletes and renames count), and draws
  them again. An event without a file name redraws the selected item. The canvas swaps the new
  drawing in place, keeping scroll position and selection. On the demo model of FND, a
  single-file change that does not rebuild the kit appears within 1 s of the write; LIV-P4
  records the same time on herdr's model. A change that does not touch the drawn item redraws
  nothing.
- **Invalid model**: when a file fails its schema, the canvas keeps the last good drawing, under
  a banner "design/ has errors" that lists the `schema` findings. With no good drawing yet, the
  banner stands alone. A kit component that fails to build or throws is drawn as FND §3 says.

### 3.3 Annotations

- `Annotate` (key `A`, also with focus in the frame) turns annotation mode on; hovering outlines
  the element under the pointer and names it (`<Component>` with its variant, or the primitive,
  and its node id). `Esc` leaves the mode. Annotations are made on the live canvas only, not on
  a `Before` side, a diagnostic or a history drawing.
- A click opens a comment box on the element; sending it posts an annotation, and leaves a
  numbered pin on the element. The element is the nearest one with `data-studio-node`.

| Field | Value |
|---|---|
| `id` | Increasing number |
| `page`, `state` | The drawn page and state; `null` on a kit sheet, an entity sheet or the layout |
| `layout` | `true` on the layout, else absent |
| `node`, `type` | `data-studio-node`, `data-studio-type` (FND §3) |
| `component`, `variant` | `data-studio-component`, and `data-studio-variant` read as an object `{ axis: value }` (FND §3) |
| `entity`, `record` | `data-studio-entity`, `data-studio-record`, when present |
| `fixture` | On an entity sheet, the set of the drawn record (`typical` or `long`) |
| `width`, `theme` | The drawn frame's width and theme |
| `revision` | `{ head, dirty }`: the `HEAD` commit, and whether `design/` had changes |
| `comment` | The owner's text |

- After a redraw a pin reattaches to the element with the same node, record and fixture, in the
  frame of its width (in `All`, the frame of its width's size class); when there is
  none, the pin is listed in `Chat` as "Orphaned", with its comment.
- An annotation sent while no iteration is open is delivered at once. One sent while an
  iteration is open (`ready` included) is queued: its pin says "Queued" until the iteration is
  `accepted`, `refused` or `abandoned`; the queued annotations then become events, in order, one
  each, and the pins lose "Queued". A chat message is never queued.
- A pin stays until an iteration that lists its annotation ends (§3.5); it then belongs to that
  iteration, and `History` shows it there (§3.7).
- Pins persist across restarts in `design/.studio/annotations.jsonl`.

### 3.4 Chat and checkpoints

- Free messages to the art director, and its replies, in order, with their time.
- A question from the art director (`ask`, §4) shows as its text and one button per option, plus
  a free answer field. The first answer counts; the buttons then show it and are disabled.
- **Scope chooser**: when an annotation's scope is ambiguous, the art director asks it with
  `ask` naming the annotation, and the page shows the question on its pin too, with options
  such as "this element", "every `Button` primary", "the `label` type role". Either place answers
  it.
- **Checkpoints** (FND §8) belong to the open iteration of their step, which a `checkpoint` call
  makes `ready` (§3.5). The art director calls `checkpoint(iteration, step, artifacts)`; the chat shows a compact card for the step (`IA` or
  `Direction`) with its artifacts: `IA.md` rendered, or one link per direction that draws the
  sample page in the canvas with that direction's tokens, kept in FND's
  `design/.render/direction-<n>/`.
  - `IA` has `Accept`, which accepts the iteration as `Accept` does (§3.5), with the message
    `design: IA`, and `Refuse`.
  - `Direction` has one `Choose` per direction and `Refuse`, and no `Accept`. `Choose` sends the
    choice and puts
    the iteration back to `working`; the art director has a tokens worker write it back, then
    ends the iteration with `ready`, and the owner accepts it as any other.
  - A checkpoint's `Refuse` opens a comment field, sends the refusal with it, and puts the
    iteration back to `working` without restoring anything; the art director revises and calls
    `checkpoint` again.

### 3.5 Iterations

- The server owns an iteration's state, and these transitions only:

| From | To | By |
|---|---|---|
| (none) | `planned` | the art director's `plan` |
| `planned` | `working` | the server, at the first `activity` or change under `design/` |
| `planned`, `working` | `ready`, `failed` | the art director's `ready` or `checkpoint`, `failed` |
| `ready` | `working` | the server, when `design/` changed since review; the owner's checkpoint `Choose` or `Refuse` (§3.4) |
| `ready` | `accepting`, `refusing` | the owner's `Accept`, `Refuse` |
| `accepting` | `accepted`, or `ready` on a git failure | the server |
| `refusing` | `refused` | the server |
| `failed` | `working` | the owner's `Retry`, whose comment is delivered as a request on the same iteration |
| `planned`, `working`, `ready`, `failed` | `abandoned` | the owner's `Abandon`: in `failed`, and in any of these once the art director session has ended, or the branch or `design/` in `HEAD` moved; it refuses the iteration's changes as `Refuse` does, except when the branch or `design/` in `HEAD` moved, where it touches nothing |

- `plan` fails with `busy` while an iteration is open, and with `dirty` when `design/` has
  uncommitted changes. The page then shows those changes with two owner actions: `Commit`
  (`design: baseline`, as `Accept` commits) and `Discard` (as `Refuse` restores, to `HEAD`; not
  offered in a repository with no commit).
- At `plan`, the server records the baseline, `HEAD` and the branch (`null` when detached), and
  the annotations the plan names. Every change under `design/` until the iteration ends belongs
  to it.
- Before `ready`, the art director writes the iteration's decisions into `DESIGN.md`, without
  `(proposed)`: `Accept` is the owner's acceptance of them. At `ready`, the server records the
  reviewed snapshot: the git tree id of `design/` as the working tree holds it (in a temporary
  index read from `HEAD`, `git add -A -- design/`, then the `design` entry of `git write-tree`),
  ignored files excluded.
- `ready` shows a `Before / After` switch on the canvas for each state it touched, and two
  actions: `Accept` (primary) and `Refuse`. Each drawing carries the snapshot it was drawn from;
  the actions are enabled once the canvas shows the reviewed snapshot.
  - `Accept`: the server builds the commit in a temporary index (`HEAD`, then `git add -A --
    design/`), checks that its `design` tree is the reviewed snapshot, writes it with `git
    commit-tree` and the message `design: <summary>` (one line, at most 72 characters), and moves
    the recorded branch with `git update-ref refs/heads/<branch> <new> <old>` (`--no-deref HEAD`
    when detached), which fails if it moved. On an unborn branch the temporary index starts
    empty, the commit has no parent, and `<old>` is empty, so the branch must still have no tip.
    The iteration is `accepted` once the ref moved; the server then runs `git reset -q --
    design/` so the index matches, and a failure of that step is shown as a warning with the
    command to run. No hook runs. Files staged outside `design/` stay
    staged and out of the commit. With nothing to commit, the iteration is `accepted` without a
    commit.
  - `Refuse`: the server restores `design/` to the baseline (`git restore --source=<baseline>
    --staged --worktree -- design/`, then `git clean -fd -- design/`). Ignored paths are never
    touched.
  - The decision names the iteration; a second decision, or one for another iteration, is
    ignored. The buttons are disabled while `accepting` or `refusing`.
  - Before acting, the server checks that the branch is the baseline's, that `design/` in `HEAD`
    is the baseline's (`git diff --quiet <baseline> HEAD -- design/`; commits outside `design/`
    are fine), and that `design/` still matches the reviewed snapshot. Otherwise it acts on
    nothing, the page says "design/ changed since review" with `Accept` and `Refuse` disabled,
    and the art director gets it as an event and calls `ready` again once its work is checked.
    When the branch or `design/` in `HEAD` moved, only `Abandon` remains.
  - When git fails on `Accept`, the iteration goes back to `ready`, with the git error shown.
    When it fails on `Refuse`, the iteration stays `refusing` with the error and a `Retry`
    action, which checks the branch and `design/` in `HEAD` again (not the snapshot), then runs
    both steps again; the outcome is recorded once both are done.
  - The art director gets the result as an event.
- `failed` shows the findings left, the art director's message, a comment field, and the
  actions `Retry` and `Abandon`.
- When the art director session ends during an iteration, the iteration stays as it is:
  `Accept` and `Refuse` still work at `ready`, and `Abandon` is offered in every open state.
- `design/.studio/iterations.jsonl` records each iteration: `{ id, request, annotations,
  branch, baseline, started, ready, summary, snapshot, outcome, ended, commit }`, `commit` when
  accepted with one; a `Retry` appends its comment to `request`. The time shown in `Activity` is
  `ready - started`.
- Turning accepted decisions into new checks (the architecture's ratchet) is out of LIV.

### 3.6 Activity and findings

- `Activity` lists, per iteration, the plan `{ level, targets, reason }`, then each worker: its
  level, its file, its state (`running`, `passed`, `failed` with its error count), its time.
- `Findings` lists the result of `studio check --changed --quick --json`, which the server runs
  as a subprocess after each change once the canvas is redrawn. With no change since `HEAD` it
  says "No change to check". One check runs at a time; changes during a run coalesce into one
  next run. Each result names the snapshot (§3.5) it checked; when the model has changed since,
  the list is marked "Outdated" until the next result. A result during whose run the watcher saw a
  change under `design/`, or `HEAD` moved, is shown "Outdated" at once.
- A finding shows its location after its message: the width or viewport, the theme, and the
  stress set when it has one (`360 · Light · long`).
- A finding with a page and a state opens a diagnostic drawing: unframed, at the finding's width
  or viewport, with the height FND §3 gives the critic, its theme and stress set, with its
  `nodes` outlined. A finding without a state shows its file and pointer or line, and selects its
  component, entity or page when it has one.

### 3.7 History

- `History` lists the iterations of `iterations.jsonl` and the commits of the current branch
  that touch `design/` and whose subject starts with `design:` or `Revert "design:`, newest
  first: each with its summary, date, outcome and time when recorded. Refused and abandoned
  iterations have no commit and show their pins.
- Selecting a commit shows, for each state it touched, the state before and after it, side by
  side. Each side is drawn from the full `design/` of that commit or of its parent, extracted
  into `design/.studio/history/<commit>/`, kept as a cache and removed when studio stops. The
  touched states are those whose dependencies changed between the two; the first 24 are drawn,
  then "and <n> more". A state that exists on one side only is labeled "Added" or "Removed",
  once, on its tab, and its missing side says "No earlier version" or "No later version"; a
  commit without a parent shows "No earlier version" on its before side. A
  side whose model fails or whose render fails shows "Could not draw" with the reason.
- `Undo` is offered on a `design:` commit, not on a revert or a merge commit. It is enabled only
  when the commit changes nothing outside `design/` (`git show --name-only --no-renames`), no
  iteration is open, and the whole checkout is clean (`git status --porcelain` empty); disabled,
  its tooltip says why ("Undo is unavailable while an iteration runs.", "Commit or remove the
  changes outside design/ first.", "This commit changes files outside design/."). It asks for
  confirmation in a dialog, then reverts the commit with a new commit (`git revert --no-edit`),
  hooks as configured. On conflict, the server runs `git revert --abort`, checks that `HEAD`, the
  index and the working tree are as before, and the dialog says "Undo conflicts with later
  changes. Nothing was changed." with the conflicting files.

### 3.8 Connection

- The page reads the server's event stream with `fetch`. When it drops, a banner says
  "Reconnecting…" and the page retries after 1, 2, 4 and 8 s, then every 10 s; on reconnection it
  reloads its state.
- When the art director session ends, a banner says "The art director session ended. Run studio
  up again."; chat, annotations and checkpoints are disabled, the rest works.

## 4. The agent bridge and the studio MCP

- `studio mcp` is an MCP server named `studio` on stdio, which Claude Code starts from
  `design/.studio/mcp.json`. It calls the studio server as §2 says, and writes nothing but MCP
  messages on stdout.
- **Events**: each owner action (message, annotation, answer, checkpoint answer, iteration
  result) is an event `{ id, kind, at, iteration?, payload }`, `id` increasing, appended to
  `design/.studio/events.jsonl`, which is kept whole.
- **Delivery** is at least once. The art director calls `ack(id)` once it has handled an event;
  the server records the acknowledged ids. Each time `studio mcp` connects, it delivers every
  event not acknowledged, in id order. The art director ignores an event id it has already
  handled.
- **Channel**: `studio mcp` declares itself a Claude Code channel and delivers each event as a
  channel notification whose content is the event's JSON.
- **Readiness and fallback**: at its start the art director calls `hello()` (below). In channel
  mode the server then sends a `ping` event, which the art director acknowledges like any event;
  when no `ack` of it arrives within 60 s, the page shows a banner "The art director does not
  receive events: restart with studio up --inbox", and the server stays usable; a later `ack`
  removes the banner. In inbox mode the art director runs `studio inbox --wait`, which prints the
  first event not acknowledged as one JSON line and exits, in a loop, until the session ends.
- **Tools**, for the art director, and for workers where noted. Every tool returns at once;
  answers from the owner arrive as events. A tool fails with a `CallToolResult` marked `isError`
  whose text is the JSON `{ code, message }`.

| Tool | Returns |
|---|---|
| `hello()` | `{ mode, pending, iteration }`: `channel` or `inbox`, the ids of the events not acknowledged, the open iteration or `null` |
| `ack(id)` | `{}` |
| `reply(text)` | `{}`: posts a chat message |
| `ask(question, options, annotation?)` | `{ id }`: posts a question (§3.4) |
| `checkpoint(iteration, step, artifacts)` | `{ id }`: §3.4, and the iteration becomes `ready`; `artifacts` is `[{ label, path }]` |
| `plan(level, targets, reason, annotations?)` | `{ iteration }`, or `busy`, `dirty` |
| `ready(iteration, summary)` / `failed(iteration, message)` | `{}`, or `unknown-iteration`, `not-open` |
| `activity(iteration, worker, file, state, errors?)` | `{}`; workers too (the art director gives them the iteration id) |
| `render(page, state?, width?, theme?)` | As `studio render`, into `design/.render/`: the file paths; workers too |
| `check(pages?, changed?, quick?)` | As `studio check --json`: the findings; workers too |
| `impact(target)` | As `studio impact --json`; workers too |
| `entities()` / `archetypes()` | The entities with their views, the archetypes with their slots, as JSON; workers too |

- The worker agent definitions of the plugin list only the tools marked "workers too", as
  `mcp__studio__<tool>`, with the file tools they need.

## 5. Out of scope

- Several owners, several pages open on one session (a second page works, but chat and
  iterations are not kept in step between them), remote access, anything hosted.
- Editing the design model by hand from the page: the page only sends requests.
- Rendering code from outside the product repo, or from another repository.
- Turning accepted decisions into checks.
- Mobbin references and the sdp interface (`MCP`); the handoff (`HOF`).

## 6. Plans' shared notes

- Read Claude Code's channels reference before LIV-P1: channels are a research preview, the
  flag that loads a channel, the capability's name, the notification's shape, and how a session
  is allowed to load a channel that is not on the allowlist may change; the PR records the
  Claude Code version verified and the exact command line `studio up` runs.
- Browser tests run in CI with the Chromium that FND-P3 installs.
- **Needs**: LIV-P1 needs FND-P5 (the plugin its launch runs); LIV-P2 and LIV-P3 need FND-P3;
  LIV-P4 needs FND-P6.

## 7. Changes to FND

- `studio up` (FND §5) starts the studio as §1 says; `studio mcp` and `studio inbox` are new
  commands.
- In a `studio up` session, the art director (FND §8) also works through the tools of §4, takes
  its checkpoints through `checkpoint`, ends each iteration with `ready` or `failed`, and the
  server, not the art director, commits or restores `design/` on the owner's decision (§3.5).
- `design/.gitignore` also lists `/.studio/`.
- FND §3 gains `data-studio-type` and the `data-studio-variant` encoding, and FND-P3 ships
  `--quick` with a test, for the annotations and findings of LIV; this PR amends FND.
- `renderer-web` also draws a kit sheet, an entity's views and the layout around an empty page,
  for the canvas; LIV-P2 adds them.

## Plans

### LIV-P1: Server, safety and the bridge

- **Prototype, first**: a minimal MCP server declared as a channel. Three times, in a fresh
  interactive Claude Code session run in a pseudo-terminal: the session calls `hello`, its turn
  ends, and with the session idle at its prompt and no input from anyone, the server sends a
  `ping`; pass when the session calls `ack` within 5 s each time, with no confirmation asked
  after the one a development channel asks at launch, which the owner gives once per session. On failure, `inbox` becomes the default mode (and `--channel` opts in), and the
  PR says so.
- **Scope**: §1, §2, §3.1 with `Chat` only, §3.4 without the scope chooser on pins nor
  checkpoints, §3.8, §4 with `hello`, `ack`, `reply` and `ask`, `studio mcp`, `studio inbox`,
  the `.gitignore` line of §7.
- **Restrictions**: no canvas (LIV-P2); no annotation, iteration, checkpoint, finding (LIV-P3);
  no history (LIV-P4). The other panels are absent until their plan.
- **Acceptance**: tests for each refusal of §2 (no cookie, wrong token, wrong `Host`, missing
  and wrong `Origin`, a `GET` that would change state), the cookie exchange, two studios in two
  checkouts on two ports, each refusing the other's cookie, the port range, the lock (concurrent start,
  stale lock with a live unrelated pid), the preflight; chat to a stub session and back: the stub
  is an MCP client on `studio mcp`'s stdio that asserts the channel notifications, and drives
  the inbox mode the same way; an event delivered again after a reconnection until it is
  acknowledged; the server stops on SIGINT with an open event stream; `studio mcp` writes only
  MCP messages on stdout.
- **Notes**: Node's `http` module, no framework; the MCP TypeScript SDK for `studio mcp`.

### LIV-P2: The canvas

- **Scope**: §3.2, the render endpoints and the `renderer-web` additions of §7.
- **Acceptance**: browser tests with `playwright-cli` screenshots in the PR: each tab, each size
  class, `All` and an extra viewport, both themes, a kit sheet with and without `examples`, an
  entity; a link in the drawing selects its state; the drawing's CSP and sandbox; a test that
  writes a file and sees the canvas change within 1 s on FND's demo model, scroll kept, and the
  same for an atomic save (write then rename) and a delete; a schema error keeps the last
  drawing under its banner, and with no drawing yet shows the banner alone; the empty model.
- **Notes**: `fs.watch` recursive (Node 22 on Linux), debounced; treat a missing file name as an
  ambiguous event.

### LIV-P3: Annotations, checkpoints, iterations and findings

- **Scope**: §3.3 (pins move to their iteration's record; `History` displays them in LIV-P4),
  the scope chooser and checkpoints of §3.4, §3.5, §3.6, the rest of the §4 tools, the rest of
  §7.
- **Acceptance**: with focus in the frame, `A` turns annotation mode on; an annotation's payload
  asserted field by field, on two rows drawn from the same entity view (distinct `record`); an
  orphaned pin; a queued annotation released after `Accept`; pins after a restart; an IA and a
  direction checkpoint answered; `plan` refused as `busy` and as `dirty`, then `Commit` and
  `Discard`; an iteration driven by a stub agent through `plan`, `activity`, `ready`, then
  `Accept` commits only `design/` with a file staged outside it left staged, and `Refuse`
  restores the baseline with new, changed and deleted files; a double `Accept`; a git failure
  back to `ready`; `failed` then `Retry` and `Abandon`; `Abandon` after the session ended;
  `Accept` refused after a file changed since `ready` (back to `working`), a write during
  `accepting` left out of the commit, and a commit outside `design/` accepted; a `Refuse` whose clean step fails, then `Retry`; `iterations.jsonl` written; a
  finding of the quick check at 1280 opens its diagnostic drawing, and so does an injected
  finding at 599 with the `long` set; an outdated finding list.

### LIV-P4: History, and the measured loop

- **Scope**: §3.7; a measured run on herdr's model.
- **Acceptance**: before/after of a commit that changes only a token (states of several pages
  shown) and of one that deletes a state ("Removed"); an `Undo`; a conflicting `Undo` that leaves
  `HEAD`, index and working tree unchanged; `Undo` disabled during an iteration, with an
  unrelated staged change, on a commit that touches a file outside `design/`, and absent on a
  revert. Then the measured loop: in a disposable checkout of herdr's model at the commit FND-P6's
  report names, 10 requests, each an annotation on a node, written in the PR before the run from
  the visual critic's findings on that model's contact sheet (completed from FND-P6's listed
  deviations when the critic gives fewer than 10), sent one at a time by a script that posts as
  the page does (cookie and `Origin`) and also posts `Accept` at each `ready` and `Abandon` at
  each `failed`. The PR records
  each request, its outcome and its time, and the hot reload time on herdr's model; the median of
  the 10 times, failed ones counted to their `failed`, is at most 90 s. A median above it is
  recorded with an issue naming the slowest step, and does not block the PR.
