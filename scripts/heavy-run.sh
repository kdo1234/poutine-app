#!/bin/sh
# Queues heavy commands across every worktree and session of this repo:
#   scripts/heavy-run.sh <command...>     e.g. scripts/heavy-run.sh npm test
#   scripts/heavy-run.sh --window-heavy <command...>   a run that opens browser/Electron windows
#       (Playwright e2e, Electron e2e): first reads `ioclasscount IOSurface`, refuses to start
#       above 6000 (the ceiling in tests/support/surfaceGuard.ts; a test keeps the two equal),
#       and prints the count before and after. Pair it with POUTINE_WINDOW_DISPLAY=secondary
#       (the Electron Playwright config defaults it) and at most 3 Playwright workers.
#
# Heavy = full `npm test`, `npm run swift:test`, simulator builds, Playwright/Electron e2e, the
# iPad index gate. Window-heavy runs once ended the macOS login session (WindowServer ran out of
# IOSurfaces), so they run one at a time behind the exclusive lock: a run with --window-heavy, and
# any command that runs playwright, an e2e npm script or the iPad index probe (they boot browsers,
# Electron windows or simulators even when the flag is forgotten). Only whole words of the command
# count, never part of a path: a windowless vitest gate whose file list holds
# `transcript-audio.e2e.test.ts` or `tests/playwright/…` once held the window lock for its whole
# run while every real window run waited. Windowless runs (npm test, swift:test, builds)
# take one of POUTINE_HEAVY_SLOTS slots (default 5) and run side by side; simulator builds also take one of
# POUTINE_HEAVY_SIMULATOR_SLOTS (default 2). Each lock is a symlink
# in git's common dir (shared by all worktrees, never committed) whose target is its holder's pid; a
# holder that died is detected by that pid and the lock is taken over under a short reclaim guard. Window-heavy runs queue by ticket
# (first come, first served; see take_ticket). The command runs at `nice 10`,
# in its own process group under scripts/lib/runWithTimeout.mjs, which ends that whole group when
# this script dies, even by SIGKILL (a killed run once left its command running outside the slot).
set -u
# Windows has no usable `ln -s` here: every lock attempt fails and the wait never ends.
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) PYTHONUTF8=1 exec python3 "$(dirname "$0")/heavy_run.py" "$@" ;;
esac
window_heavy=0
simulator_build=0
if [ "${1:-}" = "--window-heavy" ]; then
  window_heavy=1
  shift
fi
if [ "$#" -eq 0 ]; then
  echo "usage: scripts/heavy-run.sh [--window-heavy] <command...>" >&2
  exit 64
fi
# The command and the timeout wrapper run on the pinned node (NODE-PIN): its bin dir goes first on PATH, so the
# command's node, npm and npx are that node too. When it is missing node-pin.sh names the install command.
pinned_node=$("$(dirname "$0")/dev/node-pin.sh" --path) || exit 69
PATH="${pinned_node%/node}:$PATH"
export PATH
surface_ceiling=6000
surface_count() {
  ioclasscount IOSurface 2>/dev/null | sed -n 's/.*IOSurface.*= *\([0-9][0-9]*\).*/\1/p' | head -n 1
}
common_dir=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || {
  echo "heavy-run: not inside the poutine git repository" >&2
  exit 64
}
# Each argument is split into words (a `sh -c '…'` body is one argument); no word is globbed.
set -f
for argument in "$@"; do
  for word in $argument; do
    case "$word" in
      playwright|*/playwright|e2e|*:e2e|*:e2e:*|ios:index:probe) window_heavy=1 ;;
      mobile:simulator:*|xcodebuild|*/xcodebuild) simulator_build=1 ;;
    esac
  done
