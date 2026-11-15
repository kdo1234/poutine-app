#!/bin/zsh
# Checks this machine's OpenCode harness and creates the local Ollama model when the base tag is present.
# Prints one PASS or FAIL line. Does not print the Fireworks key.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
fail() { echo "FAIL $*" >&2; exit 1; }
command -v opencode >/dev/null || fail "opencode is not on PATH (brew install opencode)"
command -v ollama >/dev/null || fail "ollama is not on PATH"
[[ -n "${FIREWORKS_API_KEY:-}" ]] || fail "FIREWORKS_API_KEY is unset"
ollama list | awk 'NR>1 { print $1 }' | grep -qx 'qwen3.8:27b-mxfp8' \
  || fail "qwen3.8:27b-mxfp8 is not pulled (ollama pull qwen3.8:27b-mxfp8)"
if ! ollama list | awk 'NR>1 { print $1 }' | grep -qx 'qwen3.8-poutine:latest'; then
  ollama create qwen3.8-poutine -f "$root/.opencode/Modelfile"
fi
local_config=$("$root/scripts/dev/opencode-local-config.sh") || fail "could not write the per-machine run folder permission"
echo "PASS opencode $(opencode --version) model qwen3.8-poutine fireworks key set run-folder permission $local_config"
