# OpenCode coordinator

OpenCode is a second coordinator the owner can type in. It has the same shape as a Claude Code or Grok coordinator: one session, and that session starts the task agents. Only the session that holds `state/coordinator.lock` runs the plan. This file is the setup; `docs/agent-workflow.md` is the run, and `docs/switching-harness.md` is how the run changes hands.

## The session

`opencode` in this checkout starts the `coordinator` agent. The owner types there. The coordinator starts subagents and does not implement a unit itself.

| Subagent | When | Model |
| --- | --- | --- |
| `task-medium` | specified work | Fireworks Kimi K3 |
| `task-high` | design, data integrity, sync, or security | Fireworks Kimi K3 |
| `task-local` | specified work, on this machine | local Qwen3.8 27B |

A subagent is a child session. It starts with a fresh context, cannot start its own subagent, and cannot message the coordinator. Its final message is the report. Calling the subagent tool again with that session id continues the same child. Foreground waits for the report. Background returns immediately and the coordinator is told when the child finishes.

Switch the session model with `/models`. Kimi K3 is the default. The local model is `ollama/qwen3.8-poutine`. OpenCode has no effort knob. Medium and high are the same Kimi model and different agent files.

## Models

The remote model is Fireworks Kimi K3, `accounts/fireworks/models/kimi-k3`. OpenCode names it `fireworks-ai/accounts/fireworks/models/kimi-k3`. The key is `FIREWORKS_API_KEY` in the environment. The config reads `{env:FIREWORKS_API_KEY}` and does not store the key.

The local model is Qwen3.8 27B at 8-bit MLX, Ollama tag `qwen3.8:27b-mxfp8` (about 32 GB), served as `qwen3.8-poutine` with a 32k context. The 8-bit MLX build is the largest quant that still leaves room for the operating system and a context cache on a 64 GB machine. The bf16 tag is 56 GB. Qwen3-Coder-Next at Q4 is 52 GB. Both are too tight for an agent session on 64 GB.

## Guards

The same deny list as Claude and Grok still applies: `git push` except the coordinator's exact `git push origin fix/review-findings`, `--no-verify`, `git commit -n`, `core.hooksPath`, `pkill`, `killall`, `~/Library/Application Support/Poutine`, the Keychain, and `.git/hooks`. A refusal is final.

Test OpenCode in a detached worktree so it does not dirty the checkout another coordinator is using:

```sh
git worktree add --detach /tmp/poutine-opencode-test HEAD
cd /tmp/poutine-opencode-test
opencode
```

Loading `qwen3.8-poutine` takes about 32 GB. Do that when no other coordinator session is busy. Kimi does not load a local model. `FIREWORKS_API_KEY` has to be exported first.

## Taking the run

Follow `docs/switching-harness.md`: the session takes `state/coordinator.lock` once the owner confirms the previous coordinator has ended. Export `FIREWORKS_API_KEY` first, or pick the local model. The subagent tool is the stand-in for `spawn_subagent`.

## Machine setup

```sh
brew install opencode
ollama pull qwen3.8:27b-mxfp8
ollama create qwen3.8-poutine -f .opencode/Modelfile
export FIREWORKS_API_KEY=...   # shell profile; never commit it
scripts/dev/opencode-setup.sh
```

`opencode-setup.sh` prints one PASS or FAIL line. It creates `qwen3.8-poutine` when the base tag is present and the alias is missing. Ollama has to be running before a local agent starts.

It also writes the per-machine permission file `<main checkout>/.git/opencode-local.json` (untracked), through `scripts/dev/opencode-local-config.sh`: `permission.external_directory` allows `<absolute run dir>/**`, the run dir derived as `scripts/run/runlib.py` does (`$POUTINE_RUN_DIR`, else `<main checkout>-run`). The tracked `opencode.json` only denies external directories (`"*": "deny"`): OpenCode turns `*` into `.*`, which crosses `/`, so a tracked `*/poutine-run/**` allow would match `/tmp/poutine-run/..` and a symlink there. `scripts/dev/opencode-run.sh` exports the file's text as `OPENCODE_CONFIG_CONTENT`, the source OpenCode merges after the project's `opencode.json` (checked with `opencode debug config --standalone`; `OPENCODE_CONFIG` loads before the project file, so its allow would lose to the project's `*` deny). An interactive coordinator session sets `OPENCODE_CONFIG_CONTENT="$(cat <path>)"` the same way. `scripts/dev/opencode-guard.mjs --check-config` (and its test) refuse a tracked allow with a `*` before a path separator or an `{env:...}` pattern.

## What is in the repo

| Piece | Where |
| --- | --- |
| Provider, default model, default agent | `opencode.json` |
| The session the owner types in | `.opencode/agents/coordinator.md` |
| Subagents | `.opencode/agents/task-medium.md`, `task-high.md`, `task-local.md` |
| Guard plugin | `.opencode/plugins/poutine-guard.js` |
| Guard wrapper | `scripts/dev/opencode-guard.mjs` |
| Local model file | `.opencode/Modelfile` |
