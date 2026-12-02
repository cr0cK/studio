#!/bin/bash
# usage: measure.sh <label> ; runs a full `studio check` of the herdr model in an 8G scope, samples memory.current every 2 s
L=$1; S=${S:?scratch dir}
W=${W:?herdr worktree}
UNIT=studiomeasure-$L-$$
cd $W
env DBUS_SESSION_BUS_ADDRESS=/dev/null systemd-run --user --scope -q --unit=$UNIT -p MemoryMax=8G -p MemorySwapMax=0 -- ${BIN:-$S/bin/studio} check --json > $S/measure-$L.json 2> $S/measure-$L.err &
sleep 1
CG=/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/$UNIT.scope
peak=0; out=0; : > $S/measure-$L.samples
while [ -d $CG ]; do
  cur=$(cat $CG/memory.current 2>/dev/null || echo 0)
  [ "$cur" -gt "$peak" ] && peak=$cur
  # chromium processes (headless shell) not in the scope
  # descendants (by parent pid) of the processes in the scope, and how many of them are in another cgroup
  n=0; o=0; todo=$(cat $CG/cgroup.procs 2>/dev/null); seen=" "
  while [ -n "$todo" ]; do
    next=""
    for p in $todo; do
      case "$seen" in *" $p "*) continue;; esac; seen="$seen$p "
      if [ -r /proc/$p/comm ] && grep -qE '^(chrom|headless)' /proc/$p/comm 2>/dev/null; then
        n=$((n+1)); grep -q "$UNIT" /proc/$p/cgroup 2>/dev/null || o=$((o+1))
      fi
      next="$next $(pgrep -P $p 2>/dev/null | tr '\n' ' ')"
    done
    todo=$next
  done
  echo "$(date +%T) $cur chromium=$n outside=$o" >> $S/measure-$L.samples
  [ "$o" -gt "$out" ] && out=$o
  sleep 2
done
wait
echo "label=$L peak_memory_current_MiB=$((peak/1048576)) max_chromium_outside_scope=$out samples=$(wc -l < $S/measure-$L.samples)" | tee $S/measure-$L.txt
