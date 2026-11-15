# Multi-Vault Session Design (Phase 8, Theme 2.2–2.3)

> **Status: built, with deviations.** Steps 1–6 and most of step 7 are on desktop, iPad and iPhone. Status names the differences (object panels stay primary-scoped; list panels have no `scope` field; the vault filter is `VaultFilterField` in the list toolbar; the mount UI is `VaultSwitcher`). Each device has one index of every vault, outside the vaults, with one owner (technical guide "Device Index Service", READ-6).

Design doc for mounting multiple vaults in one window. Vault identity is `ensureVaultIdentity()` in `src/services/vaultIdentityService.ts`. The current user is the device-local `currentUserByVault` app setting. LAN sync is vault-scoped.

## Problem

A window mounts more than one vault so a personal vault and a shared vault can be open together. `SavedWindowSession.vaultId` is the primary and `vaultIds` is the mounted set, primary first (`windowMountedVaultIds` in `src/platform/vaultIdentity.ts`). What shipped, and where it differs from the decisions below, is in Status.

## Constraints

The canonical summary of the architecture principles these constraints apply is [technical-guide.md#architecture-principles](technical-guide.md#architecture-principles).

- **Single-vault behavior stays byte-identical until the final step flips.**
  Every landing step below must be a refactor that is a no-op for one mounted
  vault.
- Vault content must remain copy-portable: nothing written inside a vault may
  reference another vault or a session-local vault set.
- The read-model owner boundary holds: no new broad in-memory scans; new list
  behavior goes through SQLite read-model queries (AGENTS.md rule).
- Every panel owns its state; a panel's vault scope must be explicit, never
  ambient (AGENTS.md panel rule).
- Multi-vault must not add new vault-internal derived state. (The index left the
  vaults altogether: the device's one index, outside every vault; a vault's
  leftover `.poutine/index.sqlite*` from an older build is deleted when it opens.)

## Decisions

### D1 — SessionContext holds a mounted-vault set with one primary vault

The session model becomes:

```ts
type MountedVault = {
  vaultId: string        // durable id from settings/settings.yaml
  path: string
  name: string
  color?: string         // per-vault badge accent
}

type SessionVaults = {
  vaults: MountedVault[]         // ordered; index 0 is the primary vault
  primaryVaultId: string
}
```

- The **primary vault** receives creations that arrive without an explicit
  vault (quick entry, share-sheet import, palette create actions) and is shown
  in the sidebar vault switcher (`VaultSwitcher`).
- `SavedWindowSession` gains `vaultIds: string[]` beside the existing
  `vaultId`; `vaultId` remains the primary for backward compatibility. Old
  sessions normalize to `vaultIds = [vaultId]` in
  `normalizeAppSettingsWithVaultIdentity()`.

Alternative considered — one window per vault with cross-window drag (status
quo plus polish): rejected because the roadmap vision is composition (merged
lists, one sidebar, cross-vault day view), which window-per-vault cannot give.

### D2 — Every panel is keyed by (vaultId, objectId)

`WorkspacePanel` gains a required `vaultId` field on every variant:

```ts
| { id: string; vaultId: string; type: 'task'; taskId: string }
```

- Panel identity for dedupe/focus becomes `(vaultId, type, objectId)` in
  `src/platform/objectPanelIdentity.ts` (`objectPanelObjectId()` grows an
  `objectPanelVaultId()` sibling).
- `SavedTab` persists `vaultId`; restore fills missing values with the
  window's primary vault, so existing sessions load unchanged.
- Non-object panels (`list`, `utility`, `eval`, `welcome`) also carry
  `vaultId`. *As built:* list panels have no `scope` field. A list shows the
  merged session whenever more than one vault is mounted, and "only vault X"
  is a per-list vault filter (`VaultFilterField` in
  `src/components/ListVaultControls.tsx`, state `vaultFilters` in
  `useMountedVaultsController`). A `vaultId: '*'` sentinel was rejected.

Alternative considered — keep panels vault-less and resolve at render time via
a global "active vault": rejected; it recreates ambient shared state across
panels, which the panel-ownership rule forbids, and makes two panels showing
the same object id from two vaults impossible.

### D3 — `poutine://object/` URIs stay vault-agnostic; vault scope is an app-layer dimension

Decision: **do not add a vault component to stored object URIs.**

- Object ids are created unique (random-suffix ids via `createShortId`), but a
  copied vault (a folder copy, mounted with its own identity) holds the same
  ids as its original, so two mounted vaults can share every id. A stored
  `poutine://object/<id>` still resolves inside its own vault first (below);
  everything the window holds across vaults keys by (vault, id): panels
  (D2), and merged list rows, whose React keys and drag/drop and selection
  comparisons use the row's `vaultId` (`DockListItem.vaultId`, set by the
  vault row scope; only a primary-vault row drags, takes a drop or is
  selected).
