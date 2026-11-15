#!/bin/zsh
# Headless OpenCode task. stdout is the log launch.py records: one poutine header line, then
# `opencode run --format json`. The run reader (runlib.read_opencode) uses both.
# Usage: scripts/dev/opencode-run.sh --model M --effort medium|high|local --agent NAME --dir DIR -- prompt...
set -euo pipefail
model='' agent='' effort='' dir='.'
while [[ $# -gt 0 ]]; do
  case "$1" in
    --model) model="$2"; shift 2 ;;
    --agent) agent="$2"; shift 2 ;;
    --effort) effort="$2"; shift 2 ;;
    --dir) dir="$2"; shift 2 ;;
    --) shift; break ;;
    *) echo "opencode-run: unknown argument $1" >&2; exit 2 ;;
  esac
done
if [[ -z "$model" || -z "$effort" || $# -eq 0 ]]; then
  echo "usage: scripts/dev/opencode-run.sh --model M --effort medium|high|local --agent NAME --dir DIR -- prompt..." >&2
  exit 2
fi
case "$effort" in
  medium|high|local) ;;
  *) echo "opencode-run: effort must be medium, high or local" >&2; exit 2 ;;
esac
python3 -c 'import json,sys; print(json.dumps({"type":"poutine","model":sys.argv[1],"effort":sys.argv[2]}))' "$model" "$effort"
# The run folder allow is per machine and untracked (opencode-local-config.sh). OPENCODE_CONFIG_CONTENT
# loads after the project's opencode.json, so its allow comes after the "*": "deny".
local_config=$("$(dirname "$0")/opencode-local-config.sh")
export OPENCODE_CONFIG_CONTENT="$(<"$local_config")"
cd "$dir"
# --standalone: a private server inheriting this shell's env. The background service predates
# FIREWORKS_API_KEY and 401s; the run's own env must carry the key.
args=(run --standalone --format json --auto --model "$model")
if [[ -n "$agent" ]]; then args+=(--agent "$agent"); fi
exec opencode "${args[@]}" "$@"
