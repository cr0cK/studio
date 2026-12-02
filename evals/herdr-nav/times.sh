#!/bin/bash
# FND §4.3 times on herdr's model. usage: times.sh <herdr worktree> <largest page id>
# One warm-up `studio check`, then the timed whole-model check and the timed largest-page check.
set -u
cd "$1" || exit 2
PAGE=$2
echo "cpu: $(lscpu | sed -n 's/^Model name:[ ]*//p') x$(nproc); ram: $(free -g | awk '/Mem:/{print $2" GB"}')"
studio check > /dev/null 2>&1
t() { local s=$(date +%s.%N); "$@" > /dev/null 2>&1; local rc=$?; echo "$(echo "$(date +%s.%N) - $s" | bc) s exit=$rc: $*"; }
t studio check
t studio check "$PAGE"
