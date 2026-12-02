#!/bin/bash
# FND-P6 unattended run on herdr-anywhere. usage: run.sh <attempt> <work dir> <herdr worktree>
#   <work dir> receives states/, before/, transcript-<attempt>.jsonl, run-<attempt>.txt
# Needs: `studio` on the PATH (pnpm build, then a shim to packages/cli/dist/bin.js), Chromium.
# The run is isolated from the owner's Claude settings: --setting-sources project (the herdr repo
# has none), --strict-mcp-config, a pinned model, a narrow allow list (no wildcard on git or cp).
set -u
N=$1; W=$2; REPO=$3
HERE=$(cd "$(dirname "$0")" && pwd)
STUDIO=$(cd "$HERE/../.." && pwd)
MODEL=${MODEL:-claude-sonnet-5-5}
mkdir -p "$W"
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
# Narrow allow list: no wildcard on git or cp. The font copies are one exact rule per file.
ALLOW=(Task Read Glob Grep "Edit(design/**)" "Write(design/**)" "Bash(studio --help)" "Bash(studio init:*)" "Bash(studio extract:*)"
  "Bash(studio check:*)" "Bash(studio render:*)" "Bash(studio impact:*)" "Bash(studio ia:*)" "Bash(studio fixtures:*)"
  "Bash(git add design:*)" "Bash(git commit -m:*)" "Bash(mkdir design/fonts)")
for f in Inter-Regular Inter-Medium Inter-SemiBold Inter-Bold JetBrainsMonoNL-Regular JetBrainsMonoNL-Medium \
  JetBrainsMonoNL-SemiBold JetBrainsMonoNL-Bold OFL-Inter OFL-JetBrainsMono; do
  ext=ttf; case $f in OFL-*) ext=txt;; esac
  ALLOW+=("Bash(cp app/assets/fonts/$f.$ext design/fonts/$f.$ext)")
done
echo "started $(date -Is) model=$MODEL" > "$W/run-$N.txt"
timeout 5400 systemd-run --user --scope -q -p MemoryMax=16G -p MemorySwapMax=0 -- \
  claude -p --plugin-dir "$STUDIO/plugin" --setting-sources project --strict-mcp-config --model "$MODEL" \
  --add-dir "$W/states" "$W/before" \
  --allowedTools "${ALLOW[@]}" \
  --max-turns 600 --output-format stream-json --verbose \
  "Use the studio:direct skill, unattended: $BRIEF" < /dev/null > "$W/transcript-$N.jsonl" 2> "$W/claude-$N.err"
echo "exit=$? finished $(date -Is)" >> "$W/run-$N.txt"
studio check --json > "$W/final-check-$N.json" 2> "$W/final-check-$N.err"; echo "final studio check exit=$?" >> "$W/run-$N.txt"
