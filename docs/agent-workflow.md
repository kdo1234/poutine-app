# How we run a plan with agents

This file describes how the plan runs. `docs/harness-proposal.md` is the layout. The run state is in the run folder (`$POUTINE_RUN_DIR`, default `poutine-run` beside the main checkout). This file is the only description of the workflow; when the run changes, this file changes with it. Rules for agents are in `AGENTS.md`; the run dir's `rules/*.md` add run mechanics only. The session that holds `state/coordinator.lock` coordinates. It is a Claude Code, Grok or OpenCode session. A new session takes the lock by the handoff for that harness below. OpenCode's setup is `docs/opencode-harness.md`, and the lock change is `docs/switching-harness.md`.

## Goals and context

The app runs on Mac and iOS, Windows-ready with no Windows port, and it relies on OS-native features. The plan fixes security issues, defects, usability problems and duplicated logic, and it carries some new features.

The app has many kinds of verification. Tests cover the full pyramid: unit tests, UX tests, end-to-end journey tests, and performance and capacity tests. Beyond tests there are type checks, lint, layout and accessibility checks, ratchets that stop counts such as duplicated lines and import cycles from rising, runtime invariant monitors, and mutation checks that prove each guard fails on a planted violation. Mutation testing runs on the highest-risk modules to find tests that would miss a changed condition. Most of these are deterministic. The rest are not: model-based and property-based tests of the data core, fuzz tests of the sync protocol and merge code, seeded random UI walks through the real app, screenshot comparisons within a pixel tolerance, and the latency, throughput and capacity tests. Coverage is relatively high, but many tests are flaky. Some of those failures are real defects. Others come from timing tests. Some of those can wait for events instead; the rest have to measure time, because they check latency or throughput.

The goals are:

1. Keep the application releasable. At almost any point, the main branch should be deployable.
2. Fix the most important problems first: security issues, then defects, critical UX improvements, removing duplicated code, and new features.
3. Get the work done with the smallest token cost and the least wall-clock time.

Two tensions shape how we work:

- Urgent fixes compete with test quality. There are urgent fixes we want to make quickly, and a large backlog of tests to improve. We don't wait for every test to be improved before making the urgent fixes. We also don't improve every test, because the planned app changes will rewrite many of them anyway.
- Speed competes with testing everything. Most fixes are local and can't break most tests, so each commit runs only the tests it can affect, and the scheduled gates run them all against the tip (see Landing and the scheduled gates).

## Practices

The rest of this document follows from these.

- An agent pays for its whole context on every step, so we keep both the number of steps and the size of the context small. The length of its replies barely matters.
- When there is a choice between landing finished work and starting new work, we land first and start the new task from the landed tip. A landing does not wait for a heavy gate and a heavy gate does not hold the task seats.
- A test that fails under load is either badly written or has found a real bug; we find out which instead of calling it flaky. Of the batch reruns we traced, one was a test-runner stall, one a real quadratic slowdown and one a merge miscount. Only a few timing tests were load-sensitive.
- Developer tools are committed and tested in the repo, and the run's rules live in a few brief files every agent reads, so nothing depends on what an agent remembers.
- Nobody bypasses a guard: no skipped commit hooks, no force push, no git commands in another agent's worktree, and no killing processes by name pattern.
- Each task runs as a custom agent that has only shell, read, edit and write tools and cannot start agents of its own. Fewer tool definitions mean less context on every step, and the agent does its own task instead of handing parts of it to other agents.

Tasks run in priority order. What a task finds goes back into the list as new tasks. What it finishes goes forward through `land.py` to the main branch, which the next tasks start from.

```mermaid
flowchart LR
  L[Task list<br/>priority order] --> S[Task agents<br/>one per slot]
  S -->|gated commits| M[land.py<br/>fast-forward]
  M --> F[fix/review-findings]
  F -->|next tasks start<br/>from the new tip| S
  S -->|follow-ups<br/>in the ledger| T[Triage]
  T -->|new tasks| L
```

In plain text: the task list feeds task agents in slots; their follow-ups go back into the list as new tasks; their gated commits are fast-forwarded onto fix/review-findings by `land.py`, one branch at a time; and the new tip is where new tasks start.

## The task list

Work starts from one ordered list, in the priority order above, where every task names what it waits for. The next task to start is the first one in the lowest open tier that is not merged, not running and not waiting, and whose dependencies are met. It starts when a slot is free, fewer than about six task agents are running, and the overlap check prints CLEAR (see Running tasks). A scheduled heavy gate does not hold the seats. There are ten slots, so some stay empty. The status page's next-to-start list doesn't check these conditions; the coordinator does.

| File | Holds |
| --- | --- |
| Plan | the items in order, grouped into tiers |
| Item specs | each item's full text: sub-parts, decisions, acceptance |
| Units | every unit of work (plan item, part, side batch), declared once: its id, the Done trailer that marks it finished, its item, its dependencies and its title |
| Run order | only the order: follow-up batches placed by priority among the plan items; a dependency written there is refused |
| Effort file | per-task effort overrides, each with a reason, including tasks that had to be escalated |

All five are kept by hand, except that new units are added with `unit.py add` (see the appendix). The status script checks every dependency against git.

### Plan order

The plan's tiers, in order, are Tier 1 (fix), Tier 2 (consolidation), Tier 2.a, Tier 2.b, Tier 3 (features) and Tier 4 (later); the compact plan has their headings and `plan/run-order.txt` their order. Each tier is finished before the next starts: the next task comes from the lowest tier that still has a not-started task that can start (its dependencies met and no file overlap). Tier 4 starts only after Tier 3 is merged. The narrow Tier 2 items 39, 54, 56, 57 and 70 were moved to the end of Tier 1, because they each touch one area and can run beside the rest of Tier 1. Within Tier 1, a unit that changes only iOS goes to the bottom of the tier (after S19 in the run order); a mixed unit is split into its shared or Mac part, which keeps its place, and its iOS-only part, which goes to the bottom.

Every unit is wide or narrow, in the `shape` column of `plan/units.tsv`. A wide unit touches many areas, such as a rename, an owner adoption or a registry; a narrow one touches one area. Only one wide unit runs at a time. Its spec lists its file set under `## Files`, it lands in short steps that merge as their own batches, and other running agents rebase at once. Up to two narrow units may run beside it when the overlap check finds no shared files. One shared file does not hold a narrow unit: the check still runs, and that agent leaves the file alone. A wide unit still runs alone. A flake change may run beside the wide unit. It does not take one of those two seats, and a missing file list on the wide unit does not block the flake change. The status page marks a wide unit with `wide` under its phase.

Within a tier, work that benefits every platform comes first and single-platform work last, as long as dependencies still hold. When a dependency would block a move, the task is split into a shared part and a platform-only part.

The owner can stop work without a code change: `plan/paused.txt` lists paused units and whole tiers (`TIER 2.b`), and a `*` line holds every new start. `plan/units-dropped.txt` lists units the owner dropped. The efficiency loop never proposes what they name (a tier line stops every unit in that tier) and a coordinator never starts it. A fix for a unit a merge dropped counts as in-progress work, so a hold or a tier stop never blocks it.

Before a task starts, we count its independent pieces. With more than about three, it starts as two or three parts. Each part is a complete, separately gated change that one agent finishes, and only the last part marks the item done. A sync or Swift unit whose cause is not yet known splits into an evidence part (reproduce, log, name the cause and the files) and a fix part, and each repeat-run proof (a package run ten times, a test thirty times) stays in the same part as the commit it proves, so mutation checks run on committed code before the agent runs out.

Nobody writes status by hand. A script rebuilds the status page on each status change, from git and the run state (`launch.py after`, `launch.py done`, `land.py`, `unit.py add` and every passing commit gate, so it is current within seconds): the unit declarations, the plan text, the commit trailers on the main branch and its task branches, and the agents files. There is one page, `logs/status.html`, rebuilt on every status change. The owner reads it in a browser. It holds every unit, done and not done. It is one self-contained HTML file (inline style, no network, a light and a dark theme), rebuilt only on these events and never on a timer: a title, one Updated line, a plain line with the done count, one table with a row per unit, and a status filter. Its columns are the unit's id; its phase; its status, one of `not started`, `dropped`, `started, no agent running`, `in progress`, `committed` and `done`, with the time it entered that status on a second line; a plain description of what the unit does, from the `description` column of `plan/units.tsv`; and a details cell with the units it depends on as text, then a link for each of its spec, brief, plan and report that exists, and one link per agent session, in launch order (number, model, effort, launch and end times, status). A spec, brief, or report link opens that file in the local viewer at http://127.0.0.1:8765. The efficiency loop starts that viewer when the port is closed. A Grok session link opens its chat_history.jsonl there too. The plan text and a Claude transcript stay file links. Each link opens in a new tab. The page does not embed those files. A unit is `done` when its Done trailer is on the main branch, `committed` when its Done commit is only on a task branch, and `in progress` when an agent of it is running, it has commits but no Done trailer, or one of its parts has started. The status time is the committer date of the Done commit on the main branch, of the Done commit on its task branch; for `in progress` the earlier of the first agent's launch and the first commit; for `not started` the run folder's git commit that added the item to the plan text or the unit's row to `plan/units.tsv`, shown as `≤<date>` when that is the cutover snapshot. The phase comes from the plan text: a plan item and its parts take the tier whose heading lists the item (`Tier 1`, `Tier 2`, `Tier 3`); a side batch takes the highest tier of the plan items it depends on, else the tier of the next plan item after it in the run order, else the tier in progress when it was done (or now); run-workflow units such as H1 or STATUS-T are `Workflow`. Rows are ordered by phase, then by status time, newest first. The filter has a checkbox per status, done included, with its count, all checked by default. The filter works by CSS alone (`:has()` rules), so it works in a viewer that runs no scripts; a small script only remembers the choice in the browser's local storage. The same git and state give the same page, apart from the Updated line. It refuses to write when a unit is not declared, has no description, has no tier in the plan, or the states contradict each other, such as a unit both done and running.

## Running tasks

Each task runs as one background agent in its own git worktree, from the latest merged tip, with a written brief. A coordinator session starts tasks, triages what they find and fast-forwards the main branch.

