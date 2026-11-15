# Switching the coordinator's harness

How the owner moves the plan run to another harness, such as Grok when Claude Code runs out of tokens. A switch is a new lock, new monitors and settled agent rows. The layout, the rules and the run state do not change. `docs/agent-workflow.md` has the full steps ("Handing the run to a Grok coordinator", and the same for Claude Code); this page is the short form. The model each tier uses in each harness is in `AGENTS.md`, "Model tiers". OpenCode's setup is in `docs/opencode-harness.md`.

## What lives where

Everything a coordinator needs is in `poutine-run` beside the main checkout, so no session's memory has to move:

- `state/`: `coordinator.lock`, `active-agents` (one row per running agent), `slots.tsv`, `merge-notes.txt`, `gate-commits.txt`.
- `plan/` (the units and the plan), `rules/` (run rules and rulings), `tasks/<id>/` (briefs, handoffs, reports), `ledger.md`, `escalations.txt`, `mail/`, `logs/` (the status page).
- `tools/`: the run scripts, as the coordinator calls them.

What dies with the old session: its monitors, and any note it did not write down. The repo holds `AGENTS.md`, `.claude/`, `.grok/agents/`, `.opencode/`, `opencode.json` and the guards. The same deny and wait-loop guards run in all three: `.claude/settings.json` for Claude Code and Grok, `.opencode/plugins/poutine-guard.js` for OpenCode.

## How the lock changes hands

`state/coordinator.lock` has three lines: `harness=`, `session=`, `started=`. `launch.py` and `land.py` refuse (exit 4) unless their `--as <harness>:<session>` matches it, so two coordinators cannot launch at once. The identity is `claude`, `grok` or `opencode` with the session id. `run-check.py lock-take` writes it (below). The order is:

1. The old session launches nothing new, lets its agents land and hand off, lands any open branch with `python3 scripts/run/land.py`, pushes, and writes a short note of what is not yet in a file. If it died, skip to step 2.
2. The owner confirms the old session has ended. Nothing checks this for you, and it is the only thing the owner must do.
3. The new session writes its identity, from the run dir, then checks it:

   ```sh
   python3 tools/scripts/run/run-check.py lock-take --as grok:<session id> --replace <old harness>:<old session id>
   python3 tools/scripts/run/run-check.py lock --as grok:<session id>
   ```

4. It closes the rows of agents that are gone (`launch.py done`), matches `state/slots.tsv` to git, restarts its monitors, restarts each unfinished unit from its handoff, and resumes "The coordinator's loop".

## Moving to Grok

When sign-in, config and folder trust are already done, run `grok` in the main checkout, then step 3 and 4 above. The tools that differ are in `docs/agent-workflow.md`, "Each Claude Code tool and its Grok counterpart".

Check it first, offline, at no token cost:

```sh
node scripts/dev/harness-proof.mjs grok-models
node scripts/dev/harness-proof.mjs grok-rules <slot>
```

`grok-effort <slot>` and `grok-live <slot>` start real headless runs, so they spend tokens.

On a new machine, sign in with `grok` and add these keys to `~/.grok/config.toml` (a project's config may not set them):

```toml
[features]
active_agent_messages = true    # messages to running agents

[subagents]
max_depth = 1                   # only the coordinator starts agents

[subagents.models]
explore = "grok-4.7-build-fast"

[compat.claude]
hooks = true                    # the guards run through .claude/settings.json
```

Grok loads project rules, hooks and agents only in a trusted folder. Trust the main checkout, the merge worktree and each slot once, from inside it. This makes one small model call; `grok inspect --json` then reports `projectTrusted` true:

```sh
grok -p 'Reply with the single word OK.' --trust --max-turns 1
```
