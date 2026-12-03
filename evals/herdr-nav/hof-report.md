# HOF-P3: a fresh agent implements one herdr page (run report)

Spec commit 15414e8. Studio under test: branch `sdp/hof-p3` on base e4d2457 (FND-P6 merged). Runner: `hof-run.sh` (this folder).
Result: `studio compare` passes the 8 shots (4 states x light and dark, viewport 375) on the second attempt.

**Deviations from the plan's text** (outbox HOF-P3-O1 to O4): the model is a derived commit of FND-P6's run 1, not the accepted commit itself; the agent's instruction carries one added paragraph about the shell, and it starts in `app/`; the bundle is outside the repository, given with `--add-dir`. Attempt 1 was a harness failure (its first shell call, `cd <dir>; ls -R bundle | head; ...; which studio`, was refused and it concluded that the shell was unavailable), so attempt 2 is the only real measurement and it ran with those hints: it measures the agent plus them, and no retry is left.

## The model and the bundle

- **herdr model commit**: run 1 of FND-P6, `studio/nav-model-run1` at `beb2513` (FND-P6-O6 is still open with the owner; run 1 is the one that passes FND's acceptance; see HOF-P3-O1).
- **Derived commit `dcd88b2`** (branch `studio/nav-model-run1-fonts`): beb2513 plus one change to `design/tokens/type.json`, the `fontFiles` and `licenseFile` of the two families. Without it `studio export feed` exits 1 with two `asset` errors ("the family Inter is used by a type role and has no fontFiles"), because run 1's model holds the font files in `design/fonts/` but never maps them (HOF-P3-O2). Nothing outside `design/` differs from `11665d2` (checked with `git diff --name-only 11665d2 beb2513 -- . ':(exclude)design'`: empty).
- **Export**: `studio export feed --out <dir>` from `dcd88b2`'s working tree, 459 files (318 in `reference/`), `bundle.json`:

```json
{
  "format": 1,
  "feature": "feed",
  "studioVersion": "0.1.0",
  "head": "dcd88b24b1e4fee63c75b698837e3765631a917e",
  "dirty": false
}
```

Time: 84 s wall (66 s user, 34 s system), `DBUS_SESSION_BUS_ADDRESS=/dev/null`, in a `MemoryMax=16G` scope. The refused export before the model fix took 19 s. 178 check warnings, 130 reference warnings, 0 errors.

- The feature is `feed` (`design/pages/feed/feed.json`, route `/feed`, 25 states). `NAV-HOME-EMPTY` is one of its states.

## The agent

|                    | Attempt 1                                             | Attempt 2 (accepted)                                               |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ |
| Claude Code, model | 2.1.335, `claude-sonnet-5-5`                          | 2.1.335, `claude-sonnet-5-5`                                       |
| Time, turns, cost  | 12 s, 5 turns, $0.11                                  | **615.7 s (10 min 16 s)**, **89 turns**, $2.28                     |
| Tool calls         | Read 1, Glob 2, Bash 1 (refused)                      | Read 42, Grep 12, Edit 12, Bash 11, Write 6, Glob 5; 0 refused     |
| Outcome            | quit at the first refused shell call, no code written | 5 Dart files + 1 widget test, 1 606 lines; `studio compare` passes |

- Command (spec): `claude -p --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources "" --tools "Read,Write,Edit,Glob,Grep,Bash" --permission-mode dontAsk --allowedTools "Read,Write,Edit,Glob,Grep,Bash(flutter:*),Bash(dart:*),Bash(studio compare:*)"`, plus `--model claude-sonnet-5-5 --add-dir <bundle> --output-format stream-json --verbose`, under `timeout 5400`, a throwaway `CLAUDE_CONFIG_DIR` with only the credentials copy, `studio` and Flutter 3.50.1 on `PATH`.
- The agent's repository: `git archive` of `dcd88b2` without `design/`, one commit, no other history. The bundle stayed byte-identical (sha256 of every file before and after).
- Containment is the spec's flags only: `Read`, `Glob` and `Grep` are not path-scoped, and `flutter` and `dart` run any code, so "no read outside" is an observation of the transcript (every Read, Grep and Glob path checked), not a guarantee. Observed: no read of the model checkout, of `docs/` or of herdr's existing widgets (it listed `lib/src/*` and read `pubspec.yaml` and `test/design_system/anti_drift_guard_test.dart` only). The snapshot still holds herdr's `docs/specs` and its implementation of the same page, as the instruction allows. Refused calls in attempt 2: 0.
- **Attempt 2 ran with the runner at `1360480`**, before the hardening in the later commits (reads and writes of the credentials copy, the model checkout and the owner's config denied; a read-only bundle checked for modes and links; a non-zero exit for a run with no result, an error, or a permission denial; a clean repository per attempt: the check ignores git-ignored build output, so a new work dir is the safe rerun; the agent's `claude` also starts without `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` and `SSH_AUTH_SOCK`; the deny list is a blocklist, not an allowlist; the restore after the run is `u+w`, not the original modes). The final runner was proved by hand (the stub script was not kept) with stubbed `claude`, `studio` and `flutter` (normal run 0, bundle written 4, no result 3, a denial 3, a dirty or existing repo 2, an existing log 2) and `studio compare` on a read-only copy of the bundle (same 8 results), never with the real agent. A real one-turn `claude -p` with the final flags (25 deny rules, `--add-dir`, `env -u ...`) was accepted, refused a Read under the model checkout ("directory denied by your permission settings") and read the bundle. The agent's `flutter`/`dart` code could read the throwaway credentials copy (a copy of the owner's token file) in attempt 2: a real exposure the spec's flags leave open, which a dedicated evaluation token would close.
- herdr has no `CLAUDE.md` at this commit (its instructions are `AGENTS.md`, which Claude Code does not load), so none loaded. `AGENTS.md` sits at the repository root (the agent's working directory is `app/`) and the builtin `cc-plugin-agents-md` is present in the init event: whether it loaded is not shown, and the agent never read the file. The init event lists 6 tools, 0 MCP servers, `apiKeySource: none` (the credentials copy), and no user-installed skill or plugin (20 builtin skills, 5 builtin plugins).
- What the agent read of the bundle: `HANDOFF.md`, `tokens/tokens.dart`, `pages/feed.json` and `.md`, `layout/app.json`, `entities.json`, `data/{agent,host,shell,workspace}.json`, `kit/web/*` (10 components), `icons/`, and the light PNGs of `FEED-BY-WS`, `FEED-SYNC-ERR` and `NAV-HOME-EMPTY`, and the HTML of `NAV-HOME-EMPTY` (the HTML of `FEED-BY-WS` and `icons/` were searched with Grep; nothing for `FEED-SHELLS`). It never read `layers.json`, `model.json`, `patterns/`, `archetypes/`, `flows.json`, `DESIGN.md`, nor a dark reference.
- Attempt 1's harness defects, fixed before attempt 2 (HOF-P3-O3, O4): the agent started in the repository root, where `flutter test` cannot run (the allowlist forbids `cd`, the pubspec is in `app/`), and the refused compound command above made it conclude that the shell was unavailable (attempt 1's result event: `success`, 1 permission denial, exit 0).
- Final message of attempt 2: all 8 shots pass, worst 3.79 %; the repository's `anti_drift_guard_test.dart` now fails because the generated `tokens.dart` uses `Color.fromARGB` outside `design_system/` (the handoff says to copy it unedited); `FEED-SYNC-ERR` first failed at 7.4 % until it wrote a text widget that moves a long word to the next line as the reference does.

