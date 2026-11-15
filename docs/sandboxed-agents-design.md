# Sandboxed Agents Design

> **Status: built (slices A1 + A2), macOS only.** OS isolation, runtime
> provisioning, the bridge and whole-vault read tools (A1); direct vault
> writes through the save boundary, one commit per run, the run log, one-click
> revert and unattended runs on the runner device (A2). Open items are under
> "Not done" at the end.

The Poutine Agent is our own agent loop: a Python sidecar running a
Pydantic AI (`pydantic-ai-slim`) tool-calling loop over the user's vault,
exposed to chat as the `agent` provider and to the scheduler as the `sandbox`
action. There is no planner/sub-agent framework (no `deepagents`, LangChain
or LangGraph); the loop is plain Pydantic AI with the tools listed in
`shared/contracts/sandbox-agent-tools.json`.

## Decisions this design implements

- Real OS isolation; **no network at all** inside the sandbox — model calls
  and vault access only through the bridge.
- Agents **read the whole vault** (every object kind), and write directly
  (A2: every run is one logged commit with a one-click revert).
- Agents may run **sandboxed Python** with a fixed preinstalled package set
  (numpy, pandas, matplotlib, python-dateutil + the agent loop); no pip
  installs at run time.
- The Python runtime is **downloaded on first use**, pinned and
  checksum-verified, under app support (under the temp profile in tests and
  `npm run dev:temp`).
- Scheduled/unattended runs have the **same powers** as interactive runs.
- Minimum macOS 26; helpers are signed with the Developer ID.

## D1 — Isolation: a signed helper that applies a deny-by-default Seatbelt profile

**Spike (A1, time-boxed).** Candidates, judged on "run agent-written Python
with no network, only a scratch dir writable, dynamic per-profile paths,
testable in CI on this Mac":

| Option | Result |
|---|---|
| **Signed helper + custom Seatbelt profile (chosen)** | `PoutineSandboxHelper` calls `sandbox_init_with_parameters` (the kernel Sandbox.kext policy App Sandbox and Chromium's renderer sandbox use) with a deny-by-default profile rendered per run, then execs the pinned CPython. Spike: numpy/pandas/matplotlib/pydantic-ai import and plot inside it (~2.4 s cold); every escape probe fails with `EPERM`; startup cost is milliseconds; paths (runtime, scratch, temp profiles) are per run. |
| Helper with the App Sandbox **entitlement** | Rejected. App Sandbox still allows opening URLs/apps through LaunchServices (an exfiltration path: `open https://…?data=`), cannot restrict `exec` to one runtime, grants only static paths via temporary-exception entitlements (the runtime lives in a per-profile dir), and pins the container to `~/Library/Containers/<id>`, which breaks temp profiles in tests. A process already in App Sandbox also cannot apply our stricter profile on top. |
| macOS 26 **Containerization** (lightweight Linux VM) | Rejected for v1. Strongest boundary (separate kernel), but needs a Linux kernel + init image + root filesystem download on top of the Python runtime, the `com.apple.security.virtualization` entitlement, a vsock bridge, a Linux Python build, ~1 s VM boot per run and extra memory per run; the `container` tooling is not installed here, so it could not run in local CI either. Revisit if Seatbelt's private API breaks. |
| `/usr/bin/sandbox-exec` from Electron directly | Same kernel mechanism, but no place to set rlimits, watch memory, reap a process tree or clear the environment before exec; the helper does all of that and can be signed. |

**How a run is launched** (`electron/sandboxBroker.ts` →
`mac/SandboxHelper`):

1. The broker creates a fresh scratch dir under `$TMPDIR`, spawns the helper
   with an **empty environment** and stdio `[stdin, stdout, stderr, bridge]`
   — fd 3 is one end of a socketpair; nothing else is inherited.
2. Helper stage `run` (unconfined monitor) resolves realpaths, validates the
   request (the program must live inside the runtime), and re-execs itself as
   stage `exec-sandboxed` in a new process group with only fds 0–3 and an
   empty environment.
3. Stage `exec-sandboxed` sets rlimits (CPU seconds, file size, open files,
   processes, no core dumps), `chdir`s to scratch, applies the Seatbelt
   profile — exiting 125 if it cannot, so **nothing ever runs unconfined** —
   and execs `python3 -m poutine_sandbox_agent` with exactly the environment
   the broker listed (`sandboxChildEnv`). That list includes this user's
   `__CF_USER_TEXT_ENCODING` (`0x<uid>:…`, validated): CPython links
   CoreFoundation, whose init otherwise looks the user up through a Mach
   service the profile denies and can block forever. The profile still has no
   `mach-lookup` allowance.
4. The monitor enforces the memory limit (sum of `phys_footprint` over the
   run's process tree), the wall-time limit, forwards SIGTERM (SIGKILL after
   3 s), kills everything if the app goes away, reaps stragglers (including
   `setsid` children) when the program exits, and exits with stable codes
   (121 memory, 122 wall time, 123 CPU, 125 setup) the broker maps to clear
   errors.
5. The broker requires the runtime's first output (the sidecar's `init`
   event, or a bridge frame) within 10 s (`sandboxStartupTimeoutMs`).
   Otherwise it stops the run and reports exit 124, "The sandboxed Python
   runtime did not start (macOS blocked it during startup)", instead of
   waiting for the wall-time limit.

