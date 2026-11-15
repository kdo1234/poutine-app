> **Status:** paths, symbols and plugin lists checked against the
> code. The app is a Capacitor shell; sections such as Data Safety, iPad
> Performance and System Integration still mix shipped behaviour with
> intended direction.

# Poutine iPad and iPhone Architecture

This is the native mobile infrastructure for Poutine on iOS/iPadOS 26.5.

## Shape

The iOS app is a Capacitor shell (`ios/App/App/App.xcodeproj`, built with
`npm run mobile:run` / `mobile:sync`, see `AGENTS.md`), not a native SwiftUI
app. Native code lives in Swift packages:

- `ios/PoutinePlugins`: the Capacitor plugins (see "Application Shell Architecture").
- `ios/PoutineMobileCore`: mobile runtime (vault bootstrap, MLX, the paper
  model) plus the `PoutineCapture` outbox and `PoutineWatchHandoff` libraries.
- `ios/PoutineSpeechCore`: speech and `PoutineFoundationModels`, shared with the Mac helper.
- `ios/PoutineListeningCore`: the Learn listening player state machine and Watch messages.
- `ios/PoutineWatchCore`: the watchOS-safe capture outbox and transfer.
- `swift/PoutineSyncCore`: sync coordinator, pairing, LAN transport, logging.
- `swift/PoutineGitCore`: the libgit2 repository adapter.

App extensions and the Watch app: `ios/ShareExtension`, `ios/SafariExtension`,
`ios/PoutineWidgets`, `ios/CaptureIntents`, `ios/WatchQuickCapture`.

- The Chrome extension flow is Mac/desktop-only. On iOS, the bundled Safari
  extension hands URL, selected text and page metadata to the app through the
  capture outbox (see "Mobile Safari Extension").
- Electron APIs do not exist on iOS. File system, Git, notifications, menus, clipboard, windowing, and any local-server behavior must go through native Swift adapters.
- Alerts use `UNUserNotificationCenter.requestAuthorization`.
- On-device models use MLX Swift or Apple Foundation Models (`apple-fm`); a paired Mac can also share its Ollama models once its owner turns sharing on: the phone reaches them only through the encrypted, signed LAN relay (`PoutineLanSync.ollamaRequest`, decision 8), and the Mac's Ollama stays on 127.0.0.1. There is no on-device Ollama.
- Paper documents (`paper` kind) are digital paper designed for Apple Pencil input and handwriting recognition; only iPad edits ink.

## App Store Feasibility

iOS cannot rely on the desktop helper-process shape. Native mobile code must not
start arbitrary background daemons, require Electron APIs, or assume a local
Poutine server is available for other processes to call. Browser clipping,
notifications, file writes, Git, clipboard, menus, model inference, and sync all
go through native app, extension, or infrastructure APIs.

MLX models are user-managed assets. The app must disclose model storage before
download, let the user cancel a download, let the user delete installed models,
and avoid silently installing the full model catalog on first launch. Catalog
models are available to download; they are not all preinstalled by default.

## Shared Behavior

Do not build a separate app that merely resembles Poutine. The object model,
vault serialization, IDs, search/index rules, sync planning, prompt templates,
and conflict rules should be shared Swift/TypeScript specs or generated from a
single source wherever possible. Add adapter-level tests for these shared rules
so desktop and mobile stay behaviorally aligned.

The shared domain boundary is the rule layer, not the UI layer. These rules must
stay shared between Mac and mobile implementations:

- object schemas
- serialization/deserialization
- ID generation
- date policy and deterministic due-date extraction
- search indexing rules
- sync planning
- conflict resolution
- prompt construction

React, Electron adapters, native iOS adapters, MDXEditor, future native editors,
and future page editing surfaces are platform-specific implementation
boundaries.

## Local Source Of Truth

Each device keeps a full local vault Git repository:

- `task/`, `person/`, `project/`, `note/`, `transcript/`, `chat/`, and note assets are authoritative.
- `paper/` stores paper TOML files (top-level metadata and row array tables) beside their ink sidecars.
- Index logs, sync temp files, warmup/cache files, and diagnostics are derived local state and are rebuilt or regenerated locally. The derived index is not in the vault: the app's one device index (`Library/Application Support/index-v<N>.sqlite`, with `usage-v<N>.sqlite` and `embeddings.sqlite`) holds every vault ("Device Index Owner").
- App logs remain optional debug/UI evidence and are not sync source material.

SQLite must never be treated as sync source of truth.

Mobile diagnostics must follow the shared Poutine logging policy from the technical guide. Mobile TypeScript uses `src/services/logger.ts` and runtime diagnostics. Native Swift adapters use `PoutineNativeLogger` from `PoutineSyncCore`, with `OSLog.Logger` hidden behind that boundary. Native code must log typed events with redacted details, never raw vault content, transcripts, prompts, model responses, clipboard text, secrets, full paths, or URLs with query strings. App-owned Swift runtime code must not invent unbounded `print`, `NSLog`, `debugPrint`, `dump`, `os_log`, or direct `Logger` output; helper stdout/stderr exceptions are limited to documented protocol and CLI channels.

On first launch, the mobile app creates a default local vault automatically in
the app sandbox. Bootstrap must:

1. Create required folders: `tasks`, `notes`, `note/assets`, `projects`,
   `people`, `chats`, `transcripts`, `paper`, `settings`, and `.poutine`
   (`MobileVaultBootstrap.requiredDirectories`).
2. Write default settings.
3. Initialize the vault as a Git repo through the native libgit2 adapter.
4. Commit the initial vault to `main`.
5. No index step: the process's `DeviceIndexOwner` builds or catches the vault up when it first opens it, in its own file outside the vault.
6. Return a ready runtime state for a future app or extension surface.

If bootstrap fails, native infrastructure must return a typed setup error with
enough diagnostics for a future surface to present retry/export affordances.
Users should never land in a dead app because no vault exists. Importing an
existing vault, syncing from another device, choosing a different vault, and
exporting/opening in Files are later flows layered on top of this default local
vault.

If a test build intentionally injects an unavailable Git driver, bootstrap still
creates the local vault folders, settings, derived index marker, and bootstrap
marker so the app is usable. It also writes `.poutine/git-unavailable.json` and
surfaces Git sync as unavailable for that build. The shipping app target should
not use that degraded path.

The default vault lives inside the iOS app sandbox. The user can also mount
folders from outside the container through Files (M2); these open with
security-scoped access and are remembered as bookmarks in Application
Support, and a stale bookmark asks the user to pick the folder again. Mobile
file writes must be atomic because iOS can suspend the app during background
work. "Open in Files", backups, import, and export belong behind the mobile
file-system adapter rather than direct path access from UI code.

## Multi-Vault (M1/M2)

One app session can mount several vaults beside a primary. Each mounted vault
has its own runtime (index, watcher, sync engine), and events are routed by
vault id. Mount, unmount, and bring-forward live in Settings → Mounted vaults
on iPhone and iPad. Merged lists, search, and the palette show every mounted
vault with per-vault badges and a vault filter; Load more pages past the
initial 250-row cursor batch. Opening another vault's object makes that vault
the session's primary; after a relaunch the native primary returns and the
rest remount from the saved `vaultIds`. Quick capture and share ask for the
destination vault when more than one is mounted. Folders outside the
container are remembered as security-scoped bookmarks
(`MountedFolderBookmarkStore`). Each mounted vault keeps its own sync-conflict
inbox: every `PoutineSync` call (`getSyncHealth`, `listConflicts`, the resolve,
promote and discard calls) names its vault with `root`, which
`ConflictVaultAddress` (`ios/PoutineMobileCore`) resolves to the primary or a
mounted vault (any other root, or none, is refused); the call then runs on that
vault's inbox, repository and write queue, and the resolved objects are
re-indexed in that vault (`VaultConflictResolution.indexChanges`). So a mounted
vault's engine, whose automatic syncs wait on its own empty inbox, is unblocked
once its conflicts are resolved. The Sync panel lists the inbox of every mounted
vault. Details and tests: `docs/multi-vault-session-design.md`.

Every vault advertises the sync protocol's one `repoId` (a peer refuses any
other), so the repo id tells no two vaults apart; the vault gate is the stamped
`vaultId`. A mounted vault's LAN engine never runs without one
(`LanSyncVaultScope.mountedEngineVaultId`), so an unstamped vault cannot pass
the repo-id gate and adopt or pull another vault; only the primary may sync
unstamped (a new device joins the paired vault by adopting its id). The device
has one id for every reader (pairing, commits, the web layer's device info:
`MobileDeviceIdentity`): the stored id, else the identifier for vendor, stored;
before the first unlock a process-stable id that is never stored.

## Data Safety

Mobile vault reliability should be boring and explicit:

- Every object and asset write is atomic.
- Migrations create a backup before changing vault data.
- Schema migrations have tests.
- Asset garbage collection has tests.
- A recover-vault flow is available from setup/sync failure states.
- The UI exposes last successful sync, commit, and index times.
- SQLite remains a derived cache, never authoritative data.

Mobile vault writes are coordinated natively as well as in the TypeScript shell: every vault write is a job of the vault's native write queue (see "Write Path" below). During restore, plugin write methods reject new writes until replacement completes.

Restore is treated as a vault replacement, not as a partial UI mutation. `GitRepoArchiveStore` stages restore data, validates archives/unpacked backups, applies generated restore-contract cleanup, removes derived state such as SQLite indexes, clears object directories for fresh restore, and swaps replacement data into place. On startup, the vault plugin recovers interrupted restore directory swaps before normal bootstrap continues.

## Write Path

STORE-9 on iOS: one native write queue per vault root, `VaultWriteQueue`
(`ios/PoutineMobileCore`), is the only path for vault file writes. Jobs run one at a
time, first in first out:

- **File jobs** — `write` (with `expectedRevision`, the contentRevision of the text the
  caller expects on disk, or `createOnly`; both checked inside the job, and a file that
  exists but can't be read is an error, never "absent", READ-2), `writeBinary`, `append`,
  `delete`, `move` and `batch`. Paths go through `VaultPathContainment` (SEC-1); writes are
  atomic and carry the vault's Data Protection class. An atomic write stages its bytes under
  the vault's `.poutine/staging/` (ignored, never synced or indexed), flushes them and
  renames over the target (`VaultStagedWrite`, shared with the capture writer), never
  Foundation's `.atomic` option, whose `<name>.sb-*` sibling a kill -9 left in the object
  folder for the next commit to pick up. The queue sweeps the staging folder when it starts
  (the vault's only writer in the process), so a killed write's leftover goes with it.
- **Commit-class jobs** (`commit` of listed or all dirty paths, `snapshot`, `drain`, `auto`)
  take the in-process repo write lock (SYNC-3) inside the queue: a commit includes every
  write asked for before it and none asked for after it. Every file job adds the paths it
  touched to the queue's **pending set**; when the queue has been idle for 50 ms (or a
  path has waited 2 s) it submits an `auto` commit of that set, so a paper autosave or a
  capture is committed without the web view. Going to the background submits a `drain` on
  every vault (`VaultWriteQueue.drainAll`, inside a background-task assertion), the iOS
  counterpart of the Mac's quit flush. The app attaches the committer
  (`MobileVaultCommits.attachCommitter`) when it builds a vault's runtime or mounts one;
  libgit2 stages the whole tree, so any commit takes every dirty path. A failed commit keeps
  its paths pending until a new path joins.
- **Exclusive jobs** (`sync`, `conflictResolution`, `restore`, `bootstrap`) hold the queue
  and the repo write lock while they write files outside the file-job API (libgit2's
  merge and checkout, a restore's swap, vault bootstrap). Writes asked for meanwhile
  wait; paths still pending when one reaches the head of the queue are committed first, a
  change made while it runs does not join the pending set and a restore empties it.
  `VaultWriteQueueRepoLock` is the `RepoWriteLocking` the LAN engine takes, so an
  active sync, a passive bundle apply and the engine's conflict operations are exclusive
  jobs. A job's body may ask its own queue for more (a sync committing local changes); that
  runs inline instead of waiting for itself.
- A failed job reports its error to its caller; the next job runs.
- Every file job that changed a file reports its paths, in job order, as `PoutineVault`
  `vaultFilesChanged` `{ root, source, jobId, changes: [{ relativePath, event,
  contentHash? }] }`. The web view's own writes come back as `local-native` (already
  indexed, ignored); a native writer's as `external` (paper editors, quick capture) and a
  restored file version's as `git`, which the web view reindexes from the files (STORE-2).
  App-internal runtime files are never reported.

The writers routed through it:

| Writer | Job |
| --- | --- |
| `PoutineVault` writeFile / writeBinaryFile / appendFile / deleteFile / moveFile | file jobs (`local-native`) |
| Paper editors (grid and freeform): PencilKit drawings + ink sidecar + vault format marker | one `batch` job per autosave (`DigitalPaperFileStore.saveInkDocumentMeasured`) |
| Freeform thumbnail, `exportThumbnail`, `createPage` (create-only TOML + sidecar) | file jobs (`external`) |
| Quick capture (`CaptureProcessor` via `QueuedCaptureVaultWriter`) | one `batch` job per capture (`external`), its rules checked inside it |
| `PoutineGit.commitVault`, capture publishing (`MobileVaultCommits`) | commit jobs |
| Everything a file job left pending | `auto` commit when idle; `drain` on backgrounding |
| `PoutineGit.restoreFileVersion` | write job (`git`) |
| `PoutineImage` compress / thumbnail outputs | file jobs |
| LAN sync (active: its commit, bundle import + merge, and result writes; passive apply; preflight commit), Bluetooth passive apply | exclusive `sync` jobs, never held across a network wait (`SyncCoordinator.writeSection`) / commit jobs |
| `PoutineSync` conflict resolve / group / promote / discard | exclusive `conflictResolution` jobs of the vault the call names (`root`) |
| Backup restore and interrupted-restore recovery | exclusive `restore` jobs |
| Vault bootstrap | exclusive `bootstrap` job |

Not vault writes, so not queued: the device index (its owner's writer, outside the
vault), the git-excluded `.poutine/` runtime state (sync state, bundles, markers) and
the device-local diagnostics log (`MobileRuntimeInternalPaths.append`,
refused for any other path), which must never wait behind a sync.

**Out-of-process writers.** No process but the app writes the vault. The Share and
Safari extensions write one capture to the capture outbox in the App Group container
(`CaptureOutbox`) and post the `CaptureSignals.outboxChanged` Darwin notification; the
widget, Controls and App Shortcuts only reference intents the system runs in the app
process (`CaptureIntentActions`); the Watch writes its own outbox and hands captures to
the iPhone app over WatchConnectivity (`WatchCapturePhoneBridge`, in the app), which
stores them in the same outbox. The app drains the outbox through the queue on launch,
foreground, unlock, each new capture and the Darwin notification (`QuickCaptureRuntime`).
`CaptureDirectoryVaultWriter` (a plain writer) is for tests and the
`PoutineCaptureChaosWorker` only. `src/tests/ios-capture-outbox-guard.test.ts` keeps the
extension targets off the vault, and `VaultWriteQueueTests` drains an outbox written by
another `CaptureOutbox` instance through the queue.

`PoutineVault.fileBatch` runs one batch job for a delete operation (`src/app/objectDeleteOperation.ts`).

The contract is shared with the Mac queue: `shared/contracts/vault-write-queue/`
(`protocol.json` rules R1–R11, R9 retired, `cases.json`), run by `VaultWriteQueueContractTests`
(RULE-1). A sync's write sections are exclusive `sync` jobs on both platforms (the case
runs on each): on iOS the LAN sync runs in the app process and takes the job in-process; on
the Mac the sync helper (another process) asks Electron main for each section over its stdio
channel (`queue_hold_request` / `queue_hold_granted` / `queue_hold_release`,
`electron/syncHelperQueueHold.ts`), so on both file jobs wait for the sections, which never
span the head exchange or a bundle transfer. A case may name its `platforms`; the iOS-only
ones cover path containment. A web-view save the queue runs late is
never reported failed: the web coordinator reports it slow and waits for its real outcome
(`src/services/vaultWriteCoordinator.ts`). The renderer's
`expectedRevision` is compared by the Swift `VaultContentRevision`, pinned to
`contentRevision` by `shared/contracts/content-revision/cases.json`.

## Mobile Safari Extension

The mobile app bundles a Safari Web Extension (`ios/SafariExtension`) for
clipping pages on iPhone and iPad. This is not the desktop Chrome install flow.

- Installation/update UX is app-store-style: install/update Poutine, then enable
  the bundled Safari extension in Safari Settings.
- The extension can request constrained access to current URL, page metadata,
  selected text, and screenshots according to iOS Safari extension permissions.
- The extension cannot freely write into the vault filesystem. It must hand clip
  payloads to the containing app/native bridge, which performs validation,
  asset compression, vault writes, Git commits, and index updates.
- Desktop Chrome extension folders, developer-mode loading, and local clip
  server assumptions do not apply to iPad or iPhone.
- Q1: the native handler writes each clip to the capture outbox (below) as a
  web source — the user's note plus the quoted selection as its text — and
  pings the app; the popup only says "Saved" when that write succeeded and
  otherwise keeps the clip and retries it with the next one.

## Quick Capture (Q1)

Owner priority: one press of the Action button, a Control Center / Lock
Screen control, a Home Screen widget or the in-app capture button starts a
voice (or typed) capture quickly and never loses it.

- **Zero-loss outbox** (`ios/PoutineMobileCore/Sources/PoutineCapture`, a
  library shared with the extensions and the Watch app; it depends on the
  small sync-core products, not on the app target):
  every capture — typed text, a recording, a shared link/text/file — is
  written durably (fsync + rename, metadata last) to
  `<app group>/CaptureOutbox/<captureId>/` *before* anything else, with
  `completeUntilFirstUserAuthentication` protection so it works from a locked
  phone without Face ID. Recordings stream into the outbox as 16 kHz WAV
  synced about once a second; a kill mid-recording keeps the audio up to the
  kill (`recoverInterruptedRecordings` repairs the header at the next launch).