## The Flutter branch (a measurement, not merged into herdr)

- Branch `studio/hof-feed-eval` of herdr-anywhere, one commit **`27cb628`** on `11665d2`: `app/lib/src/studio_eval/{data,feed_page,icons,kit,tokens}.dart` and `app/test/studio_eval/feed_capture_test.dart`. Not pushed by the worker. The test reads the bundle from `--dart-define=...` or, by default, the absolute path of this run's bundle.
- Acceptance run: a fresh clone of the branch at `27cb628`, `flutter pub get`, `flutter test test/studio_eval/feed_capture_test.dart` (8 tests pass, about 1 s), then:

```
$ studio compare <bundle> shots --states FEED-BY-WS,FEED-SHELLS,FEED-SYNC-ERR,NAV-HOME-EMPTY --viewports 375
FEED-BY-WS.dark.375                         3.73%  pass
FEED-BY-WS.light.375                        3.79%  pass
FEED-SHELLS.dark.375                        2.40%  pass
FEED-SHELLS.light.375                       2.44%  pass
FEED-SYNC-ERR.dark.375                      2.19%  pass
FEED-SYNC-ERR.light.375                     2.24%  pass
NAV-HOME-EMPTY.dark.375                     1.21%  pass
NAV-HOME-EMPTY.light.375                    1.19%  pass
8 passed, 0 failed
```

