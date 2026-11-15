#!/bin/bash
# scripts/dev/wait-for.sh - wait for a process to exit or a line to appear in a file, with a required time limit.
#
#   scripts/dev/wait-for.sh --pid <pid> --max <seconds>
#   scripts/dev/wait-for.sh --line <regex> --file <path> --max <seconds>
#
# --file also works with --pid. While waiting, wait-for follows <path> as it grows and prints each NEW line matching
# --show <regex> (default: the gate's progress lines) as it appears; it only reads files other tools write and keeps no
# results of its own. Lines already in the file when it starts are not printed. A file that does not exist yet is followed
# from its first byte once it appears. --step <s> is the poll interval (default 10). With --pid, an elapsed line is printed
# every --every <s> (default 300).
# Prints why it stopped and exits 0 (done), 1 (time limit reached) or 64 (usage). Never use
# `pgrep -f <text>` in a wait loop: the loop's own shell has that text in its command line, so it
# always matches itself and never ends. Find the PID once (pgrep, then check it), then wait on the PID.
pid= line= file= max= step=10 every=300 show='^(started|PASS|FAIL|SKIP|stalled)|rc=|heavy-run: waiting'
while [ $# -gt 0 ]; do
  case "$1" in
    --pid) pid=$2; shift 2 ;;
    --line) line=$2; shift 2 ;;
    --file) file=$2; shift 2 ;;
    --max) max=$2; shift 2 ;;
    --step) step=$2; shift 2 ;;
    --every) every=$2; shift 2 ;;
    --show) show=$2; shift 2 ;;
    *) echo "wait-for: unknown argument $1" >&2; exit 64 ;;
  esac
done
case "$max" in ''|*[!0-9]*) echo "wait-for: --max <seconds> is required" >&2; exit 64 ;; esac
if [ -n "$pid" ]; then
  case "$pid" in *[!0-9]*) echo "wait-for: --pid takes a number" >&2; exit 64 ;; esac
  [ "$pid" = "$$" ] && { echo "wait-for: refusing to wait on itself" >&2; exit 64; }
  check() { ! kill -0 "$pid" 2>/dev/null; }; what="process $pid exited"
elif [ -n "$line" ] && [ -n "$file" ]; then
  check() { grep -qE -- "$line" "$file" 2>/dev/null; }; what="'$line' appeared in $file"
else
  echo "usage: wait-for --pid <pid> --max <s> | wait-for --line <regex> --file <path> --max <s>" >&2; exit 64
fi
start=$(date +%s); last=$start; off=0
[ -n "$file" ] && [ -f "$file" ] && off=$(wc -c < "$file" | tr -d ' ')
# Print the new matching lines of --file since the last poll. A last line the writer has not finished (no newline yet) is
# left for the next poll, so a line split across two writes is matched whole; the final call after the wait ends ($1 = all)
# takes the unfinished line too, because no more is coming.
follow() {
  [ -n "$file" ] && [ -f "$file" ] || return 0
  size=$(wc -c < "$file" | tr -d ' ')
  [ "$size" -lt "$off" ] && off=0
  if [ "$size" -gt "$off" ]; then
    chunk=$(tail -c +$(( off + 1 )) "$file" | head -c $(( size - off )); printf x)
    chunk=${chunk%x}
    if [ "$1" != all ]; then
      case "$chunk" in *$'\n'*) rest=${chunk##*$'\n'}; chunk=${chunk%"$rest"} ;; *) return 0 ;; esac
    fi
    printf '%s' "$chunk" | grep -E -- "$show" | cut -c1-300
    off=$(( off + $(printf '%s' "$chunk" | wc -c) ))
  fi
  return 0
}
while :; do
  follow
  # Lines can land between the follow above and the check, so the final summary follows once more after the check is true.
  if check; then follow all; echo "wait-for: $what after $(( $(date +%s) - start ))s"; exit 0; fi
  if [ $(( $(date +%s) - start )) -ge "$max" ]; then echo "wait-for: time limit ${max}s reached; not yet: $what"; exit 1; fi
  now=$(date +%s)
  if [ -n "$pid" ] && [ $(( now - last )) -ge "$every" ]; then echo "wait-for: still waiting after $(( now - start ))s (limit ${max}s): $what"; last=$now; fi
  sleep "$step"
done
