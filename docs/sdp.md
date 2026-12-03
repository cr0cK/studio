# Studio for sdp

Run `studio mcp --sdp` in the product Git repository. Connect as an MCP client over stdio.
Stdout carries only newline-delimited MCP JSON-RPC messages. For `open` and `export`, send
`_meta.progressToken` with the tool call and allow at least 300 seconds per request. While the
request is pending, the server sends `notifications/progress` every five seconds. Reset the
request timeout on each progress notification.

Each tool returns a JSON object in `structuredContent` and the same JSON in one text content
item. Tool failures set `isError: true` and put `{ code, message, findings? }` in that same
envelope. A malformed tool argument returns `invalid-input`. Malformed MCP requests and unknown
tool names return protocol errors.

On `SIGTERM` or `SIGINT`, the server closes and exits within 15 seconds. If shutdown has to be
forced, the exit code is 143 for `SIGTERM` or 130 for `SIGINT`.

## Tool schemas

These are the strict object schemas in `packages/cli/src/sdp-schemas.ts`. Unlisted properties are
rejected. `Feature` matches `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`. `Nonempty` is a string of at least
one character. `Count` is a nonnegative integer, and iteration IDs are integers.

| Tool | Input | Success output |
| --- | --- | --- |
| `open` | `{ feature: Feature, spec: Nonempty, code?: Nonempty }` | `{ url: string, feature: Feature, active: boolean, queuedBehind: int \| null }` |
| `status` | `{ feature: Feature }` | `Status` below |
| `decisions` | `{ feature?: Feature, all?: boolean }` | `{ decisions: Decision[], partial: boolean }` |
| `export` | `{ feature: Feature, out?: Nonempty }` | `{ bundle: string, head: string, references: { count: Count, index: string, manifest: string } }` |

```ts
type Status = {
  running: boolean
  url: string | null
  agent: 'running' | 'deaf' | 'ended' | 'none'
  stage: string | null
  dirty: boolean
  awaiting: 'owner' | 'agent' | null
  active: string | null
  queued: string | null
  iteration: { id: int, state: IterationState, feature: string | null } | null
  last: { id: int, outcome: 'accepted' | 'refused' | 'abandoned' } | null
  pages: Count
  states: Count
  findings: { errors: Count, warnings: Count, snapshot: string, outdated: boolean } | null
  proposed: Count
}
type IterationState = 'planned' | 'working' | 'ready' | 'failed' | 'accepting' | 'refusing'
type Decision = {
  id: DecisionId
  date: string // ISO date, YYYY-MM-DD
  proposed: boolean
  rule: Nonempty
  tags: string[]
  replaces: DecisionId | null
  struck: boolean
}
```

`DecisionId` matches `^D\d+$`. In the error envelope, `code` is one of the strings in the error
table, `message` is a string, and optional `findings` is an array of Studio findings. Each finding
has `check`, `file` and `message` strings and `severity: 'error' | 'warning'`. Optional fields are
`pointer`, `page`, `state`, `viewport`, `fixture` and `component` strings, a positive integer
`line`, a numeric `width`, `theme: 'light' | 'dark'`, and `nodes: string[]`.

## Tool behavior

### `open`

Resolves `spec` from the process working directory, following symlinks. The resolved path must
be a regular file inside the repository.
Uses the supplied `code`, the spec's front matter `code`, or its filename stem, in that order.
It uppercases the code and drops characters outside `A–Z` and `0–9`. The result must start with
a letter and have two to eight characters.

Initializes a missing `design/` and commits it as `design: init`, or commits a repair of missing
ignore lines at `HEAD` as `design: ignore studio files`. It creates the feature directory and
starts a detached Studio if needed. The returned URL has no access token. Opening the active
feature leaves the Studio state as it is, delivers no event, and returns
`active: true, queuedBehind: null`, even after Studio restarts. To have a new art director session
pick up unfinished work, the owner opens the Studio page with `studio url` and writes there.
If another feature's iteration is open, `active` is false and `queuedBehind`
is that iteration's ID. A later switch request replaces the queued one. Studio delivers the
queued request once the iteration ends.

Errors include `invalid-input`, `invalid-path`, `no-commit`, `invalid-model` and `studio-failed`.

### `status`

Poll for progress after `open`. A feature is ready to export when `stage` is `pages`,
`iteration` is null, and `dirty` is false. If `running` is false and an iteration is open, tell
the user and call `open` again to restart Studio and restore the iteration. While `awaiting` is
`"owner"`, tell the user to open Studio with `studio url` in the product repository. `studio url`
requires a running Studio. Continue polling while the owner acts or the art director works.

`iteration` is the globally open iteration. `last`, `pages`, `states` and `proposed` refer to
the requested feature. `active` and `queued` name the Studio's current and next features.
When `running` is true, `url` is the live Studio URL without a token. Otherwise `url` is null.
`agent` distinguishes a running art director, a delivery failure (`deaf`), an ended session
and no connected art director (`none`).

