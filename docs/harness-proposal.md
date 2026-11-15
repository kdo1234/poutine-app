# Harness layout

This file is where the run's files live and what a coordinator harness has to provide. How a plan runs is `docs/agent-workflow.md`. OpenCode's setup is `docs/opencode-harness.md`. Passing the coordinator lock is `docs/switching-harness.md`. Rules for every agent are `AGENTS.md`. Run mechanics that change with the plan are in the run directory's `rules/`.

## Where files live

Stable files are in the product repo and go through the commit gate. Files that change many times a day live in one directory beside the repo.

In the product repo:

| Path | Holds |
| --- | --- |
| `AGENTS.md` | the one project rules file. There is no CLAUDE.md. A run rule that contradicts it is a bug. |
| `scripts/run/` | `launch.py`, `land.py`, the status page, the overlap check, and the other run scripts, with their tests |
| `.claude/settings.json` | the hook file. Claude Code and Grok run it. OpenCode runs the same refusals through `.opencode/plugins/poutine-guard.js`. It holds the wait-loop guard and the deny guard. |
| `.claude/agents/` | Claude Code definitions: `task-medium`, `task-high`, `merge` |
| `.grok/agents/` | the same three definitions for Grok. The definition sets the model and the effort. |
| `.opencode/agents/` | OpenCode's coordinator and task definitions |

The run does not start a merge agent. An agent lands its own branch with `land.py`, as `docs/agent-workflow.md` describes.

Beside the repo: the run folder `poutine-run/`, its own git repository. Scripts find it through `POUTINE_RUN_DIR`. When that variable is unset, the commit hook and the run scripts use `poutine-run` beside the main checkout, because a hook does not load the shell profile.

| Path | Holds |
| --- | --- |
| `LAYOUT` | the number `2`. A run script refuses to start when the file is missing or holds another number. |
| `rules/` | `task-rules.md`, `schedule.md`, and `effort.md`. The `*-history.md` files are dated logs, not the current rules. |
| `plan/` | `units.tsv`, the item text, the run order, and `paused.txt` |
| `ledger.md` | follow-ups |
| `state/` | `coordinator.lock`, the active-agents file, and the land lock |
| `tasks/<id>/` | that task's spec, brief, report, and handoff |
| `mail/` | one file per message from an agent to the coordinator |
| `escalations.txt` | stuck-task lines |
| `logs/status.html` | the status page |
| `tools/` | a detached worktree of the product repo at the tip of `fix/review-findings`. Run scripts run from here, not from a slot and not from the main checkout. |
| `gate-wt/` | snapshot worktrees the commit hook creates |

## What a coordinator harness provides

One session holds `state/coordinator.lock`. It is a Claude Code, Grok, or OpenCode session. Only that session starts agents. A slot is its own worktree, and it is trusted so a child there loads `AGENTS.md` and the hooks.

| Need | How it is met |
| --- | --- |
| Start a task agent | a background agent whose working directory is the slot. Grok uses `spawn_subagent` with `subagent_type` `task-medium` or `task-high`. Small read-only work uses `grok-4.7-build-fast`. Specified work uses `grok-4.7` at medium effort. Design, sync, security, and data integrity use `grok-4.7` at high effort. |
| Know an agent finished | a completion notice, then the agent's last message |
| Message a running agent | `send_subagent_message`: `steer` joins the current turn, `queue` waits for the next turn, `interject` is urgent |
| An agent reaches the coordinator | it writes `mail/` or `escalations.txt`, or it stops and reports. A Grok agent the coordinator started cannot message the coordinator through the harness. |
| A hook before each shell command | `.claude/settings.json`. The guard reads `tool_input.command` and `toolInput`, so one hook serves both harnesses. |
| Refusals | the deny guard refuses every `git push` except `git push origin fix/review-findings` from the main checkout, `--no-verify`, `core.hooksPath`, `git stash`, `pkill`, `killall`, `~/Library/Application Support/Poutine`, the Keychain, and writes to `.git/hooks`. A refusal is not worked around. |
| Notices | completion notices, and a monitor whose printed lines become notifications |

`logs/status.html` is rebuilt when status changes, by `launch.py after`, `launch.py done`, `land.py`, and `unit.py add`. It is not rebuilt on a timer.

## Guards

| Guard | What it does |
| --- | --- |
| One run directory | `POUTINE_RUN_DIR`, or the default path above |
| One copy of the run scripts | `poutine-run/tools`, detached at `fix/review-findings`. After the tip moves, that worktree moves to the new tip. The layout check compares its `HEAD` with `fix/review-findings`. |
| Layout version | `LAYOUT` is `2` |
| One coordinator | `state/coordinator.lock` names the harness, the session id, and the start time. `launch.py` and `land.py` check the lock. |
| Retired paths | `run-check.py paths` fails when a live run file still points at the retired config folder |
| Ids | `run-check.py ids` checks the ledger, the run order, the slot map, and `units.tsv` against each other |
