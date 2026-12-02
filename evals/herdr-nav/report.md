# FND-P6: herdr's `NAV`, rebuilt (run report)

Spec commit 7937ce3. Studio under test: branch `sdp/fnd-p6` (the P5 plugin and CLI plus this PR's commits).
Two unattended runs were made (the limit). **Run 2** is the one made with the committed, isolated `run.sh`; **run 1** (wider allowlist, owner's
`~/.claude` loaded) is kept as a note. They differ, and run 2 does not meet every acceptance point.

## Result

| Acceptance                               | Run 2 (committed script, isolated)                                                                                                     | Run 1 (note)                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| The 57 state ids are states of the model | Yes, 57 of 57 (75 states, 9 pages)                                                                                                     | Yes, 57 of 57 (69 states)           |
| `studio check` has no error              | **No**: exit 1, 2 `design-md` errors (a struck decision with its tags outside the `~~`, then the numbering that follows); 700 warnings | Yes: exit 0, 0 errors, 684 warnings |
| §7 text styles                           | **10** (limit: the 7 roles)                                                                                                            | 7                                   |
| §7 spacing values on the scale           | 6: 4, 8, 12, 16, 24 and 43 (an auto margin, see below)                                                                                 | 5: 4, 8, 12, 16, 32                 |
| Dropped content restored or listed       | 28 proposed decisions D1 to D28, 15 of them deviations                                                                                 | 23 deviations (D15 to D37)          |
| §4.3 `studio check` (limit 180 s)        | 124.7 s                                                                                                                                | 41.5 s                              |
| §4.3 `studio check feed` (limit 45 s)    | **51.5 s** (the pre-fix code takes 47 to 52 s on the same model)                                                                       | 18.3 s                              |

Input mockup, same measure: 54 text styles, 18 spacing values (14 off the 4 px scale). The machine was busier in run 2's timings (shared RAM, full swap, other
sessions' Chromium); run 1's times were taken on a quiet machine, on a different model.

- herdr-anywhere, from `11665d2`, `design/` only (`git diff --name-only` outside `design/`: none, checked by `run.sh`):
  - run 2: branch `studio/nav-model`, head **c89ee339905ca6c10c251d824a9d8f4c0ca4c382**, 7 commits (`init` to `fidelity`);
  - run 1: branch `studio/nav-model-run1`, head **beb251319e59b7cd2ddfd820425e4ef55a23fbb5**, 7 commits. Neither is pushed by the worker; the tick pushes.
- Contact sheets (`studio render --all`, every state at its viewports, both themes):
  - run 2: `/home/alexis/workspace/studio/.git/sdp/FND.md.reports/fnd-p6-evidence/run2/contact-sheet/index.html`;
  - run 1: `.../fnd-p6-evidence/contact-sheet/index.html`. Pictures of the input: `.../fnd-p6-evidence/before/<STATE>.png`.
- Proposed decisions: `design/DESIGN.md` of each branch, all `(proposed)`. Run 2's D1 to D28 (palette, 7 roles, 4 px scale with 24, 48 px targets,
  new components, entity views, deviations); run 1's D1 to D38 (see its branch).

### Why run 2 is below run 1

- **Two `design-md` errors**: the director struck `D7` with `~~` around the rule only and its tags after the closing `~~`, which the checker refuses (the strike must
  cover the whole bullet), and it said "clean" without re-running `studio check` after its last `DESIGN.md` edit. Fixed in the plugin (below); the model was not edited by hand.