done
set +f
slots=${POUTINE_HEAVY_SLOTS:-5}
case "$slots" in ''|*[!0-9]*|0) slots=2 ;; esac
# A simulator build (mobile:simulator:*, xcodebuild) takes a windowless slot and also one of POUTINE_HEAVY_SIMULATOR_SLOTS
# (default 2) simulator slots, so at most that many builds run at once whatever else holds the windowless slots.
sim_slots=${POUTINE_HEAVY_SIMULATOR_SLOTS:-2}
case "$sim_slots" in ''|*[!0-9]*|0) sim_slots=2 ;; esac
sim_lock=
# Seconds to wait before retrying a lock a live holder still owns. The default stays 5.
# A test may set a shorter poll; anything that is not one number is ignored.
lock_wait=${POUTINE_HEAVY_LOCK_WAIT:-5}
case "$lock_wait" in *[!0-9.]*|.*|*.*.*) lock_wait=5 ;; esac
# Tests only: seconds to pause after reading a dead holder, which widens the reclaim race.
reclaim_pause=${POUTINE_HEAVY_RECLAIM_PAUSE:-}
case "$reclaim_pause" in *[!0-9.]*|.*|*.*.*) reclaim_pause= ;; esac
# Seconds between "still waiting" lines while queued (default 60), so a queued gate's streamed
# log shows it is waiting and for how long. Whole seconds only.
wait_report=${POUTINE_HEAVY_WAIT_REPORT:-60}
case "$wait_report" in ''|*[!0-9]*|0) wait_report=60 ;; esac
# Takes `$1` if it is free or its holder died; fails if a live run holds it.
# ln -s is atomic and creates the name with the pid in it, so no waiter, killed at any moment (even with
# its ln still running, as a group kill can leave it), ever leaves a lock nobody can tell the holder of: a mkdir
# and then a pid file did, and it blocked every later run for good.
# A dead holder's lock is removed only under the `$1.reclaim` guard, after reading its pid again
# there: a waiter that read the dead pid earlier must not remove the lock another waiter has
# just taken. The guard names its holder the same way, so a waiter killed inside it does not block reclaim.
take_lock() {
  if ln -s "$$" "$1" 2>/dev/null; then
    return 0
  fi
  holder=$(readlink "$1" 2>/dev/null || true)
  if [ -z "$holder" ] || kill -0 "$holder" 2>/dev/null; then
    return 1
  fi
  [ -z "$reclaim_pause" ] || sleep "$reclaim_pause"
  guard="$1.reclaim"
  if ! ln -s "$$" "$guard" 2>/dev/null; then
    reclaimer=$(readlink "$guard" 2>/dev/null || true)
    if [ -n "$reclaimer" ] && ! kill -0 "$reclaimer" 2>/dev/null; then
      rm -rf "$guard"
    fi
    return 1
  fi
  if [ "$(readlink "$1" 2>/dev/null || true)" = "$holder" ]; then
    rm -rf "$1"
  fi
  taken=1
  if ln -s "$$" "$1" 2>/dev/null; then
    taken=0
  fi
  rm -rf "$guard"
  return $taken
}
# Window-heavy runs are served first come, first served. Each takes a numbered ticket, named by a
# 9-digit number, a symlink whose target is its pid (ln -s is atomic and creates the name with
# the pid in it, so two arrivals never share a number, the next number is always above every ticket still
# queued, and a waiter killed right after taking a ticket never leaves one with no pid), and tries the lock only when its ticket is
# the lowest one of a live waiter. A ticket whose pid died is removed by whoever reads it. Without this
# the lock went to whichever waiter polled first after a release, and one run could be passed over for
# an hour by back-to-back runs. Windowless runs take no ticket.
queue="$common_dir/poutine-heavy-run.queue"
ticket=
take_ticket() {
  mkdir -p "$queue"
  while :; do
    last=$(ls "$queue" 2>/dev/null | sort | tail -n 1 | sed 's/^0*//')
    name=$(printf '%09d' $(( ${last:-0} + 1 )))
    if ln -s "$$" "$queue/$name" 2>/dev/null; then
      ticket="$queue/$name"
      return 0
    fi
  done
}
# True when this run's ticket is the lowest one whose waiter is alive.
ticket_is_first() {
  for entry in $(ls "$queue" 2>/dev/null | sort); do
    waiter=$(readlink "$queue/$entry" 2>/dev/null || true)
    if [ -n "$waiter" ] && ! kill -0 "$waiter" 2>/dev/null; then
      rm -rf "$queue/$entry"
      continue
    fi
    [ "$queue/$entry" = "$ticket" ]
    return $?
  done
  return 1
}
# A heavy run started inside another one (a test that runs `swift test` through this script, under a full
# `npm test` that holds a slot) reuses its parent's hold instead of queueing for a second one: with every slot
# held by such parents it would wait for ever, and even with free slots it waits for no reason. The parent exports
# POUTINE_HEAVY_RUN_HOLD=<pid>|<kind>|<lock path>, kind window (the exclusive lock), sim (a slot and a simulator
# slot) or slot. The child reuses it only while that pid lives and still owns that lock in this repo, and only
# when the hold covers what the child needs: a window-heavy child needs a window hold, a simulator build a sim or
# window hold. A windowless child under a plain slot therefore shares it, and a window-heavy child under a
# windowless parent still queues for the exclusive lock.
if [ -n "${POUTINE_HEAVY_RUN_HOLD:-}" ]; then
  hold_rest=${POUTINE_HEAVY_RUN_HOLD#*|}
  hold_pid=${POUTINE_HEAVY_RUN_HOLD%%|*}
  hold_kind=${hold_rest%%|*}
  hold_lock=${hold_rest#*|}
  covered=0
  case "$hold_kind" in
    window) covered=1 ;;
    sim) [ "$window_heavy" -eq 0 ] && covered=1 ;;
    slot) [ "$window_heavy" -eq 0 ] && [ "$simulator_build" -eq 0 ] && covered=1 ;;
  esac
  if [ "$covered" -eq 1 ] && [ "$(dirname "$hold_lock")" = "$common_dir" ] \
    && [ "$(readlink "$hold_lock" 2>/dev/null || true)" = "$hold_pid" ] && kill -0 "$hold_pid" 2>/dev/null; then
    echo "heavy-run: reusing the $hold_kind hold of the enclosing run (pid $hold_pid)" >&2
    "$pinned_node" "$(dirname "$0")/lib/runWithTimeout.mjs" nice -n 10 "$@"
    exit $?
  fi
