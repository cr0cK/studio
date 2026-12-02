# studio plugin

The instructions of studio's agents (FND §8), as a Claude Code plugin.

| Component                                            | Role                                                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `skills/direct` (`studio:direct`)                    | The art director: change plans, workers, iterations, the first version in five steps                       |
| `agents/tokens`, `entities`, `kit`, `layout`, `page` | One worker per level of the design model; each edits one item and returns when `studio check` has no error |
| `agents/visual-critic`                               | Reads screenshots with a rubric (tool `Read` only) and returns at most 10 findings                         |

Verified on Claude Code 2.1.334.

## Prerequisite: the `studio` command

The agents work through the CLI only. In this repository:

```sh
pnpm build
cd packages/cli && pnpm link --global   # puts `studio` on the PATH
pnpm --filter @studio/critic exec playwright install chromium
```

`studio` resolves React, esbuild and Playwright from its own installation, never from the product repo.

## Use

In a git repository for the product:

```sh
claude --plugin-dir <studio repo>/plugin     # one session
# or install it: from the studio repo
claude plugin marketplace add <studio repo> && claude plugin install studio@studio
```

Then ask for the design: "Use the studio:direct skill: <brief>".

Unattended (no owner; the art director takes the checkpoints and marks them `(proposed)`):

```sh
claude -p --plugin-dir <studio repo>/plugin \
  --allowedTools "Task" "Read" "Glob" "Grep" "Edit(design/**)" "Write(design/**)" \
    "Bash(studio:*)" "Bash(git:*)" "Bash(ls:*)" "Bash(cat:*)" "Bash(cp:*)" "Bash(mkdir:*)" \
  --max-turns 400 \
  "Use the studio:direct skill, unattended: <brief>"
```

`--allowedTools` takes a list: give another option (`--max-turns`) between it and the prompt, or the
prompt is read as one more tool. `--max-turns` is not in `claude --help` of 2.1.334 but is accepted and
enforced.

The instructions of each worker fit in 80 lines: they name their files, the rules of the model they must
meet, and the loop (`studio check`, fix, at most 5 rounds).