- **10 text styles** (7 roles expected): two of the extra ones are traced: `banner__title--code` (JetBrains Mono at 12.5 px 600, the code family with another role's size)
  and a `monospace` 11 px text in the destructive-confirmation dialogs (the browser's default font for an element that sets none); the third was not traced.
  `type-roles` checks the tokens, not the drawn combinations, so no check caught it: a Follow-up.
- **43 px**: `margin-left: auto` on `section-header__chevron`, resolved by layout; not a spacing choice (the metric keeps values up to 64 px).
- **feed 51.5 s** (measured at `RECYCLE_AFTER` 8; 37 s at 16, see below): the largest page is 28+ states; old code is already at 47 to 52 s on this model.

## Metrics (`metrics.mjs`)

A text style is the tuple (family, size, weight, line height, letter spacing, style, transform) of an element with its own visible text; a spacing value is a non-zero
computed padding, margin or gap of at most 64 px (larger ones are centering margins resolved from `auto`) of a visible element inside the screen root
(`.phone` in the mockup, `.studio-screen` in a rendered state). Dark theme on both sides, each state at its viewport (375, `landscape` 844 x 390, `tablet` 1024 x 768).
Roots differ, only the first font family of a stack is compared and `::before/::after` text is ignored.

|                           | Input  | Run 2 | Run 1 |
| ------------------------- | ------ | ----- | ----- |
| Text styles, whole set    | 54     | 10    | 7     |
| Per state, median / max   | 9 / 14 | 7 / 9 | 6 / 7 |
| Spacing values, whole set | 18     | 6     | 5     |
| Per state, median / max   | 8 / 11 | 4 / 6 | 4 / 5 |

Data: `results/metrics-before.json`, `results/metrics-after-run2.json`, `results/metrics-after-run1.json`.

## Chromium memory and cgroup (found by the run, fixed here)

During run 2 a full `studio check` of the 75-state model took Chromium to about 13.9 GB RSS (4 renderers near 2 GB each; measured by another session) and swap filled:

- pages were reused for every state and never closed (`packages/critic/src/browser.ts`, 4 lanes);
- Chromium moved itself into `app.slice/app-org.chromium.Chromium-<pid>.scope` through the systemd user D-Bus, out of the `MemoryMax` that `run.sh` set. Verified:
  a probe that launches Chromium inside `systemd-run --scope` shows its processes in `app-org.chromium.Chromium-<pid>.scope` by default, and in the caller's `run-*.scope`
  with `DBUS_SESSION_BUS_ADDRESS=/dev/null`.

Fix: `chromium.launch` gets `env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: '/dev/null' }`, and a page is closed and replaced after `RECYCLE_AFTER` (16) uses, never
more than 4 open (`packages/critic/src/browser.test.ts`: recycling, the 4-page cap with a queued caller, and no Chromium process below the test's pid in `app-org.chromium`).
Measure (`measure-memory.sh`: a full `studio check` of run 2's model in `systemd-run --user --scope -p MemoryMax=8G -p MemorySwapMax=0`, `memory.current` every 2 s, every
Chromium descendant's `/proc/<pid>/cgroup` checked):

|                                                                       | Peak `memory.current`                                           | Result                     | Chromium outside the scope |
| --------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------- | -------------------------- |
| Before (old code; D-Bus fix applied from outside, so the scope holds) | 7638 MiB sampled, then killed at the 8 GiB cap after 29 samples | no output                  | 0                          |
| After, `RECYCLE_AFTER` 8                                              | 1756 MiB (1547 on a re-run)                                     | completes, 45 samples      | 0                          |
| After, `RECYCLE_AFTER` 16 (this PR)                                   | 1769 and 1800 MiB (`memory-recycle-sweep.txt`)                  | completes, 31 samples each | 0                          |

Without the fix the scope did not hold at all (13.9 GB RSS, 7.7 GB in Chromium's own scope: the figures the other session measured, no data file here). Recycling and time: on `checks.test.ts` at 2 CPUs, main 78.5 s, `RECYCLE_AFTER` 8 88.5 s (+13 %), 16 81.9 s (+4 %), 32 79.1 s, never 79.3 s. Peak of the full check (one run each): 8 1.5 GiB, 16 1.8 GiB, 32 2.7 GiB,
no recycling 6.9 GiB. `studio check feed`, old vs new code (two runs each, noisy: the old code alone moved from 47.4 to 52.0 s between the two batches): at 8, 47.0 / 47.8 s vs 52.1 / 50.6 s; at 16, 52.7 / 51.4 s vs 38.4 / 36.8 s.
These timings are taken on a model that carries 2 errors, so they are not a clean §4.3 measurement. Data: `results/memory-*.txt`, `results/checks-test-recycle-sweep.txt`, `results/times-feed-old-vs-new.txt`.

## The runs

- Run 2: 15:47 to 17:14 (87 min), exit 0, about $29, `claude-sonnet-5-5`, 2225 tool calls (1975 by sub-agents); agents page 36, kit 35, visual-critic 20, entities 7, tokens 5,
  layout 2. Transcript: `.../fnd-p6-evidence/run2/transcript-2.jsonl`. Command: `evals/herdr-nav/run.sh 2 <work dir> <herdr worktree>`.
- Isolation (run 2, `run.sh`): throwaway `CLAUDE_CONFIG_DIR` under `${XDG_RUNTIME_DIR:-/tmp}` holding only the credentials copy (mode 700 dir, 600 file, removed on exit), auto-memory off,
  `--setting-sources project --strict-mcp-config`, a pinned model, `--disallowedTools` for `Workflow`, cron, `RemoteTrigger`, `PushNotification`, `WebFetch`, `WebSearch` and
  Read/Grep/Glob of the config dir, the studio checkouts, `~/.ssh`, `~/.claude`, `~/.claude-ol`. `Skill` is **not** denied: the plugin's own `studio:direct` is invoked through it. The init message
  of the transcript lists no user skill and no MCP server. The 5 attempts to read the studio checkout (Grep, Glob, `ls`, `grep`) were all denied; the credentials file name appears
  nowhere in the transcript. (Run 1 loaded the owner's memory and skills and read the studio checkout 7 times.)
- Allowlist (run 2): `Task Read Glob Grep Edit(design/**) Write(design/**) Bash(studio --help|init|extract|check|render|impact|ia|fixtures ...) Bash(git add design:*) Bash(git commit -m:*)
  Bash(mkdir design/fonts)` and one exact `cp` per font file. Run 1 used the wider list of commit b216f66. 523 Bash calls in run 2: 228 outside the list, 42 denied, 186 ran, all
  read-only (`grep` 84, `ls` 54, `cat` 13, `cd`, `sleep`, `until`, `date`, read-only `git`). So writing commands were gated for sub-agents (#19); read-only ones are auto-allowed.
  Bash is not sandboxed: the deny rules match the command text, so a glob or a variable can still reach the credentials copy (the last review round showed examples); the transcript of run 2 shows no access (`.credentials` appears nowhere). Closing it needs a sandbox (Follow-up).
  Residual risks: `studio render --out` and `init`/`extract` take paths, `git commit -m` still accepts `-a`, `Task`, `Read` and `Glob` are unrestricted elsewhere.
  `run.sh` fails the run (exit 3) when `git diff --name-only 11665d2..HEAD` in the herdr worktree lists anything outside `design/`.
- Run 1's page worker times (director's report, s): `feed` 390 build + 371 restore, the others 23 to 151 per pass. Run 2's were not collected.

## Fidelity deviations

Both runs list their deviations as proposed decisions `Deviation: <mockup> / <model> / <why> [state:ID]`. Common causes: no bound counts or text, no filtering, no per-row actions, no terminal
colors, a layout with no per-state zone override (bottom nav in landscape and on terminals), no neutral `Status` kind. Landscape and tablet states are drawn at 844 x 390 and 1024 x 768; run 1 lists the navigation in
landscape (D21), the tablet swap bar and filter dropdowns (D36) and the plain terminal output (D19) as the differences.

## Studio defects found by the run

- Fixed here, with tests: the missing writer of `minTarget`, `viewports` and fonts (FND-P6-O1); the Chromium cgroup escape and unbounded renderer memory; the struck-decision format and the missing recheck
  after a `DESIGN.md` edit (art director instructions).
- Not fixed (Follow-ups): kit CSS can draw more than the 7 roles (no render check counts the drawn text styles); the model limits behind the deviations.
