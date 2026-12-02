# FND-P6: herdr's `NAV`, rebuilt (run report)

Spec commit 7937ce3. Studio code under test: branch `sdp/fnd-p6` (plugin, CLI, renderer, critic of `sdp/fnd-p5`'s base d13143e plus
the commits of this PR).

## Result

| Acceptance                                                        | Result                                                                                                                     |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The 57 state ids are states of the model                          | Yes: 57 of 57 present (69 states in total; the 12 others are `states-required` additions and 3 extra confirmation dialogs) |
| `studio check` has no error                                       | Exit 0, 0 errors, 684 warnings (670 `axe` incomplete, 14 `line-length`)                                                    |
| §7 metrics                                                        | 54 text styles to 7 roles; 18 spacing values to 5, all on the 4 px scale (below)                                           |
| Dropped content restored or listed                                | Restored once through the page workers; 23 deviations (D15 to D37) kept as proposed decisions                              |
| §4.3 times                                                        | `studio check` 41.5 s (limit 180), `studio check feed` 18.3 s (limit 45)                                                   |
| Names the herdr commit, the contact sheet, the proposed decisions | Below                                                                                                                      |

- herdr-anywhere branch `studio/nav-model`, from `11665d2`, head **beb251319e59b7cd2ddfd820425e4ef55a23fbb5**, 7 commits
  (`design: init` to `fidelity restore and decisions`), 197 files, `design/` only (`git diff --name-only 11665d2 HEAD` outside `design/`: none). Not pushed by this worker: the tick pushes `studio/nav-model` when it publishes this report.
- Contact sheet (`studio render --all`, 845 files, every state at its viewports, both themes): `/home/alexis/workspace/studio/.git/sdp/FND.md.reports/fnd-p6-evidence/contact-sheet/index.html`.
  Pictures of the input, dark theme: `.../fnd-p6-evidence/before/<STATE>.png`.
- Proposed decisions: D1 to D38 in `design/DESIGN.md` of the branch, all `(proposed)`: D1 to D5 tokens (7 roles, spacing scale 0 4 8 12 16 24 32 48, radius 0,
  the mockup's palette with a raised `border`, 48 px targets), D6 to D11 and D14 components (new `Tag`, `LockedDialog`, `LockedSheet`, `Terminal`, `KeyBar`, `Segmented`,
  `KeyValue`; `Status` tone from a `kind` prop), D12 and D13 entities, D8 and D9 behavior (destructive confirms are dismissible `Dialog`s; a Cancel in a locked dialog navigates),
  D15 to D37 deviations, D38 the open axe warnings.

## Metrics (`metrics.mjs`)

A text style is the tuple (family, size, weight, line height, letter spacing, style, transform) of an element with its own visible text; a spacing value is a non-zero
computed padding, margin or gap of at most 64 px (larger ones are centering margins resolved from `auto`) of a visible element inside the screen root. The input is drawn in
the mockup's own viewer, dark theme, at each state's viewport (phone, landscape, tablet); the rebuild is `studio render --all`, dark theme, at the state's viewport
(375, `landscape`, `tablet`).

|                                         | Input (57 states)                                      | Rebuilt (57 states)  |
| --------------------------------------- | ------------------------------------------------------ | -------------------- |
| Distinct text styles, whole set         | 54                                                     | 7                    |
| Per state, median / max                 | 9 / 14                                                 | 6 / 7                |
| Distinct spacing values, whole set      | 18                                                     | 5 (4, 8, 12, 16, 32) |
| Per state, median / max                 | 8 / 11                                                 | 4 / 5                |
| Spacing values off the 4 px scale (set) | 14 (1, 2, 3, 5, 6, 7, 9, 10, 10.5, 14, 18, 34, 35, 38) | 0                    |

The rebuild uses 5 of the model's 8 scale steps (24 and 48 are defined, unused in the drawn states). Both sides are measured in the dark theme; roots differ (`.phone` vs `.studio-screen`), only the first font family of a stack is compared, and `::before/::after` text is ignored. Data: `results/metrics-before.json`, `results/metrics-after.json`. The static checks of §7 (`entity-text`, `status-role-scope`, `status-cue`, `overlay-dismiss`,
`off-scale-spacing`, `touch-target` at 48) are 0 errors in the final `studio check`.

## Times (§4.3)

Machine: AMD Ryzen 9 5950X (16 cores, 32 threads), 62 GB RAM, Chromium from Playwright, one warm-up `studio check` first (`times.sh`, `results/times-1.txt`).
`studio check` whole model 41.5 s; `studio check feed` (largest page, 28 states) 18.3 s. `studio render --all` 33 s.

## The run

One unattended run (of at most 2); no second run was needed. Started 13:43, ended 14:30 (47 min), exit 0, `studio check` exit 0 after it, about $25
(`claude-sonnet-5-5`). Transcript: `.../fnd-p6-evidence/transcript-1.jsonl`.

- Command: `evals/herdr-nav/run.sh 1 <work dir> <herdr worktree>`: `claude -p --plugin-dir plugin --setting-sources project --strict-mcp-config --model claude-sonnet-5-5
  --add-dir <states> <before> --allowedTools ... --max-turns 600 --output-format stream-json --verbose "Use the studio:direct skill, unattended: <brief>"`, under
  `timeout 5400 systemd-run --user --scope -p MemoryMax=16G -p MemorySwapMax=0`. The owner's global settings were not loaded (`--setting-sources project`, the herdr repo has
  none; no MCP; model pinned). The brief is `brief.md`, the pages table generated from the mockup.