**The profile** (`renderSandboxProfile`, `mac/SandboxHelper/Sources/PoutineSandboxHelperCore/SandboxProfile.swift`):
`(deny default)` plus: `dyld-support.sb`; read + map-executable + exec in
the runtime dir; read-only in the sidecar package dir; read/write in the
scratch dir; metadata of those paths' ancestors; `/dev/null|zero|random|urandom`,
`/dev/fd`, zoneinfo, `SystemVersion.plist`; `sysctl-read`; fork, and
signals / process info within the same sandbox. **No** network operation of
any kind (no TCP/UDP/Unix connect, bind or DNS), **no** Mach service lookup
(no LaunchServices, pasteboard or XPC), **no** exec outside the runtime.
Paths are embedded as literals after validation (absolute, normalized, no
quote/backslash/newline, not `/` or a top-level dir, scratch never overlaps
the runtime).

**Signing.** `scripts/build-sandbox-helper.mjs` (run by `sandbox:helper:build`,
`mac:helper:build` — which `mac:helper:ensure` invokes when a helper binary is
missing — and the sandbox test fixture `electron/testFixtures/sandboxTestRuntime.ts`) builds the helper and signs it
with hardened runtime and identifier `app.poutine.sandbox-helper`, picking the
first *Developer ID Application* identity, then *Apple Development*, then
ad-hoc with a warning (`security find-identity` only; no keychain secrets).
Without a Developer ID identity, local builds get the Apple Development
signature; the packaged app ships the helper (and the
`sandbox/poutine_sandbox_agent` sources) via `extraResources`.
Notarization needs an Apple ID (not done).

## D2 — Runtime: pinned standalone CPython + a locked wheel set, provisioned on first enable

`sandbox/runtime-lock.json` (regenerate with `npm run sandbox:runtime:lock`
from `sandbox/runtime-requirements.in`) pins:

| Artifact | Value |
|---|---|
| CPython | 3.13.15, python-build-standalone release `20260924`, `install_only_stripped` |
| arm64 URL | `https://github.com/astral-sh/python-build-standalone/releases/download/20260924/cpython-3.13.15%2B20260924-aarch64-apple-darwin-install_only_stripped.tar.gz` |
| arm64 sha256 | `064afb7c2fc0bbf511d886288adf98696af5105e36c138cdf2c199c0146fcf68` (25.2 MB) |
| x64 URL | `https://github.com/astral-sh/python-build-standalone/releases/download/20260924/cpython-3.13.15%2B20260924-x86_64-apple-darwin-install_only_stripped.tar.gz` |
| x64 sha256 | `327814efd865a0b6a99c149b12a261e9d0ad409183515c745d41bda2d07282e9` (24.9 MB) |
| Packages | 29 wheels from files.pythonhosted.org, each with URL + sha256 per arch: pydantic-ai-slim 2.51.0, numpy 2.5.3, pandas 3.0.6, matplotlib 3.11.2, python-dateutil 2.9.0.post0 and their dependencies (45.5 MB arm64 / 51.3 MB x64) |

