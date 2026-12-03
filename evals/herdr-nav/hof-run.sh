#!/bin/bash
# HOF-P3 unattended run on a disposable snapshot of herdr-anywhere.
# Exit statuses: 0 success, 2 setup, 3 transcript stats, 4 bundle integrity,
# 5 agent process, 6 snapshot git status, 7 restoring bundle permissions.
# If multiple checks fail, report each and return the first in this order:
# bundle integrity, agent process, snapshot git status, transcript stats, restore.
set -u
set -o pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 2
}

[[ $# == 5 ]] || fail "usage: $0 <attempt> <work dir> <herdr model checkout> <herdr commit> <bundle dir>"
attempt=$1
[[ -n "$attempt" && "$attempt" != */* ]] || fail 'attempt must be a nonempty filename component'
here=$(cd -- "$(dirname -- "$0")" && pwd -P) || exit 2
work=$(realpath -m -- "$2") || exit 2
checkout=$(cd -- "$3" && pwd -P) || exit 2
commit=$4
bundle=$(cd -- "$5" && pwd -P) || exit 2
repo="$work/repo"
log="$work/run-$attempt.txt"
transcript="$work/transcript-$attempt.jsonl"
model=${MODEL:-claude-sonnet-5-5}

[[ ! -e "$log" && ! -L "$log" ]] || fail "run log already exists: $log"
[[ ! -e "$transcript" && ! -L "$transcript" ]] || fail "transcript already exists: $transcript"

studio=$(type -P studio) || fail 'studio is not on PATH'
type -P flutter > /dev/null || fail 'flutter is not on PATH'
studio_dir=$(cd -- "$(dirname -- "$studio")" && pwd -P) || exit 2
export PATH="$studio_dir:$PATH"

[[ "$work/" != "$checkout/"* && "$checkout/" != "$repo/"* ]] ||
  fail 'work dir and snapshot must keep the herdr checkout read-only'
[[ "$work/" != "$bundle/"* && "$bundle/" != "$repo/"* ]] ||
  fail 'bundle must be separate from the work output and snapshot'
[[ ! -L "$repo" ]] || fail 'snapshot repo must not be a symlink'
[[ ! -e "$repo/design" && ! -L "$repo/design" ]] || fail 'snapshot repo contains design/'
mkdir -p -- "$work" || exit 2

cfg=''
snapshot=''
bundle_locked=0
cleanup() {
  local status=$?
  if (( bundle_locked )) && ! chmod -R u+w -- "$bundle"; then
    printf 'Bundle permission restore failed: %s\n' "$bundle" >&2
    (( status != 0 )) || status=7
  fi
  [[ -z "$snapshot" ]] || rm -rf -- "$snapshot"
  [[ -z "$cfg" ]] || rm -rf -- "$cfg"
  exit "$status"
}
trap cleanup EXIT

# Honor the explicit repository paths even if the caller exported Git overrides.
git_vars=$(git rev-parse --local-env-vars) || exit 2
while IFS= read -r git_var; do
  unset "$git_var"
done <<< "$git_vars"

if [[ ! -e "$repo" ]]; then
  commit=$(git -C "$checkout" rev-parse --verify --end-of-options "$commit^{commit}") || exit 2
  short_commit=$(git -C "$checkout" rev-parse --short "$commit") || exit 2
  # Publish the snapshot only after the archive and initial commit both succeed.
  snapshot=$(mktemp -d "$work/.repo.XXXXXX") || exit 2
  git -C "$checkout" archive "$commit" -- . ':(exclude)design' | tar -xf - -C "$snapshot" || exit 2
  rm -rf -- "$snapshot/design" || exit 2
  # grep returns 1 when no files remain after excluding design/.
  expected_files=$(
    git -C "$checkout" ls-tree -r --name-only "$commit" |
      { grep -v '^design/' || [[ $? == 1 ]]; } | wc -l
  ) || exit 2
  archive_files=$(find "$snapshot" \( -type f -o -type l \) -printf '\n' | wc -l) || exit 2
  [[ "$archive_files" == "$expected_files" ]] || fail 'archive file count differs from the checkout tree'
  git -C "$snapshot" init -q -b main || exit 2
  git -C "$snapshot" config --local user.name eval || exit 2
  git -C "$snapshot" config --local user.email eval@example.invalid || exit 2
  git -C "$snapshot" add --force -- . || exit 2
  git -C "$snapshot" -c core.hooksPath=/dev/null commit -q --allow-empty \
    -m "herdr at $short_commit, without design/" || exit 2
  mv -T -- "$snapshot" "$repo" || exit 2
  snapshot=''
fi

[[ -d "$repo/.git" && ! -L "$repo/.git" ]] || fail 'snapshot must be a standalone git repo'
changes=$(git -C "$repo" status --porcelain --untracked-files=all) || exit 2
[[ -z "$changes" ]] || fail 'snapshot repo must be clean'
head_commits=$(git -C "$repo" rev-list --count HEAD) || exit 2
commits=$(git -C "$repo" rev-list --all --count HEAD) || exit 2
design=$(git -C "$repo" ls-tree HEAD -- design) || exit 2
[[ "$head_commits" == 1 && "$commits" == 1 && -z "$design" ]] ||
  fail 'snapshot must have one commit without design/'
tracked=$(git -C "$repo" ls-files) || exit 2
if grep -E '(^|/)design/' <<< "$tracked" > /dev/null; then
  fail 'snapshot repo tracks files under design/'
fi

hash_bundle() (
  cd -- "$bundle" || exit 2
  export LC_ALL=C QUOTING_STYLE=shell-escape-always
  find . \( -type f -o -type l -o -type d \) -print0 | sort -z |
    xargs -0 -r stat --printf='%F %a %N\n' -- || exit 2
  find . -type f -print0 | sort -z | xargs -0 -r sha256sum --
)

bundle_locked=1
# The lock survives SIGKILL. Recover with chmod -R u+w <bundle>.
chmod -R a-w -- "$bundle" || exit 2
manifest="$work/bundle.sha256"
hash_bundle > "$manifest" || exit 2
before=$(cat -- "$manifest") || exit 2
instruction=$(cat -- "$here/hof-instruction.md") || exit 2
instruction=${instruction//\{\{BUNDLE\}\}/"$bundle"}

cfg=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/claude-config.XXXXXX") || exit 2
chmod 700 "$cfg" || exit 2
cfg_real=$(cd -- "$cfg" && pwd -P) || exit 2
cfg=$cfg_real
cp -- "$HOME/.claude/.credentials.json" "$cfg/.credentials.json" || exit 2
chmod 600 "$cfg/.credentials.json" || exit 2
export CLAUDE_CONFIG_DIR="$cfg"
export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
# Keep the session scratchpad, which Claude Code treats as writable, under the config deny.
export CLAUDE_CODE_TMPDIR="$cfg"

settings="$cfg/eval-settings.json"
# Limit file tools to the working directories (repo and bundle). Edit rules also
# cover Write, so the bundle can be a working directory and still be read-only.
node --input-type=module - "$bundle" "$cfg" "$checkout" "$HOME" > "$settings" <<'JS' || exit 2
const [bundle, config, checkout, home] = process.argv.slice(2);
const absoluteTree = (path) => `/${path.replace(/[\\*?[\]]/g, '\\$&')}/**`;
const privateTrees = [config, checkout, `${home}/.claude`, `${home}/.claude-ol`, `${home}/.ssh`];
const deny = privateTrees.flatMap((path) => {
  const tree = absoluteTree(path);
  return [`Read(${tree})`, `Edit(${tree})`];
});
deny.push(`Edit(${absoluteTree(bundle)})`);
console.log(JSON.stringify({
  permissions: {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    allow: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash(flutter:*)', 'Bash(dart:*)', 'Bash(studio compare:*)'],
    deny,
  },
}, null, 2));
JS

cd -P -- "$repo/app" || exit 2
[[ "$PWD" == "$repo/"* ]] || fail 'snapshot app directory resolves outside the snapshot'
(
  set -o noclobber
  printf 'started %s model=%s\n' "$(date -Is)" "$model" > "$log" && : > "$transcript"
) || exit 2
version=$(claude --version 2>> "$log") || fail 'could not determine Claude Code version'
printf '%s\n' "$version" >> "$log"
# Older releases can silently ignore the working-directory write block.
if ! [[ "$version" =~ ^([0-9]+\.[0-9]+\.[0-9]+)([[:space:]]|$) ]] ||
  ! printf '%s\n' 2.1.314 "${BASH_REMATCH[1]}" | sort -VC; then
  fail 'Claude Code 2.1.314 or later is required for the file permission settings'
fi
# The scope deadline also stops descendants that leave timeout's process group.
timeout -k 30 5400 systemd-run --user --scope -q -p MemoryMax=16G -p MemorySwapMax=0 \
  -p RuntimeMaxSec=5400 -p TimeoutStopSec=30 -- \
  env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN -u GH_TOKEN -u GITHUB_TOKEN -u SSH_AUTH_SOCK \
  claude -p --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources '' \
  --tools 'Read,Write,Edit,Glob,Grep,Bash' --permission-mode dontAsk \
  --settings "$settings" \
  --model "$model" --add-dir "$repo" "$bundle" --output-format stream-json --verbose \
  -- "$instruction" < /dev/null >> "$transcript" 2> "$work/claude-$attempt.err"
status=$?
printf 'exit=%s finished %s\n' "$status" "$(date -Is)" >> "$log"

report_check_failure() {
  printf '%s\n' "$1" >&2
  printf '%s\n' "$1" >> "$log"
}

if (( status != 0 )); then
  report_check_failure "Agent process failed (status $status)"
fi

git_status=0
if ! changes=$(git -C "$repo" status --porcelain --untracked-files=all 2>> "$log"); then
  report_check_failure 'Snapshot git status check failed'
  git_status=6
elif [[ -n "$changes" ]]; then
  printf '%s\n' "$changes" | wc -l >> "$log"
  printf '%s\n' "$changes" >> "$log"
else
  printf '0\n' >> "$log"
fi

bundle_status=0
if ! after=$(hash_bundle 2>> "$log"); then
  report_check_failure 'Bundle integrity check failed: could not hash the bundle'
  bundle_status=4
elif [[ "$before" != "$after" ]]; then
  report_check_failure 'Bundle integrity check failed: bundle changed'
  bundle_status=4
else
  printf 'bundle unchanged\n' >> "$log"
fi
node "$here/hof-stats.mjs" "$transcript" "$status" > "$work/stats-$attempt.json" 2>> "$log"
stats_status=$?
if (( stats_status != 0 )); then
  report_check_failure "Transcript stats check failed (status $stats_status)"
fi
(( bundle_status == 0 )) || exit "$bundle_status"
(( status == 0 )) || exit 5
(( git_status == 0 )) || exit "$git_status"
(( stats_status == 0 )) || exit 3