fi
if [ "$window_heavy" -eq 1 ]; then
  take_ticket
  trap 'rm -rf "$ticket"' EXIT
  trap 'exit 130' INT TERM
fi
waited=0
lock=
while [ -z "$lock" ]; do
  if [ "$window_heavy" -eq 1 ]; then
    candidate="$common_dir/poutine-heavy-run.lock"
    if ticket_is_first; then take_lock "$candidate" && lock=$candidate; fi
  else
    i=1
    while [ "$i" -le "$slots" ] && [ -z "$lock" ]; do
      candidate="$common_dir/poutine-heavy-run.slot$i"
      take_lock "$candidate" && lock=$candidate
      i=$((i + 1))
    done
    if [ -n "$lock" ] && [ "$simulator_build" -eq 1 ]; then
      j=1
      while [ "$j" -le "$sim_slots" ] && [ -z "$sim_lock" ]; do
        take_lock "$common_dir/poutine-heavy-run.sim$j" && sim_lock="$common_dir/poutine-heavy-run.sim$j"
        j=$((j + 1))
      done
      if [ -z "$sim_lock" ]; then rm -rf "$lock"; lock=; fi   # no simulator slot: give the windowless slot back and wait
    fi
  fi
  if [ -z "$lock" ]; then
    now=$(date +%s)
    if [ "$waited" -eq 0 ]; then
      wait_started=$now
      last_report=$now
      if [ "$window_heavy" -eq 1 ]; then
        echo "heavy-run: waiting for $(cat "$common_dir/poutine-heavy-run.lock.command" 2>/dev/null || echo 'another window-heavy run')" >&2
      else
        [ "$simulator_build" -eq 1 ] && echo "heavy-run: waiting for one of $sim_slots simulator build slots" >&2
        echo "heavy-run: waiting for one of $slots windowless slots" >&2
      fi
    elif [ $((now - last_report)) -ge "$wait_report" ]; then
      last_report=$now
      echo "heavy-run: still waiting for a slot after $((now - wait_started)) s" >&2
    fi
    waited=1
    sleep "$lock_wait"
  fi
done
if [ "$window_heavy" -eq 1 ]; then hold_kind=window; elif [ -n "$sim_lock" ]; then hold_kind=sim; else hold_kind=slot; fi
POUTINE_HEAVY_RUN_HOLD="$$|$hold_kind|$lock"
export POUTINE_HEAVY_RUN_HOLD
echo "$*" > "$lock.command"
[ -z "$ticket" ] || rm -rf "$ticket"
trap 'rm -rf "$lock.command" "$lock" ${sim_lock:+"$sim_lock"}' EXIT
trap 'exit 130' INT TERM
if [ "$window_heavy" -eq 1 ]; then
  before=$(surface_count)
  if [ -z "$before" ]; then
    echo "heavy-run: IOSurface count unavailable (ioclasscount); continuing without the pre-check" >&2
  else
    echo "heavy-run: IOSurface before: $before"
    if [ "$before" -gt "$surface_ceiling" ]; then
      echo "heavy-run: refusing a window-heavy run: $before IOSurfaces held (limit $surface_ceiling). WindowServer can end the login session near exhaustion; wait for it to fall or close apps, then retry." >&2
      exit 75
    fi
  fi
fi
"$pinned_node" "$(dirname "$0")/lib/runWithTimeout.mjs" nice -n 10 "$@"
status=$?
if [ "$window_heavy" -eq 1 ]; then
  echo "heavy-run: IOSurface after: $(surface_count)"
fi
exit $status
