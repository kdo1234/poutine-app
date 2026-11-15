#!/bin/bash
# cpu-load.sh <workers> -- <command...>: runs <command> beside <workers> busy loops, then kills exactly those loops.
# A bounded CPU load for timing a step under contention (FLAKE-AH). Exit status is the command's.
n="$1"; shift; [ "$1" = "--" ] && shift
pids=()
for ((i = 0; i < n; i++)); do (while :; do :; done) & pids+=($!); done
trap 'kill "${pids[@]}" 2>/dev/null' EXIT
"$@"
