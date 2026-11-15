# Vault Storage Boundary

Where each kind of state lives, who may write it, and the rules that state must satisfy. A requirement marked "Not met today:" names what the code does instead.

## Current state

### Vault files

The vault folder holds user data and the settings that travel with it:

- Object files (people, projects, tasks, notes, pages, chats and so on) and their assets.
- Git data.
- `settings/settings.yaml`, the shared vault settings file. It holds `systemPrompt`, the vault identity (`vaultId`, `createdAt`, `name`) and other settings that apply on every device.
- Sync metadata that must travel with the vault, such as `.poutine/sync/conflict-inbox.json`.

The current user is not in the shared file's effective value. It is a device-local setting, `currentUserByVault`, keyed by `vaultId`. `loadEffectiveVaultSettings()` (`src/services/vaultIdentityService.ts`) overlays it and falls back to the file's `currentUserId` when the device has none. Every device-local setting kept per vault (a map setting with `mapKey = "vault"`: the current user, `syncStatusByVault`, `remoteSyncByVault`, `peopleDirectoryConsentByVault`) moves to the new id when the vault takes a peer's `vaultId` through LAN sync: the `vault_join` `joined` event carries `vaultIdAdoption` (the id before and after), and the app-settings owner (Electron main for every helper event; the iOS platform API in each window) runs `carryAdoptedVaultSettings` (`src/domain/vaultIdAdoption.ts`). Nothing is keyed by the vault's folder, so a vault moved after an adoption keeps them. Native also records each adoption before it stamps the id, in the device-local `.poutine/sync/vault-id-adoptions.json` (`VaultIdentity.recordAdoption`, never synced, moved with the folder); the next vault open carries what it lists and removes it (`src/services/vaultIdAdoptionRecord.ts`), so an event no settings owner ran (the app killed mid-sync, main gone between the stamp and the event) is still carried. `remoteSyncByVault` is dropped, not carried: the relay's `main` holds the vault under its old id and refuses the new one (`RemoteGitRelayError.wrongVault`), so the user connects the joined vault's relay again.

### Vault identity

- `ensureVaultIdentity()` (`src/services/vaultIdentityService.ts`) stamps `vaultId`, `createdAt` and `name` into `settings/settings.yaml` when they are missing. It is single-flight per vault root.
- A vault that cannot be written (read-only) stays unstamped and uses `vaultIdForPath()` (`src/domain/vaultPathIdentity.ts`), a hash of the path.
- A folder that carries another folder's `vaultId` (a copy) is refused with `CopiedVaultError`.

### Write boundary for object files

`src/services/vaultSaveBoundary.ts` is the one write path for workspace object files:

1. Read the file as it is on disk.
2. If it no longer matches the base the in-app copy came from, three-way merge. An unmergeable change leaves the file untouched and goes to the sync conflict inbox (`src/services/localSaveConflictInbox.ts`, files under `.poutine/sync/conflicts/`).
3. Write with a revision precondition through `vault:writeFileIfUnchanged` (atomic in the Electron main process). A change that lands between read and write restarts the save.

Fields the schema does not know are carried over verbatim.

### Derived state inside the vault

These paths are inside the vault, excluded from Git (`.poutine/` and the other entries derived from `shared/vault-git-exclusions.json`), and never synced:

- `.poutine/instance-owner.json`: the per-vault instance lock (`electron/vaultInstanceLock.ts`).
- `.poutine/diagnostics/`: runtime diagnostics (`runtime-debug.jsonl`, `last-action.json`; `src/services/runtimeDiagnostics.ts`).
- `.poutine/logs/`: dated logs (`electron/vaultLogRetention.ts` prunes them).
- `.poutine/agent-runs.jsonl`: the agent run log (`src/domain/agentRunLog.ts`).
- `.poutine/tracker-mirror/`: tracker mirror records (`src/domain/trackerMirror/mirrorLinks.ts`).
- `.poutine/picked/`: attachment pick staging on mobile (`src/platform/platformApiTypes.ts`).
- `.git/poutine-agent-run-hold.json`: the agent run hold (`electron/agentRunHold.ts`).

`shared/contracts/runtime-internal/paths.json` lists the in-vault runtime paths that are never vault content.

### State outside the vault

- The SQLite read model is one index per device, outside every vault, keyed by `vault_id` inside the file (`electron/indexService/indexService.ts`, `index-v<N>.sqlite` in the app `userData` folder; see the technical guide, "Device Index Service"). On iOS the index owner marks its files excluded from backup.
- The Mac app's `userData` is `~/Library/Application Support/Poutine` for every non-temporary profile (`electron/runtimeProfile.ts`). A temporary profile (`POUTINE_PROFILE_DIR` or `--profile`, unpackaged builds only) gets its own `userData`.
- `userData` also holds `settings.json`, `session-state.json`, `scheduler-leases/` and the trusted vault list (`electron/main.ts`).
- Secrets live in the Keychain. A temporary profile uses a separate Keychain item name (`electron/secretStore.ts`).

## Requirements

### Vault content

- Vault files are the authority for user data (STORE-1). Object files are written only through the write boundary above.
- `settings/settings.yaml` is the one home for shared vault settings and for `vaultId`. There is no second identity file and no second shared settings file storing the same field.
- A copied vault carries the settings needed to open and use it, including its identity.
- The current user is never part of what syncs.

### Vault identity

- A vault has one durable `vaultId`, created once and stored in `settings/settings.yaml`.
- The id is never derived from the path or the name, and it does not change when the vault is renamed, moved, restored or opened on another device.
- A path-derived id is a fallback only for a vault that cannot be stamped.

### Derived state

- Derived state is rebuildable, device-local and never synced.
- Derived state is keyed by `vaultId`, not by path or name.
- Derived state lives outside the vault.
  - Met for the SQLite index.
  - Not met today: the instance lock, diagnostics, logs, agent run log, tracker mirror state and pick staging live under the vault's `.poutine/`, and the agent run hold under `.git/`. There is no per-vault app-support folder (no `VaultMeta` resolver in code).
- Diagnostics and logs stay local unless the user exports them.
- On iOS, rebuildable heavy state (indexes, caches, logs, diagnostics) is excluded from backup.
  - Not met today: only the device index files are marked; diagnostics and logs inside the vault are not.
- Vault Git status never lists indexes, logs, diagnostics, caches or sync temp files. The vault `.gitignore` is generated from `shared/vault-git-exclusions.json` and is byte-identical on desktop and iOS.

### Build channels

- Development and production builds do not share derived state on one device.
  - Not met today: every non-temporary Mac profile uses the `Poutine` support folder, so a dev build and a production build share the index and `userData`. Only temporary profiles are isolated.
- One storage resolver decides the app-private roots per platform and build channel. Feature code does not branch on `isDev` for paths.
  - Not met today: there is no such resolver; roots are chosen in `electron/runtimeProfile.ts` and in each owner.
- Dev and production iOS builds use different bundle ids and so different sandboxes.
  - Not met today: the only app bundle id is `app.poutine.mobile`.

### Preferences and session state

- App preferences and session state (`settings.json`, `session-state.json`) are separate from derived state. Changing where one lives does not move the other.
- Secrets live only in the Keychain. `UserDefaults` holds only small native pointers such as security-scoped bookmarks.

### Guards

- Tests keep the SQLite index, caches and sync temp files out of the vault tree.
  - Not met today: no test asserts that logs, diagnostics and the instance lock stay out of the vault; today they are in it.
- Tests show stamping is idempotent and single-flight (`src/services/vaultIdentityService.test.ts`). `npm run gitignore:check` shows the vault `.gitignore` matches the exclusions list.