- URIs are written into vault content (note bodies via
  `objectReferenceMarkdown()` in `src/domain/objectReferenceLinks.ts`). A
  vault-qualified URI would embed a foreign key into portable content, break
  when a vault is cloned or forked, and make every existing note body a
  migration target. Vault content must stay self-contained.
- Resolution rule: a link found inside vault V resolves in V first; if absent
  and the session has other mounted vaults, the session resolver may fall back
  to them and must label the result with its owning vault. The fallback is a
  UI affordance, not a storage semantic — cross-vault links remain unsupported
  as durable references in v1.
- App-internal opens (`openObjectReference()`, `AppAction.openObject`) gain an
  explicit `vaultId` parameter; the URI is never the carrier of vault scope
  inside the app.

Alternative considered — `poutine://vault/<vaultId>/object/<id>`: rejected for
stored content (portability, migration cost); reserved as a possible future
*external* deep-link format (OS-level link handling), where explicitness is a
feature.

### D4 — Read model: one device index, one SQL query for the session

The device index holds every vault in one file keyed by `vault_id`. A session read is one SQL query over the vault set (`listRows` / `globalSearchRows` with an array scope, rows tagged `vaultId`, ties in mount order; `src/services/readModel/sessionReadSql.test.ts`). The owner is the technical guide's Device Index Service (READ-6). There is no per-vault SQLite fan-out and no TypeScript merge of list rows.

### D5 — Global vs per-vault state

| State | Scope | Where |
|---|---|---|
| Theme, density, font scale | global | app settings (unchanged) |
| Model/provider selection, Ollama URL, embedding model | global | app settings (unchanged) |
| API keys, tracing config | global (device) | secure storage (unchanged) |
| Current user | per-vault, device-local | `currentUserByVault` (already landed) |
| System prompt | per-vault, synced | `settings/settings.yaml` (unchanged); people are `person/*.toml` objects, keyed by email |
| Remote sync config | per-vault, device-local | `remoteSyncByVault` (already keyed) |
| Panel layout / tab groups | per-window | `SavedWindowSession` (gains vaultIds) |

Per-vault model selection was considered and deferred: `selectedModel` stays
global; chats already support per-chat model override (`chatVault.ts`), which
covers the practical need.

## Detailed Design

### MountedVaultRuntime

Everything that is currently "the vault singleton" becomes an instance owned
by a runtime record, one per mounted vault (design sketch; the built interface
is `MountedVaultRuntime` in `src/app/mountedVaultRuntime.ts`, owned by
`createMountedVaultSession()` in `src/app/mountedVaultSession.ts`):

```ts
type MountedVaultRuntime = {
  vaultId: string
  path: string
  records: VaultRecordsCoreApi      // workspaceObjects + per-kind indices
  index: PoutineIndex | null        // SQLite read model
  writeCoordinator: VaultWriteCoordinator
  watcherHandle: VaultWatchHandle
  settings: VaultSettings
  currentUserId: string             // resolved via currentUserForVault()
}
```

- `useVaultBoot` refactors into `useMountedVaultBoot(vaultRef)` — the same
  boot pipeline (wait for the device index owner's `vaultReady`, read the
  persisted ids, subscribe to changes) run per mounted vault. The single-vault app calls it once; nothing else changes.
- *As built:* `VaultRecordsContext` stays the primary vault's records; each
  other mounted vault's records live in its runtime. (The planned map plus
  compatibility hook was not needed, because object panels stay
  primary-scoped; see "M2 decisions".)
- The change subscription in `useVaultBoot.ts` routes events per vault through
  `classifyVaultChange()` / `vaultChangesForVault()`
  (`src/app/vaultChangeClassification.ts`).

### Per-vault sync and watcher lifecycles