1. `scripts/run/overlap-check.py <id>` compares the files a task will touch (the paths in its spec, its ledger lines, its plan line and its code map) with what every running or unmerged branch touches, and prints CLEAR or the overlaps. A branch whose commit subjects are already on `fix/review-findings`, and whose tree is clean, is not unmerged. The match uses the whole history of the base. A copy of a landed commit does not count, and it is not a reason to leave a file alone. A unit that names no files is not clearance to run beside another product unit: the script prints `no files named in its spec/plan/ledger; check by hand`, and the coordinator does not start a second product unit beside it until that unit has listed its files. A flake change may still run beside it. One shared file, or a handful of files on a stale branch, may run, and the new agent is told to leave those files alone. Before a refusal, drop the `## Concern owners` block at the end of the code map and run the check again: that block names the same owner files on every unit. A task that would edit the same files as a running one waits, or gets an "after X merges" dependency. It also applies the shapes and exits 3 with a REFUSED line in two cases: a wide unit while another wide unit is running, and a unit beside a running unit of the other shape when their files overlap (a wide unit's files are its `## Files` list, a narrow unit's are its expected files).
2. The task gets one of a fixed set of worktree slots, which are reused from task to task. A reused slot keeps its installed packages, build caches and code indexes, so a new task doesn't pay for a fresh package install, a cold build (about 10 minutes for the simulator) or re-indexing the code. The coordinator creates the task's branch from the merged tip and never runs git in a slot whose agent is live. After switching a slot to a new branch it runs `python3 scripts/run/launch.py prepare --worktree <slot>` once: the script reinstalls only when the lock file's hash differs from the last install's, because a slot left with an old branch's `node_modules` stopped the esbuild service under the gate (FLAKE-AD, TOOLS-3). Nobody reinstalls by hand. When some of a running task's commits merge, the coordinator tells its agent, and the agent rebases its own branch onto the new tip. It also rebases once mid-way if its branch falls about 20 commits behind. The coordinator does not run that rebase while the agent is live, and it does not rebase or discard a dirty tree. When the tree is clean and some of the branch's commits are already on the base, the rebase is `git rebase --onto <new base> <parent of the first commit that is not on the base>`, so those landed patches are not replayed. A branch with no commits of its own fast-forwards.
3. The coordinator picks the model and effort for each launch. Specified work runs as `task-medium`; sync, security, data integrity, native-only risk and design run as `task-high`; read-only searches, and reporting a test or build result, use the small tier. `AGENTS.md` ("Model tiers") maps each tier to its model in each harness. The coordinator reviews a medium-effort agent's report before relying on it. Effort comes from the effort file: the task's override line if there is one, otherwise the effort rules. Medium is the default; high is for sync, data integrity, security, native code and cross-cutting design. The coordinator does not start a `plan-item` agent.
4. `scripts/run/claude-brief.py <id>` writes the brief, for any unit id in `plan/units.tsv`: the shared rules, the task's plan text, a code map of the files it names, recent commits, known overlaps, what not to touch, and the gates to run. The launch prompt then names only the task, the path of its brief and the slot to work in. Every launch goes through the launch script twice. Before it, the script refuses unless this coordinator holds the coordinator lock and the run dir passes the layout check. After it, the script records the agent in the running-agents file: its id, unit, harness, model, effort, worktree, log path, launch time and where its report lands. When the agent ends, `launch.py done` moves its row, with the end time and a status (done, stopped or handoff), to `state/agents-history.tsv`. The status page and the efficiency monitor read both files.
5. Before each commit, the agent picks up the tooling and gate commits other agents need, such as a new tool or a test made load-safe. The script skips ones already present and stops on a real conflict.
6. The agent commits with two trailers: `Plan-Item: <id>` on every commit, and `Plan-Item-Done: <id>` on the commit that finishes the task. An earlier part of a split task carries `Plan-Item-Done: <id>a`, `<id>b` and so on, and only the last part names the item itself. The status page, the merge queue and the commit hook all read these trailers. Fewer commits are faster, because each one runs the commit gate: one commit per task, or two or three when pieces are large and independent. Each gated commit can merge before the task is done. The commit gate refuses a `Plan-Item` line that git does not parse as a trailer, in the commit being made or the branch's own commits (`scripts/dev/plan-trailers.mjs`): keep Plan-Item lines in the last paragraph, with Co-Authored-By. Its fail-fast stage checks this first, before it waits for a gate slot, so a bad message fails in seconds. The message layout every agent uses: a `fix:` or `docs:` subject; a body of plain sentences that starts with a tag (FIX., ...) and ends "This commit does not change a hook or git config."; and a last paragraph holding only `Plan-Item:`, `Plan-Item-Done:` and `Co-Authored-By:` lines, with no blank line between them. The message goes in a file passed with `-F`: `git commit -F <file>`. Generated files are regenerated by their own script and staged in the same commit. The hook tests the index, so a file that is staged and then edited again is staged once more before the commit.
7. The agent's last message is its report: commit hashes, every gate's exact numbers, mutation-check results, deferred work, and the follow-ups it logged. It saves the report to a file and writes a short handoff note for the next task that touches the same code. A script copies the handoff's follow-up lines into the ledger.

Tasks are sized to finish well under 200K tokens of context. That figure is the largest context number on any tool call in the transcript: `totalTokens` for a Grok session, and cache-read plus input for a Claude transcript (`scripts/run/agent-efficiency.py`, compared with 200000). A smaller number on a status display is not this check. An agent that goes over anyway commits the green work, writes a handoff listing what is left, and stops. A fresh agent continues that same unit on its existing branch. The coordinator starts that continuation in the same turn the handoff or the agent's last message arrives. It does not wait to be asked, and answering a question does not replace the launch. The coordinator does not recreate the branch, and it does not resume the conversation that crossed the backstop. A handoff with no `Plan-Item-Done` is the same unit. The continuation is `task-medium` when the handoff specifies the leftover, and it takes that one leftover. The prompt names the handoff path and the leftover, and it does not paste the handoff. The first pass of a wide unit stays `task-high` when the work is a cross-cutting rewrite. A handoff means the size estimate was wrong, so the next similar task starts split.

An agent stuck on one problem for about 20 minutes stops probing, commits the work that is ready, and adds one line to an escalation file: the symptom, what it tried and its best guess. The coordinator triages every line.

The coordinator's nudges are about method only: batch searches, use the symbol lookup, read the gate summary. It never tells an agent to hurry. Past the 200K backstop the efficiency script prints a line that says to finish the item. The coordinator sends a different message: commit the green work, write the handoff, and stop. A method tip goes to an agent once, and again only when the same count rises.

## The coordinator's loop

The coordinator is one long-lived session in the main checkout, and it holds the coordinator lock in the run dir, so only one coordinator can launch agents at a time. It does no product code work itself. When the owner asks for a change to this file, the coordinator commits that change on `fix/review-findings`. The commit hook still runs, and the tools worktree is detached onto that tip before the next launch. It does not make that commit while a batch gate is in flight: `land.py` requires the batch tip to descend from the current base. It needs four things from the harness: start a background agent with a chosen model, effort, tool set and working directory; learn when an agent finishes and read its last message; send a message to a running agent; and run a command on a timer.

| When | The coordinator |
| --- | --- |
| every 10 minutes | `scripts/run/efficiency-loop.py`, run by the session monitor, runs `plan-status.py` and `agent-efficiency.py`. It prints a line only for SEAT, DROPPED or NUDGE, and nothing when there is nothing to do. A unit whose status is `started, no agent running`, with no active-agents row whose session is still running, prints `ACTION_REQUIRED SEAT <count> CONTINUE <id>` ahead of any START. A finished session left in that file does not keep the unit, and a missing session stays running so a just-launched agent is not started twice. `scripts/run/session-monitor.py` prints `ACTION_REQUIRED CONTINUE <id>` within 5 seconds of the page showing that, and again every minute until `launch.py after` records an agent. The coordinator starts that continuation in the same turn, including a turn that is answering a question. It does not start a model. A NUDGE line is a method tip: the coordinator sends it once per agent, and again only when that count rises. When fewer than six task agents are running and the status page still has a unit that is not started, the check prints `SEAT <count> START <id>`. The id is the first not-started row, and the page is in run order. The coordinator starts that unit in the same turn: overlap check, brief, `launch.py before`, the launch, `launch.py after`. It does not wait to be asked, and it does not treat a repeated START line as a notice that changes nothing. The unit is not running until `launch.py after` records it. A free seat with no not-started unit and no unit started with no agent running stays quiet. The mail and gate monitor prints `ACTION_REQUIRED zero agents` in the moment active-agents becomes empty. A notice that changes nothing gets no reply |
| a gate fails, an agent escalates or writes mail | a session monitor tells it: it tails the commit hook's log (`<git-common-dir>/gate-mode.log`, where a failed gate is a line with a nonzero `rc=`), `escalations.txt` and `mail/` in the run dir. The coordinator reads the gate summary with `node scripts/dev/gate-why.mjs <worktree>`. It messages the agent when that summary adds a fact the agent's own commit hook did not show. A failing test that is not in the agent's diff can still be a real failure caused by the change: the message names the test and says the test file is not in the diff, and the agent fixes its own code. The agent does not edit that test to make the failure pass. An escalation line and a mail file are still routed. Connection refused to `127.0.0.1:3000` or `::1:3000`, a line that says the disk is full, and a line that says the process is out of memory are noise. The coordinator does not send them on |
| a test fails in a gate and a later run passes with no code change, or the test passes when run alone | the failure is a flake. The agent that found it retries that test once. When the rerun passes with no code change, it reports the test, the failure, and that the rerun passed, and it does not fix the flake inside its own change. If that change did not fix the cause, the coordinator starts a separate narrow change in that same turn, on its own branch, beside the change that found it. The new change replays the recorded failure, finds the cause, and fixes it. It does not drop an assertion, raise a timeout, skip the test, or stop when another rerun goes green |
| a task agent finishes | reads its report, collects its follow-ups into the ledger, triages them, frees its slot and updates the running-agents file. When the report or the handoff leaves work and there is no `Plan-Item-Done`, the coordinator starts the continuation in that same turn, on the same branch. A question in the same turn does not delay the launch. A gate refusal the agent already saw is not a message to send and not a reason to leave the seat empty after the agent exits |
| a scheduled heavy gate is due and none runs | starts one against the tip (`rules/schedule.md`): one at a time, detached, logs in `tasks/tip/tmp/`. A failing tip is reported to the owner at once and a fix unit is started the same turn; the failure holds no other work |
| the history shows landings since the last push (`state/merge-history.txt`) | pushes `git push origin fix/review-findings` (fast-forward only, in a command of its own) once the newest scheduled gate on a tip at or after the last code landing is green, or the landings since the last gate changed only docs/, scripts/run/ and root .md files; then fast-forwards main with `git fetch . fix/review-findings:main` in the product checkout |
| a new gate or tooling commit lands | adds it to `state/gate-commits.txt` and tells every running agent to pick it up now, not only before its next commit |
| a merge report names a dropped unit | reads the new `state/dropped.tsv` row and starts the fix the same turn, with the failing tests and logs attached. The fix continues on the unit's own branch, or as a new `<id>b` unit when the drop needs a redesign |
| a question for the owner comes up | asks in prose, marks the line escalated, and keeps the agent on its other lines. A blocking question tool holds the coordinator: one wording question once idled the run for almost seven hours |
| a slot is free and the start conditions hold | starts the next task: `overlap-check.py`, `claude-brief.py`, `launch.py before`, the launch, `launch.py after` |
| an agent ends | `launch.py done --id <id> --status done\|stopped\|handoff`, then updates `state/slots.tsv` |