Exit 0, default `--max-diff` 5.1. Evidence kept in `results/hof-p3/`: `stats-1.json`, `stats-2.json` (regenerated by the final `hof-stats.mjs` from the transcripts), `compare.txt`, `bundle.json`, `run-2.txt`; `stats-*.json` were regenerated from the transcripts by the final `hof-stats.mjs` with `exitStatus` given as 0 (the old runner did not record it; both runs exited 0). The transcripts, the 8 shots and the export logs are not in the repository: they are in the tick's reports folder (`.git/sdp/HOF.md.reports/hof-p3-evidence/`). `run-2.txt`'s `14` is the untracked files of the agent's repository: 5 Dart files, 1 test, 8 shots.

## What the run found

- No defect of the bundle's contents stopped the agent. One conflict it reported, decided not to fix here (HOF-P3-O5: it is herdr's policy, which no bundle can know; to file as an `sdp:fix` issue by the tick: no issue number yet): the handoff says to copy `tokens.dart` unedited, and herdr's `anti_drift_guard_test.dart` bans `Color.fromARGB` outside `design_system/`, so that test fails on the branch.
- The Flutter page is not self-contained: the test reads fixtures, states and fonts from the bundle's absolute path, so the acceptance passes while that path exists (a limit of the measurement: the page is drawn from the bundle's data, not from herdr's).
- The gate caught a model defect (fonts never mapped), fixed in the derived model, not in studio.
- Follow-up (out of scope): none of HANDOFF.md's text says what to do when the target repository forbids generated token files outside its design system.
- Margins: the worst shot (3.79 %) sits 1.3 points under the 5.1 default limit; HOF-P2's hand-made prototype measured 2.46 %.
- Follow-ups from the last review round, not fixed (round cap), none changes the measurement: the deny list does not cover the herdr-anywhere checkout (it holds the original page) nor the scratchpad siblings of the work dir (an allowlist under one parent would); `Write` is not denied on `<work>` outside `repo/` (the evidence files); the exit status hides which of claude, the bundle check and the stats failed (log all three); `$HOME/.config` and `$HOME/.local` are not denied.

## Sandboxing (#37)

`Bash(flutter:*)` and `Bash(dart:*)` under `dontAsk` can run arbitrary code. OS-level isolation is tracked in #37. The runner uses a throwaway `CLAUDE_CONFIG_DIR` with mode 700 for the credentials copy, initializes a fresh repository without a remote, and unsets `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` and `SSH_AUTH_SOCK` for the agent. Flutter uses `$HOME` for `~/.pub-cache` and the SDK.

## Runner after issue #83

The runner requires Claude Code 2.1.314 or later. Its per-run settings limit file tools to the snapshot and bundle and deny edits to the bundle. This puts the log, manifest, transcript, other work directories, and source checkouts outside the file-tool scope. The shell still starts in the snapshot's `app/` directory.

The runner prints the name of each failed post-run check. Exit statuses are 0 for success, 2 for setup, 3 for transcript stats, 4 for bundle integrity, 5 for the agent process, 6 for snapshot Git status, and 7 for restoring bundle permissions. If several checks fail, bundle integrity takes precedence, followed by the agent process, snapshot Git status, transcript stats, and restoring bundle permissions. The run log and stats retain the agent process's original exit status.