`awaiting` is `owner` for a `ready` or `failed` iteration, or a `refusing` iteration that needs
the owner to retry. Offline status reports interrupted `planned` and `working` iterations as
`failed` and an `accepting` iteration as `ready`. It reports `awaiting: "owner"` whenever an
iteration is open. With Studio running, an unanswered question or a plan blocked by dirty files
also waits for the owner. It waits for the `agent` while an iteration is planned or working or a
non-ping event is pending. Otherwise `awaiting` is null.
`findings` gives feature counts from Studio's latest findings snapshot, or null without one.
Polling never runs a check.

Errors include `invalid-input`, `unknown-feature` and `studio-failed`.

### `decisions`

Reads `design/DESIGN.md` in the working tree. By default it omits struck-through decisions.
Set `all: true` to include them. With `feature`, it keeps untagged decisions, token-tagged
decisions, and decisions tagged with a page or state of the feature or a component or entity of
its export closure. If the closure is unavailable, the component and entity matches are omitted
and `partial` is true. Unfiltered calls return `partial: false`.

Errors include `invalid-input`, `unknown-feature` and `studio-failed`.

### `export`

Exports the feature from the commit resolved by `HEAD`, including its reference renders. It
refuses an open iteration before checking for uncommitted changes under `design/`. Ignored
files do not count as changes. Export refuses an explicit stage earlier than `pages` and requires
the model to pass the export checks. The returned `head` identifies the exported commit.

Once started, an export runs to completion even if the client sends `notifications/cancelled`.
Each `studio mcp --sdp` process runs `open` and `export` calls one at a time, so later calls to
either tool wait for the export to finish.

`out` is resolved from the repository root, with the nearest existing ancestor resolved through
symlinks. The destination must be inside the repository. It must neither contain `design/` nor
be within it, except for a directory under `design/.export/`. It must be missing, empty, or a
previous bundle for the same feature with only paths the new export would write.

`bundle` defaults to `design/.export/<feature>`. All returned paths are repository-relative.
`references.index` and `references.manifest` point to `reference/index.html` and
`reference/manifest.json` in the bundle. `references.count` is the manifest's entry count.
Export uses a lock and temporary siblings of the destination and a temporary copy of the
committed model.

Errors include `invalid-input`, `unknown-feature`, `invalid-path`, `busy`, `stage`,
`check-failed` and `studio-failed`.

## Errors and client actions

| Code | When | What sdp should do |
| --- | --- | --- |
| `invalid-input` | Arguments fail validation or the spec code fails normalization. | Correct the input before retrying. |
| `no-commit` | `open` finds no `HEAD` commit. | Ask the owner for an initial commit, then retry. |
| `invalid-model` | `open` finds an invalid existing design. | Show the message and any findings. Resume after the model is repaired. |
| `unknown-feature` | The requested feature directory is missing, or export finds no pages for it in the commit. | Check the feature name or open it and wait for accepted pages. |
| `stage` | Export reaches a model at a stage earlier than `pages`. | Poll `status` and direct the owner to Studio when needed. |
| `busy` | An iteration is open or the export destination is locked by another export. | Wait for the iteration or export to finish before retrying. |
| `invalid-path` | The spec or output path cannot be resolved as required, or the output violates destination rules. | Supply a valid repository path. |
| `check-failed` | Export sees uncommitted design files, or model or render checks fail. | Show the listed paths or findings. Retry after the changes are resolved and the design is clean. |
| `studio-failed` | The process is outside a Git repo, Studio runs without an art director, or another Git, Studio or export operation fails. | Surface the message. For a live Studio without an art director, have the owner stop it, then call `open` again. |

## Example session

Send a progress token with the first and last calls. The table shows selected fields from
`structuredContent`.

| Tool call | Result or next action |
| --- | --- |
| `open {"feature":"home","spec":"specs/HOME.md"}` | `{"url":"http://127.0.0.1:4120/","feature":"home","active":true,"queuedBehind":null}` |
| `status {"feature":"home"}` | `{"stage":"ia","awaiting":"agent"}`. Keep polling. |
| `status {"feature":"home"}` | `{"stage":"ia","awaiting":"owner","iteration":{"id":1,"state":"ready","feature":"home"}}`. Tell the owner to run `studio url` and review the IA checkpoint. |
| `status {"feature":"home"}` | After the owner accepts the pages, `{"stage":"pages","awaiting":null,"iteration":null,"dirty":false,"last":{"id":4,"outcome":"accepted"}}`. |
| `export {"feature":"home"}` | `{"bundle":"design/.export/home","head":"5ff5a491a6c38151d25c97967c7ac82a787a57a4","references":{"count":12,"index":"design/.export/home/reference/index.html","manifest":"design/.export/home/reference/manifest.json"}}` |
