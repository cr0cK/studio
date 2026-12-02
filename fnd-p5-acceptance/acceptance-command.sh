#!/bin/bash
# FND-P5 acceptance: greenfield run of the studio:direct skill, unattended. usage: acceptance.sh <attempt>
set -u
S=/tmp/claude-1000/-home-alexis-workspace-studio/459d53e0-d8c1-4b18-962b-67df51a8b77d/scratchpad
PLUGIN=/home/alexis/workspace/studio/.claude/worktrees/sdp-fnd-p5/plugin
export PATH=$S/bin:$PATH     # the studio command (a shim to packages/cli/dist/bin.js of the worktree)
N=$1; D=$S/accept/run-$N; rm -rf $D; mkdir -p $D/repo; cd $D/repo
git init -q && git commit -q --allow-empty -m "init"
BRIEF="A greenfield notes app for phones, named Notes: two pages. The notes list: the notes grouped by folder, a search, and a way to add a note. The note editor: title, body, the folder, save, and delete with a confirmation. No owner is present."
echo "started $(date +%T)" > $D/started.txt
timeout 3600 systemd-run --user --scope -q -p MemoryMax=16G -p MemorySwapMax=0 -- \
  claude -p --plugin-dir $PLUGIN \
  --allowedTools "Task" "Read" "Glob" "Grep" "Edit(design/**)" "Write(design/**)" "Bash(studio:*)" "Bash(git:*)" "Bash(ls:*)" "Bash(cat:*)" "Bash(cp:*)" "Bash(mkdir:*)" \
  --max-turns 400 --output-format stream-json --verbose \
  "Use the studio:direct skill, unattended: $BRIEF" < /dev/null > $D/transcript.jsonl 2> $D/claude.err
echo "exit=$? finished $(date +%T)" >> $D/started.txt
studio check > $D/final-check.txt 2>&1; echo "final studio check exit=$?" >> $D/started.txt