The status page is rebuilt on each status change by `launch.py after`, `launch.py done`, `land.py` (after the fast-forward and the tools move) and `unit.py add` through `runlib.rebuild_status_page()`, which runs in-process, quietly, and prints one line to stderr instead of failing its caller; and by `scripts/gate.mjs`, which after a passing commit gate starts a detached child that waits about 3 s for the commit to land and then runs `plan-status.py` (it uses the run scripts' default run dir when `POUTINE_RUN_DIR` is unset, because commit hooks load no shell profile, and is skipped when the run dir has no LAYOUT 2; it never delays or fails the gate). Rebuilds write to a temp file and rename it into place, so two at once never leave a half-written page.

What changes with the run (tier ends, stops, launch details) is in the scheduling rules file. The dated log of rulings is `rules/schedule-history.md`, where a later ruling replaces an earlier one.

### Drains and cutovers

A cutover moves the run to a new layout or a new harness. Before one, the coordinator drains the run: no new plan task starts, the running tasks finish, and their commits merge. A task that stops at its context backstop during a drain is not restarted; its handoff resumes after the cutover. The cutover starts when no agent runs, the merge queue is empty, no gate runs, the proof tests pass, and the main branch has been pushed and is level with origin.

The run state lives in the run dir. Rules, hooks and scripts work in any harness. The old `~/.grok` layout is not written. A handover is a new lock, new monitors, and settled agent rows, as in the next section.

## Handing the run to a Claude Code coordinator

This is how a Claude Code session takes over the run, from any harness. Paths are relative to the run dir unless they start with `scripts/` or `.claude/`, which are repo paths. Run the run scripts from `tools/scripts/run/`. The incoming coordinator reads `claude-code-handoff.md` (or whatever handover note the outgoing coordinator wrote) once, then this section.

### The agents

The repo's `.claude/agents/` defines the three agents the coordinator starts with the Agent tool. Each has only the Bash, Read, Edit and Write tools, so it cannot start agents of its own, and each reads its rules file itself.

| Agent (`subagent_type`) | Model and effort | Used for |
| --- | --- | --- |
| `task-medium` | Sonnet, medium | specified work, continuations with a named leftover, flaky-test fixes |
| `task-high` | Opus, high | sync, security, data integrity, native-only risk, design, cross-cutting rewrites |

Claude Code loads agent definitions when a session starts, so a session that was running when these files changed does not see them. Such a session launches `plan-item` instead, whose user-level definition (`~/.claude/agents/plan-item.md`) has the same tools and body as `task-high`, and sets the model on each Agent call (`opus` for task-high work, `sonnet` for task-medium work). Read-only searches and "run this and report the result" go to a Haiku agent (`model: haiku` on the Agent call). The coordinator does not start `general-purpose` for task work, because it carries tools a task agent must not have.

The Agent tool has no working-directory setting: every agent starts in the main checkout. The agent definitions therefore tell the agent to start every shell command with `cd <slot> &&`, to use absolute paths inside its slot for reads and edits, and never to edit or run git in the main checkout. Every launch prompt names the slot's absolute path.

A Claude Code shell call ends after at most 10 minutes. A step that can take longer (a batch gate, an end-to-end run, a simulator build) runs detached with its output in a log (`nohup <cmd> > <log> 2>&1 &`, printing the PID), and the agent then waits with `scripts/dev/wait-for.sh --pid <pid> --max 580`, repeated until it ends. A detached step survives the shell call that started it. A commit with a long gate runs the same way.

### Steps

1. **Confirm and take the lock.** The owner confirms the previous coordinator has ended. From the run dir: `python3 -c "import sys; sys.path.insert(0, 'tools/scripts/run'); import runlib; runlib.write_lock(runlib.Run(runlib.run_dir()), 'claude', '<session id>')"`, then `python3 tools/scripts/run/run-check.py lock --as claude:<session id>` and `run-check.py layout` must pass. The session id is the Claude Code session's UUID. Pass `--as claude:<session id>` to every `launch.py` and `land.py` call.
2. **Settle every agent row and the slots.** As in step 3 of the Grok handover: close the rows of agents that are gone with `launch.py done`, then for each slot list its branch, its commits not on `fix/review-findings`, any uncommitted changes and its handoff, and rewrite `state/slots.tsv` to match. Never run git in a slot whose agent may still be live.
3. **Start the monitors** with the Monitor tool, each a persistent background command whose output lines arrive as notifications: one that prints each new failed gate line of the main repo's `.git/gate-mode.log` (a nonzero `rc=`), each new line of `escalations.txt` and each new file in `mail/`; and one whose command is `python3 tools/scripts/run/efficiency-loop.py`, which prints SEAT, START, DROPPED and NUDGE lines. They die with the session.
4. **Restart each unfinished unit** as in step 9 of the Grok handover, with the Agent tool instead of `spawn_subagent`: regenerate the brief with `scripts/run/claude-brief.py <id>` when the unit has none or its plan changed, run `overlap-check.py <id>` and `launch.py before`, start the agent with `run_in_background` true, then `launch.py after --as claude:<session> --id <agent id> --unit <id> --harness claude --model sonnet|opus --effort medium|high --worktree <slot> --log <transcript path>`. The transcript path is the agent's output file, which the Agent tool's result names; the status page and the efficiency monitor read it with `runlib.read_claude`. The prompt names the unit, the slot, the brief, the handoff and the one leftover, and it carries the discipline rules the brief does not (see "The launch prompt" below). It never pastes a handoff.
5. **Resume the loop.** Follow "The coordinator's loop". When an agent ends, its completion notification carries its last message, which is its report; the coordinator checks `tasks/<id>/report.md` exists and runs `launch.py done`.

### The launch prompt

Every launch prompt is short and names files instead of pasting them. It holds:

- the unit id, the slot's absolute path and its branch, and that the branch already exists when it does;
- the brief path (`tasks/<id>/brief.md`), and the handoff path and the one leftover for a continuation;
- the test rule: while iterating, run only the test files linked to the change (the changed test files and the tests that import the changed modules, found with `node scripts/dev/tsrefs.mjs --importers <file>`), `npx tsc -b`, and eslint on the changed files; never the full suite, never `npm run gate`, `npm test`, a directory or a glob of tests, the end-to-end suite or every Swift package, because the commit hook runs the related tests and the batch gate runs everything;
- the flake rule: a test that fails and then passes with no code change is recorded in `mail/` (test, failure text, run) and is never retried away, skipped, loosened or given a longer timeout;
- the discipline rules from the handover note: symbol lookups before text search, reads of at most 80 lines, test and build output as counts only, codemods for repeated edits, reverts by explicit path only, mutation-check proof for each new guard, principle IDs and Known gaps in commit bodies, no shim or compatibility path, `Plan-Item-Done` only when the whole brief lands, no push, merge or coordinator script, escalations through `escalations.txt`, a refused command never retried.

### Each piece and its Claude Code tool

| Piece | Claude Code |
| --- | --- |
| Starting a task agent | the Agent tool with `subagent_type` `task-medium` or `task-high`, `run_in_background` true; a completion notification carries its report |
| Coordinator to a running agent (tips, "pick up the gate commits", "rebase now") | SendMessage to the agent's id |
| Agent to coordinator | a file in `mail/` (and a line in `escalations.txt`); the monitor turns it into a notification. An agent that needs an answer stops and reports |
| Monitors | the Monitor tool, one persistent command each |
| Stopping an agent or a monitor | TaskStop |
| Waking the coordinator later | the monitors; ScheduleWakeup only as a long fallback |
| Asking the owner | a question in prose in the coordinator's message, never a blocking question tool, so the run keeps going |

### Rolling back

Rolling the run to another harness is the same handover from that harness's side: the outgoing Claude Code session launches nothing new, lets its agents land and hand off, writes a handover note in the run dir, stops its monitors, and the owner confirms it has ended before the next session writes the lock.

## Handing the run to a Grok coordinator

This is how a new Grok session takes over the run. Paths are relative to the run dir (`$POUTINE_RUN_DIR`, default `poutine-run` beside the main checkout) unless they start with `scripts/`, `.grok/` or `.claude/`, which are repo paths. Run the run scripts from `tools/scripts/run/`. The setup scripts and the proof checks in `scripts/dev/harness-proof.mjs` are still the way to confirm a new machine. This file does not record that those proofs were re-run.

### What the coordinator holds

| Piece | Where | What happens to it at a handover |
| --- | --- | --- |
| The coordinator lock | `state/coordinator.lock`: three lines, `harness=`, `session=`, `started=` | `launch.py` refuses (exit 4) unless their `--as <harness>:<session>` (or `POUTINE_COORDINATOR`) matches it. The new coordinator writes it with its own identity (step 7) |
| The session monitors | inside the coordinator session only; no file records their commands | they die with the session. One runs `scripts/run/session-monitor.py` (a failed gate in the main repo's `.git/gate-mode.log`, a new `escalations.txt` line, a new `mail/` file, an empty agent list, and `ACTION_REQUIRED CONTINUE <id>` within 5 seconds when a unit is started with no agent, again every minute until an agent is recorded). The other runs `scripts/run/efficiency-loop.py`, which every 10 minutes prints `ACTION_REQUIRED SEAT <count> CONTINUE <id>`, `SEAT <count> START <id>`, DROPPED and NUDGE lines and nothing when there is nothing to do. A START line names the next unit, and the coordinator launches it in that turn. The new coordinator starts both again (step 8) |
| The running task agents | one row each in `state/active-agents`; a Grok log is `~/.grok/sessions/<encoded cwd>/<session id>/` | when a coordinator session ends, the next one checks each row and closes the ones whose agents are gone (step 3) |
| Which slot holds which unit | `state/slots.tsv` | rewrite it to match git after the handover |
| Standing rules and rulings | `rules/schedule.md` (the latest ruling on a topic holds), `rules/task-rules.md`, `rules/merge-agent.md`, `AGENTS.md` | nothing to copy: every rule is in a file |

### Steps

1. **Drain (outgoing coordinator, when it still can).** Launch nothing new. Tell each running agent to land its current commit, write `tasks/<id>/handoff.md` and stop. Let each agent land its piece with `land.py`; push with `git push origin fix/review-findings` on its own, and check that `git status --short --branch` shows the main checkout level with origin. A task that stops at its backstop during the drain is not restarted; its handoff resumes after the cutover.
2. **Handover note (outgoing coordinator).** Write a short note of what is not in a file yet: open decisions for the owner, merge notes not yet applied, what each slot holds, and the path of the coordinator's own transcript. Write it at `rules/coordinator.md`; create that file when it does not exist.
3. **Settle every agent row (incoming coordinator, after step 7, because it needs the lock).** For each row of `state/active-agents`, read its log: `agent-efficiency.py` prints one line per agent still running and skips one whose log has a final result. For each agent that is gone, run `launch.py done --as grok:<session> --id <id> --status handoff` (or `stopped` when it left no handoff, `done` when its Done commit exists). Then, for each slot, list its branch, its commits not on `fix/review-findings`, any uncommitted changes and its handoff, and rewrite `state/slots.tsv` to match. Never run git in a slot whose agent may still be live.
4. **Grok login.** The owner runs `grok` once and signs in through the browser; Grok keeps the login in `~/.grok/auth.json`. No agent enters credentials.
5. **Grok config (the owner approves; it writes `~/.grok/config.toml`, the Grok CLI's own file, not run state).** Add the keys in `docs/switching-harness.md` by hand. When the keys are already present, leave them. `[compat.claude] hooks = true` makes Grok run the `.claude/settings.json` hook, so the wait-loop guard and the deny guard apply. The commit hook stays as it is.
6. **Folder trust and proofs.** Grok loads project rules, hooks and agents only in a trusted folder. Each folder must report `projectTrusted` true in `grok inspect --json` (`docs/switching-harness.md` has the command that trusts a new one): the ten slots (`poutine-slot-a` to `poutine-slot-j`, beside the main checkout), the scheduled-gate worktree `poutine-speedups` beside the main checkout and the main checkout, where the coordinator runs. Then run the proofs in `scripts/dev/harness-proof.mjs`, each printing PASS or FAIL lines: `grok-models` (every model the `.grok` agents name is listed), `grok-rules <slot>` (offline: the slot is trusted, loads `AGENTS.md` once, the guard hook once and the three agents), `grok-effort <slot>` (one headless run per agent shows its model and effort) and `grok-live <slot>` (a headless task-medium run quotes `AGENTS.md`'s last line, and a sleep loop, a git push and a `git commit --no-verify` are each refused). `grok-live` runs at the top level; repeat its three refusals once with a spawned child. Also confirm by hand: one small real task end to end, an escalation round trip through `mail/`, and a finished agent waking an idle coordinator. A handover lands finished branches with `land.py`. A failed proof stops the handover.
7. **Take the lock (incoming coordinator, only after the owner confirms the previous coordinator has ended).** There is no command for this yet. From the run dir: `python3 -c "import sys; sys.path.insert(0, 'tools/scripts/run'); import runlib; runlib.write_lock(runlib.Run(runlib.run_dir()), 'grok', '<grok session id>')"`, then `python3 tools/scripts/run/run-check.py lock --as grok:<grok session id>` must pass. Pass `--as grok:<session>` to every `launch.py` and `land.py` call, or set `POUTINE_COORDINATOR=grok:<session>`.
8. **Start the monitors.** One `monitor` whose command is `python3 -u scripts/run/session-monitor.py`. It prints a failed gate, a new escalation or mail file, an empty agent list, and `ACTION_REQUIRED CONTINUE <id>` within 5 seconds when a unit is started with no agent, again every minute until an agent is recorded. One `monitor` whose command is `python3 -u scripts/run/efficiency-loop.py`. That script runs `plan-status.py` and `agent-efficiency.py` every 10 minutes and prints `SEAT <count> START <id>`, DROPPED and NUDGE lines only. A START line is the order to launch that unit. It does not start a model. The status page is also rebuilt on each status change.
9. **Restart each unfinished unit.** For each unit with a handoff or unmerged commits: regenerate its brief with `scripts/run/claude-brief.py <id>` (the brief serves either harness), run `overlap-check.py <id>` and `launch.py before --as grok:<session>`, then `spawn_subagent` with `background` true, `cwd` set to its slot, and `subagent_type` `task-medium` (specified work) or `task-high` (sync, security, data integrity, native-only risk, design). Do not spawn `plan-item`. The prompt names the unit, the brief, the handoff path and the one leftover, and it does not paste the handoff. A continuation past the 200K backstop is a new agent. A handoff continues on the unit's existing branch; the coordinator does not recreate that branch. Then `launch.py after --as grok:<session> --id <subagent id> --unit <id> --harness grok --model grok-4.7 --effort medium|high --worktree <slot> --log <its session dir>`; a Grok session dir is `~/.grok/sessions/<encoded cwd>/<session id>/`, which the status page and the monitor read. When that log is a notes file instead, the page still reads the session directory named by the agent id, so a finished session does not keep the unit in progress and the monitor can print CONTINUE. A unit with a Done commit on its task branch needs no agent: it joins the next batch.
10. **Resume the loop.** Follow "The coordinator's loop" with the Grok tools below. Agents land their own pieces with `land.py`; run the scheduled gates and push as in "The coordinator's loop".

Rolling back to Claude Code is small: write the lock back to `claude:<session>`, stop the Grok monitors and loops, and start the Claude Code ones. The layout does not change.

### Each Claude Code tool and its Grok counterpart

| Claude Code | Used for | Grok |
| --- | --- | --- |
| Agent tool (background sub-agent with model, effort and prompt) | starting task agents | `spawn_subagent` with `background`, `cwd` and `subagent_type`; the `.grok/agents` definition (`task-medium`, `task-high`, `merge`) sets the tools (shell, read, edit, write), the model `grok-4.7` and the effort. The coordinator does not spawn `plan-item`. A completion notice arrives when it ends; read its result with `get_command_or_subagent_output` |
| SendMessage, coordinator to agent | tips, "pick up the gate commits", "rebase now" | `send_subagent_message` (`steer` joins the current turn, `queue` waits for the next, `interject` is urgent), with `[features] active_agent_messages` on |
| SendMessage, agent to coordinator | escalations, early commit hashes, an agent's report | none: an agent the coordinator started cannot message it. The agent writes a file in `mail/` (and an escalation line in `escalations.txt`) and the monitor tells the coordinator. An agent that needs an answer stops and reports instead of waiting. |
| Monitor | gate failures, escalations, mail | the `monitor` tool: each line its command prints becomes a notification |
| TaskStop | stopping an agent or a monitor | `kill_command_or_subagent(<task id>)` |
| ScheduleWakeup | waking the coordinator once, later | `scheduler_create` with an `interval` such as `10m` runs a prompt on that cadence in a background subagent. A one-shot delay is a background shell command. Every fire runs outside the coordinator's turn |
| PushNotification to a phone | telling the maintainer a decision waits | no counterpart: Grok's notifications are terminal-only (`[notifications]` in its config). The coordinator writes the question in `mail/` and in its next message, and the owner checks the session or the status page |

### What the owner does

- Confirm the previous coordinator has ended before a new session takes the lock (step 7).
- Answer anything that reaches `mail/` or `escalations.txt` addressed to the owner, such as the questions routed `→ owner` in the ledger.
- When sign-in, the Grok config, and folder trust are already done, skip steps 4 to 6. A new machine repeats them.

## Follow-ups become tasks

Every task does its own job and logs everything else it finds as a follow-up. Nothing found is left in a handoff or a chat message.

An agent adds one line per finding to a shared ledger, under its task's heading. A line says what is wrong, where, and what was observed, for example: "a quick-capture test timed out once in a 446-file run and passes alone 17/17". Typical findings: a test that failed only under load, a bug outside the task's scope, a check that misses something, old-format code to delete, a design question.

A ledger line reads `- [ ] <what>, <file:line or area>, <why it matters>`. When a task lands, the coordinator triages each line by appending an arrow with its destination. The overlap check reads the arrows, so they use these forms:

| Destination | Arrow | Meaning |
| --- | --- | --- |
| a follow-up batch | → S<n> | it does the work |
| a part of a task, or a later plan item | → <id> | it does the work, or already covers it |
| parked | → parked: <what it waits for> | blocked on something named, such as a physical device |
| dropped | → dropped: <reason> | not worth doing |
| accepted | → accepted: <reason> | the current behaviour is intended |
| asked | → owner | needs a decision from the owner |

Follow-ups that need work become batches, each its own task in the run order, placed by the same priorities: security and data loss near the top, test-infrastructure cleanups at the bottom. When the work lands, the agent turns the line into `- [x]` with its commit hash.

A decision is recorded where it acts: in the ledger line it settles, in the spec of the task that carries it out, and in the rules when it is standing policy. It is never left only in chat.

## Landing and the scheduled gates

Work lands on one branch, `fix/review-findings`. There are no merge batches and no merge agent. Each task agent commits on its own short-lived branch (`item/<n>` or `side/<id>`) in its slot. The commit hook gates every commit (below). When a piece is committed, the agent runs `python3 scripts/run/land.py` from its own worktree (add `--note TEXT` for the history line); it lands each finished piece, not only the Done commit. The tool, `scripts/run/land.py`:

- refuses a tree that is not clean or a branch that is not `side/*` or `item/*` (exit 4), and a branch with no commit of its own (exit 5);
- appends a request to the landing queue (`state/land-queue/`, one file per request) and waits. Whichever caller takes `state/land.lock` serves the queue, its own request among it (exit 10 when neither the lock nor a result came within `--lock-wait` seconds, default 900); a caller that finds a landing in progress simply waits for its result. Everything below runs once per batch, under the lock, so no branch is re-checked twice for the same tip;
- stacks the queued branches in arrival order: the first is rebased onto `fix/review-findings` when the tip has moved, each next one onto the one before, in the agents' own worktrees (their agents are blocked in land). A rebase conflict drops just that branch (exit 6: the rebase is aborted, the agent resolves it with `git rebase fix/review-findings` and runs land again) and the rest go on;
- re-checks the trees the commit gate did not see. git runs no commit-msg hook on a rebase or a clean cherry-pick, so a rebased commit carries no gate of its own, and a gate result is for one tree. For the stack, land runs ONE `npm run gate:quick -- <the changed files of every branch that moved, or whose newest reflog entry is not a commit>` on the stacked tree: tsc, lint, the fast checks and the tests of those files, the same quick gate the hook runs. A branch that already descends from what it sits on and was last touched by a commit was gated by the hook on exactly the tree that lands and adds no file. On a failure land bisects: the first half is checked alone and landed when it passes, the rest is restacked on the new tip and checked, and a lone failing branch is dropped with exit 7 (read it with `node scripts/dev/gate-why.mjs <worktree>`) while every other branch lands. Before the check, land merges the test file passes the other branches' commit gates recorded (`scripts/dev/merge-gate-passes.mjs`) into the gate cache of the worktree that holds the stack; the gate keys a pass on the content of the test and its imports, so a test the rebase did not touch is reused, and one the rebase touched (or an importer of a touched file) runs again; tsc and lint always run on the stacked tree. A single branch is a batch of one. Agents rebase only through land;
- moves the main checkout with a fast-forward merge (exit 11 when it is not on the base or the fast-forward fails). This changes only that checkout, which is the owner's and sits on `fix/review-findings`; no agent's worktree is touched. It then moves `tools/` to the tip (detached; exit 8, refused before anything moves when `tools/` has uncommitted edits to files the landing changes), runs npm ci there when `package-lock.json` changed, appends one `<tip9> <branch> landed <time> <note>` line per branch to `state/merge-history.txt`, commits that file in the run repo (exit 9) and rebuilds the status page.

It never pushes. The coordinator does the one allowed push, `git push origin fix/review-findings`, in a command of its own.

Stacked work keeps working because a landing is a fast-forward that keeps commit hashes: a branch built on another unit's branch lands that unit's commits with its own, or, when the earlier unit landed first, the rebase finds them already on the tip. `Plan-Item:` and `Plan-Item-Done:` trailers are untouched, so the status page and `plan-status.py` read a landed unit from the base exactly as before. Only the Done commit's unit is done; a piece landed with `Plan-Item:` only is "started".

A landing does not wait for a heavy gate. The heavy gates (full gate with the slow classes, e2e, full Swift, simulator, mobile) run on a schedule against the tip, one at a time, in the scheduled-gate worktree (`poutine-speedups` beside the main checkout, detached at the tip being gated); `scripts/run/tip-gate.py` runs it and `rules/schedule.md` has the schedule. A failing tip is reported to the owner at once and fixed forward by a new unit that lands like any other; it holds no other work. A flake follows "Flaky tests" as before.

### What a commit gate runs

The commit hook (`scripts/git-hooks/commit_msg.py` on macOS, Linux and Windows, which runs never edit) starts `npm run gate:quick` or `npm run gate`. The gate then decides from the commit itself (`hookCommitMode` in `scripts/gate.mjs`, rules in `scripts/lib/commitGateMode.mjs`), with no flag or env value that skips anything:

- A commit with a `Plan-Item:` trailer on `fix/review-findings`, `item/*` or `side/*` runs the quick gate, a Done commit included. A change to the gate itself (`scripts/gate.mjs`, `scripts/lib/`) is quick too: the quick gate runs the tests linked to it (`scripts/gate.test.mjs`, the fail-fast guard tests). Only a file that can affect every test or every lint (`wholeSuiteFile`, an ESLint config) widens it to the full commit gate, as before.
- Everything else (a manual commit without a `Plan-Item:` trailer, other branches, a detached HEAD, an unreadable commit) runs the full commit gate. Full also runs in the scheduled gates (`POUTINE_GATE_FULL=1`, `--slow`, `--all`).
- `npm run gate:fast` (or `node scripts/lib/failFast.mjs`) runs the fail-fast stage alone on the working tree's change, and no tests, tsc or lint of the whole tree. Run it before each commit: a failure there is the one a commit would fail on.


The scheduled gate is run by the coordinator with `python3 scripts/run/tip-gate.py [TIP]` (default `fix/review-findings`), with no agent. It refuses when another run holds `state/tip-gate.lock` (exit 10) or the gate worktree is dirty (exit 4). It moves `poutine-speedups` beside the main checkout to the tip, detached, runs the `launch.py prepare` step, runs `npm run ratchets:measure` first. Pins it changes become a real commit before any step runs, because `npm run gate` refuses a dirty tree and the green tip must contain its pins: on `side/pins-<tip9>` in the gate worktree a normal `git commit` (the hook runs, no bypass) with `Plan-Item: TIP-GATE-PINS`, landed with `land.py`, and the landed tip is what the steps gate and `state/last-green-tip.txt` records. No change, no commit. A strict pin that rose (measure exits 1), or a refused commit or landing, commits nothing: the run is red with a `pins` or `ratchets` result and the mail gives the reason. The failure mail also quotes the last lines of the log of any failed step with no FAIL lines. Then the old batch gate's two lanes through `scripts/heavy-run.sh`. Lane A is the full gate (`POUTINE_GATE_FULL=1 npm run gate`) beside the Swift tests, then the simulator build; lane B is the Electron end-to-end suite on 3 workers, then the mobile specs. Logs are `tasks/tip/tmp/<tip9>-{gate,swift,sim,e2e,mobile}.log`, each ending `<step> rc=N`. A failed step stops no other step and is never retried. `--branch` (`tip-gate.py item/CFG --branch`) gates a branch that has not landed, such as the one CFG builds on and lands from only once, at the end: every step runs against that branch's tip (no docs-only skipping, no last-green comparison), in the same gate worktree, detached. Changed pins are committed on `side/pins-<tip9>` through the hook (`Plan-Item: TIP-GATE-PINS`) but not landed: the branch is fast-forwarded to that commit, with `git merge --ff-only` in the worktree that has it checked out (that worktree must be clean, else exit 6 before any step), or with `git branch -f` when it is checked out nowhere and the move is a true fast-forward. `fix/review-findings` never moves and `land.py` does not run; naming it or a missing branch is exit 7. A green branch run writes `state/last-green-<branch with / as ->.txt` (`last-green-item-CFG.txt`), never `last-green-tip.txt`, so the push rule cannot read a branch's green as the tip's; the `state/tip-gates.txt` row carries `branch=<name>` and the mail is `mail/tip-<branch with / as ->-<tip9>-failure.md` naming the branch. `--branch item/CFG --no-move [--at <commit>]` is the stage gate for a branch others keep working on: it pins that commit (or the tip when the run starts), commits changed pins on `side/pins-<tip9>` only, never moves or touches the branch (a dirty worktree holding it does not refuse), writes `last-green-<branch>.txt` with the tested commit only when green, and says in the output, mail and `tip-gates.txt` row (`pins-not-applied=<sha>`) when pins changed and were not applied; `--no-move` without `--branch` is exit 7.

What runs is decided from the files changed since the last green tip (`state/last-green-tip.txt`). With no last green tip, or one that is not an ancestor of the tip, everything runs. When every changed file is under `docs/` or `scripts/run/` or is a root `.md` file (the rule `land.py` used for batches), only `npm run gate` runs. The simulator build also needs a changed file under `swift/`, `ios/` or `mac/`.

It prints one line per step as it finishes (`step gate rc=0 412s`) and ends with one summary line: the tip, green or red, each step's rc and elapsed time and, on a failure, the failing vitest files and the seed. A green run (every step rc=0) rewrites `state/last-green-tip.txt`, which the coordinator's push rule reads; every run appends a line to `state/tip-gates.txt`. On macOS a green run, with `--branch` too, also writes the platform-verify record of the gated tree for the suites its steps ran in full (docs/testing-strategy.md "One commit, three systems"), so the landing's `platform-verify.mjs record` runs only the suites no step covers; the summary line says what it recorded and what stays owed. A red run writes `mail/tip-<tip9>-failure.md` with the failing tests, the seed, the command that replays them and the result of running the failing vitest files alone twice (a flake candidate when both pass). Those alone runs only inform the mail: they never turn a failure into a pass. A test that fails again alone is a real failure: the coordinator reports the failing tip to the owner at once and starts a fix unit that lands like any other.

## Lookups, daemons and waits

Agents use exact tools instead of rounds of text search and file reads. All of them are committed in the repo and documented in the testing guide.

| Tool | Use it for | How it stays fast |
| --- | --- | --- |
| Symbol lookup, TypeScript | an exported symbol's definition, every reference and its importers; several names in one call; a pattern search when the exact name is unknown | a daemon per worktree keeps the project loaded and re-reads only changed files; about 0.1 s |
| Symbol lookup, Swift | the same for Swift packages; refuses code the language server cannot index on this host | one language server per package; about 1 s after a cold start |
| Gate summary | a failed gate: the failing step, test and assertion | reads only the result lines of the gate's own logs |
| Wait tool | every wait: a process ending or a line appearing in a log | tails the file as it grows; separate exit codes for done, time limit and bad arguments |

Each daemon runs per worktree, keeps its socket and log in the system temp folder, exits after 30 idle minutes, and has a one-shot mode. Output is capped at about 6 KB with a "narrow it" note. Tests stop daemons by PID.

Agents never write their own wait loops. A hook refuses sleep loops and process-name waits and points to the wait tool. A process-name wait can match its own shell and then wait forever.

The same hook entry, which runs before every shell, edit and write call, also applies the deny guard. It refuses any push except exactly `git push origin fix/review-findings` run on its own (no options, no pipe, no `&&`; fast-forward first in a separate command), `--no-verify` (and `git commit -n`), `core.hooksPath` in a git command or a `GIT_CONFIG_*` variable, `git stash` in every form, `pkill` and `killall`, anything under the app's data folder, Keychain commands and paths, and writes to `.git/hooks`. It matches these only as command words: quoted text, an escaped separator, an unquoted `# comment` and heredoc bodies are text, not commands, while `bash -c`, `sh -c` and `eval` bodies are checked as commands. Commit messages go in a file passed with `-F`, so a message that mentions a refused word is not refused.

`.claude/settings.json` also denies the Artifact tool and the Claude Docs connector, so no agent publishes a claude.ai page; run documents are repo files such as `docs/harness-proposal.md`.

Processes are killed by exact PID only, because a kill by name pattern can also hit the app's helpers and other agents' jobs.

## Keeping agent tokens low

The biggest cost is long-lived agents. About a third of a typical agent's context is tool output: file dumps, search results, then git output. The rest is its own edits and reasoning.

Every agent follows the token rules in `AGENTS.md` ("Token use comes first"). The run adds:

- The commit gate's fail-fast stage (`scripts/lib/failFast.mjs`) runs the cheap checks first, before the gate waits for a slot: trailers, ratchets on the changed files, the generated files, concern owners, principles, no-compat, canonical paths, fixture names, doc links, typed lint of the changed sources and the guard and snapshot tests. A failure there stops the gate in seconds and prints only the failing checks with their fixes. A failed commit round at 200K context costs millions of tokens.
- The monitor counts results over 8 KB per agent, in the last 10 minutes and in total, and nudges with the command that produced one.
- Use `task-medium` for side batches and for work that can be fully specified up front, `task-high` for design, cross-cutting rewrites and anything touching data integrity, sync or security, and the small tier for read-only searches and reporting a result. `AGENTS.md` ("Model tiers") holds the models.
- The coordinator stays terse: it does not reply to waiting notifications that change nothing, and it reads reports, not logs.

Medium effort by default cuts output and reasoning tokens. A medium-effort agent that fails the same gate twice, or is unsure of a fix in a hard area, is continued by a fresh high-effort agent.

Every 10 minutes `scripts/run/efficiency-loop.py` reads each running agent's transcript: steps, context size, single searches that could have been batched, symbol lookups against text searches, gate summaries against raw log reads, and bad waits. It prints a NUDGE line for each agent whose method could be cheaper, and the coordinator passes that on as a tip. The script prints nothing when there is nothing to do, and it does not start a model.

Splitting tasks before launch keeps most agents' context small, and the 200K backstop catches the rest: past 200K of context the check prints a NUDGE and the coordinator tells the agent to commit the green work, write its handoff, and stop.

## The commit gate

This is how we avoid running every test on every change. Every commit runs the gate through the commit hook, on a snapshot of the branch, and runs only what the change can affect. The batch gate runs everything.

| Feature | What it does |
| --- | --- |
| Related tests | a commit gate runs only the test files within two imports of a changed file, the changed tests, the tests that name a changed path or read a changed config file, the repo-wide guards and last time's failures; it never widens a large set to the whole suite. A change runs the whole suite only when it affects every test (the lockfile, the test or compiler config, setup files). The scheduled gate runs everything. Each gate logs `vitest related <n> ..., reused <r>, ran <k>` in its `mode.txt` and in `gate-mode.log` |
| Native by change set | lint the changed native code, test the changed packages and their dependents, and build the simulator only when native or mobile code changed |
| Pass reuse | each step's input hash is recorded when it passes; an unchanged step reports its earlier pass and doesn't run. Vitest reuses per test file: a file that passed is skipped while the files it imports are unchanged, so a retry runs only the files the fix reaches plus the failures, and passes are kept even when another step failed. Any doubt runs it. Batch gates never reuse. |
| Failures first | after a failure, the next gate runs the previously failing files first and stops in seconds if one still fails |
| Streaming logs | each step writes its log as it runs, plus a per-file result stream, so a crash loses nothing |
| Stall watchdog | when no vitest file finishes for 5 minutes, it names the files still running, saves their stacks, and reruns only the files without a result, once. A step that writes nothing is stopped on its own limit (swift after 20 minutes). That limit stays where it is |
| Slow-test list | one list names the slow classes (chaos, soak, kill, stress, latency budgets, end-to-end helper processes, capacity). Commit gates skip them; batch gates run them. |
| Commit-gate slots | every gate run (the hook's commit gate, a quick gate, `--only` gates, a scheduled gate) takes one of `POUTINE_GATE_SLOTS` slots (default 3) before its heavy steps, so parallel commits queue instead of overloading the machine. A waiting gate prints `waiting for a gate slot (k of N busy)` once a minute and runs anyway after 20 minutes. A gate started inside a gate takes no slot (`scripts/dev/gate-slots.mjs`) |
| Trailer guard | before it waits for a slot, the gate's fail-fast stage refuses a `Plan-Item` or `Plan-Item-Done` line that git does not parse as a trailer (`scripts/dev/plan-trailers.mjs`) |
| Timing wait, no retry | `scripts/lib/timingTests.mjs` holds the one quiet-CPU wait, for the wall-clock `vitest:bench` step (1-minute load under 60% of the cores, up to one minute, then it runs anyway). The gate reruns no failed test: a failure fails its step, and a pass on a rerun is a flake mail (VITEST-RETRY removed the vitest retry, SWIFT-RETRY the Swift one) |
| Heavy-run slots | windowless heavy commands run five at a time and window-heavy ones (end-to-end) one at a time, refused when graphics memory runs low, because exhausting it once crashed the login session |
| Process groups | each step runs as its own process group and is killed as a group, so no test child outlives its gate |

While iterating, an agent follows the gate rule in `AGENTS.md`. Never run tests while a commit gate runs in the same worktree. After a failure, read the gate summary first and classify it: your change, a known timing test, or a real bug elsewhere. Never retry blindly. Prove every new guard fails on a planted violation with the mutation-check script.

## Test practices

A test should fail only when the code is wrong, never because of machine load, run order, another test's leftovers or the network. Each flaky test fixed removes reruns from every later batch. Most rules below are in place; the ones marked planned are scheduled tasks.

### Pick the cheapest environment the test needs

- A test that needs no DOM runs in the plain Node environment.
- A test that needs a DOM runs in a lightweight DOM (happy-dom), which starts much faster than jsdom.
- Native logic is tested in its own package, lint first. Only mobile-only code needs the simulator.
- End-to-end journey tests are for what only a real window shows. One such run goes at a time through the window-heavy queue, with at most 3 workers, on a secondary display.
- Slow classes (chaos, soak, kill, stress, latency budgets, end-to-end helper processes, capacity) go on the slow-test list, so they run in batch gates only.

### Tests must not depend on each other

- Each test creates its own state and cleans it up: a shared self-deleting temp-folder helper, a ratchet on temp folders left behind, and shared stores reset after each test. Daemons and child processes are stopped by PID when the file ends.
- No network: an unmocked network call in a DOM test throws and names the URL. A live test opts in explicitly and runs only when live tests are switched on.
- A `vi.mock` that stubs an export the real module no longer has fails a check.
- A test that cannot run here skips visibly, with its reason, through the shared skip policy. Under CI that skip is a failure, so a test can't pass by skipping.
- Test isolation is on, so no test passes only because of shared module state. We also run files in a random order with a printed seed, so hidden order dependencies surface and can be replayed.

### After a failure, rerun in the optimal order

- On a retry, the gate runs the previously failing files first, as a quick run. If one still fails, it stops in seconds.
- If they now pass, it runs the rest of the suite.
- After a stall or crash, it reruns only the files that never produced a result, once, and doesn't redo the files that passed.

### No sleeps and no real timers

A fixed sleep guesses how long something takes. On a loaded machine the guess is too short, and on an idle one it wastes time.

- Wait for the event, not the time: a progress event, a callback, a promise, or a shared wait-until-condition helper with a generous limit.
- Production code that schedules a timeout takes an injectable scheduler whose default is unchanged, so the test can fire the timeout itself once the event it checks has happened. In TypeScript, use fake timers.
- When a test checks that A waits for B, B answers only when the test lets it, through a one-shot gate.
- A check that nothing happens needs a signal to wait for. "Nothing happens within 200 ms" passes without testing anything under load, so assert on an explicit later event instead.

A ratchet counts the real sleeps that remain.

### When a test must measure time

The only timing tests that belong measure latency or throughput: the benchmark budgets and the few native tests that check a real deadline. Since S31 the gate waits for a quiet CPU before the `vitest:bench` step (`scripts/lib/timingTests.mjs`, the 1-minute load under 60% of the cores, at most one minute, then it runs anyway). It does not rerun a failed test: a rerun once passed `electron/indexService/indexService.load.test.ts` and hid its failure under load, and a Swift rerun exited 0 over real failures, so both are gone (SWIFT-RETRY, VITEST-RETRY). A test that fails under load is a flake: mail it and fix the cause.

### Keep track of flaky tests, and fix them

- A flaky test needs a cause, like any other failure. A pairing test that looked load-sensitive had found a real bug: a date formatter rounded up where JSON truncated, failing about 1 in 2,000 pairings.
- Every test that fails once and passes alone, or passes on a rerun with no code change, is recorded with the test name, the run, and the failure. The finding agent retries once, reports the test, the failure, and that the rerun passed with no code change, and does not fix the flake inside its change. If that change did not fix the cause, the coordinator starts a narrow change in that same turn to fix it, as in the coordinator's loop. The follow-up does not wait for a ledger review.
- A flake is never left in a batch note as "left unfixed" or "known flake". A task agent mails a flake at once, and the scheduled-gate reader does the same, and the coordinator declares a `FLAKE-<n>` unit (`unit.py add`, narrow) and starts a `task-medium` agent on it in the same turn. The ten-minute loop prints `FLAKE <mail> <path>` for a new flake mail until `plan/units.tsv` names that path. Its first run records the mail already on disk and prints nothing, so an old flake is not reopened. A unit named in `plan/after-all.txt` is proposed only when every other unit is done or dropped. A unit named in `plan/paused.txt` is not started. A test that stalls the runner, crashes its worker, hangs a Swift package or is among the slowest is a fix unit the same way: the fix finds the cause (an event wait, a test clock, a leak, a real bug), it does not move the test to the slow list to hide it. Fix units are test infrastructure: they run beside the product units and do not count against the task-agent cap.

### Tests check behaviour, not source

- Prefer behaviour tests over tests that read source files. A policy limits those, and the wiring tests that remain are named and pinned.
- Every new guard ships with a mutation check proving it fails on a planted violation.

## Ratchets

A ratchet is a committed limit on a count the code should only lower, such as duplicated lines, lines per file, import cycles or uses of a banned pattern. The commit gate measures each count against its limit. There are two classes:

| Class | Examples | A rise |
| --- | --- | --- |
| size | lines per file, duplicated lines, style counts | warns only |
| strict | principle violations: bans pinned at 0, import cycles, layer violations, compatibility code, ownership rules | fails with "Fix the code instead" |

- Branches never edit a limit. At the start of each scheduled gate the coordinator re-measures every count against the tip and commits the new limits through the normal landing, so limits set on different branches don't collide. Size pins become the measured counts, including a rise. A strict pin that fell is lowered. A strict pin that rose is fixed in the code and is never raised. Concern pins outside `warnOnRise` are strict (`docs/testing-strategy.md`).
- Size counts may go up for now. A rise only warns, so a small security fix doesn't first have to pay down an unrelated count. Those counts come down later, as their own tasks.
- A strict count that rose fails the commit, and the fix goes in the code. Agents never reshape code to dodge a counter: no rewording, renaming, splitting a file or moving code to another package just to keep a count down.
- When unsure, a ratchet is strict. Each new ratchet comes with a test that plants a bad example and checks that it fails.

## Appendix: where each part lives

This appendix is for resuming the run in a different agent harness. It names the files behind each part of the workflow. Run state lives in the run folder (`$POUTINE_RUN_DIR`, default `poutine-run` beside the main checkout; called the run dir below, with paths relative to it) and is its own git repository. Repo paths are relative to the main checkout. The run scripts are in `scripts/run/` of the repo and are run through the run dir's `tools/` folder, a detached worktree of the repo that follows `fix/review-findings`: the coordinator moves it to the new tip after every fast-forward and runs a clean package install when the lockfile changed (so `tools/scripts/run/plan-status.py` is the repo's `scripts/run/plan-status.py`). The run dir's `LAYOUT` file holds `2`; the scripts refuse a run dir with another layout, a mix of old and new files, or a tools worktree that lags the tip. Do not write to `~/.grok`. The last table lists the pieces that only work in Claude Code and the matching piece in another harness.

To resume, rebuild the running set from git, not from the registry files, which may be out of date or disagree. For each slot, list its branch, its commits not on the main branch, any uncommitted changes and any handoff file. Then rewrite the slot map and the running-agents file to match, with the new harness's ids. A task whose agent is gone continues with a fresh agent from its handoff, or from its last commit if it has none. Only the files this appendix names are current.

### The plan and the task list

| Part | Path in the run dir | Notes |
| --- | --- | --- |
| Plan items, in order, with tiers | `plan/plan-v4-items.tsv` | edited by hand only when the order changes; column 2 is the plan's model tag, fast or full |
| Unit declarations | `plan/units.tsv` | one row per unit: id, Done trailer, item, dependencies, title, description, shape (`wide` or `narrow`). The status page, the task folders and the id check are keyed on it. Add a row with `scripts/run/unit.py add <id> --item <item> --depends <ids> --title "<text>" --description "<text>" [--done-trailer <t>] [--shape wide\|narrow]` (the description is required; the shape defaults to narrow): it runs the status page's units checks on the file with the row added and refuses a bad row (an undeclared parent, a duplicate id, an unknown dependency, an empty field), leaving the file untouched. `unit.py brief <id>` prints a unit's section of its brief, with a WIDE note for a wide unit; `claude-brief.py` calls it |
| Each item's full text | `plan/grokbot-plan-v4-compact.txt` | the reference copy is `plan/grokbot-plan-v4-reference.txt`; per-item slices are written to `plan/slices/` by `scripts/run/plan-slice.py`, which takes a part's id for its parent item and refuses a side batch |
| Run order | `plan/run-order.txt` | only the order: follow-up batches placed by severity; unlisted items follow plan order; an `after` dependency here is refused, since dependencies live in `plan/units.tsv` |
| Items finished or skipped before the run | `plan/plan-done-grandfathered.txt`, `plan/plan-skipped.txt` | read by the brief script and the status page |
| Effort rules and overrides | `rules/effort.md`, `state/effort.tsv` | |
| Live status page | `logs/status.html`, built by `scripts/run/plan-status.py [OUT]` | it replaced `logs/status.md`, which is gone. Rebuilt on each status change through `runlib.rebuild_status_page()` and after a passing commit gate; there is no timer and no launchd job. Builds the one-file HTML status table, one row per unit, done and not done, with its phase, status and status time, from git (the main branch, task branches), the run folder's own git history, `plan/units.tsv`, the compact plan's tier headings, `plan/run-order.txt`, `state/active-agents`, `state/agents-history.tsv` and `logs/agents/index.tsv`. A row links to the unit's spec, brief, plan and report, and to each session, and each link opens in a new tab. The page does not embed those files |
| Overlap check before launch | `scripts/run/overlap-check.py <id>` | prints CLEAR or the overlaps; exit 3 with a REFUSED line for a second wide unit, or a unit beside a running one of the other shape with shared files |
| Dependency check | `scripts/run/plan-deps.py` | |
| Run-state checks | `scripts/run/run-check.py layout\|lock\|paths\|where`, built on `scripts/run/checks.py` | the layout check (with the tools worktree), the coordinator-lock check, the old-path check, and `where`, which prints the run dir and repo the scripts use |

### Rules agents and the coordinator follow

| Part | Path |
| --- | --- |
| Rules every task agent follows (the old `RULES.md` and the short common brief, joined) | `rules/task-rules.md` in the run dir |
| The coordinator's run mechanics that change with the run: tier ends, seats, start conditions, the push | `rules/schedule.md` in the run dir |
| The scheduled gates' method | `rules/schedule.md` in the run dir; the merge agent's old rules are `rules/merge-agent-history.md` |
| Why each rule is there: dated decisions, not read at start | `rules/task-rules-history.md`, `rules/merge-agent-history.md` and `rules/schedule-history.md` (the full log of rulings) in the run dir |
| Rulings on plan units | `plan/` in the run dir; a repo-wide ruling also goes to its home in the repo |
| The harness layout | `docs/harness-proposal.md` in the repo. The status page is rebuilt on status changes |
| Repo rules for any agent | `AGENTS.md` in the repo: the one repo rules file. There is no CLAUDE.md. Where a run rule seems to contradict it, `AGENTS.md` wins and the run rule is a bug |
| Architecture principles and their IDs | `docs/technical-guide.md` |
| Testing rules, developer tools, slow tests, ratchet classes | `docs/testing-strategy.md` |
| Writing rules | `docs/writing-style.md` |
| This workflow | `docs/agent-workflow.md` |
| Where Poutine preferences live | `AGENTS.md` in the repo and `rules/` in the run dir, and nowhere else. `~/.claude/CLAUDE.md` is empty and the saved memory holds only a pointer to these two. Saved copies are in `archive/` in the run dir |

### Running tasks

| Part | Path | Notes |
| --- | --- | --- |
| Main checkout | the repo folder you cloned, branch `fix/review-findings` | the maintainer's checkout; agents never edit it. The coordinator fast-forwards it and pushes it to origin as the loop says |
| Task slots | `poutine-slot-a` to `poutine-slot-j`, beside the main checkout | ten slots, reused from task to task |
| Scheduled-gate worktree | `poutine-speedups` beside the main checkout | detached at the tip being gated |
| Which agent holds which slot | `state/slots.tsv` | updated on every launch, hand-back and pause |
| Running agents | `state/active-agents` | one row per agent, written by `scripts/run/launch.py after`: id, unit, harness, model, effort, worktree, log path, launch time and where its report lands. |
| Finished agents | `state/agents-history.tsv` | the same row plus the end time and status (done, stopped or handoff), moved there from `state/active-agents` by `scripts/run/launch.py done --id <id> [--status ...]` when the agent ends. The status page lists it as a finished session and no longer counts it as running; the efficiency monitor names the five newest |
| Coordinator lock | `state/coordinator.lock` | `scripts/run/launch.py before` refuses to launch unless this coordinator holds it |
| Branch names | `item/<n>`, `side/<sN>` | parts get a letter, such as `12a` |
| Per-task folder | `tasks/<id>/` | one folder per task, holding the files below |
| Spec for an added item, part or side batch | `tasks/<id>/item.md` | written by hand at triage; plan items use their plan text instead |
| Brief an agent reads first | `tasks/<id>/brief.md` | written by `scripts/run/claude-brief.py <id> [<previous id>]` for any id in `plan/units.tsv` (its unit section comes from `scripts/run/unit.py brief <id>`): a plan item gets its slice; a part (35b) gets its parent item's slice and says "your part is X; the other parts are Y" with each part's title and description; a side batch (S18e) carries its `tasks/<id>/item.md` and has no slice. Pass a previous id only when the two tasks share code |
| Brief inputs | `tasks/<id>/preflight.md` (optional), `tasks/<id>/codemap.md` (written by `scripts/run/codemap.py`), the plan files above | the brief script reads these |
| Shared gate and tooling commits | `state/gate-commits.txt` | picked up with `scripts/dev/pick-gate-commits.sh` in the agent's worktree |
| Agent temp files | `tasks/<id>/tmp/`, and `tasks/tip/tmp/` for the scheduled gates | never a shared scratch folder, where sibling agents overwrite each other's files |
| Handoffs | `tasks/<id>/handoff.md` | every agent writes one when it stops, with its follow-ups under a Follow-ups heading |
| Task reports | `tasks/<id>/report.md` | the agent's last message, saved word for word |
| Escalations | `escalations.txt` | one line per stuck task: id, symptom, what was tried, best guess |
| Mail | `mail/` | a Grok task agent cannot message the coordinator, so it writes here and the gate monitor wakes the coordinator. The coordinator messages a running agent with `send_subagent_message` |
| Agent transcripts | `logs/agents/`, with `logs/agents/index.tsv` | agent id, unit, model, effort and report; read by the status page and the efficiency monitor |
| Efficiency monitor | `scripts/run/efficiency-loop.py`, which runs `scripts/run/agent-efficiency.py` | the loop script is what the session monitor runs; nudge state stays in `state/nudge-state.json` |

### Follow-ups and merging

| Part | Path | Notes |
| --- | --- | --- |
| Follow-up ledger | `ledger.md` | one heading per task; line format and arrows as in "Follow-ups become tasks" |
| Collect follow-ups from a handoff | `scripts/run/followups-collect.py <id>` | |
| Merge notes | `state/merge-notes.txt` | judgment for combining branches |
| Landings so far | `state/merge-history.txt` | one line per landing: `<tip9> <branch> landed <time> <note>` |
| Scheduled gate logs | `tasks/tip/tmp/<tip9>-{ratchets,gate,swift,sim,e2e,mobile,rerun1,rerun2}.log` | each ends `<step> rc=N`; a later run on the same tip overwrites them; the coordinator reads them with `gate-why.mjs` |
| Scheduled gate | `scripts/run/tip-gate.py [TIP] [--worktree DIR] [--branch [--no-move [--at COMMIT]]]`, run by the coordinator | steps and rules in "Landing and the scheduled gates"; exit 0 green, 1 red, 4 dirty worktree, 6 dirty worktree that has the `--branch` branch, 7 bad `--branch` name, 10 another run holds the lock; writes `state/last-green-tip.txt`, `state/tip-gates.txt`, `mail/tip-<tip9>-failure.md` |
| Landing | `scripts/run/land.py [--note TEXT] [--lock-wait SECONDS]`, run in the agent's worktree | queues, stacks and re-checks the queued branches once (exit 6, 7), takes `state/land.lock` (exit 10), fast-forwards the main checkout (exit 11), moves `tools/` and runs npm ci when the lockfile changed (exit 8), records the landing in `state/merge-history.txt` and commits it in the run repo (exit 9); it never pushes |
| Conflict helpers | `scripts/run/wordmerge.py`, `scripts/run/insmerge.py`, `scripts/dev/union-conflicts.mjs` | the last keeps both sides of list conflicts |
| Ratchet re-measure | `npm run ratchets:measure` (`scripts/ratchets-measure.mjs`) | the coordinator runs it at the start of each scheduled gate |
| Strict-pin guard | `npm run principles:check` (`scripts/check-principles.mjs`) | |
| Ratchet limits | `config/ratchet-policy.json` and the pin files it names | |
| Old layout | `~/.grok`, and `archive/` in the run dir | read only |

### Gates, tests and tools

| Part | Path | Notes |
| --- | --- | --- |
| Commit hook | tracked source `scripts/git-hooks/commit_msg.py`, one hook for macOS, Linux and Windows; installed copy `.git/hooks/commit-msg` in the main repo (shared by every worktree; the owner installs it with `python3 scripts/dev/install_commit_hook.py`, which keeps the old one as `commit-msg.pre-<date>`) | It runs the gate on a snapshot of the staged tree in `poutine-run/gate-wt/`. On `fix/review-findings`, `item/*` and `side/*`, a commit with `Plan-Item: <id>` (letters, digits, `.`, `-`) and no `Plan-Item-Done` gets the quick gate; Done commits, manual commits, `batch/*`, other branches and merges or rebases in progress get the full commit gate. `.git/hooks/pre-commit` is a no-op. Tested by `scripts/git-hooks/commit-msg.test.mjs` |
| Commit and batch gate | `scripts/gate.mjs` (`npm run gate`) | `-- --related <files>` while iterating; `POUTINE_GATE_FULL=1` for a scheduled gate |
| Fail-fast stage of the commit gate | `scripts/lib/failFast.mjs` (run by `scripts/gate.mjs`) | the one declared list of the cheap checks and the guard and snapshot tests every commit gate runs first, each with its fix; add a cheap guard there, never a separate pre-commit step |
| Commit-gate slots | `scripts/dev/gate-slots.mjs` | `POUTINE_GATE_SLOTS`, default 3; lock files in `<tmpdir>/poutine-gate-slots/` |
| Trailer guard | `scripts/dev/plan-trailers.mjs` | used by the gate's fail-fast stage |
| Timing wait, no retry | `scripts/lib/timingTests.mjs` | no retry log; flakes are mailed |
| Codemods | `scripts/dev/codemods/<id>.mjs` | one script per mechanical change, named in its commit body |
| Gate pass cache | `node_modules/.cache/poutine-gate` in each worktree | |
| Slow-test list | `scripts/lib/slowTests.mjs` | |
| Heavy-run slots | `scripts/heavy-run.sh` | `POUTINE_HEAVY_SLOTS`, default 5; `POUTINE_HEAVY_SIMULATOR_SLOTS`, default 2 (at most that many simulator builds at once, each also holding a windowless slot); `--window-heavy` for Playwright and Electron |
| Swift tests | `scripts/run-swift-tests.mjs` (`npm run swift:test`) | runs SwiftLint first |
| Guard proof | `scripts/mutation-check.mjs` | plants a violation and expects the tests to fail |
| Mutation testing | `scripts/mutation-test.mjs`, `stryker.config.mjs` (`npm run test:mutation`) | |
| Symbol lookups | `scripts/dev/tsrefs.mjs`, `scripts/dev/swiftrefs.mjs` | the daemons share `scripts/dev/daemon-lib.mjs` |
| Gate summary | `scripts/dev/gate-why.mjs [worktree]` | |
| Waits | `scripts/dev/wait-for.sh` | |
| Wait-loop and deny guard | `scripts/dev/wait-loop-guard.mjs` and `scripts/dev/deny-guard.mjs` | the logic, with one hook entry in `.claude/settings.json` that both harnesses load (Grok through `hooks = true` in `~/.grok/config.toml`); the guard answers in each harness's own shape |
| Run-state location | `POUTINE_RUN_DIR`, default `poutine-run` beside the main checkout | read by every run script and by the agent definitions |
| Harness proofs | `scripts/dev/harness-proof.mjs` (`claude-rules` for Claude Code, the `grok-*` checks for a Grok session); `docs/switching-harness.md` has the Grok config keys and folder trust | A new machine still runs these checks |
| OpenCode harness | `docs/opencode-harness.md`, `opencode.json`, `.opencode/` | a separate coordinator session with the same subagent shape. It does not take the live run until the owner cuts over. `scripts/dev/opencode-setup.sh` checks the machine |

The status page is `logs/status.html`. There is no launchd status agent: macOS blocks background jobs from `~/Documents`.

`scripts/run/pathmap.py` is the map the run's path check reads.

### Claude Code-specific pieces

These need a replacement or a new setting in another harness.

| Piece | Where it lives | What it does now | In another harness |
| --- | --- | --- | --- |
| Launching a task agent | the coordinator's background sub-agent tool, with `scripts/run/launch.py` around each launch | starts a `task-medium` or `task-high` agent. The coordinator does not start a merge agent or `plan-item`. The coordinator is told when the agent ends, and its last message is its report. `launch.py before` checks the coordinator lock and the layout, and `launch.py after` records the agent in `state/active-agents`; when it ends, `launch.py done` moves its row to `state/agents-history.tsv` | start each task as a separate headless run with its own log, working directory, model and effort, and call `launch.py` around it |
| Messages between agents | built in | the coordinator sends tips, "pick up the gate commits now" and "rebase now" to running agents; agents report their landings in their final result | the coordinator must be able to message a running agent, and the agents the coordinator. Without that, task agents write to files in `mail/` in the run dir |
| Agent definitions | `.claude/agents/task-medium.md`, and `task-high.md` in the repo for Claude Code (Sonnet medium, Opus high); `.grok/agents/` for Grok; `.opencode/agents/` for OpenCode. The user-level `~/.claude/agents/plan-item.md` is the plan-item stand-in | shell, read, edit and write tools only; no sub-agents; each points at its rules file in the run dir (`rules/task-rules.md`) and, in Claude Code, tells the agent to `cd` into its slot on every command, because the Agent tool has no working directory. The coordinator picks the definition (and so the model and effort) per launch | define an agent or profile with the same small tool set |
| Timers | the coordinator session | runs `scripts/run/efficiency-loop.py` every 10 minutes under the session monitor. The script prints `SEAT <count> START <id>`, DROPPED and NUDGE lines and is silent otherwise. A START line names the next unit and the coordinator launches it in that turn. The status page is also rebuilt on status changes | a `monitor` whose command is that script (see "Handing the run to a Grok coordinator"), not a scheduled model |
| Hook | one `PreToolUse` entry in `.claude/settings.json`, `python3 scripts/dev/wait-loop-guard.py`, which starts `scripts/dev/wait-loop-guard.mjs` and the deny rules of `scripts/dev/deny-guard.mjs` | runs before every shell, edit and write call. It reads the command from `tool_input.command` (Claude Code) or `toolInput.command` (Grok) on stdin. It refuses with exit code 2 and the reason on stderr for Claude Code, and with `{"decision":"deny"}` on stdout for Grok; bad input allows. The deny rules are the ones in "Lookups, daemons and waits" | Grok loads the same entry. Another harness registers the script as a hook that runs before tool calls, and wraps it if it sends another shape |
| Status page and monitor inputs | `scripts/run/plan-status.py`, `scripts/run/agent-efficiency.py` | read each agent's harness, model, effort and log from its `state/active-agents` row (finished agents from `state/agents-history.tsv`), and its transcript from `logs/agents/` | record the new harness in the row's harness column and give the monitor a parser for its log format |
| Owner's global rules | `~/.claude/CLAUDE.md` | empty. Poutine rules are in `AGENTS.md` and `rules/` | nothing to copy |
| Saved memory | the Claude project memory directory for this checkout | only a pointer to `AGENTS.md` and `rules/`; the old preference files are in `archive/` | nothing to copy |

### OpenCode

OpenCode is a separate session the owner can type in, with `task-medium`, `task-high`, `task-local`, and `merge` as its subagent definitions. The run does not start a merge agent. OpenCode refuses the lock, the slot worktrees, and the run's state, mail, and logs until the owner cuts over. The models, the guard, and the cutover switch are `docs/opencode-harness.md`.