- **Electron main**: `electron/vaultMountRegistry.ts` keys every mounted root
  by its canonical path (no file watcher: only Poutine writes the vault,
  STORE-11); the write queue's change events carry the root. The vault instance lock
  (`claimVaultInstanceLock()` in `electron/main.ts`) is claimed per mounted
  vault.
- **Git auto-commit**: the vault write queue (`electron/vaultWriteQueue.ts`)
  keeps one queue per vault root, shared by every window — multi-root ready
  as-is.
- **LAN sync**: the helper is configured with one `repoPath` today
  (`configureLanSync`). Multi-vault requires the helper to manage a set of
  repos; discovery/pairing stays device-level, and sync sessions are already
  `(device, vault)` scoped after Theme 1.3. The helper gains
  `add_repo`/`remove_repo` commands; `LanSyncEngine` repo contexts run per
  mounted vault. This is the largest Swift-side change and is isolated behind
  the existing `app:lanSyncCommand` bridge.
- **Remote git relay**: `remoteSyncByVault` config is already per-vault;
  `MacRemoteGitSyncService` runs per repo path.
- Unmounting a vault tears down, in order: watcher subscription → pending
  write flush (the `flushVaultWritesBeforeSync` analog) → git commit flush →
  sync deregistration → index handle close → records release.

### Sidebar and merged lists

- Sidebar sections (tasks, notes, …) show session-merged counts via
  `querySessionListRows`. Rows in merged lists render a small per-vault badge
  (color dot + vault initial) supplied by `ObjectPreviewRow` metadata — a new
  vault-badge item in the shared preview model, not per-panel JSX
  (per `docs/ui-component-strategy.md`, extend `ObjectPreviewMeta`).
- The sidebar `VaultSwitcher` becomes the vault switcher/mount manager: shows
  the mounted set, a "Mount vault…" action, per-vault sync status, and primary
  selection.
- Lists get a vault filter, so "only vault X" is filter state, not a fork
  (built as `VaultFilterField` in the list toolbar, not in
  `ObjectFilterPopover`).

### Openers and creation

- `openObjectReference({ kind, id, mode })` gains `vaultId`. Callers that
  have a row (lists, search, palette) pass the row's vaultId. Callers that
  resolve a bare URI use the D3 resolution rule.
- Creation targets a vault explicitly. Default target = primary vault; a list
  filtered to one vault creates into that vault (built as `createInVault` in
  `useMountedVaultsController`, which brings that vault forward first).
- Drag/drop between panels of different vaults is **copy**, never move, in
  v1 (object ids keep their owning vault; a cross-vault move is a
  clone-and-delete the user performs explicitly).

### Registry ids

A folder has one registry record, keyed by the id the window reads the vault
under: the path-derived id until `settings/settings.yaml` carries a stamped
`vaultId`, then that id. `normalizeAppSettingsWithVaultIdentity()` reads the
registry as stored: no alias reader, no rewrite of `lastActiveVaultId`, window
or tab `vaultId`s, or `currentUserByVault` / `remoteSyncByVault`.

