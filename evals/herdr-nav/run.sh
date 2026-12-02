#!/bin/bash
# FND-P6 unattended run on herdr-anywhere. usage: run.sh <attempt> <work dir> <herdr worktree>
#   <work dir> receives states/, before/, transcript-<attempt>.jsonl, run-<attempt>.txt
# Needs: `studio` on the PATH (pnpm build, then a shim to packages/cli/dist/bin.js), Chromium.
# The run uses a temporary Claude config, project-only settings (the herdr repo has none), strict
# MCP config, a pinned model, and a narrow allow list (no wildcard on git or cp).
set -u
N=$1; W=$2; REPO=$3
HERE=$(cd "$(dirname "$0")" && pwd)
STUDIO=$(cd "$HERE/../.." && pwd -P) || exit 2
STUDIO_GIT_DIR=$(git -C "$STUDIO" rev-parse --path-format=absolute --git-common-dir) || exit 2
STUDIO_MAIN=$(cd "$STUDIO_GIT_DIR/.." && pwd -P) || exit 2
MODEL=${MODEL:-claude-sonnet-5-5}
mkdir -p "$W" || exit 2
W=$(cd "$W" && pwd) || exit 2
[ -d "$W/states" ] || node "$HERE/states.mjs" --split "$W/states" > /dev/null
[ -f "$W/before/metrics-before.json" ] || node "$HERE/metrics.mjs" before --out "$W/before" > /dev/null
# The brief: the template with the pages table from the mockup's index.
PAGES=$(node -e '
const idx = JSON.parse(require("fs").readFileSync(process.argv[1] + "/states/index.json", "utf8"));
const byRoute = new Map();
for (const s of idx) { const r = s.route.split(/[?#]/)[0]; byRoute.set(r, [...(byRoute.get(r) ?? []), s]); }
for (const [r, ss] of byRoute) console.log("- `" + r + "`: " + ss.map((s) => s.id + (s.vp === "phone" ? "" : " (" + s.vp + ")")).join(", "));
' "$W")
BRIEF=$(sed -e "s#{{STATES}}#$W/states#g" -e "s#{{BEFORE}}#$W/before#g" "$HERE/brief.md")
BRIEF=${BRIEF//\{\{PAGES\}\}/$PAGES}
cd "$REPO" || exit 2
CFG=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/claude-config.XXXXXX") || exit 2
trap 'rm -rf -- "$CFG"' EXIT
chmod 700 "$CFG" || exit 2
CFG_REAL=$(cd "$CFG" && pwd -P) || exit 2
CFG=$CFG_REAL
cp -- "$HOME/.claude/.credentials.json" "$CFG/.credentials.json" || exit 2
chmod 600 "$CFG/.credentials.json" || exit 2
export CLAUDE_CONFIG_DIR="$CFG"
export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
# Narrow allow list: no wildcard on git or cp. The font copies are one exact rule per file.
ALLOW=(Task Read Glob Grep "Edit(design/**)" "Write(design/**)" "Bash(studio --help)" "Bash(studio init:*)" "Bash(studio extract:*)"
  "Bash(studio check:*)" "Bash(studio render:*)" "Bash(studio impact:*)" "Bash(studio ia:*)" "Bash(studio fixtures:*)"
  "Bash(git add design:*)" "Bash(git commit -m:*)" "Bash(mkdir design/fonts)")
for f in Inter-Regular Inter-Medium Inter-SemiBold Inter-Bold JetBrainsMonoNL-Regular JetBrainsMonoNL-Medium \
  JetBrainsMonoNL-SemiBold JetBrainsMonoNL-Bold OFL-Inter OFL-JetBrainsMono; do
  ext=ttf; case $f in OFL-*) ext=txt;; esac
  ALLOW+=("Bash(cp app/assets/fonts/$f.$ext design/fonts/$f.$ext)")
done
# Without a sandbox, the Bash deny list is best-effort.
DENY=(Workflow CronCreate CronDelete CronList RemoteTrigger PushNotification WebFetch WebSearch
  "Bash(env:*)" "Bash(printenv:*)" "Bash(*CLAUDE_CONFIG_DIR*)" "Bash(*.credentials*)"
  "Bash(*claude-config*)" "Bash(*$CFG*)")
for dir in "$HOME/.ssh" "$HOME/.claude" "$HOME/.claude-ol" "$HOME/.config/gh" \
  "$HOME/.aws" "$HOME/.gnupg" "$HOME/.npmrc"; do
  DENY+=("Bash(*$dir*)")
done
for tool in Read Grep Glob; do
  for path in "$CFG" "$STUDIO" "$STUDIO_MAIN" "$HOME/.ssh" "$HOME/.claude" "$HOME/.claude-ol"; do
    DENY+=("$tool(/$path/**)")
  done
done
# The post-run check compares the whole worktree with design/: start from a clean one.
[ -z "$(git status --porcelain --untracked-files=all)" ] || { echo "herdr worktree is not clean" >&2; exit 2; }
echo "started $(date -Is) model=$MODEL" > "$W/run-$N.txt"
timeout 5400 systemd-run --user --scope -q -p MemoryMax=16G -p MemorySwapMax=0 -- \
  claude -p --plugin-dir "$STUDIO/plugin" --setting-sources project --strict-mcp-config --model "$MODEL" \
  --add-dir "$W/states" "$W/before" \
  --allowedTools "${ALLOW[@]}" \
  --disallowedTools "${DENY[@]}" \
  --max-turns 600 --output-format stream-json --verbose \
  "Use the studio:direct skill, unattended: $BRIEF" < /dev/null > "$W/transcript-$N.jsonl" 2> "$W/claude-$N.err"
echo "exit=$? finished $(date -Is)" >> "$W/run-$N.txt"
studio check --json > "$W/final-check-$N.json" 2> "$W/final-check-$N.err"; echo "final studio check exit=$?" >> "$W/run-$N.txt"
git rev-parse HEAD >> "$W/run-$N.txt" 2>&1 || exit 3
# Check both sides of renames so a move into design/ cannot hide a change outside it.
outside=$(git diff --name-only --no-renames 11665d2..HEAD -- ':(top,glob,exclude)design/**' 2>> "$W/run-$N.txt") || exit 3
if [ -n "$outside" ]; then
  printf 'OUTSIDE design/: %s\n' "$outside" >> "$W/run-$N.txt"
  exit 3
fi
# Disable rename detection so each side of a move is checked as a separate path.
(
  set -o pipefail
  git status --porcelain --untracked-files=all --no-renames -z 2>> "$W/run-$N.txt" | (
    outside=()
    while IFS= read -r -d '' entry; do
      path=${entry:3}
      [[ $path == design/* ]] || outside+=("$path")
    done
    if ((${#outside[@]})); then
      printf 'UNCOMMITTED outside design/: %s\n' "${outside[@]}" >> "$W/run-$N.txt"
      exit 3
    fi
  )
) || exit 3