`electron/components/pythonRuntime.ts` downloads each artifact over https (streamed,
size-capped, sha256-verified — a mismatch aborts and deletes everything),
extracts CPython with `/usr/bin/tar`, installs the verified wheels **offline**
(`pip install --isolated --no-index --no-deps --only-binary :all: <files>`),
**removes pip** so the set stays fixed, smoke-imports the set, and swaps the
install in as `<userData>/components/python-runtime/<lockId>`, recorded in
`<userData>/components/installed.json` (`lockId` = hash of the lock for this
arch; any lock edit is an update: the new version is staged and verified, swapped
in, then the old one is removed). It is the first component of the component
owner (`electron/components/`): the bytes come from the Generic downloads
(CPython) and PyPI (wheels) sources, Default or a mirror, and are checked against
the same pins either way. An old `<userData>/sandbox-runtime` folder is never
read; it can be deleted. Nothing uses Homebrew, uv or the shell `PATH`.
`userData` is the temp profile under `npm run dev:temp`; tests provision into
`$TMPDIR/poutine-sandbox-test-profile/components` (override with
`POUTINE_SANDBOX_TEST_RUNTIME_DIR`) — never
`~/Library/Application Support/Poutine`.

Install is explicit and one-time: Settings → **Sandboxed Agents** shows the
download size, live progress (download / unpack / install / verify), Cancel,
typed errors (checksum, download, install, unsupported arch) and Remove. An
agent run without the runtime fails with an error pointing there. In the
sandbox the runtime is read-only, so nothing can modify or add packages.

## D3 — Bridge: the only way out of the sandbox

- **Channel:** newline-delimited JSON frames over the socketpair on fd 3
  (`POUTINE_BRIDGE_FD`). No socket file exists and the sandbox needs no
  network permission. Every frame carries a per-run random token
  (`POUTINE_BRIDGE_TOKEN`); frames up to 64 MB; responses are serialized per
  connection. The task spec (prompt, history, tools, protocol version) goes
  in on stdin; stream-json events come out on stdout.
- **One allowlist:** `shared/contracts/sandbox-agent-tools.json` (generated from `sandbox-agent-tools.template.json`: edit the template; the kind lists come from `[sandbox]` in `kinds/*.kind.toml`) lists every
  tool with its access class (`read` / `write` / `compute`), where it runs
  (`bridge` / `sidecar`), description and JSON schema, plus the internal
  `bridgeMethods` `run_model`, `emit_progress` and `store_source`. The broker accepts exactly the
  bridge tools + internal methods (`src/services/sandboxAgentTools.ts`); the
  host sends the tool definitions in the task spec and the Python agent builds
  its model-visible tools from them, refusing sidecar tools it does not
  implement. Parity tests on both sides (`src/services/sandboxAgentTools.test.ts`,
  `sandbox/tests/test_tools.py`) fail if TS dispatch, the manifest and the
  Python implementations drift. The protocol version is checked at start.
- **Read tools (whole vault):** `search_vault` (read-model global search over
  every kind, chats included), `list_objects` (read-model list query per
  kind, paged), `read_object` (any kind, by id, O(1) id map — no vault scan),
  `current_date` (local date + time zone), and the
  `query_*` / `query_day` workspace query tools.
- **Model calls:** `run_model` is ONE model turn with native tool calling
  (`runModelToolTurn` in `src/services/ai.ts`, provider mapping in
  `src/services/aiToolTurn.ts` for Anthropic, OpenAI, an OpenAI-compatible endpoint, or Azure, Ollama
  and MLX via its OpenAI-compatible `mlx_lm` server). Tool calls are returned to the sidecar, never run in the
  app, and tool_use/tool_result pairing is preserved. API keys stay in the
  main-process relay; calls are traced like any other model call. The
  sidecar's model hint can only select among the user's configured models.