- **Allowlist of run 1** (committed at b216f66, wider than wanted): `Task Read Glob Grep Edit(design/**) Write(design/**) Bash(studio:*) Bash(git status:*) Bash(git add:*)
  Bash(git commit:*) Bash(git log:*) Bash(git diff:*) Bash(git restore:*) Bash(git clean:*) Bash(ls:*) Bash(cat:*) Bash(mkdir design/*) Bash(cp app/assets/fonts/*) Bash(date:*)`.
  The tick's review found it too wide; `run.sh` at 4cc3224 now has `Task Read Glob Grep Edit(design/**) Write(design/**) Bash(studio:*) Bash(git add design:*) Bash(git commit:*)
  Bash(mkdir design/fonts)` and one exact `cp` rule per font file (a later review pinned `studio` to its subcommands and `git commit` to `-m`). That narrowed list was **not** run (no second run was needed); `Read` is still unrestricted, so a worker can read the studio checkout.
- Calls: 2131 tool calls, 1949 by sub-agents. Agents: kit 34, page 22, visual-critic 20, entities 7, tokens 5, layout 2.
- Director discipline: it wrote only `design/DESIGN.md` (7), `design/studio.json` (5) and `design/fonts/.gitkeep` (1, outside its rule). A sub-agent or the director read the studio
  repository's checkout 7 times (a few `Grep`, one `Read` of `docs/specs/FND.md`), so the instructions alone did not carry every rule (see Follow-ups).
- Allowlist gating (#19): 136 Bash calls fell outside the allowlist, 40 of them in sub-agents were denied (`sed` 6, `python3` 9, `mkdir` 3, `bash` 1, `cd ...; <write>` and others); 96
  ran, all read-only (`grep` 75, `cd ...; cat` 15, `which` 2, `head` 1, `sleep` 2, one compound read). So here `--allowedTools` did gate sub-agent Bash for writing commands, unlike P5's
  acceptance; read-only commands are auto-allowed by Claude Code. Classification is by the tool result's denial text, not exact.

- Residual risks of the allowlist, even narrowed: `studio render --out` and `studio init`/`extract` take paths, and `git commit -m` still accepts `-a`; `Task`, `Read` and `Glob` are unrestricted.
- **Leak the isolation does not stop**: `--setting-sources project` drops the owner's settings, but the owner's `~/.claude/CLAUDE.md` and auto-memory still load into the session (they are not setting sources). The run's outputs show no effect (English throughout, no questions), but the baseline is not hermetic.

### Time per page worker (from the director's report, seconds; build, then fidelity restore, follow-up fixes in brackets)

| Page                   | Build      | Restore   |
| ---------------------- | ---------- | --------- |
| `feed` (28 states)     | 390 (+124) | 371       |
| `machines`             | 151 (+26)  | 134 (+62) |
| `machines-new`         | 87         | 95 (+138) |
| `keys`                 | 73         | 76 (+42)  |
| `keys-detail`          | 100 (+44)  | 77        |
| `keys-import`          | 48         | 43 (+11)  |
| `keys-generate`        | 26         | 23        |
| `machines-edit`        | 80 (+15)   | 53        |
| `machines-diagnostics` | 93 (+76)   | 72        |

Steps (commit times): init 13:43, IA 13:48, direction 13:50, kit 13:58, layout 13:59, pages 14:15, fidelity 14:30. Fidelity: 19 `studio:visual-critic` calls covered the 57 states, 3 per call.
The director did not re-render after its last restoration edits; the contact sheet above is rendered from the final head and the final `studio check` is clean.

## Fidelity deviations

23 proposed decisions (D15 to D37), each `Deviation: <mockup> / <model> / <why> [state:ID]`. By cause:

- No bound numbers or text: counts, badges and context chips ("!2", "Hosts (7)", "1:api") are literal or omitted (D15, D16, D28, D25).
- No filtering: scoped feeds, "blocked first" and triage show fixed local bindings (D17). No per-row actions: rows open terminals through page-level buttons (D18).
- No terminal colors: terminal output is plain text, always `preview` mode (D19, D20).
- Layout limits: bottom nav also shows on terminals and in landscape (D21); pinned footers sit in the archetype's actions slot (D22); host and agent popovers are bottom sheets (D23);
  stale-sync states are a loading banner plus a stale record (D24).
- **Landscape and tablet** (they differ from the mockup): `LAND-FEED-SPLIT`, `LAND-TERM-FULL`, `TAB-MASTER-DETAIL`, `TAB-DUAL-TERM` are drawn at 844 x 390 and 1024 x 768; D21 (navigation visible in landscape)
  and D36 (tablet swap bar and filter dropdowns without their swap action or live filter) are the listed differences; D19 applies to the raw terminal states.
- Dialogs and forms: `AUT-DELETE-KEY-CONFIRM` dismissible (D26), Cancel of the passphrase and error modals navigates (D27); simplified Advanced collapsible, key picker, side-by-side fields (D29);
  test connection skips the TOFU modal (D30); fingerprint boxes are `Status` plus `KeyValue` (D31).
- Rows, switches, sample data: no per-row blocked-count chip (D32), one primary instead of two on the key-generated screen (D33), no hover or ON/OFF text (D34), no neutral status kind (D35),
  a PEM sample replaced by a summary line because the repo's secret scanner rejects it (D37).

## Studio defects found by the run

None blocked the acceptance, so none is fixed here beyond the settings writer. Fixed in this PR (decision FND-P6-O1): minTarget, viewports and fonts had no writer (the art director edits
only `stage` and `DESIGN.md`); now the art director applies the settings the brief states to `studio.json`, and the tokens worker owns `design/fonts/` (test in `plugin.test.ts`).
The others are listed under Follow-ups in the worker report (model limits behind the deviations; axe warnings; the product name taken from the directory).
