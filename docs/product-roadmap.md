# Product Roadmap

The feature work that is still open. Shipped work is described in
[user-guide.md](user-guide.md), [technical-guide.md](technical-guide.md) and the
design docs [README.md](README.md) indexes; it is not listed here. Work decided
against is not listed either.

This roadmap is the only cross-feature requirements list. The requirements for
each feature otherwise live in its design doc.

## Principles

The canonical summary of the architecture principles, including these product ones, is [technical-guide.md#architecture-principles](technical-guide.md#architecture-principles).

- **Free and self-hosted only.** No paid SaaS, no paid support tiers. When a
  category has a free/OSS option (Ollama, whisper.cpp/MLX), that is the choice.
  Direct LLM API usage (Anthropic and Azure keys today) is pay-per-token
  infrastructure, not SaaS, and is fine.
- Everything user-visible is a vault object (TOML/MD in git) unless there is a
  hard reason otherwise; app-local state stays out of the vault.
- Android is deferred. Windows desktop support is in progress. The Linux port is in progress on top of it. New code stays Windows-ready (`AGENTS.md`).

## Order of Work

**On a Mac, first:** [mac-followups.md](mac-followups.md) lists changes made on Linux that have never run on a Mac, and fixes only a Mac can make.

| Work | Theme | Notes |
|---|---|---|
| Move the index and derived state out of the vault | Vault storage | [vault-storage-boundary-plan.md](vault-storage-boundary-plan.md) |
| Graph view | Search & navigation | Backlinks are already indexed |
| Cross-vault drag copy; merged day/calendar view | Multi-vault | [multi-vault-session-design.md](multi-vault-session-design.md) |
| Freeform grid | Tables | [object-table-block-design.md](object-table-block-design.md) |
| Bedrock provider | LLM backends | |
| Extraction quality loop | Capture | Ongoing |
| In-app dialogs instead of native boxes | Dialogs | |
| iPad key commands after a relaunch | iPad | Partly done |
| Merged search | Search & navigation | Paused |
| Performance and capacity tests | Quality | Paused; after merged search |
| Linux and Windows desktop | Desktop ports | Windows in progress (pause lifted 2026-11-15). Linux owners exist. On Ubuntu 26.04 x86_64 the debug `PoutineGitRemote` (Swift 6.4.2, OpenSSL) completed two throwaway-vault rounds that each fetched and pushed, with each `main` matching the bare remote, `scripts/linux/run_dev.py` twice opened a window that committed a throwaway vault, and Ollama answered a chat completion. The x86_64 CPython lock is the published 20260924 asset (34993852 bytes, sha256 `d0b640eed27fbdd6f5f2bd33444aee53df2c8863f8b2a96f4094717411e3de9c`). [desktop-linux-windows.md](desktop-linux-windows.md) |
| Routines and recurring tasks on Linux | Desktop ports | Parked 2026-11-26. `canRunRoutines` is false on Linux. The scheduler is the app's own (`src/services/routineService.ts`), not the system's, so it runs only while the app is open. To do: turn the row on; let "Runs on" know a Linux device (`src/domain/deviceAssignment.ts` knows Mac and iOS only); decide how a Mac learns of a Linux machine, which does not pair over the LAN; hide or reword "Run on Mac now"; run the two macOS-only Electron specs on Linux |
| Android capture, LAN sync, stylus | Android | Deferred |

## Vault storage — move derived state out of the vault

The SQLite index, logs and diagnostics still live in the vault under
`.poutine/`. Move them, keyed by `vaultId`, under Application Support, per
[vault-storage-boundary-plan.md](vault-storage-boundary-plan.md). Not started.

## Multi-vault — the two primary-vault-only pieces

A window can mount several vaults, but two things stay primary-vault only
([multi-vault-session-design.md](multi-vault-session-design.md)):

- dragging an object from one vault into another does not copy it;
- the day and calendar views show only the primary vault.

## LLM backends — Bedrock

A `bedrock` provider kind is not built. `ProviderKind` (`src/domain/types.ts`)
has `openai`, `openaiCompatible`, `ollama`, `mlx`, `anthropic`, `azure`,
`claude-code` and `agent`.

## Capture — extraction quality loop

New eval datasets from real transcripts; the task-extraction prompt is
iterated through the eval harness. **Per AGENTS.md, selection logic must not
change without explicit approval.**

## Tasks & object links — the rest of `[[`

- An `@` trigger for object links.
- Create-option rows in the `[[` list.

## Dialogs — in-app instead of native boxes

Confirmations and errors still use native boxes in places (`dialog.showMessageBox`
and `dialog.showErrorBox` in `electron/main.ts` and `electron/appIpc.ts`, and
`UIAlertController` in the iOS paper plugin). Requirements:

- One in-app confirm dialog host that tests can answer, with one source for its
  labels and defaults.
- Desktop destructive confirms, the cloud-folder and MCP save and sign-in
  questions, and the cloud deletion question are in-app; with no window open,
  the deletion question waits as "Ask Later".
- Quick Entry and Send to Inbox errors show as in-app notices or OS
  notifications.
- The iOS "newer build" paper warning is an app notice.
- A lint rule refuses new native message boxes and iOS alerts outside an allow list.

## iPad — key commands after a relaunch

Hardware key commands keep working after the app relaunches with restored
state. The test isolation is fixed; the relaunch case itself is not shown fixed.

## Search & navigation — merged search (paused)

Global search, command-K and agent search merge keyword, partial-word and
meaning-based results by rank, and say when meaning search is unavailable.

## Quality — performance and capacity tests (paused)

A long-session memory budget and a 50,000-note search timing test. Starts after
merged search.

## Tables — freeform grid

A spreadsheet-style grid beside the object-table and chart blocks. Not built.
See [object-table-block-design.md](object-table-block-design.md).

## Search & navigation — graph view

A view of the vault as a graph of objects and their links. Not built (no graph
component exists); backlinks are already indexed in the read-model.

## Desktop ports — Linux and Windows

**Status: Windows in progress; the Linux app has been started on Ubuntu 26.04 x86_64** (Windows pause lifted 2026-11-15). The Electron app runs on Linux and on Windows;
iOS stays Apple-only. Each function has one implementation with a Mac, a Linux and
a Windows owner behind it, not a per-OS copy. Three phases: phase 1 prepares that
caller on the Mac and builds neither desktop; phase 2 is boot, window, vault and
local git on Linux and Windows in parallel; phase 3 is the OS integrations. No
installer in the first slice (repo run only), no LAN pairing.

The detailed plan, with the per-feature table, is [desktop-linux-windows.md](desktop-linux-windows.md).

## Android (deliberately last; tablets first, then phones)

**Status: deferred.** A read-mostly tablet MVP exists; don't change or test
Android until it resumes.

Android tablets get the iPad experience (multi-panel layout, stylus drawing);
Android phones get the iPhone navigation-stack experience. The web/React layer
ports nearly for free; the cost is the native layer, which is all Swift:

| iOS native piece | Android equivalent needed |
|---|---|
| `PoutineSyncCore`/`PoutineGitCore` (Swift, Network.framework, git) | Kotlin port, or a portable core (Rust/C++ via JNI, libgit2 + NSD/Bonjour discovery) |
| `PoutineSpeechPlugin` (SpeechAnalyzer / SFSpeechRecognizer) | Android `SpeechRecognizer` or whisper.cpp |
| `PaperEditorViewController` (PencilKit, ~5,000 lines) | Android low-latency ink APIs (`androidx.ink`) — a substantial rewrite |
| Vision HTR + MLX normalization | ML Kit digital-ink/text recognition; no MLX on Android |
| Keychain, share sheet, file protection | Keystore, Android share target, SAF |

Sequence:

1. **Capture parity**: speech plugin, share target.
2. **LAN sync transport** (NSD discovery + the ported core).
3. **Stylus drawing** last — the largest single port.

## Backlog Candidates (not yet committed to)

- **iPhone chat with the user's own API keys**.
- **Due-date notifications**: local notifications on iOS/Mac for due/urgent
  tasks; needs only the read-model and a small native bridge.
- **Daily note / journal kind**: an auto-created per-day note a morning
  schedule can write into; the `date` panel already exists as an anchor.
- **Object templates**: per-kind templates (pre-filled fields/body) for fast
  capture; a `template` flag or kind.
- **Exact guard proofs instead of `it.fails`**: `src/test/tempDirs.test.ts` and
  `electron/testFixtures/socketGuardEachFile.test.ts` pass on any failure, so the socket one
  also passes when the network guard is missing altogether. Run the failing case in a child
  vitest process and assert the exact outcome (the failed test's temp folder is gone; the
  child failed with the guard's refused-dial message).