- **Abort and long runs:** bridge calls have no per-call timeout (long model
  turns are legitimate; the run's wall-time limit bounds them). Each call
  gets an AbortSignal tied to its run; when the run ends (exit, abort,
  timeout, window closed) main sends `agent:bridge-cancel` and the renderer
  aborts in-flight model calls; calls for ended runs are refused. Runs are
  registered synchronously, so an abort right after start works; aborts
  escalate SIGTERM → SIGKILL; a chat consumer that stops early aborts the run.
  A child still running 5 s after its abort is SIGKILLed with its process
  groups (`killRunProcessGroups`, electron/processSupervisor.ts): the child
  starts in a session and group of its own, and its group and every group
  below it (the Seatbelt monitor's confined group) are killed by group id,
  nothing outside them; its run is logged `aborted` with the reason `did not
  stop`. A SIGKILLed child that never closes (a descendant holds its stdout)
  ends its run 2 s later anyway, so its claimed paths and its vault's sync
  hold are released. Removing the Python runtime (Settings -> Components)
  aborts every run with the reason `runtime removed`.

## D4 — The agent loop

The sidecar's Pydantic AI loop is the only agent loop. `run_python` (a
`sidecar` tool) runs agent-written code as a child of the sidecar — so it
inherits the same sandbox and limits — in a per-run `work/` dir that persists
across calls, returning exit code, truncated stdout/stderr and the files it
wrote (bridge credentials are stripped from its environment and the bridge fd
is not inherited). Multi-turn chats send the conversation every turn (newest
turns first within a 400k-character budget) as `history`, which becomes
Pydantic AI `message_history`; the agent keeps no session and does not write the chat's coding-agent session slot.

## D5 — Chat and scheduler

`ProviderKind` (`src/domain/types.ts`) includes `agent`; `streamModel` dispatches it to
`src/services/aiAgent.ts`, which maps the stream-json events with the Claude
Code CLI parser. Chat runs start in the window's vault (the bridge hook sets
it; main accepts only a trusted vault root) with trigger `chat`. The
scheduler's `sandbox` action calls `runSandboxAgent` with trigger `schedule`,
the schedule id and its name as the agent name — the same tools, quota and
powers as chat. Which device runs it follows the U3 model:
the schedule's "Runs on" device only, and on that device the device-local
lease lets exactly one of its windows run it
(`electron/agentRunRoutine.test.ts`: two windows → one run, one set of
writes, one commit; another device → nothing). A scheduled run that fails —
including one that cannot launch (no runtime, no helper) — is logged as
failed and raises a system notification that opens Settings.

## D6 — Writes, one commit per run, run log, revert (A2)

**Write tools** (manifest v3): `create_object` (create-if-absent: the app
assigns id and timestamps and never overwrites an existing file),
`patch_object` (only the passed fields change; unknown fields on disk are
kept) — both limited to person, project, task, note, transcript, paper,
source and report — `delete_object` (those kinds; assets go
with the object), `append_note`, and
the sidecar tool `attach_file` (it stores a source), which reads a regular file inside the
run_python working directory (no `..`, absolute paths or symlinks resolving
elsewhere; 50 MB cap (maxSourceBytes)) and sends its bytes over the internal
`store_source` method. The app never reads the scratch dir itself, so a
hostile symlink cannot make it read host files. All of them run in the
renderer through the same save boundary as user edits
(`saveObjectThroughBoundary` in `src/services/vaultSaveBoundary.ts`: compare-before-write with three-way merge or a
conflict-inbox entry, unknown-field preservation); schedules, settings and
chats stay read-only to agents; the per-run write quota (50) still applies.

