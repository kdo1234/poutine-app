#!/bin/zsh
# Writes this machine's OpenCode permission file and prints its path.
# The file allows OpenCode to reach the run folder (external_directory "<absolute run dir>/**").
# It lives in the main checkout's git dir, so it is never tracked, and holds an absolute path with
# no `*` before it. The tracked opencode.json only denies external directories.
# The run dir is derived as scripts/run/runlib.py does: $POUTINE_RUN_DIR, else <main checkout>-run.
# opencode-run.sh exports the file's text as OPENCODE_CONFIG_CONTENT, the one OpenCode source loaded
# after the project's opencode.json (OPENCODE_CONFIG loads before it, so the project's "*": "deny" would win).
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
run=$(python3 -I -c 'import sys; sys.path.insert(0, sys.argv[1]); import runlib; print(runlib.run_dir())' "$root/scripts/run")
[[ "$run" == /* ]] || { echo "opencode-local-config: run dir is not absolute: $run" >&2; exit 1; }
case "$run" in
  *'*'*|*'?'*|*'['*|*'{'*) echo "opencode-local-config: run dir has a glob character: $run" >&2; exit 1 ;;
esac
common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)
out="$common/opencode-local.json"
python3 -I -c 'import json,sys; print(json.dumps({"permission":{"external_directory":{sys.argv[1].rstrip("/")+"/**":"allow"}}}, indent=2))' "$run" > "$out"
echo "$out"