A new folder is registered under its path-derived id (the vault chooser,
Create Vault) and stamped when it first boots. The window then reads it under
the stamped id, and its next tab layout save registers the stamped record in
the same update that makes it `lastActiveVaultId` (`vaultActivationPatch` /
`registryWithVaultRecord` in `src/platform/vaultIdentity.ts`, called by
`electron/windowSessionStore.ts` with the folder main resolved from the
window's opened roots). The path-derived record of that folder goes then; a
record already under the stamped id is never overwritten (a copy cannot take
over the original's record). Every window session that named the path-derived
id (a window opened by `app:newWindow` before the first window saved under the
stamp, or a mounted set) names the stamped id in that same update: no session
keeps an id whose record went. A new window opens under its source window's id
only while that id names a record (`newWindowVaultId`), else the active vault.
`lastActiveVaultId` only ever names a record that exists (STORE-6).

On iOS and iPadOS the device holds one vault, inside the app's data container,
whose absolute path changes on an app update or reinstall. The Capacitor
platform (`mobileSettingsForVaultPath` in `src/platform/capacitorPlatformApi.ts`)
reads the stamped `vaultId` from `settings/settings.yaml` on every app settings
read and write and registers the vault under it, with the current path as the
record's `path`: the vault id, the window sessions and their tabs keep naming
the vault after the container moves. The path-derived id stands only while the
vault is unstamped.

## Migration / Compatibility

- App settings add `vaultIds` for a window that has more than one mounted
  vault. A saved vault id is not rewritten to another id.
- Saved tabs without `vaultId` hydrate with the window's primary vault.
- Vault content: zero changes. No vault file format is touched by this
  design (D3 guarantees it).
- Mobile: multi-vault on desktop, iPad **and** iPhone. The
  runtime (M1) is platform-agnostic: iOS mounts vaults natively
  (`PoutineVault.mountVault`, per-vault git + LAN engine). The phone-sized
  mount UI (Settings › Mounted vaults) and merged lists landed in M2.

## Security / Sharing Notes

- Mounting a vault grants the window full read/write to it; privileges
  (Theme 2.4) are enforced at the sync layer later, not by the session model.
- Cross-vault fallback resolution (D3) must label results with the owning
  vault so a shared-vault object is never mistaken for a personal one.
- Chat context: a chat lives in one vault; attaching context objects from
  another mounted vault would leak content across sharing boundaries when the
  chat's vault is shared. v1 rule: chat context pickers are scoped to the
  chat's own vault.

## Test Strategy

- Unit: session query fan-out/merge (ordering, limits, vault tagging) over
  two in-memory indexes; a stored vault id is not rewritten; `SavedTab`
  hydration with and without `vaultId`.
- Guardrail: a test that single-vault snapshots of `PersistedTabLayout`,
  read-model rows, and panel identity are byte-identical before/after each
  landing step (steps 1–5 below must keep it green).
- Integration: mount two `createTestVault` fixtures; assert merged task list
  ordering, per-vault badges, creation targeting the primary vault, unmount
  teardown (watcher unsubscribed, index closed).
- Sync: two mounted vaults each LAN-syncing to distinct peers; assert events
  route to the right vault runtime.

## Steps

| Step | Work | Size |
|---|---|---|
| 1 | One registry record per folder, under the id it is read by (no alias rewrite) | S |
| 2 | `vaultId` on `WorkspacePanel`/`SavedTab`/openers, hydrated from the (only) mounted vault; identity helpers | M |
| 3 | `MountedVaultRuntime` extraction: `useVaultBoot` → per-vault boot; records/index/write-coordinator instantiated per runtime (still exactly one) | L |
| 4 | Session read-model layer with one-element pass-through; rows gain `vaultId` | M |
| 5 | Main-process multi-root watch/commit plumbing + LAN helper `add_repo`/`remove_repo` (dormant behind one-vault sessions) | L (Swift + Electron) |
| 6 | **Flip**: mount UI in the sidebar `VaultSwitcher`, `vaultIds` persistence, merged lists + badges, vault filter, creation targeting | L |
| 7 | Polish: cross-vault copy on drag, day-view merge, per-vault sync status surfaces | M |

Steps 1–6 are built. Step 7 is open for cross-vault drag copy and the merged day view.

## Status

Steps 1–6 have landed on desktop, iPad **and** iPhone; step 7 has landed except
cross-vault drag copy and the merged day view, which are not done. A window mounts vaults beside its primary from
the sidebar vault switcher (desktop) or Settings › Mounted vaults (all three
platforms); main lists, global search and the command palette show every
mounted vault, badged per vault; a row of another vault opens in that vault.

| Step | State | Notes |
|---|---|---|
| 1 | Landed | A stamped vault is registered under its stamped id when its tab layout saves under it, together with `lastActiveVaultId`. |
| 2 | Landed (M2) | `vaultId` on `WorkspacePanel`/`SavedTab`; `makeOpenObjectReference` honours a request's `vaultId`: another mounted vault's object opens through `openInVault`. Object panels themselves stay primary-scoped (deviation from D2, below). |
| 3 | Landed (M1) | `createMountedVaultSession()` owns every mounted vault's runtime. M2: `mount` opens the folder with the platform (`watchVault`) before reading its identity — iOS refuses files of an unmounted root — and hands a vault that becomes the primary over without dropping its watcher/sync context. |
| 4 | Landed (M2) | A session read is one SQL query over the vault set: `listRows` and `globalSearchRows` with a multi-vault scope ORDER BY / LIMIT across the vaults, ties in mount order (`vaultScopeOrderSql`), rows tagged `vaultId` (`src/services/readModel/sessionReadSql.test.ts`). The window's session view (`useAppShellReadModel`, `sessionView`) answers the main lists, global search and palette from the session while more than one vault is mounted (the primary's view otherwise; `useMergedMainLists`); pickers and references stay primary-scoped. "My tasks" names each vault's own current user (`withVaultCurrentUsers` in the transport, `vaultCurrentUserIds` in the task assignee filter); a vault with none has no "mine" rows. |
| 5 | Landed (M1) | Unchanged. |
| 6 | Landed (M2) | Mount UI (`VaultSwitcher` "+N", mount beside / unmount / bring forward / mount from the chooser; `MountedVaultsSection` in Settings on iPhone, iPad and desktop); `SavedWindowSession.vaultIds` persisted and restored; merged lists + per-vault badges; a per-list vault filter (All vaults / one vault, `VaultFilterField` in the list toolbar rather than the filter popover); "New" on a list creates in its filtered vault, or asks which vault on a merged list (another vault is brought forward, then the object is created there); share (Quick Entry) and in-app browser clips ask for the destination vault. |
| 7 | Landed except drag copy + day view (M2) | Landed: "Load more" past the first merged page for object lists, the task list and search — each click re-runs the list's one session query with one more 250-row page (`useMergedListPaging`; reveal rules in `src/components/dockListPaging.ts`); per-vault sync status (repo-tagged events recorded against the vault they name, shown in the mount manager); copied-vault detection; iOS remembers folders picked outside the app container as security-scoped bookmarks in app-local state, re-grants them at launch and asks to "Pick again…" when one went stale. **Not done:** cross-vault copy on drag (another vault's rows are not draggable) and the merged day view (it stays primary-only; the task list's calendar mode reads the merged view). A single-vault list pages the same way, re-querying the primary once it asked for more than its first page. |

### M2 decisions

- **Object panels stay primary-scoped; another vault's object brings that vault
  forward.** Every panel editor, draft, save path and reference picker of the
  shell is bound to the primary vault's records and write coordinator. Rather
  than parameterize all of them (D2's full form), opening an object of another
  mounted vault (`openInVault`) makes that vault the window's primary — the
  previous primary stays mounted, its drafts are flushed and its object tabs
  close (the S7 switch hygiene) — then opens the object. Merged rows of another
  vault are badged and opt out of the row actions that would act on the primary
  (context menu, selection, swipe, drag: `foreignVault`). On iOS the switch is
  per app session: after a relaunch the native primary returns and the other
  vaults are mounted again from `vaultIds`.
- **Persisted mounted set.** `SavedWindowSession.vaultIds` (primary first, only
  with more than one vault, so one-vault sessions stay byte-identical) is written
  through `window-session:save-mounted-vaults` (desktop store / iOS settings)
  together with the registry records of vaults mounted from the chooser; it is
  restored once the primary is ready. A registered folder is mounted without the
  chooser only while it still carries its registered durable id
  (`vault:trust-known`; the registry is renderer-writable, the folder's own
  `settings/settings.yaml` is not).
- **Copied vaults.** A folder that reuses the durable id of another folder that
  still carries it (mounted here, or known in the registry and verified on disk)
  is a copy: `mount` refuses it with `CopiedVaultError`, and the UI offers "Give
  the copy its own identity" (`giveVaultNewIdentity`: new `vaultId` +
  `createdAt` in the copy only, device-local current user carried over).
- **Capture destination.** With more than one vault mounted, Quick Entry (where
  share-sheet imports land) and the in-app browser's Clip ask "Save to vault" /
  "Clip to vault" (default: the primary). Another vault's Quick Entry is written
  through that vault's runtime into its Inbox; a clip passes the vault id and
  main honours it only for a vault mounted in the sending window.
- **iOS folder picking.** `PoutineVault.pickVaultFolder` picks a folder to mount
  without switching the primary. The pick is remembered as a bookmark in
  Application Support (`MountedFolderBookmarkStore`, never in a vault); at launch
  each bookmark is resolved, opened with security-scoped access and granted to the
  mounted-vault registry (an OS-stale bookmark is refreshed). A bookmark that no
  longer resolves or opens is reported by `listMountedFolderGrants` as `stale`:
  the vault is not auto-mounted and the mount manager offers "Pick again…".
- **Load more.** A merged list asks for one more 250-row page per "Load more":
  `useMergedListPaging` grows its limit (pages × 250, reset when its query, filters
  or vault filter change) and the list re-runs its one session query with it (there
  is no per-vault cursor); fetched rows are revealed 100 at a time first
  (`src/components/dockListPaging.ts`).
  Search knows only that a full page may have more, so its button shows no total.

Tests: `sessionReadSql.test.ts` (a session read is one SQL query),
`vaultRowScope.test.ts`, `useMountedVaultsController.test.tsx`,
`mountedVaultSession.test.ts` (copied vaults, handover, open-before-identity),
`knownVaultTrust.test.ts`, `vaultIdentity.test.ts` (vaultIds left as stored,
clip destination), `MountedVaultsSection.test.tsx`, `VaultSwitcher.test.tsx`,
`QuickEntryDialog.test.tsx`, `quickEntryMountedVault.test.ts`,
`BrowserPanelClipDestination.test.tsx`, `syncStatusStore.test.ts`,
`useMergedMainLists.test.tsx`, `useMergedListPaging.test.tsx`,
`src/components/dockListPaging.test.ts`, `ListVaultControls.test.tsx`; Swift
`MountedFolderBookmarkStoreTests`; Electron `tests/electron/multi-vault.e2e.ts`
(mount/unmount, bring forward, 300-row load more, vault filter, New in another
vault); Playwright WebKit `tests/playwright/multi-vault.mobile.spec.ts` (iPhone +
iPad).

### Runtime contract (M1)

- **Event routing.** Watcher, sync and index events go to the runtime they
  belong to by vault id, then canonical root, never by raw path string
  (`src/domain/vaultEventRouting.ts`). Untagged events (older helpers,
  single-vault native bridges) belong to the primary vault only.
- **Change classification** (`src/app/vaultChangeClassification.ts`): object
  files → scoped reindex; `chat/` → chat list; `settings/settings.yaml` and
  the extractor config → settings reload. The renderer's own writes are
  ignored.
- **Teardown order** on unmount: event subscriptions → pending writes → git
  commit flush → sync deregistration → watcher + instance lock → index close
  → records release. The watcher/lock is held until the vault's writes are
  flushed, one step later than the original list.
- **Sync contexts.** Desktop: the helper's launch `--repo-path` is the first
  served repo; others arrive as `add_repo` (adds before removes, so a switch
  never drops to pairing-only). A command that names no vault addresses the
  sending window's vault; each vault keeps its own git queue, remote relay
  config and push timer. iOS: mounted vaults' engines drive their own
  background sync; the renderer's auto-sync engine keeps serving the primary.
- **Tests.** `src/app/mountedVaultSession.test.ts` (two mounted vaults: edits,
  external change, LAN sync, search — no cross-vault reads or writes; memory
  flat across 10 mount/unmount cycles), `HelperMultiVaultE2ETests` (one real
  helper process per device serving two vaults, no cross-vault writes).

Vault-switch hygiene that now holds (S7), and that the step-3/5 runtimes must keep:

- **The index is the device's.** No window holds, builds or tears down an index:
  the device index owner keys every row by `vault_id`, one ordered chain of writes
  per vault (technical guide "Device Index Service"). A vault switched to a new id
  (stamped, or a copy given its own) holds its reads until the owner answers for
  that id (`holdReadsUntilVaultReady`).
- **Switch discards vault-scoped UI state.** After flushing A's drafts to A,
  `openVaultPath` closes every panel except welcome/list/date/utility/browser. It
  also clears drafts, selection and merge hints. A superseded switch does not
  apply its late results.
- **Single-flight stamping.** `ensureVaultIdentity` shares one in-flight promise
  per root, so `openVaultPath` and the boot effect cannot stamp two ids.
- **Sync events tagged.** The helper's per-vault contexts tag every event but the
  device-level ones with `repoPath` + `vaultId`; main sends a tagged event only to
  the windows that opened its vault, and Join answers the vault its prompt named
  (`electron/lanSyncEventTags.ts`, `src/app/vaultJoinPrompt.ts`). The boot handler
  drops events for another vault (`src/app/syncEventVaultFilter.ts`).
- **Change filter** (queue changes and sync reports) reloads config on `settings/settings.yaml` of its own vault only.