**One commit per run.** Before each write the bridge claims the
vault-relative paths it will touch (`agent:claim-paths`). Main
(`electron/agentRunRecorder.ts`) flushes the vault's pending autocommits (a
user edit that predates the claim keeps its own commit), records HEAD as the
path's **base**, and from then on its autocommit and periodic snapshot skip
held paths. When the sidecar exits, the window finishes the run once its
in-flight writes have settled (`agent:finish-run`; a 30 s grace timer
finishes it if the window never reports back). Closing the window that
started the run finishes it at once in main: a running sidecar is aborted
and the run finishes when it exits, logged `aborted` with the reason
`window closed`; a run that already exited finishes as it ended. The recorder commits the held paths —
partial writes of a failed or aborted run included, so they can be reverted
too — as ONE commit through the autocommit queue and the repo write lock:

    agent: <agent name> · run <run id> · <chat|schedule>

    Poutine-Agent: <agent name>
    Poutine-Agent-Run: <run id>
    Poutine-Agent-Trigger: <chat|schedule>
    Poutine-Agent-Schedule: <schedule id>          (scheduled runs)
    Poutine-Agent-Base: <revision|none> <path>     (one per claimed path)
    Poutine-Agent-Wrote: <blob|none> <path>        (the blob the agent's own last write left, per file, files of a claimed folder included)

**Sync hold.** The LAN / remote sync helper commits every dirty file and
force-checks-out merges when it syncs, so a run's first claim also puts the
run in the vault's sync hold: main writes `.git/poutine-agent-run-hold.json`
(run id + expiry; never committed or synced) under the shared repo write
lock (writer: `electron/agentRunHold.ts`), and every helper step that commits
or merges the working tree (`LibGit2VaultRepository.commitLocalChanges` /
`mergeImportedDeviceBranch` / `commitResolvedMerge`, checked by
`swift/PoutineGitCore/Sources/PoutineGitCore/AgentRunHold.swift`) refuses
with an "agent run in progress" sync error while a listed run is unexpired — active,
passive, background and remote-relay syncs alike. A sync that already held
the lock finishes before the hold is written. When the run's commit lands the
run leaves the hold, the helper's local-commit watch pushes, and deferred
peers sync on their next attempt. The hold expires after 35 min (the 30 min
wall-time limit + 5); if a run is still holding files then, it is committed
as it is, logged as such (`holdTimedOut`) and its later writes are refused.
Quitting the app stops every run (`app quit`) and finishes it inside the
quit's 12 s shutdown deadline (the `sandbox-agent-runs` step, after the
renderer flush): its claimed writes become its commit and it is logged
`aborted` with that reason. A run the deadline cuts off stays in the hold with
the reason (one that claimed nothing is listed already expired, so it holds no
sync), and the next launch's recovery logs it once as `aborted` with it. A run
whose process died without releasing it (kill -9, crash, power loss) is
abandoned when main next opens the vault: its hold entry goes, it is logged
once as an error (with its commit if that had landed), and the files it wrote are committed by the snapshot as
ordinary edits. The hold survives sleep: its timer, like the run, stops while
the Mac sleeps, so on `suspend` main republishes it with a 12 h cushion and on
`resume` with what the timer has left. Format and cases:
`shared/contracts/agent-run-hold/cases.json` (asserted by the TS and Swift
tests). The per-path bases stay as a backstop: the run's changes are every
file under a claimed path whose content at the run commit differs from its
base, and revert restores each file from its own base.

**Run log.** Each finished run appends one JSON line to
`<vault>/.poutine/agent-runs.jsonl` (device-local, not synced — the commit is
what syncs): run id, agent, trigger, schedule, prompt, start/end, duration,
status (ok / error / aborted) and error, final answer, the models that served
`run_model`, tool calls (from the stream-json events), files changed and the
commit (format: `src/domain/agentRunLog.ts`). The file is owner-only (0600), and each
line is stored with credentials scrubbed from the prompt, answer, errors and tool inputs
(`redactedAgentRunLogEntry`, `redactSecrets` from the log-redaction owner); the run id,
commit and files a revert reads are kept as they are. Settings → Sandboxed Agents →
**Agent runs** shows it
(`AgentRunLogSettings`) and refreshes when main broadcasts a new entry.

**Revert this run** (run log and History): `electron/agentRunGit.ts`
restores every changed file byte-identically from its base with git
(`checkout <base> -- …`; files the run created are removed) and records one
`revert: agent run <id>` commit (with a `Reverts: <revision>` trailer). It is conflict-safe: if any of those files
differs from the run commit's content now (a later commit or an uncommitted
edit), nothing is changed and the conflicting paths are reported. A revert
while another run holds one of the files is refused as busy.