- **Processing** (`CaptureProcessor`, driven by `QuickCaptureRuntime` in
  PoutinePlugins on launch, foreground, unlock, every new capture and the
  extensions' Darwin ping): waits for unlock and for a bootstrapped vault,
  transcribes on device with E2's SpeechAnalyzer engine, saves the transcript
  in the outbox, **then deletes the audio** (never kept, never in a vault or
  synced; a failed transcription keeps it in the outbox for a retry), writes
  the vault objects as ONE `batch` job of the vault's write queue per capture
  (`QueuedCaptureVaultWriter`, see "Write Path"; so a capture never spans two
  commits) and marks the capture saved. Every rule is checked against the
  files inside that job (`CaptureVaultChangeDecision`, READ-3), all or
  nothing: new capture objects are **create-only** — a file already holding
  the capture's bytes, or its `id` + `createdAt` marker (the user edited it
  since), is the capture's own earlier write and is left alone, so a retry
  after a lost outbox update never writes over edits; any other file at the
  capture's path is a clash, and the capture's version goes to the conflict
  inbox (STORE-4) while the capture stays in the outbox, failed. The shared
  Inbox project is written only when missing, decided inside the job. "Make
  note" compares before it writes: it rewrites the linked note and deletes
  the task only while they still hold what the capture wrote (an edit since
  refuses it, nothing written), and only when the device index says nothing
  else links to the task (`objectReferrers`; unknown refuses, READ-2).
  Object ids derive from the capture id, so a retry after a kill never
  duplicates. Discard is serialised with the passes: a capture discarded
  while a pass works on it is skipped, or the files that pass just created
  for it are taken back, and its outbox entry goes only after the pass is
  done with it. Each saved capture is then **published** like an in-app save
  (`CaptureVaultCommitPublisher`): the vault is committed through the same
  commit the web layer's saves use (one commit per capture). The write queue
  reports the capture's paths and its commit to the device index owner, which
  indexes them whether or not a web view runs — so a capture processed while
  the web layer was not running is already in the lists and search when it
  boots, and reaches the Mac with the next sync. A failed commit leaves the
  capture unpublished (`saved.publishedAt` nil) and the next pass retries it.
  A running web layer also refreshes its loaded records from the queue's
  `external` `vaultFilesChanged` reports. A saved
  capture's vault root is re-anchored on the current Documents folder
  (`CaptureVaultRootLocator`) because iOS moves the data container on
  reinstall. Voice/typed captures become **tasks** (title = first sentence,
  full text in a linked note; `defaultObjectKind` in
  `shared/poutine-rules/rules/quick-capture.yaml`); "Make note" in the pending
  list converts one. Share: a link becomes a web source, text becomes a note, and an image or a file becomes a source. The phone writes the fields `captureSource` would write and does not extract text. The project picked in the sheet is kept. The extension
  copies each provider file into one staging folder per share (`ShareStaging`;
  the outbox streams the file in 1 MiB chunks, so nothing shared is read
  whole into the extension's small memory budget) and removes the folder once the
  share is saved or cancelled (a folder a killed extension left is removed by the
  next share) (a link's
  source carries it). A web source's id and canonical URI are the desktop's
  (`SourceUriIdentity`, held to `shared/contracts/source-uri/cases.json` with
  `src/domain/sources.ts`, RULE-1), so a page is one source on every device:
  the source is written only when missing, a re-clip lands on it and keeps its
  edits, and the clip's text goes on that page's companion note
  (`ClipIdentity.companionNoteId`, `CompanionNoteAppend`): the first clip
  creates it and a later clip appends under a dated "Clipped again" heading,
  so nothing an earlier clip kept is overwritten.
- **Capture vault**: the setting in the capture sheet; empty follows the
  last-used (primary) vault. Captures are often processed with no web view
  (a Watch handoff, an App Intent that does not open the app, a share while
  Poutine was not running), when only the primary vault is mounted: the
  runtime then mounts the Capture vault natively (`CaptureVaultLocator` with
  `MobileMountedVaults.mount`, the same registry trust rules, bookmark grants
  and bootstrap as `PoutineVault.mountVault`, so the device index owner's
  `isIndexedVaultRoot` accepts it). A vault that can't be mounted now keeps
  its captures pending, the row saying why (`CaptureItem.notice`); only a
  vault gone from this device falls back to the primary vault, and the saved
  row says so. Never a silent reroute.
- **Without a foreground**: every pass runs inside a `beginBackgroundTask`
  window (`CaptureBackgroundWork` with `UIKitCaptureKeepAlive`), so a Watch
  handoff, a share or Safari ping, or a Siri/Shortcuts capture reaches the
  vault, its commit and the index before iOS suspends the app. The intents
  that do not open the app (`CreateTaskIntent`, `CreateNoteIntent`,
  `QuickCaptureIntent`) wait for their capture (up to 10 s,
  `CaptureIntentActions.quickCaptureInBackground`) before returning. A pass
  the OS cuts short, or one that leaves captures behind (locked phone, vault
  not mounted yet, a failed commit), schedules the `app.poutine.capture.process`
  `BGProcessingTask` (registered once per process at launch,
  `PoutineProcessOwners`), which runs the next pass in the background. That
  task completes exactly once (`CaptureBackgroundTaskRun`): when its pass
  finishes, or, when iOS expires it first, failed, with the pass cancelled (it
  stops between captures, never mid-write); it re-arms the next run whenever
  captures are left, like the LAN sync's BG handler.
- **Recording control**: press to start, press again to stop; auto-stop after
  10 s of silence or at 2 min (`CaptureRecordingPolicy`). An
  `AudioRecordingIntent` starts it without opening the app and shows a Live
  Activity with Stop.
- **Surfaces**: `RecordCaptureIntent` / `TypeCaptureIntent` /
  `StopCaptureRecordingIntent` / `OpenPendingCapturesIntent`
  (`ios/CaptureIntents`, in the app and the widget extension; behaviour in
  `CaptureIntentActions`), Record/Type controls and a widget
  (`ios/PoutineWidgets`), the Share extension (`ios/ShareExtension`), App
  Shortcuts ("Add a task/note in Poutine", "Capture with Poutine", …), the
  native typed composer (cold-launch safe: `poutine://capture/type`) and the
  web `QuickCaptureLauncher` / `QuickCaptureSheet` (pending list, Capture
  vault). The app, widget, Share and Safari targets share
  `group.app.poutine.mobile`.
- **Capture context (APP-5)**: what the extensions read from the App Group
  defaults (`CaptureContext`: the vaults for the Capture vault setting, and
  each vault's projects for the Share sheet's picker) has one writer per
  process, `CaptureContextOwner` in `QuickCaptureRuntime`. Each web view
  publishes its own vaults under its own key (`setCaptureContext`); the owner
  writes the union, so one iPad window never overwrites another's, and the
  last window closing keeps the list for the extensions. Project choices are
  per vault, read natively from the device index
  (`DeviceIndexOwner.captureProjectChoices`, a bounded `objectTitleCandidates`
  page; READ-1) on publish, foreground and project changes; the Share sheet
  offers the projects of the vault the share is saved to
  (`context.projects(forVault: resolvedVaultRoot)`), never a window's.
- **Hardware checks (owner)**: physical Action-button presses, real
  microphones and SpeechAnalyzer assets on a device, and adding the controls
  in Control Center are verified on hardware; the simulator covers the intents,
  deep links, the in-app button and the share sheet.

## Apple Watch Quick Capture

Q2. The Watch records; the iPhone transcribes (on-device
SpeechAnalyzer), writes a **task**, and deletes the audio. Code:
`ios/WatchQuickCapture/` (the `PoutineWatch` watchOS 26 app target, bundle
`app.poutine.mobile.watchkitapp`, embedded in the iOS app under `Watch/`,
plus `PoutineWatchWidgets`), `ios/PoutineWatchCore/` (a dependency-free
package that builds for watchOS — PoutineMobileCore pulls in MLX, which does
not) and `ios/PoutineMobileCore/Sources/PoutineWatchHandoff/` (the iPhone end).

- **Surfaces.** The app opens on a big Record button sized from the screen
  (40 mm SE to 49 mm Ultra) — press to start, press to stop, **Double Tap**
  (`handGestureShortcut(.primaryAction)`) on models that have it — with a
  Scribble/dictation text field and the per-capture status list below.
  **Complications / Smart Stack** (`accessoryCircular`, `Corner`,
  `Rectangular`, `Inline`; every model) open `poutine-watch://capture/record`.
  `StartWatchCaptureIntent` is an App Shortcut, so the **Ultra Action button**
  (and Siri) opens straight into recording; `CaptureWatchTextIntent` takes
  dictated text.
- **Recording.** `WatchAudioRecorder` writes 16 kHz mono 16-bit LPCM CAF
  straight into the Watch outbox, meters every 100 ms and feeds
  `WatchRecordingAutoStop` (stops 10 s after the last sound or at 2 min; both
  constants). Paired simulators: press → recording 180 ms, stop → saved 138 ms.
- **Watch outbox (`WatchCaptureOutbox`).** One folder per capture
  (`item.json` + `audio.caf`) in the app's Application Support, written with
  `completeUntilFirstUserAuthentication`. The manifest is written before
  recording starts; at launch `recoverInterruptedRecordings()` keeps the audio
  up to a kill (`CAFRecovery` fixes the unfinalized data chunk) and queues it.
  Nothing depends on the iPhone being reachable.
- **Handoff (`WatchCaptureTransferCoordinator`).** Voice goes with
  `WCSession.transferFile` (envelope in the metadata), text with
  `transferUserInfo`; both are queued by the system across disconnects and
  relaunches. When the iPhone app is reachable, text also goes live
  (`sendMessage`; the reply is the receipt). Nothing is sent twice while
  WatchConnectivity still lists it; a transfer lost across a kill is re-sent
  after 30 s, a delivered one with no receipt after 10 min. The iPhone dedupes
  by capture id, so re-sending is always safe.
- **iPhone (`WatchCapturePhoneBridge`, `WatchCaptureOutboxSink`).** A Watch
  capture is stored in the one shared capture outbox (Q1) — voice converted to
  the outbox's WAV spool — *before* the `received` receipt goes back; the
  Watch then deletes its copy of the audio. The quick-capture runtime
  processes it (transcribe → task → delete audio) and `WatchCaptureReceiptLog`
  sends the `inPoutine` receipt with the task title. A capture that could not
  be stored gets no receipt, so the Watch keeps it and re-sends. While a voice
  capture is being copied in it is marked active in the process's
  `CaptureActiveRecordings` (with the app's own recorder, APP-5), so the launch
  recovery (iOS may launch the app to deliver it) never finishes and processes
  a half-copied recording, and a re-send during the copy leaves it alone.
- **Status on the Watch:** Saved on Watch → Sent to iPhone → In Poutine (Retry
  when the iPhone rejected a malformed capture). In-Poutine captures drop off
  the list after a day.
- **Signing.** Automatic signing with the development team provisions both bundle
  ids (a generic iOS device build with `-allowProvisioningUpdates` signs them
  with the team in the git-ignored `ios/App/Signing.local.xcconfig`, see
  technical-guide "Set your Apple team"); the Watch needs no app group (its
  outbox is its own).
- **Tests.** `swift test --package-path ios/PoutineWatchCore` (outbox, kill
  recovery, auto-stop with synthetic audio, transfer/receipts/dedupe/retry,
  live path); `swift test --package-path ios/PoutineMobileCore --filter
  PoutineWatchHandoffTests` (record → transfer → Q1 processor → task, no audio
  left anywhere). Paired simulators (iPhone 17 Pro Max + Watch Series 11):
  text capture → task on the iPhone → "In Poutine" on the Watch; iPhone app
  killed → capture queued → relaunched → In Poutine; Watch killed
  mid-recording → 38 s recovered and queued. Simulator automation uses the
  DEBUG launch arguments `-PoutineWatchOpenURL <url>` and
  `-PoutineWatchSaveText <text>` (`simctl openurl` does not work on watchOS).
- **Not verifiable in simulators:** queued `transferUserInfo` /
  `transferFile` finish on the Watch but never reach the iPhone simulator app
  (live messages do), so voice end to end, real microphones, Action button /
  Double Tap presses and real Watch↔iPhone transfer are hardware
  run.
- **Backgrounded app on a paired iPhone simulator.** An iPhone simulator that
  is paired with a Watch simulator SIGKILLs the backgrounded app about 1–2 s
  after it suspends (`sent by filecoordinationd`), often but not every time.
  This is a platform race, not app code. When RunningBoard publishes the app as
  suspended, `wcd` drops its XPC connection. WatchConnectivity then reconnects
  from inside the still-running process and takes a file-coordination read on
  its `com.apple.watchconnectivity/…/contents.index`, and filecoordinationd
  kills a suspended claim holder. The simulator never freezes an app that
  declares the `audio` background mode ("Ignoring suspend because this process
  is simulated and has background audio capabilities"), which leaves the race
  open for as long as the app sits in the background. An empty UIKit app that
  only activates `WCSession` and declares `audio` is terminated the same way (iOS 26.5
  and 27 simulators). It survives unpaired, and it survives without the
  WCSession. Verify background behaviour (L2 arrival while backgrounded, E2
  background recording) on an unpaired simulator, for example a
  `simctl clone` of the paired iPhone, or on hardware. Use the pair only for
  Watch transfers.

## Listening

Learn listening plays natively on iPhone because the WebView is suspended
while the phone is locked (design: `docs/learn/listening-mode-design.md`).

- **Plugin.** `PoutineListeningPlayer` (`load`, `command`, `setSpeed`, `state`,
  `drainEvents`, `unload`; events `stateChange`, `audioSessionState`). Player events are also written
  to a persisted log in Application Support (`PoutineListening`) that the web
  layer drains, so nothing is lost while it is suspended.
- **Runtime.** `ListeningPlayerRuntime` (`ios/PoutinePlugins`, one per process)
  drives the `ListeningPlayerCore` state machine from `ios/PoutineListeningCore`.
  The plugin, the lock screen / headphones and the Watch all drive the same
  core. It uses an AVAudioSession in `.playback` / `.spokenAudio` mode (the app
  has the `audio` background mode) held through the process's one
  `AudioSessionOwner` ("Scenes, Bridges And Per-Process Owners": a start while
  Poutine records is refused with `AUDIO_SESSION_BUSY`, a recording that starts
  pauses the player), pauses on interruptions and when the current audio route
  disappears (for example an AirPod is taken out), and publishes Now Playing info.
- **Audio.** `ListeningAudioDriver` plays one segment at a time: bundled
  `.m4a` files through AVPlayer (pitch kept at any speed), or
  AVSpeechSynthesizer one sentence at a time when a segment has no usable file.
- **Lock screen.** `MPRemoteCommandCenter` play, pause, toggle and next /
  previous track (Got it / Missed it during the quiz pause). The skip, seek and
  scrub commands are disabled so AirPods double / triple presses arrive as next
  / previous.
- **Watch controls.** The iPhone sends a compact `ListeningWatchState`
  (`poutine.listening_state.v1`, no elapsed time) whenever it changes, as the
  WCSession application context (latest wins) and as a live message while the
  Watch app is reachable. `WatchListeningController` (`ios/WatchQuickCapture`)
  shows the Listening screen and sends `ListeningWatchMessage` commands
  (`poutine.listening_command.v1`). Everything rides the one WCSession owned by
  the capture bridge: `WatchCapturePhoneBridge` hands any message that is not a
  capture to `ListeningPlayerRuntime.handleWatchMessage`.

## Git Branch Model

Every device commits local edits to its own `main` (`GitRefPolicy.deviceBranch`
returns `main`). A peer's imported bundle waits at a pending ref until it is
merged, then becomes that peer's remote-tracking ref:

```text
refs/heads/main
refs/poutine/pending-remotes/<deviceId>/main   imported, not yet merged
refs/remotes/<deviceId>/main                   last merged head from that peer
```

On iOS, Git must be provided by a library, not the Git CLI. `swift/PoutineGitCore`
provides `LibGit2VaultRepository`, which implements `GitVaultRepository`
(`PoutineSyncCore`) against a `LibGit2RepositoryDriver`. `MobileRuntimeFactory`
(`PoutineMobileCore`) wires `BundledLibGit2RepositoryDriver`, backed by the vendored
libgit2 1.9.7 sources (unmodified) in `Clibgit2` (`swift/PoutineGitCore/Sources/Clibgit2`), so the app initializes a real local Git repository
and commits the initial vault on first launch. The driver boundary is narrow:
stage/commit, read refs, rev-list, create/verify/import bundles, update and
delete local refs, and merge into `main`, so the sync coordinator does not
depend on libgit2.

The concrete libgit2 driver must be packaged, signed, and tested as part of the
iOS app target. Before bundle import or merge, the coordinator must prevent a
dirty working tree from being overwritten: save drafts, commit local changes,
verify the bundle, import it to the pending ref, and only then merge into `main`.

## Sync Coordinator

`SyncCoordinator` (`swift/PoutineSyncCore`) is the app-level state machine. It owns no transport UI and does not render views.

Flow (`syncWithDevice`):

```text
ensureNoUnsavedDraftsOrCommitThem
commitLocalChanges
exchangeHeads
plan incoming commits; receive, verify and import the bundle
merge the imported branch into main (conflicts stop here)
plan outgoing commits; create and send the bundle
report changedPaths (the DeviceIndexOwner indexes them)
persist sync state
```

A paired peer is one of the same person's devices: it syncs every vault both
devices have, with no membership check (docs/shared-vaults-design.md).

Statuses emitted to UI:

```text
idle
committing
exchanging_heads
sending
receiving
importing
merging
conflict
indexed
complete
error
```

Mobile sync is journaled and idempotent. Each long phase records a durable
journal entry before it starts and after it completes, so the app can be killed
during any phase and resume or repair on the next launch. Sync phases include
draft saving, committing, head exchange, planning, bundle creation, bundle send,
bundle receive, bundle verify, import, merge, conflict resolution, index rebuild,
and completion.

The coordinator owns a lock file with heartbeat timestamps. If iOS suspends or
kills the app, stale-lock recovery must be explicit rather than silently
blocking sync forever. Sync health data should include last successful sync,
commit, and index times, pending journal steps, pending conflicts, storage
warnings, and stale-lock status. A diagnostic export should include sync
journal, sync health, conflict inbox, recent logs, and Git refs with secrets
redacted.

LAN sync is built around `LanSyncEngine` (`swift/PoutineSyncCore`), not one-off UI commands. The engine owns Bonjour discovery, `LanTcpSyncTransport`, `LanConnectionManager`, passive bundle application, managed sync, canonical event emission, conflict listing, and conflict resolution entry points. Mobile and Mac both consume canonical sync events so renderer status text does not drift by platform.

`LanConnectionManager` keeps one persistent control connection per reachable
paired peer, carrying keepalive ping/pong and `headsChanged` pushes, and
redials with exponential backoff (1 s up to 30 s). Only the lower device id
dials (`shouldDial`); the higher-id device uses the peer's inbound
connection, so a pair shares one socket, and either side may still start a
sync. A new endpoint for a peer abandons a dial still aimed at its old one, in the manager and in a
sync's own dial (`LanTcpSyncTransport.setEndpoint`), so a device back within seconds on a new port
is dialed at once. `reconnectNow` cuts the backoff short and redials. `LanSyncEngine.reconnectPeers()`
calls it (and re-resolves discovery) when its `NWPathMonitor` sees a network
change, while Wake-on-LAN waits for a Mac, and on Mac wake (Electron sends
the helper `sync_all_peers`, see `electron/lanSyncWakeTriggers.ts`). On iOS, returning to the
foreground rebuilds the whole transport instead (`engine.restart()`), because
iOS tears down the listener, browser and connections while the app is
suspended. iOS background entry points live in `ios/PoutinePlugins`:

- `LanContinuedSync`: a manual "Sync now" continues after the user leaves the
  app as a `BGContinuedProcessingTask` with system progress and Cancel.
- `PoutineLanWake`: shares the APNs token with paired Macs inside signed heads
  (`DeviceWakeInfo`), and a silent push runs a short LAN catch-up within about 25 s.
  The catch-up bounds each peer's sync (`LanSyncRuntime.withTimeout`): the time
  limit, the silent-push budget and a BG task's expiry cancel the sync in
  flight (and its timer), and a sync that completes anyway still publishes
  what it changed.
- `PoutineHomeArrival`: "Sync when I get home", one CLMonitor geofence
  (`HomeGeofenceMonitor`, `HomeArrivalController` in `PoutineMobileCore`);
  arriving runs the same catch-up.
- `PoutineLanSyncRuntime` registers (once, at launch) and schedules the
  `BGProcessingTask` / `BGAppRefreshTask` catch-ups, and owns the engines every
  window's `PoutineLanSyncPlugin` uses, including automatic sync scheduling (see
  "Scenes, Bridges And Per-Process Owners").

## Sync Wire Protocol

The transport carries signed envelopes only; it does not know how to merge Git.
The envelope, manifest and chunk types keep a historical `Bluetooth*` prefix
(`BluetoothSyncMessageKind`, with transport-neutral aliases in
`SyncProtocolAliases.swift`), but the app syncs over LAN TCP
(`LanTcpSyncTransport`). `CoreBluetoothSyncTransport` still exists in
`PoutineMobileCore` and is exercised only by tests.

Messages:

```text
HELLO
AUTH_CHALLENGE
AUTH_RESPONSE
HEADS
BUNDLE_MANIFEST
BUNDLE_REQUEST
BUNDLE_CHUNK
BUNDLE_ACK
BUNDLE_DONE
BUNDLE_REFUSAL
SYNC_RESULT
SYNC_ENDED
```

plus an unpair notice. Each `BundleChunk` carries bundle id, chunk index, total
chunks, byte length, SHA-256 checksum and payload; the signed `BUNDLE_MANIFEST` names
every chunk's SHA-256, and a chunk that is not the one it names is dropped.
`BUNDLE_REQUEST` and `BUNDLE_DONE` are `SignedSyncMessage`s, signed by the paired
sender for one recipient with a fresh nonce (the done marker names its manifest's
digest). A request the asked device does not serve (`SyncBundleRequests.check`, one
rule for both transports: its head moved, or the base is not in its history) gets a
signed `BUNDLE_REFUSAL` that names the request's nonce and the reason, and the
session goes on. A `staleHead` refusal, or the peer's signed `SYNC_RESULT` whose
`errorClass` (part of its signed payload) is `transient` because the peer's own sync was
running, does not end the sync at once: `SyncCoordinator.syncWithDevice` releases its sync
lock, waits for the peer's signed `SYNC_ENDED` (`SyncTransport.waitForPeerSyncToEnd`) and
runs once more. The wait has no quiet interval: a merge on the peer between its pull and its
push can take any time and never ends the wait early.

`SYNC_ENDED` is a `SignedSyncMessage` (body `SyncEndedBody`: `refusals`, how many of the
recipient's requests the sender refused since it last was idle; informational). It is
signed by the paired sender for one recipient with a fresh nonce, on LAN TCP and on
Bluetooth, and sent as a one-way frame the way `UNPAIR_NOTICE` is. **Who sends it:** a
device that refused a paired peer's request because its head moved (`staleHead`) or a sync
was running (a signed `transient` `SYNC_RESULT`, never `peerDrivesSync`) owes that peer one
notice. It sends the notice once none of its own syncs and no passive bundle apply is running
(at once when none was), one notice per owed peer however many refusals it owes. **What the
receiver does:** it verifies the signature, the pairing and the nonce (a replayed or
foreign notice is dropped like any signed frame) and counts it for the sender
(`SyncPeerActivity`). A rerun is due when the count has grown since the receiver's own sync
with that peer started, so a notice that arrives before the receiver reaches the wait still
ends it; one that never concerned this sync is harmless. A notice for a peer that is not
waiting changes nothing. **A busy vault lock another process holds** (the Mac helper or the
Electron main side runs the sync, `SyncLockManager.isHeldByOtherProcess`): the notice is still
owed, but `SyncPeerActivity.otherProcessHoldsLock` holds it back, since the peer's rerun would meet
the same lock. The transport polls the lock file and sends the notice when that process releases it
(or after `maxWaitSeconds`, when the peer has stopped waiting). **If it never arrives** (the peer
quit, the frame was lost) the wait stops after `SyncPeerActivity.maxWaitSeconds` (15 s) and
the sync ends with the typed, transient `SyncProtocolError.peerSyncEndTimedOut`, which the
user sees as a failed sync that retries on the next trigger; it does not rerun blindly.
The signing payload and kind are fixed by `shared/contracts/sync-ended/vectors.json`, read by
`SyncEndedContractTests`. When the two devices' syncs refused each other's push, both rerun after the other's notice.
That rerun is for a peer busy with a third device or a head that moved: two syncs of the
same pair settle with no refusal and no wait on the clock. Each holds its own sync lock while it
waits for the other, so the device ids order them (`SyncPeerActivity.Crossing`, the same way round
as `shouldDial`). While the smaller id's own sync with the peer runs, it refuses that peer's
heads and push at once with a signed `peerDrivesSync`; the peer's sync stops there as a completed
`headsOnly` result ("it will sync back"), and the smaller id runs one sync back when its own ends
(`onSyncBackDue`). That sync back keeps the promise when the smaller id's own sync fails: the peer
counts itself done, a failed sync does not retry by itself and the commit watch has already seen
that head, so nothing else would move the change. While the larger id's own sync with the peer runs, it answers the peer's heads
and holds its push until that sync ends, for at most two thirds of the time the peer waits for
the answer. Only the larger id ever waits, so the waits cannot close a cycle. A device joining a
vault answers instead of refusing, so its adoption reaches the peer. The passive side refuses a pushed base that is neither the head it tracks for the pusher
nor an ancestor or descendant of it as `invalidEnvelope` (security, never rerun), with one
exception, `pushBaseMoved` (transient): this device's own pull from the pusher moved that
tracked head at most 120 s before (`OwnPullMoves`, a device-local record its next sync with
that peer clears), and the base fits the head from before the move. Each record is checked
once. A push with no base while this device tracks a head for the pusher is always
`invalidEnvelope`. After an `unknownBase` refusal (the peer's history was restored or
started over) the requester asks for the peer's whole history and imports it only
under `refs/poutine/unrelated-history/<peer>`, then asks its user (SY6). A pushed
manifest whose head is a history this device's user declined, or that moved on past one and
names only roots already declined, or that names no roots when that history was already
declined (`SyncBundleRequests.checkPush`, also one rule for both
transports) gets a signed `BUNDLE_REFUSAL` that names the manifest's nonce and the reason
`declinedHistory`, before any chunk is taken. Over TCP there are no per-chunk
ACKs; envelopes are individually P-256 signed, bundles are ChaChaPoly-encrypted
end to end, and with session security every frame is also sealed per pair
(`LanFrameSecurity`).

Every long mobile job must tolerate iOS suspension and resume later: sync,
transcription, indexing, model downloads, and model inference. No job may
assume a continuous foreground session.

## Pairing And Auth

Pair once, with a QR code (`PairingInvitation.swift`, `BluetoothPairingStateMachine.swift`,
`LanTcpSyncTransport` in `swift/PoutineSyncCore`):

1. The initiating device taps Create Pairing Code. Natively it opens a single-use
   session (2-minute lifetime), generates a 130-bit pairing code (26 random Crockford
   base32 characters + 4 check characters) and an ephemeral P-256 agreement key, and
   advertises the session id, nonce and its public keys (signing, sync agreement,
   ephemeral agreement) in its Bonjour TXT record — never the code. Only while this
   sheet is open does the record name the device (`did`, `dn`); otherwise it carries
   just `pv` and the rotating tag (`LanDiscoveryTag`), which only paired peers recognise:
   it is made with a secret tag key each device hands the other sealed inside pairing
   (the response envelope one way, the acceptance's `sealedTagKey` the other), never with
   the public keys this record shows. Revoking or forgetting a peer bumps the trust store's
   `tagKeyGeneration`, which picks a new tag key, and every engine re-publishes its
   advertisement under it at once (`LanSyncRuntime.refreshAdvertisements`; the Mac helper's
   revoke and forget do the same), so the revoked peer stops recognising the device then,
   not at the next 15-minute epoch. The peers still paired receive the new key sealed for
   them in the next signed heads exchange (`SyncHeadSummary.sealedTagKey`). Until a peer
   has the key (`PairingTrustStore.tagKeyDelivered`: it answered this device's heads, or,
   when it dialed, went on past this device's answer), the record also carries `rh`, a
   rotation hint per such peer under a key only that pair derives
   (`LanDiscoveryTag.rotationHintKey`), so two devices that both rotated before they met
   again still recognise each other; a revoked peer gets no hint. One TXT entry holds at
   most 14 hints (`LanDiscoveryTag.maxRotationHints`): past that, the peers after the first
   14 wait until one of those syncs, or find the device by their own hint for it.
2. It shows the invitation: a QR code of
   `poutine-pair:v2?c=<code>&sid=<session>&n=<nonce>&d=<device id>&dn=<name>&fp=<fingerprint>`
   (`fp` = SHA-256 of its three public keys, base64url; modules from CoreImage
   `CIQRCodeGenerator`, drawn by the web layer's `QrCode`) and the same code as six
   groups of five characters.
3. The other device scans it (`PoutineLanSync.scanPairingCode`, VisionKit
   `DataScannerViewController`, QR only) or the user types the code after tapping Pair
   on the device's row. A scanned payload names its device, so no row has to be picked.
4. The scanner finds the device's advertisement (waiting up to 15 s for discovery) and,
   before it seals or sends anything, checks that it advertises the QR's session and
   that its keys match the fingerprint. An attacker in the middle that re-advertises the
   session with its own keys is refused even if it saw the code.
5. The responder seals its long-term public keys under
   HKDF(ECDH(ephemeral keys), salt: code, info: session, nonce and both sides' keys).
   A wrong code can't open it; the initiator answers with a signed rejection (wrong
   code / expired or used / too many attempts — five per session).
6. The initiator signs an acceptance and adds an HMAC key confirmation from the same
   derivation, so the responder knows the acceptance came from the device that showed
   the code; the responder pins it and sends a signed completion; both pin each other.
7. Future syncs use signed challenges and sealed frames; bundle manifests are signed;
   the user can revoke paired devices.

Who shows and who scans: Mac ↔ iPhone and Mac ↔ iPad — the Mac shows, the phone or
iPad scans. iPad ↔ iPhone — either shows, the other scans (both have cameras). Mac ↔
Mac — one shows, the other types the code (the Mac has no scanner). The 6-digit pairing
is gone with no compatibility path; a device on an older build simply fails to pair.
Pairing changes only the handshake: the trust store and session crypto are unchanged,
so devices paired before stay paired.

### Pairing advertisement: no keys, no identity (design, FU-PAIRTAG)

Status: shipped (FU-PAIRTAG, option A). A pairing-mode record names no device, so a typed
code finds the advertiser by the code (the Sync panel's "Type Code" button; there is no
nearby row to pick) and the QR is unchanged. The vectors are
`shared/contracts/pairing-offer/vectors.json`, read by `PairingOfferContractTests`.

What an observer saw before in a pairing-mode TXT record: `pv`, the rotating `tag`, and
`did`, `dn`, `psid`, `pn`, `pk`, `skapk`, `kapk`. `did`, `pk` and `skapk` are stable, so
two pairing sessions of one device link, and the tag key is derived from the `skapk`
private key. The design below makes the record carry only values that are random per
pairing session.

Messages changed (every platform at once, no fallback reader; `shared/contracts/` holds
the vectors):

- TXT record: `pv`, `tag`, `rh` as now, plus `pt` while a code is shown. `pt` =
  base64url(HMAC-SHA256(HKDF(code, salt `poutine.pairing.locator.v1`), "pt")[0..<12]).
  `did`, `dn`, `psid`, `pn`, `pk`, `skapk`, `kapk` leave the record. The code is 130 bits
  and single-use, so `pt` is unguessable and differs for every session; only a device
  holding the code (typed, or in the QR) can compute it and find the advertiser.
- `pairingOffer` (new, advertiser to scanner, first message on the dialed pairing
  connection): the identity (`did`, `dn`, `psid`, `pn`, `pk`, `skapk`, `kapk`) sealed with
  ChaChaPoly under HKDF(code, info `offer`), with `pt` as associated data. An observer
  who dials the port gets nothing it can open. A scanned QR still pins `fp`, checked
  against the offer's keys before anything sealed is sent; a typed code has no `fp`, so
  the key confirmation below is what binds the keys.
- Response and acceptance as now (the tag key stays sealed inside them, the long-term keys
  sealed under HKDF(ECDH of the ephemeral keys, code)); the signed acceptance
  (`…acceptance.v3`) additionally covers `pt` and the SHA-256 of the offer, and the HMAC
  key confirmation covers the same transcript, so an offer swapped in the middle fails.
- The tag is unchanged: HMAC under the secret tag key that crosses only sealed inside
  pairing and in signed heads. The pairing-mode `pt` shares nothing with it, so someone who
  watched a pairing record can't recognise the device's tag afterwards.

What is signed: the acceptance, the completion and every heads exchange, as now; the
heads exchange also carries `pv` (L31, below).

What an observer sees: `pv`, an opaque `tag` that changes every 15 minutes, optionally
opaque `rh` hints, and while a code is shown one random `pt`. Two advertisements of the
same device are unlinkable without the tag key (across epochs) or the code (across
pairing sessions).

User-visible consequence: with no `dn` in the record, a device showing a code is no
longer listed by name in Nearby before pairing. A scanned QR names the device (`d`,
`dn` stay in the QR) and needs no row. A typed code needs no row either: the entered
code locates the advertiser, and the name shows once the offer opens, in the existing
confirmation. The Pair-on-a-row step for a typed code goes away.

Rotation and revocation (L475, L476): already as built in step 1 above and re-checked
here as part of this design. Revoking or forgetting a peer bumps `tagKeyGeneration`
and re-publishes at once (`refreshAdvertisement`), so the revoked peer no longer
recognises the tag and gets no `rh`. Two devices that both rotated find each other by
their `rh` hint for each other; the attacker test below asserts a revoked peer matches
neither the tag nor a hint, and that two rotated devices match by hint.

L31: the signed heads carry `pv`, and a sync whose peer's `pv` differs is refused on
that exchange. The TXT keeps `pv` only to skip a dial early; a peer dialed by address
(`set_peer_endpoint`) is gated by the heads, not by an unsigned record.

Sync payloads are encrypted as well as signed. Device identity is bound to the
long-term public key so a renamed device cannot spoof another device. Challenges
and bundle manifests include nonces to prevent replay; every accepted nonce is
recorded by the one store, `SyncNonceStore` (PoutineSyncCore). Both transports are
given theirs by whoever builds them: the LAN transport the store at
`.poutine/sync/lan-nonces.json` (`LanTcpSyncTransport.nonceStore(repoPath:)`), the
Bluetooth transport the one at `.poutine/sync/nonces.json`, so a replay is refused across relaunches
too. A write failure fails the message. Revoked devices are
blocked before head exchange or bundle import. Incoming bundles are verified and
validated before fetch/import, and object links are sanitized before rendering or
opening.

## Conflict Handling

A sync merge is libgit2's `git_merge_commits` first; every file it can't merge goes to the
field-level resolver (`ConflictResolver.swift` in `PoutineGitCore`), which runs the ONE merge
engine, the TypeScript save boundary's own code bundled for JavaScriptCore (`MergeEngine`,
`PoutineMergeBundle.generated.swift`): the policy in the kind TOML (field `merge`) and settings/*.settings.toml (a vault file),
pinned by the shared vectors (`shared/contracts/merge/`). Raw conflict markers are never
written. Per field:

- Changed on one side only, or the same way on both: the change is kept.
- Free text (bodies, descriptions, transcript text, and the names and titles the kind
  files list): line-level three-way merge, word-level inside a region both sides edited; only
  edits to the same words conflict.
- Sets (`id[]`, `string[]`: tags, people, members): additions from both sides are kept and a
  removal on either side wins; never a conflict unless a side dropped the whole field.
- Clocks (`updatedAt`, `createdAt`, clock groups): the later (or earlier) instant; never a
  conflict.
- Every other one-value field (a due date, a status, an id, an email): both sides changing it
  differently is a field conflict for the inbox, and the working copy keeps the local value
  until it is resolved.
- Arrays of tables (`[[rows]]`: paper rows, transcript task suggestions): merged row by row,
  rows matched by their key; a row both sides changed in the same field is a whole-object
  conflict (the inbox applies one field value, not a list of tables).

Markdown objects (notes, reports, studies, teams) merge their TOML frontmatter by
field and their body as text by the same rule; a body both sides edited in the same words is
reported as a `$body` conflict. Transcripts are TOML (`transcript/<id>.toml`), so their text is
just a text field. A file the engine can't read field by field (invalid TOML), or an engine
failure, is one whole-object conflict. The resolver does not create conflict copies
today; `ConflictResolver.conflictCopyPath` and the resolution service's copy cleanup remain
for entries that name one. See [conflict-convergence-design.md](conflict-convergence-design.md).

Assets use content-hashed filenames so the same image is not rewritten under competing names.

Conflicts are first-class UI data, not only duplicate files. The app keeps a
conflict inbox that explains what changed, which device changed it, which fields
were auto-merged, which fields require a decision, and whether a conflict copy is
temporary or has become a real object. Conflict copies should not quietly
multiply without appearing in this inbox.

Manual resolutions are persisted through `ConflictResolutionStore` and applied by `ConflictResolutionService`. The resolution key is based on conflict content — the object path, the field and the sorted pair of local and remote values, without the base — so resolving a conflict on one device lets other devices auto-apply the same decision when they meet the same two values, whichever side each holds. Concurrent resolution records are merged deterministically. Conflict resolution writes are atomic across affected files and the resolution store; failures restore snapshots so partial resolution does not corrupt the vault.

## Local Models

The mobile model catalog (`MobileModelCatalog.bundledModels`, mirrored by
`mlxModelCatalog` in `src/config/appConfig.ts` — `src/config/mobileModelCatalogParity.test.ts`
fails if they diverge; sizes/RAM in `src/config/onDeviceModelCatalog.json`) is,
currently (E4):

- `mlx-community/Qwen3.5-2B-4bit` — iPhone default (about 1.7 GB download, ~2 GB live)
- `mlx-community/gemma-4-e2b-it-4bit` (3.6 GB)
- `mlx-community/gemma-4-e4b-it-4bit` (5.2 GB; the per-model memory floor keeps it off phones without the memory)
- `mlx-community/Qwen3.5-4B-4bit` (3.0 GB)
- `mlx-community/Qwen3.5-0.8B-4bit` — small/old phones; chat is fine, task extraction is unreliable
- `mlx-community/Qwen3-4B-4bit` — still selectable; an iPad with no memory reading uses Qwen3.5 2B, and an iPad with room uses Qwen3.5 4B (`src/app/defaultModelPolicy.ts`)
- `mlx-community/gemma-3n-E4B-it-lm-4bit`
- `mlx-community/Llama-3.2-3B-Instruct-4bit`
- `mlx-community/gemma-3-1b-it-qat-4bit`

Llama-3.2-1B and Qwen2.5-1.5B were dropped; a saved selection of a dropped id
falls back to the device default (`modelFromSettings`). The Gemma 4
`*-qat-mobile` conversions are not used: their custom quantization does not load
in mlx-swift-lm's MLXLLM loader. No 9B sizes (≈5 GB at 4-bit). Qwen3/Qwen3.5
thinking is turned off in the chat template (`enable_thinking: false`) and any
`<think>` output is stripped (`MobileModelThinkingOutput`, `stripModelThinking`).
MLX's buffer cache is capped at 64 MB (`MobileMLXMemoryPolicy`) so freed
generation buffers don't inflate the jetsam footprint.

`MLXRuntimeAdapter` implements both
`MobileModelRuntimeAdapter` and `MobileModelRunner`. When `MLXLLM`,
`MLXLMCommon`, `HuggingFace`, and `Tokenizers` are linked, the adapter
downloads, warms, and runs the selected catalog model in the app container.
Without those packages linked, it fails explicitly with a runtime-unavailable
error instead of silently falling back to Ollama.

The mobile model runtime tracks model states:

```text
notInstalled
downloading
installed
loading
loaded
error
```

It must check available memory before loading a model, choose per-device
recommended defaults, gracefully fall back when a model is too large, support
cancellation, queue requests, and observe thermal and battery state. iPhone
models are optional and limited; large models should be iPad-first unless the
device can safely load them.

## Native Editors

The markdown body editor (MDXEditor, `MarkdownBodyEditor`) runs on Mac, iPad
and iPhone — the vault file format is unchanged everywhere. On iPhone/iPad
(`platformUiPolicy().noteEditorChrome === 'notes'`, N1) notes get Notes-style
chrome instead of the desktop toolbar: content-first layout with the title
taken from the body's first line, details/modes/flashcards behind a •••
overflow, a Details sheet (`NoteDetailsSheet`), an adaptive keyboard
formatting pill, and a bottom toolbar (`NoteEditorChrome.tsx`); GFM tables
edit in place, checked items can move to the bottom explicitly, and sections
collapse (view-only). Ownership rules for the shared chrome live in
`docs/ui-component-strategy.md`'s "Note Editor Toolbar" section.

## Digital Paper

The `paper` object kind is stored as `poutine.paper.v1` TOML under `paper/`.
An older folder is not an object. A paper
has:

- `date`
- `name`
- `projectId`
- `taskId`
- `participants`
- `layout`: `grid` (default) or `freeform`
- `rows`

A `freeform` paper is one open canvas: strokes are grouped into regions, and
regions that share a group become one task or note candidate, projected as a
row. The rest of this section describes the `grid` layout. The top row contains
page metadata: date, name, project, task, and participants. Every later row has
a first cell that identifies row type and stores the linked object ID. A task
row contains title/name, assignee, urgent, and due date cells. A note row
contains a body cell.

Row height is persisted with the page so a future editor can restore the
handwritten layout.

Every handwriting-capable cell stores ink/stroke data, recognized ASCII text, and recognition status:

```text
idle
recognizing
recognized
error
```

When Apple Pencil strokes change, the cell is marked for handwriting text
recognition again. Successful recognition writes the ASCII value back to the
linked task or note object. Date cells use date pickers, assignee cells use
person pickers, and urgent cells use a tappable checkbox.

The editor's people come from the device index owner ("Device Index Owner",
"Native screens"), never from the vault's person files: handwritten or typed
assignee text is resolved once, when it is written, by the one resolver the
owner runs (an id only when exactly one person matches; otherwise the text stays
unresolved and the row offers "Add person"), an assignee or participant id is
shown by that person's current name and checked by id, and the person picker
lists a bounded page (favourites first). While the owner can't answer (the vault
is still building, no owner), nothing is resolved or offered.

Ink files can grow quickly, so the page pipeline compacts ink before save:
stroke points are simplified, oversized strokes are capped, thumbnails are
stored beside the ink, and each page reports warning or critical size states
before it becomes unpleasant to sync or open. The full-size page JSON remains
the source of truth; thumbnails are cacheable viewing aids.

Handwriting recognition must never fight the user's correction. Each cell tracks
the stroke timestamp that produced recognized text and the timestamp of manual
correction. If recognition finishes after the user has corrected the text, the
stale result is rejected and the corrected text remains visible. Recognition
failure is shown next to the affected row with a correction path that edits the
ASCII value below the ink instead of requiring the user to erase ink first.

Gesture ownership is explicit: drawing owns Pencil strokes, palm rejection stays
enabled for ink surfaces, row resizing owns row borders, scrolling owns the page
background, selection owns long-press object actions, and Scribble is not
allowed to steal active drawing strokes. The implementation should prefer small
mode-specific gesture policies over broad global gesture recognizers.

Stage Manager, split view, narrow floating windows, and external displays are
normal iPad states. The page editor classifies available width and should switch
from multi-column metadata to wrapped or compact rows instead of clipping cells.
External displays may show a wider viewer, but iPad remains the only ink-editing
device.

Page autosave checkpoints ink first, then recognition results, then linked
task/note object writes. This ordering lets the app recover from backgrounding
mid-stroke or mid-recognition without losing ink. Local undo is scoped to cells
and rows, and object creation from recognized task/note rows is recorded as an
undoable page edit so an accidental recognized row can be backed out.

Paper rows merge row by row (`kinds/paper.kind.toml`: field `rows`, type `paperRows`,
`merge.rowKey` of `rowId`, with `body` and `title` as text). The generated merge bundle
carries the same rule, so a row both sides edited merges those fields. Raw Git conflict
markers still never land in the file.

iPhone and Mac can view page files and ink sidecars, but only iPad can edit
drawn ink.

Each autosave writes the PencilKit drawings, the ink sidecar and (for a format
older builds can't read) the vault format marker as one job of the vault's write
queue, with the format and layout checks inside the job (see "Write Path"). Sidecar
timestamps are UTC with milliseconds (STORE-10), formatted and parsed by
`DigitalPaperSidecarTimestamp` because every ink point carries one; whole-second
sidecars from older builds still load.

An open editor never overwrites ink that changed on disk after it opened (STORE-4,
`DigitalPaperInkReconcile.swift`). It remembers the hashes of the page's files it
loaded or last saved (`DigitalPaperInkFileBase`); each save compares them with the
disk inside its queue job (`DigitalPaperFileStore.saveEditorInk`) and, when a sync
or another window changed one, writes nothing and gets the disk back. The editor
then merges it into its canvas three-way against what it loaded: strokes by their
transform- and color-invariant identity (`digitalPageMergedDrawing`: the other
side's new strokes stay, the strokes it erased go, a stroke only it moved or
recolored takes its version, this side's edits stay), regions (freeform) and rows
(grid) by id (`digitalPageThreeWayMerge`), and saves the merged page. It also
merges as soon as it learns of a write it did not make to its files: a write-queue
change of its vault or a LAN sync's changed paths (`DigitalPaperExternalInkWrites`).
One window edits a page at a time (`DigitalPaperEditorSessions`): opening a page
another window is editing opens it read-only with a notice, and it follows that
window's saves; a read-only editor never writes. Existing sidecars and drawings
load unchanged (STORE-6).

The PencilKit editor is a full native screen, not a web component (grid:
`PaperEditorViewController`, freeform: `FreeformPaperEditorViewController`). It
is exposed through a narrow plugin API, `PoutinePaperEditor`
(`PoutinePaperPlugin.swift`, contract in
`shared/contracts/native/plugins/PoutinePaperEditor.json`). Every message names
the paper with `paperId`; only the bridge contract still accepts a legacy
inbound `paperId` key.

```ts
PoutinePaperEditor.open({            // PaperOpenRequest
  vaultId: "vault_mobile",          // optional
  paperId: "paper_abc123",
  title: "Standup",                 // optional
  mode: "edit",                     // optional: "edit" | "view"
  currentUserId: "person_alex",     // optional
  layout: "grid"                    // optional: "grid" | "freeform"
})
```

Methods: `getCapabilities` (iPhone gets `canEdit: false` and an
"edit on iPad" hint), `createPage`, `open` / `openPage` / `openPaper` (same
request), `markRowCreated`, `markRowCreateFailed`, `exportThumbnail`, `close`.

Events emitted to the web layer:

- `paperSaved`: `paperId`, `updatedAt`, related task/note ids, optional size warning
- `recognitionUpdated`: `paperId`, `rowId`, `cellKey`, `status`, `phase`, `text`
- `paperRowCreateRequested`: native asks the web layer to create the task or
  note for a recognized row; the web layer answers with `markRowCreated` or
  `markRowCreateFailed`
- `paperPersonCreated`: the editor created a person for a row (`personId`, first and last name)
- `paperClosed`

Do not pass strokes through the plugin API. Native owns the live ink session
and persists structured JSON. The shared file boundary is:

```text
paper/<id>.toml
paper/<id>.ink.json
paper/<id>.thumb.webp
```

Native also keeps PencilKit drawings beside them (`paper/<id>.pkdrawing`, and
`paper/<id>.header.pkdrawing` for the grid header).

## iPad Performance And Mobility

Large mobile vaults must be opened lazily. Lists use paged queries, assets and
page ink load on demand, and the SQLite index remains a derived cache that can
be rebuilt incrementally after sync. Opening a vault with thousands of
note/assets/paper should not decode every object into memory.

Files and iCloud Drive are import/export surfaces, not the live sync layer. When
users move vaults through Files, Poutine stages imports, validates that the repo
package is complete, and explains whether data is local to Poutine or being
exchanged by Poutine sync. Half-synced iCloud packages should be rejected with a
clear retry/export diagnostic path.

Device migration needs a clean identity story. Restoring an iPad from iCloud
backup preserves the vault repo id, but the app must be able to rotate or repair
device identity, keep local commits on `main`, and invalidate or re-pair old
pairing keys without corrupting history.

MLX and sync are heavy work. While Pencil drawing, scrolling, or HTR
is active, the app prioritizes UI responsiveness and may pause model inference
or lower throughput. On low battery or when not charging, long sync/model jobs
default to paused unless the user explicitly resumes them.

Safari extension handoff on iPad is durable. The extension writes a local
temporary payload that can survive if Poutine is not already running or opens
slowly, and the containing app acknowledges or retries the handoff rather than
depending on transient clipboard state alone.

## Accessibility

Mobile controls must be touch and accessibility controls, not desktop icon
targets. The app requires VoiceOver labels, Dynamic Type, Reduced Motion support,
adequate contrast in dark and light mode, hardware keyboard affordances, and
minimum 44-point hit targets. Tooltips are not a sufficient mobile affordance;
overflow actions need visible labels.

## Touch And Keyboard Rules

- iPhone uses one active panel stack with a slide-out dock overlay. Selecting a dock item auto-hides the dock.
- iPhone list actions replace the root route; new-object and object-selection actions push onto the single stack.
- iPhone does not show horizontal desktop tabs, group resizing, tab drag/drop, move-tab-to-own-group, open-in-new-group, open-in-focused-group, open-in-rightmost-group, or redundant fullscreen expansion.
- iPad can use adaptive multi-panel layouts, but resizing must be touch friendly or fixed by size class.
- Composer, markdown editor, pickers, and popovers must stay visible when the software keyboard changes viewport height.
- Date, person, project, task, transcript, and note pickers should use native-feeling touch controls and clear labels. Tooltips are not a replacement for labels and accessibility names.
- Desktop-density tiny icon rows do not belong on mobile. Put action-bar commands behind a large overflow menu button with labeled actions.

## iPad And iOS System Integration

iPadOS and macOS can open multiple Poutine windows against the same vault. Draft
state, open routes, crash-recovery composer text, in-progress recordings, and
current page edits are stored per scene/window, not in one global "last open
tabs" blob. Saves are serialized per object, and one window edits a paper page
at a time: opening it in a second window opens it read-only with a notice
(`DigitalPaperEditorSessions`, "Digital Paper").

Hardware keyboard and pointer input are first-class. Cmd-N, Cmd-F, Cmd-S, Esc,
arrow navigation, tab switching, Cmd-Enter send, and system undo/redo route to
the active editor. Pointer hover, right-click context menus, drag/drop, and row
resize handles must stay equivalent to touch and long-press actions.

Native import paths are broader than the Safari extension. Poutine accepts
validated drops from Split View for images, PDFs, URLs, text, mail snippets, and
files; it also exposes Share Sheet entry points from Photos, Files, Mail,
Safari, and Notes. Imported files are copied into vault assets through
security-scoped URLs. Notes and pages support camera/document scan import, and
PDFs can be attached, previewed, linked to pages, and text-extracted.

Core Spotlight indexing is disabled for Poutine data. Shortcuts actions cover
quick capture (record, type, add a task/note with dictated text — all through
the capture outbox), pending captures, opening today's tasks, and showing
urgent tasks. Notifications respect Focus. Poutine does not advertise Handoff
activities (no `NSUserActivity`, no `@capacitor/app`); a copied `poutine://`
link moves between devices through Universal Clipboard as text. Transcript recording
may use Live Activities/Dynamic Island where supported.

The storage UI reports per-vault bytes for vault records, assets, local models,
and page ink. Crash recovery captures unsaved composer text, current page edits,
and in-progress recording state per scene.

Recording owns its audio session deliberately: route changes between built-in
mics, AirPods, and USB-C microphones are handled; recording should not interrupt
music or podcasts unless necessary. The app's `Info.plist` allows portrait and
landscape on iPhone and iPad; paper is designed for portrait. Floating and
split keyboards are treated as safe-area changes and must not cover
composers, markdown editors, or pickers.

### Scenes, Bridges And Per-Process Owners

Each `UIWindowScene` (an iPad window; the iPhone has one) gets its own
`SceneDelegate`, root view controller, `PoutineBridgeViewController`, Capacitor
bridge, web view and plugin instances. State that exists once per process has
one per-process owner instead, and plugin instances are thin bridges onto it:

- **LAN sync.** `PoutineLanSyncRuntime.shared` (`ios/PoutinePlugins`) is a
  `LanSyncRuntime` (`ios/PoutineMobileCore`, `LanSyncRuntime.swift`) over
  `LanSyncEngine`. It builds one primary engine and one engine per mounted
  vault, so two windows never run two listeners or Bonjour adverts for one
  vault; concurrent starts share one start. A background launch with no
  window (BG task, silent push, arriving home) uses the same runtime. Each
  `PoutineLanSyncPlugin` subscribes to the runtime's events on `load()` and
  claims the transport and the mounted vaults its window uses (`clientId`). A
  stop or a removed vault takes effect only when no window still claims it, a
  mounted vault's engine whose start the removal or a stop overtook is stopped
  instead of kept, and a deallocated plugin releases its claims.
- **Automatic sync is scheduled once per process.** Every engine (primary and
  mounted) drives its own syncs, like the Mac helper: it polls `main` and pushes
  to connected peers, and pulls on connect and `headsChanged`. No web view
  initiates an automatic sync (the renderer engine is gone), so two windows never
  request the same peer sync twice. A window only sets the per-process switch
  (`setAutoSyncEnabled`, which every current and later engine follows; before any
  window says, the runtime reads `autoLanSyncEnabled` from the vault's
  `settings/app-settings.json`) and receives the events. An engine skips a driven
  sync while its vault has unresolved conflicts. On `didEnterBackground` the
  runtime holds one `beginBackgroundTask` window (up to 25 s) while a just-made
  commit is pushed and driven syncs finish; peers that lack the latest commit and
  aren't reachable get one Wake-on-LAN round per 5 minutes (`LanPendingPeerWake`).
  Chosen over a leader lease among web views: the engines already existed once per
  process and the Mac helper's drive mode was proven, while a lease would leave
  scheduling in a web view that iPadOS may suspend while another window is in
  front.
- **Events reach every bridge.** Engine events, command progress and every
  sync result (`syncCompleted` with `changedPaths`, including each peer a
  background catch-up synced, and a peer's sync that finished only after its
  per-peer time limit or the catch-up's cancellation) go out through the
  runtime's `NativeEventFanout` to every live bridge. Every vault's events and results carry
  `repoPath`/`vaultId`, the primary's too (`LanSyncVaultTag`, `isPrimary` for
  the primary engine's): the tag is the vault the engine was built for, so a
  result that lands after a primary switch names the old vault and the device
  index and the renderer (`syncEventTargetsVault`) apply it there, never to the
  new primary. A result the receiving window did not ask for is marked
  `passive`. `PoutineSyncPlugin`'s conflict-resolution events fan out the same
  way (`PoutineSyncPlugin.conflictEvents`), each tagged with its vault's
  canonical `root` (`VaultConflictResolution`).
- **One primary vault, followed by every window.** The process has one primary
  vault (`MobileRuntimeStore`). When a window chooses another one
  (`PoutineVault.chooseVault`), the old primary is first mounted for every live
  web view (`MobileMountedVaults.adoptRetiredPrimary`), then the root switches,
  the LAN runtime stops the old primary engine and starts one for the new vault
  when the transport ran (`LanSyncRuntime.primaryVaultChanged`; a start in flight
  for the old vault is discarded, a vault mounted beside it that became the
  primary keeps one engine), and every window gets `primaryVaultChanged`.
  Another window then switches the way its own pick would (`useVaultBoot`): its
  unsaved edits are flushed into the old vault (still mounted for it), its
  panels close, and its switch unmounts the old vault. Every file, index and git
  call names its vault with `root` (required): native never resolves a window's
  relative path against whatever vault is primary now, so a window that has not
  followed yet writes the vault it shows, not the new primary.
- **Mounts are claimed per window.** `MountedVaultRegistry` keeps a claim per
  claimant (a web view's `poutine-index:` client id, or `native` for quick
  capture): one window's unmount, or its closing, leaves the vault mounted for
  every other window that mounted it, and a page that loads again starts with
  no mounts (`PoutineVault.bootstrap` releases its old ones). A web view's file,
  git and index calls resolve only the primary and the vaults that web view
  mounted (SEC-1).
- **A restore reaches every window.** A backup restore in any window publishes
  `vaultRestored` (with the restored vault's `root`) to every bridge
  (`MobileMountedVaults.restores`), so every window showing that vault reloads it.
- **Launch-time owners install once.** `AppDelegate.didFinishLaunching` calls
  `PoutineProcessOwners.installAtLaunch()`: `PoutineLanSyncRuntime.installAtLaunch()`
  registers both BG identifiers (`LanSyncBackgroundTaskRegistration`, at most
  once per process) before launch finishes and installs the background-submit,
  foreground re-arm, wake-info and pending-peer observers; the vault write drain
  (`PoutineVaultWriteDrain`, `VaultWriteQueue.drainAll()` on `didEnterBackground`),
  and the MLX memory-warning unload (`PoutineMLXModels`) are installed once there
  too. The restore gate (`VaultRestoreGate`: a restore in any window blocks every
  window's writes) is process-wide state; "Cannot restore while sync is active"
  comes from the vault's sync lock, checked inside the restore's exclusive queue
  job (`VaultRestoreSyncGuard`): an active sync holds that lock across its whole
  exchange, so a restore never lands between its write sections, and a sync that
  starts during the restore waits for it at its first write section. A plugin's `load()` runs once
  per bridge and only after a scene connects, so it can't do any of this.
- **One audio session.** `AudioSessionOwner.shared` (`ios/PoutineMobileCore`) is
  the process's one `AVAudioSession`, for recording and playback. Each window's
  `PoutineSpeech` instance claims it before recording or streaming, the quick-capture
  runtime claims it too, and the Learn listening player (`ListeningPlayerRuntime`, one
  per process; each window's `PoutineListeningPlayer` acts for its own claim) claims it
  before any audio starts. The rule, one holder at a time: a recording is never cut off
  by anything else that starts. While one records, another window's recording is refused
  with `MICROPHONE_BUSY` and playback with `AUDIO_SESSION_BUSY` (a load still loads the
  walk, paused; the Listening screen says Poutine is recording; the headphones, lock
  screen and Watch commands fail). Playback yields: a recording that starts takes the
  session and the player pauses (as for a phone call; it never resumes by itself). Playback
  started in another window takes the one player over. Chosen over refusing the second
  player because a walk loses nothing when it pauses (its position is in the event log),
  while a recording would lose audio. Only the holder (or anyone, when nobody holds it)
  deactivates the session. Session data (results, levels, errors) goes to the window
  recording; `microphoneState` (`this-window` / `other-window` / `free`, playback reported
  as free) and the player's `audioSessionState` (`this-window` / `elsewhere` / `free`, with
  the holder's kind) go to every window. A window that closes mid-recording stops it and
  releases the claim in `deinit`; a walk keeps playing when its window closes. Leftover-
  recording cleanup runs once per process, not on every window's load.
- **Model states fan out.** `PoutineMLXModels` holds the model states (residency
  is per process, `SingleModelResidency`) and publishes every change; each
  window's `PoutineMLX` forwards it as `modelStateChanged`, so a download started
  in one window shows in all.
- **Backgrounding holds the flush open (Z5).** On `sceneDidEnterBackground` and
  `willTerminate` each scene sends `poutineAppCheckpoint` and a `poutineFlushUnsavedData`
  request inside a background task that ends on the `poutineUnsavedDataFlushed` ack or on
  expiry (`UnsavedDataCheckpoint` in PoutineMobileCore, `SceneDelegate.holdCheckpoint`).
- **Scene lifecycle is per scene.** `SceneDelegate` sends `poutineAppCheckpoint`
  and `poutineAppForeground` to its own web view and puts the privacy overlay on
  its own window. `SceneWebLayer` (in `SceneDelegate.swift`) addresses events:
  an app-wide event (`willTerminate`) goes to every connected scene once, and a
  key command goes to the scene holding the app's key window
  (`UIWindow.isKeyWindow`, `ScenePresentationTarget.keyInput`; in Split View both
  scenes are foreground-active and each has a key window of its own). The app delegate does not
  handle resign/background/foreground/open-URL: UIKit does not send those to a
  scene-based app.
- **Capture presentations pick a window.** `CaptureAppIntegration` tracks every
  attached scene. A `poutine://` link opens in the window that received it: it
  is queued for that window's web view (`WebLayerDeepLinkInbox`) and the page
  takes it (`PoutineCapture.takeDeepLinks`) when its bridge starts, before the
  vault boots, and at each `poutineDeepLinkPending` signal, so a cold launch's
  link waits for the page instead of being pushed into one not listening yet.
  An intent's composer or record confirmation goes to the window
  `ScenePresentationTarget` (`ios/PoutineMobileCore`) picks: the key
  foreground-active scene, else the most recently active one. With no window,
  the request waits for the first scene that attaches. A `poutine://object` link
  naming a vault (`?vault=<id>`) first narrows that choice to the windows whose
  page has the vault open (each page reports it with `PoutineCapture.setOpenVault`,
  kept per web view in `WebLayerDeepLinkInbox`), so it opens there rather than
  in a window that would refuse it ("This link is for <vault>").

- **The device index has one owner.** `DeviceIndexOwner` ("Device Index Owner"
  below) indexes for every scene; each bridge's web view reads it through the
  `poutine-index:` scheme (answered only for the app origin, SEC-1) and gets its change broadcasts (`indexChanged`).
- **One backup or archive extract.** `VaultArchiveOperations` holds the running
  backup or extract: a start in any window replaces it, a cancel from any window
  (`cancelBackupOperation`) stops it, and its state and progress go to every window
  (`archiveOperation`, `backupProgress`, `extractProgress`): Settings in another window
  shows "Another window is making a backup" with its progress and a Cancel button.

Tested by `LanSyncRuntimeSuite`
(`ios/PoutineMobileCore/Tests/PoutineMobileCoreTests/LanSyncRuntimeTests.swift`),
`AudioSessionOwnerSuite`, `FrameCheckedScriptMessageHandlerSuite`, `DeviceIndexOwnerSuite`, `VaultArchiveOperationsSuite`, `LanAutoSyncGateSuite` (PoutineSyncCore) and the
source guards `src/tests/ios-lan-sync-background-guard.test.ts` and
`src/tests/ios-per-process-owners-guard.test.ts`.

Closing a window releases its bridge: after `sceneDidDisconnect` the scene's
window, `PoutineBridgeViewController`, Capacitor bridge, web view and every plugin
instance deallocate, so each plugin's `deinit` releases its claims and
subscriptions (verified on an iPad simulator with the multi-scene flag flipped for
the test only: a second window opened with `requestSceneSessionActivation` and
closed with `requestSceneSessionDestruction`; within a second nothing of it was
left and the microphone fan-out was back to one subscriber). The one plugin that
had stayed alive, `PoutinePaperEditor`, registered itself as a script message
handler, which the web view's content controller retains; plugins register
through `FrameCheckedScriptMessageHandler` (`ios/PoutineMobileCore`) instead,
which holds them weakly and also drops every message that is not from the app's
main frame on its own origin (SC2).

`UIApplicationSupportsMultipleScenes` is on: an iPad can open several windows,
each with its own bridge, and every per-process owner above serves all of them.

## Device Index Owner

The iOS app's derived index is native (READ-6): one SQLite file per device for every vault, `Library/Application Support/index-v<N>.sqlite` (with the app-local `usage-v<N>.sqlite` and `embeddings.sqlite` beside it), owned by one per-process owner, `DeviceIndexOwner` (`ios/PoutineMobileCore`, installed at launch by `PoutineProcessOwners.installAtLaunch()`; the engine opens lazily, so launch never waits for it). The index logic itself is the TypeScript the desktop's index service runs (`src/services/deviceIndex/`), run in JavaScriptCore. Web views index nothing: opening one, or a second iPad window on the same vault, does no indexing.

- **JavaScript host.** The engines name no Apple framework (SYNC-5): they take a `JSBundleRuntime` (`swift/PoutineSyncCore`, target `PoutineJSHost`: evaluate a bundle, install host functions, call a method JSON in and out, map exceptions), and the platform edge injects the implementation: JavaScriptCore's `JSCBundleRuntime` (target `PoutineJSHostJSC`, the only shared target that imports it). On iOS `PoutineMobileJSRuntime` (PoutineMobileCore) hands it to the device index (`DeviceIndexService.Options.runtime`) and installs it for the merge engine (`MergeEngine.installRuntime`) at launch and in every vault runtime the factory builds; the Mac helper installs it in `MacLanSyncService`; each Swift test target passes or installs it itself. A merge with no installed runtime is a whole-file conflict, never merged text. The index bundle (`swift/PoutineIndexCore/Sources/PoutineIndexEngine/PoutineIndexBundle.generated.swift`) is built by `scripts/build-index-bundle.mjs` like the merge bundle (`index-bundle:check` in `generated:check`) from `src/services/deviceIndex/indexBundleEntry.ts`: `PoutineIndexEngine.write` runs the shared writer's commands, `read` runs one read-model operation through `runReadModelOp`. Each owner thread has its own `JSContext` (`IndexEngineContext`) and connection; the JavaScript reaches SQLite and the vault's files through host functions (`src/services/deviceIndex/jscPlatform.ts`), JSON in and out.
- **Engine and dispatcher** (`DeviceIndexService`, `IndexDispatcher`). One writer thread and three readers. Reads queue in arrival order and run on the first idle reader; `supersedes` replaces a client's older read, a client's reads are cancelled when it goes; writes are serialized. Automatic checkpoints are off: a PASSIVE checkpoint after each batch, and past the frame limit (4 096) the dispatcher holds new reads, drains the running ones and runs `TRUNCATE`. A schema change is a new versioned file built vault by vault while the readers stay on the old one (STORE-7).
- **Triggers** (native only). (a) `VaultWriteQueue` change events and commits, from any writer (a web view's save, quick capture, a native job); (b) `LanSyncRuntime`'s sync results, foreground and background (the BG task waits until the owner is idle before it finishes), and conflict resolutions; (c) the vault-open catch-up as a `.batch` job of the vault's write queue (`VaultGitCatchUp`: HEAD and the paths changed since the recorded commit, plus the queue's pending paths), or a rebuild when the index records no commit. One ordered chain per vault keeps them in order; a commit is recorded only once every path it changed since the recorded commit was read (the desktop's rule, STORE-11: a save commit stages the whole dirty tree, so the owner diffs it with `VaultGitCatchUp.commitChanges` as a `.batch` job and the writer reads what no batch read).
- **Transport.** `PoutineIndexSchemeHandler` (`ios/PoutinePlugins`) is registered for `poutine-index:` on every bridge web view's configuration (`PoutineBridgeViewController.webViewConfiguration(for:)`). The web view's read-model client posts `poutine-index://index/read?id=&op=&scope=&supersedes=` with the arguments (wire JSON, `text/plain`) and gets the outcome JSON (`src/services/readModel/client/schemeFetchTransport.ts`, the same protocol the desktop's MessagePort carries); a stopped fetch cancels its read; `unavailable` and `vault-root-conflict` arrive typed (the latter as `CopiedVaultError`). The owner's broadcasts reach every bridge through `NativeEventFanout` as `PoutineVault` `indexChanged`. The mobile CSP names `poutine-index:` in `connect-src`.
- **Plugin calls.** `PoutineVault.indexVaultReady` (the boot waits for its vault; it also reports the files the index could not read), `indexVaultIndexed` (read-your-writes after a save), `rebuildVaultIndex` (Settings "Rebuild index") and `indexedCopyOriginal` (the copied-vault flow).
- **Native screens.** A UIKit screen in the app process (the iPad paper editor) reads through the owner directly, with no web view and no scheme hop: `DeviceIndexOwner.nativeRead` runs a registered read-model operation on the owner's readers (`DeviceIndexNativeReads.swift`; `.unavailable` for a folder it does not index, a refused copy, an unbuilt vault or a failed read). The paper editor's `DigitalPaperPersonDirectory` resolves assignee text with `personTextResolution` (the TypeScript resolver over the bounded people index), labels and checks ids with `personCandidatesByIds` (asked again on each person change the owner broadcasts) and lists the chooser's page with `personContextPage`; it fails closed while the owner can't answer. `src/tests/ios-native-people-guard.test.ts` fails when a native screen lists the person folder or reads or parses person files.
- **Simulator checks.** `DeviceIndexSimulatorProbe` (`ios/PoutinePlugins`, Debug builds only) runs in the real app when launched with `-PoutineDeviceIndexProbe <report.json>` (`-PoutineDeviceIndexProbePhase main|windows|rebuild|background|sqlite|people`; the report lands in the app container's tmp folder): the vendored SQLite is the one running, a background sync then foreground, a second iPad window on the same vault, the paper editor's people resolved through the owner, and the rebuild and list-page timings the technical guide records ("The iOS owner"). `npm run ios:index:probe` (`scripts/ios-index-probe.mjs`, in `npm run native:nightly`) runs every phase as a gate on a fresh headless iPad simulator it deletes afterwards and asserts the reports (one full build on first launch, none for a second window or a background sync, the vendored SQLite, the caps in `config/ios-index-performance-targets.json`).
- **SQLite.** `swift/PoutineIndexCore` target `PoutineSQLite` is the only code that names the SQLite C API (open, prepare/step/bind/column, exec, WAL pragmas, checkpoints; one connection per thread, `SQLITE_OPEN_NOMUTEX`, cached prepared statements). It runs the vendored amalgamation `CSQLite` (`swift/PoutineIndexCore/Sources/CSQLite/README.md`: provenance, options, how to bump): SQLite 3.53.4, the version and compile options of Electron 44.9.3's `node:sqlite`, so the desktop's index service and the iOS owner run one SQLite and one query planner. `sqlite-version.json` there is the one pin (version, source id, SHA3-256, the Electron it matches, the compile options); `npm run sqlite:check` (in `generated:check`) holds the files, the header's `SQLITE_SOURCE_ID` and package.json's electron to it, so SQLite is bumped together with Electron, and `PoutineSQLiteTests` checks the running library's source id and `PRAGMA compile_options`. Each connection gets `node:sqlite`'s `DatabaseSync` defaults: foreign keys on, double-quoted string literals refused, defensive mode, extension loading off (compiled in, never enabled).
- **One process, two SQLite copies.** Apple's frameworks load the system `libsqlite3` into the app; the vendored copy is linked statically with every external symbol renamed `poutine_sqlite3_*` (a generated rename header), so `PoutineSQLite` can only call the vendored copy and nothing else can bind to it. Nothing but the owner opens the index files, so the two copies never share a database file. `DeviceIndexSimulatorProbe`'s `sqlite` phase checks it in the app: the engine's library and the owner's reader (over the scheme) report the vendored source id, while the system copy reports its own.

## Permissions And Suspension

Mobile features need explicit permission flows for local network, location
(home-arrival sync), Bluetooth, notifications, microphone, photos, camera,
speech/recognition, and Files access.
iOS can suspend background sync, transcription, and model work; operations need
checkpointed progress and user-visible retry/error states.

Mobile Settings must expose the same vault-level control points as desktop:
vault system prompt, official task extractor prompt, transcript prompt, and
speech recognition configuration. The speech backend section is titled "Speech
to text backend" and uses a backend picker instead of repeating that title as a
row label. Apple Speech is a supported backend: SpeechAnalyzer/SpeechTranscriber
by default (always on-device), with `SFSpeechRecognizer` only where SpeechAnalyzer
is unavailable for the locale; there the Apple Speech On-Device Only option maps
directly to `requiresOnDeviceRecognition = true`. Recording continues in the
background (`audio` UIBackgroundMode, see the technical guide), and no audio is
kept after its transcript. Status (E2): every streaming final is also
journaled natively (`SpeechTranscriptJournal`, text only, app container) until
the web layer has saved it, so a kill during background recording loses no
committed speech — the next launch/resume recovers it into the transcript. The
journal answers only left-over recordings: the recording any window streams now
is the one `AudioSessionOwner` holds (its claim carries the `recordingId`), and
`pendingTranscriptJournal` leaves it out, so another iPad window never recovers
a transcript that is still being recorded.
Apple Foundation Models (`apple-fm`, E3) runs through the
`PoutineFoundationModels` plugin over `FoundationModelsEngine.swift`, now in
`ios/PoutineSpeechCore` (target `PoutineFoundationModels`) and shared with the
Mac speech helper.

Mobile inputs use explicit `PoutineInputKind` metadata instead of generic text
fields. Names, people fields, object ids, object searches, dates, markdown bodies,
transcripts, chat composers, URLs, numbers, and prompt templates map to distinct
iOS keyboard, autocapitalization, autocorrection, smart punctuation, submit, and
accessibility behavior. Date fields use native date pickers and store
`YYYY-MM-DD`; prompt/config fields preserve exact text; markdown and chat inputs
protect `poutine://object/...` links from autocorrection; every icon-only input
must still provide a real accessibility label.

## Application Shell Architecture

The mobile app shell is shared TypeScript with native capability adapters. The
web layer owns object/domain UI, schema-driven panels, route intent, and shared
policy. Native owns operations the OS can interrupt, secure, permission-gate, or
optimize: filesystem access, Git, the LAN sync transport, speech, audio
playback, paper ink, share sheets, and long-running vault jobs.

The current shell has four boundaries:

**1. Domain core** — shared TypeScript, platform-neutral: schemas, IDs,
serialization, prompt construction, date policy, object relationships,
validation, preview metadata, search query shapes, object UI/list definitions,
and route/action models.

**2. Platform services** — TypeScript service contracts with per-platform
implementations. Electron implementations route through IPC/main-process
modules; mobile implementations route through Capacitor plugins. Shared policy
such as backup/restore action validation, sync state derivation, and panel
invalidation should live above those adapters when possible.

**3. App UI shell** — platform-specific layout over shared route actions:
Mac/Electron uses resizable sidebar, tab groups, and dense panels; iPad uses a
dockable sidebar, tab groups, and medium-density panels; iPhone uses a
slide-out menu, single navigation stack, and mobile-density panels. Mac/iPad map
open-object/list actions to workspace tabs and panels. iPhone maps the same
actions to navigation pushes. The iPhone stack is backed by the same ordered
tab model for tabs overview and swipe resolution, but it must not expose
desktop-style visible tab groups or keep a separate browser-style history stack.

**4. Data-driven object panels and lists** — `objectUiDefinition(kind)` and
`objectListConfig(kind)` are the shared object UI/list models. They compose
schema fields, generated rule metadata, related sections, actions, preview
requests, filters, sort options, body roles, and navigation capabilities. Panels
should use `ObjectPanelRenderer`, `SchemaFieldInput`, `FieldWrapRow`,
`ObjectReferenceFields`, shared related-list models, and density tokens instead
of forking components per platform.

Density tokens control field gaps, button size, row height, font size, picker
behavior, inline vs stacked layouts, and action overflow thresholds. Do not fork
components for Mac/iPad/iPhone when the difference is density or layout policy;
use shared tokens and `platformUiPolicy()` instead.

Native capability plugins (`ios/PoutinePlugins/Sources/PoutinePlugins`, jsName
is the Capacitor registration name; every method/event is defined once in
`shared/contracts/native/plugins/`, see `docs/native-contracts.md`):

- `PoutineVault`: filesystem, atomic writes through the vault write queue, vault mount/pick, backup/restore, pending native changes
- `PoutineGit`: libgit2 history/commit
- `PoutineLanSync`: discovery, pairing (QR show + camera scan), LAN sync, wake, home-arrival sync
- `PoutineSync`: sync health, conflict inbox
- `PoutineSecurity`: Keychain, pairing keys, biometrics
- `PoutineMLX`: model install/load/run/cancel
- `PoutineFoundationModels`: Apple Foundation Models (E3)
- `PoutineSpeech`: recording/transcription, transcript journal
- `PoutineCapture`: quick-capture outbox (Q1)
- `PoutineListeningPlayer`: native Learn listening playback (see "Listening")
- `PoutineNotify`: notification permissions/actions
- `PoutineShare`: Share Sheet and Safari handoff
- `PoutinePaperEditor` (class `PoutinePaperEditorPlugin`, source file `PoutinePaperPlugin.swift`): PencilKit paper editing
- `PoutineImage`: compression/thumbnails
- `PoutinePeopleDirectory`: people lookups with a Keychain token bound to origin (H2)
- `PoutineNavBar`, `PoutineDialog`, `PoutinePowerDim`, `PoutineDiagnostics`: native chrome, dialogs, display dimming, diagnostics

The app also loads one npm Capacitor plugin, `@capacitor/keyboard`
(`KeyboardPlugin`), for the keyboard show/hide events behind the safe-area
keyboard insets.

**Plugin registration.** The authoritative list is `capacitorPackageClassList`
in `scripts/lib/iosPluginClasses.mjs`. `scripts/patch-ios-config.mjs` writes it
into the generated `capacitor.config.json` `packageClassList` after every
`cap sync` (run by `npm run mobile:sync` / `mobile:run`). Capacitor's CLI only
discovers npm plugins, and with `autoRegisterPlugins` (the default) the bridge
registers exactly the classes in that list, so a plugin class missing from it
is silently unavailable: calls never reach Swift and
`Capacitor.isPluginAvailable()` is false. That is how the listening player
and `apple-fm` (`PoutineFoundationModelsPlugin`) were unusable on the phone; `scripts/lib/iosPluginClasses.test.mjs`
now checks every `Poutine…Plugin` class in `ios/PoutinePlugins` against the
list. The other lists are not authoritative:

- `PoutineBridgeViewController.capacitorDidLoad()` calls
  `bridge?.registerPluginType(...)` for most plugins, but Capacitor's
  `registerPluginType` returns immediately while `autoRegisterPlugins` is on,
  so those calls do nothing.
- `ios/App/App/App/PluginRegistration.swift` only references the plugin types
  so the linker keeps them in the binary for the runtime class lookup.
- The `packageClassList` in `capacitor.config.ts` is stale (12 entries); the
  patch script replaces it in the generated JSON.

There is no index plugin and no index in the web layer: the device index owner
("Device Index Owner") indexes from the write queue and the sync results, and when
it first opens a vault catches up on what git says changed since the commit the
index records (a background sync, the bootstrap migration's commit): HEAD and the
paths of `git diff <recorded commit> HEAD`, plus the write queue's uncommitted
paths, from libgit2 (`VaultGitCatchUp.swift`).
Nothing lists or watches the vault: only Poutine writes it (STORE-11), and the
app does not share its Documents folder with the Files app
(`UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` are off).

The web app calls plugins through service interfaces, never directly scattered
through components.

## Implementation Considerations

**PencilKit** — PencilKit inside a webview is not viable for row layout, cell
status, infinite scroll, row resizing, HTR, undo, and autosave. Present the page
editor as a full native screen via plugin. Do not pass strokes through JS.
Native owns the live ink session.

**Filesystem** — Capacitor's Filesystem plugin is sandboxed and path-based, not
equivalent to Electron's free filesystem access. Vault import/export, backups,
Git repo storage, image assets, and Files integration all require native design.

**Git** — There is no direct path to running Electron Git logic on iOS. Native
libgit2 via custom plugin is required. WASM Git is slow, limited, and still has
filesystem integration issues.

**Sync transport** — Discovery, pairing, signed envelopes, bundle transfer
and resume are Poutine's protocol (`PoutineLanSync` over `LanSyncEngine`),
not something Capacitor provides.

**MLX** — MLX Swift is native. A custom plugin with queue, status, and
cancellation API is required. The web UI calls it; native runs it.

**Offline reliability** — Local-first data safety is harder when critical writes
cross JS/native boundaries. Save object, asset, index, and commit must be
treated as an atomic operation, not separate JS calls that can be interrupted
halfway.

**Performance** — Large lists, markdown editing, images, assets, and local
indexing can strain webview performance. Pagination, virtualization, careful
memory use, and native help for heavy work are required.

The target shape remains:

```text
React/TS UI calls high-level native services:
  saveObject()
  queryObjects()
  syncWithDevice()
  runModel()
  editPaperInk()
Native Swift plugins own atomicity, permissions, lifecycle, and long jobs.
```

Not:

```text
React app calls 20 tiny native APIs and tries to orchestrate
Git/files/sync itself.
```