Only a run this device recorded is reverted (FR85): the run id AND its commit
must be in this device's run log (`.poutine/agent-runs.jsonl`, never synced),
so a commit whose subject merely looks like `agent: <name> · run <id> · …`
(from sync, a peer device, a coding-agent CLI or by hand) is refused with
`not-recorded` and the tree is left as it was. A file whose run-commit blob is not
the `Poutine-Agent-Wrote` blob was edited by the user while the run held it
(the run commit took their typing): the revert refuses it as a conflict, so
the typing is never lost (FR87). The blob comes from the agent's write job
itself: the run's bridge tags every write it makes (saves, patches, deletes,
attachment assets) with the run id through the save boundary
(`VaultWriteAttribution`, carried by `vault:queueTextWrite`, `vault:writeBinaryFile`
and `vault:deleteFile` onto the queue op), and a write-queue job carrying the
run's id, from the run's window, to a path the run claimed is the agent's; main
reads the file inside that job (`agentRunServices.queueChanged` from the queue's
change event) and hashes it as `git add` would (`git hash-object --path`, so the
vault's own `core.autocrlf` or `core.eol` gives the committed blob id). A user
edit is never tagged, so it is never taken for the agent's, whenever it lands
and from whichever window. The `Poutine-Agent-Base`
trailers are never trusted alone: a path is touched only when the commit's own
`git diff-tree` changed it or the run log recorded it for that run at commit
time (a LAN sync can commit some of a run's files under its own commit), and a
file is removed only when the run created it. The confirm comes from a dry run
(`agentRevertRun(root, revision, { dryRun: true })`): the author, how many
files the run changed, created and deleted, every file by name and the
deletions spelled out (`agentRunRevertConfirm`). A revert can itself be undone
(FR86): **Undo this revert** on a `revert: agent run` commit in History puts
every file it changed back as the run left them, as one
`restore: agent run <id>` commit (`Undoes: <revision>`), which offers nothing
further.

## What the sandbox enforces (and the test that proves it)

| Property | Mechanism | Test |
|---|---|---|
| No reads of `~`, app data, the vault, or anything outside scratch/runtime/sidecar dir | Seatbelt deny-default file rules | `electron/sandboxEscape.test.ts` (list/read home, repo file, Application Support, a temp vault, an outside file) |
| No writes outside scratch (runtime included) | Seatbelt | escape test (outside dir, `/private/tmp`, home, runtime) + files absent afterwards |
| No network at all | Seatbelt (no `network*` allowed) | escape test: TCP loopback + internet, UDP, Unix socket, DNS, listen; test servers saw zero connections |
| No host environment | empty helper env; `sandboxChildEnv` built from constants | escape test: exact env key list, API-key canary absent; `sandboxBroker.test.ts` |
| No processes outside the sandbox | Seatbelt exec only inside the runtime; children inherit the profile; no Mach lookups | escape test: `/bin/sh`, `/usr/bin/true`, `osascript`, `launchctl` blocked; a child Python still cannot read `~` |
| CPU / memory / wall time / processes / file size | rlimits + monitor | escape test (memory kill → exit 121 + message); helper spike for CPU/wall; `sandboxBroker.test.ts` (timeouts, output cap) |
| Profile cannot be skipped | helper exits 125 if `sandbox_init` fails; the program must be inside the runtime | `swift test --package-path mac/SandboxHelper` |
| Real sidecar works inside it | — | `electron/sandboxSidecar.test.ts` (tool round-trip; pandas + matplotlib via `run_python`, still confined) |

The escape and real-sidecar tests run in `npm run ci` (unit step; the
Python-side tests run as `npm run test:sandbox:py` in its `python` step) whenever
the helper can be built and the runtime is cached or downloadable; they skip
with a printed reason otherwise (not macOS, offline with no cache,
`POUTINE_SANDBOX_INTEGRATION=0`).

## Threat model

**Assets:** the vault (read by design, written only via the bridge), the
user's other files, credentials (API keys, tokens, SSH agent, keychain),
the network, the machine's availability.

**Adversaries:** prompt injection in vault content or tool results; a model
that emits hostile tool calls or hostile `run_python` code; a compromised or
typosquatted Python package; a local process trying to drive the bridge.

**What holds:**

- *Exfiltration over the network* is blocked at the kernel for the sidecar
  and everything it spawns: no socket can be opened, DNS cannot resolve, no
  URL can be handed to LaunchServices or another app.
- *Reading beyond the vault tools* (home dir, keys, other apps' data, the
  vault files themselves) is blocked; the vault is reachable only as objects
  through the bridge.
- *Secrets* never enter the process: its environment is built from constants
  (no parent env), provider keys live in the main-process secret store and
  are added by the provider relay outside the sandbox.
- *Compromised packages* get exactly what agent code gets: the bridge's
  tool surface, a scratch dir, bounded CPU/memory/time. Packages are pinned by
  sha256, installed offline, and the runtime is read-only at run time.
- *Stray local processes* cannot reach the bridge: it is an anonymous
  socketpair held only by the helper's process tree, and frames need the
  per-run token.
- *Model spend* is bounded: the sidecar can only choose among configured
  models, and ended/aborted runs abort their in-flight calls.
- *Runaway runs* are bounded by rlimits, the memory/wall monitor, the output
  cap and the per-run write quota; the scratch dir is deleted after every run.

**Residual risks:**

- *The model channel.* Everything the agent reads can be sent to the model
  provider the user chose; a prompt-injected agent can put vault data into a
  model request. Choose a local model (Ollama/MLX) for sensitive vaults.
- *Vault writes as a channel*: an agent can write vault data into objects
  that sync. Mitigated by the per-run commit, run log and revert.
- *Edits to a file while an agent holds it*: a user edit to a file the
  running agent already wrote lands in the run's commit (and a revert of the
  run would undo it); edits to other files keep their own commits.
- *Seatbelt is a private API.* Apple uses it for its own and third-party
  sandboxes (Chromium, Firefox, Bazel), but the SBPL language is
  undocumented. If `sandbox_init` stops working the helper fails closed (exit
  125); the escape tests catch a profile that silently stops denying.
  Containerization is the fallback plan.
- *Kernel/shared-OS attacks* (a sandbox escape exploit) are out of scope for
  a same-kernel sandbox; the VM option is the upgrade path.
- *Daemonized stragglers* that escape both the process group and the tree
  (double fork + reparent before the first monitor poll) are still confined
  by the profile and their own CPU rlimit, but may outlive the run until the
  CPU limit kills them.

## Components

```
mac/SandboxHelper/                         PoutineSandboxHelper (Swift): monitor + confined exec
scripts/build-sandbox-helper.mjs           build + sign (Developer ID > Apple Development > ad-hoc)
sandbox/runtime-lock.json                  pinned CPython + wheels (sha256); scripts/sandbox-runtime-lock.mjs
electron/components/pythonRuntime.ts                 download, verify, offline install, remove pip
electron/sandboxBroker.ts                  launch spec, env, fd-3 bridge server, limits, exit mapping
electron/sandboxAgentHost.ts               run registry, bridge routing, runtime IPC (main.ts wires it)
shared/contracts/sandbox-agent-tools.json  the tool allowlist (TS + Python)
src/services/sandboxAgentTools.ts          manifest loader; bridge allowlist
src/services/sandboxBridge.ts              renderer dispatch: read model, object reads, writes (claim → save boundary), run_model
electron/agentRunRecorder.ts               per-run commit scope (claims, holds, bases), run log entry, failure notification
electron/agentRunGit.ts                    one commit per run; conflict-safe revert from per-path bases
electron/agentRunHold.ts                   .git/poutine-agent-run-hold.json writer (Swift reader: PoutineGitCore AgentRunHold.swift)
electron/agentRunServices.ts               main wiring: git queue + repo lock, run-log file, revert/run-log IPC
src/domain/agentRunCommit.ts               run commit message format + parsers (shared by main and renderer)
src/domain/agentRunLog.ts                  run log entry format (.poutine/agent-runs.jsonl)
src/components/AgentRunLogSettings.tsx     Settings → Sandboxed Agents → Agent runs (run log, Revert this run)
src/services/aiToolTurn.ts + ai.ts         single native-tool model turn per provider
src/app/useSandboxAgentBridge.ts           per-run handlers + abort wiring in the renderer
src/services/aiAgent.ts                    chat provider: history, stream-json → AiResponse
src/components/AgentRuntimeSettings.tsx    Settings → Sandboxed Agents
sandbox/poutine_sandbox_agent/             runner, bridge client, agent (pydantic-ai), tools (run_python)
```

## Not done

- Notarization of the signed helper and a Developer ID signature — owner.
- Containerization isolation — deferred per D1; revisit if Seatbelt breaks.
