# Shared vaults and git remotes (design)

Status: built. Remote Sync on one shared
`main` with the server's access as the trust, the members file gone, Open shared vault (Mac), the
tracker mirror per person for every mounted vault with the link defaulting to the vault's remote,
Remote Sync on iPhone and iPad, and the test harness's environment and checker. Not built yet:
commit authors as the person, Open shared vault on iOS, and the rest of the test harness (see
"Not done yet" below). The test that proves it is
[gitlab-multi-user-test-plan.md](gitlab-multi-user-test-plan.md).

## The two ways a vault syncs

| | Between your own devices | Through a git remote |
|---|---|---|
| Transport | Poutine's LAN sync, between paired devices | standard `git fetch` / `git push` over HTTPS |
| Who is trusted | the devices you paired | whoever the git server lets push |
| Identity | each device's pairing key | the git server's user who pushed |
| Access | your paired devices, full access | the server's roles (GitLab: Reporter reads, Developer writes) |
| History | merged on each device into its `main` | one shared `main` on the remote |
| Platforms | Mac, iPhone, iPad | Mac, iPhone, iPad |

A vault can use either or both:

- **A personal vault** syncs between your own devices over LAN and, if you want, to a git remote
  that only you can push to: an off-site backup, and a way for your devices to sync when they
  are not on the same network.
- **A shared vault** has a git remote that several people can push to. Each person's own
  devices can still sync with each other over LAN.

Both transports feed the same local `main`. LAN sync already merges into `main` as real git
commits, so the commits a Mac pushes to the remote are the same ones its paired iPhone has.
The two transports never disagree about history: at worst one of them merges what the other
already brought.

Pairing is for your own devices only. A colleague is never paired: they get a vault through
its git remote.

## Decisions

1. **Git server access is the trust for a remote.** Anyone the server lets push to the project
   may change the vault. No device pairing, no device signatures, no owner approval.
2. **One shared `main` on the remote**, used by standard push and fetch. No per-device or
   per-user branches.
3. **Each person pushes their own changes with their own token**: commits to the repository,
   and changes to the vault's issues in the tracker mirror.
4. **A new member opens a shared vault from its address and their token.** No pairing and no
   shared network.
5. **iPhone and iPad push to and fetch from the remote themselves**, not only through a Mac.
6. **"Erase a note from remote history" stays**, and only works when the remote's `main` is
   not protected. On a protected `main` it is refused with a message saying why.
   After an erase, the remote's `main` no longer descends from the other devices' `main`, which
   step 5 of a round refuses as "moved backwards". So an erase also pushes
   `refs/poutine/rewrite/<new head>`, naming the old head it replaces. A device that finds it
   moves its own commits made since the old head onto the new `main`, instead of refusing it,
   and drops the old history. Without that, the next push from another device would bring the
   note back.
7. **The members file goes** (`settings/members.yaml`, `settings/members.sig`, roles, bound
   devices, the owner signature) with its checks and its UI. Paired devices are always the same
   person's, and a shared vault's access is the git server's.
8. **A vault's tracker link defaults to its own git remote.** When the vault's remote is a
   GitLab project, adding a GitLab tracker link fills in that project's address and path, so a
   vault's tasks mirror its own project's issues unless the person picks another one.

## How a remote round works

One round, the same code on Mac and iOS (PoutineGitCore):

1. Commit pending local edits (drafts flushed first, under the repo write lock, SYNC-3), as today.
2. Fetch the remote's `refs/heads/main` into a scratch repository that borrows the vault's
   objects, as today's relay fetch does, so the network exchange never writes the vault's
   `.git`.
3. Remote `main` absent: the remote is empty. Check its privacy, then push `main` to create it.
4. Otherwise, check that the remote tree's `settings/settings.yaml` has this vault's `vaultId`.
   A different id or no id means it's the wrong remote: refuse and push nothing.
5. Import the fetched head through the existing passive import (`SyncCoordinator.applyPassiveBundle`),
   with the tracking ref `refs/remotes/origin/main`: tree validation, the vault format gate,
   the mass-deletion hold, the structured merge, conflict records and resolution records, all
   unchanged. The import stays forward-only: a remote `main` that moved backwards (a force push)
   is refused and reported.
6. Push local `main` to the remote's `main`, never with force. If the server rejects it
   because someone pushed in the meantime (non-fast-forward), go back to step 2. Give up after
   5 tries with a short random wait between them, and say so. The next round tries again.
7. A person who can't push (GitLab Reporter, or a protected branch they may not push to) gets
   a read-only vault. The round fetches and merges but never pushes. The app says the vault is
   read-only for them, and their local edits stay local, marked as such.

When rounds run is unchanged: about 30 s after local commits settle, every 5 minutes, when the
app comes to the front, and on "Sync now". On iOS also in a background refresh task.

### Joining a shared vault

**Open shared vault** (Mac and iOS) asks for the address and a token, then:

1. runs the privacy check;
2. fetches `main` into a new empty vault folder and checks it out (the vault's id comes from its
   own `settings/settings.yaml`);
3. opens it like any vault and saves the remote config and the token for it on this device.

Joining an existing vault folder that already holds notes is refused. Merging two vaults is
not part of this.

### Who made a change

- Commits are authored by the person, not the device: the name and email the git server
  reports for the token (GitLab `GET /user`, GitHub `GET /user`), falling back to the vault's
  "who am I" person. The device id moves into a `Poutine-Device: <id>` trailer. Today's
  `Poutine <deviceId>` / `<deviceId>@poutine.local` author goes.
- The server records the pusher of every push. That is the identity a shared vault trusts.

### Protecting the history

The setup doc tells the vault's maintainer to protect `main` on the server: Developers may
push, force push is off. GitLab CE can do that (it protects by role, not per user, which is all
this needs). Poutine never force-pushes a remote.

## Chats

LAN sync and Remote Sync feed one local `main`, and a remote round pushes that `main` whole: no
per-path filter, no second branch. So a path can't be on `main` for your own devices and off it for
the remote. What this means for chats:

- **A personal vault** (with or without a remote only you can push to): chats sync as before,
  between your own devices.
- **A shared vault** has `sharedVault: true` in `settings/settings.yaml`. Every device then keeps
  `chat/` out of git through its own `.git/info/exclude` (the line `/chat/`; Electron
  `keepChatsLocal`, iOS `VaultChatExclude`). A chat there stays on the device that started it,
  **also from your own other devices**: one `main` can't carry it over. That is the only reading
  that keeps chats from the other members. A backup (git bundle) of a shared vault doesn't hold its
  chats either.
- **Marking.** **Open shared vault** marks the new vault (and commits the flag, so the remote learns
  it). On a Mac, **Connect** has a checkbox, "Other people can use this repository"; Connect refuses
  a vault whose history holds any `chat/` file, since that history would be pushed. iOS has neither
  yet, but honours the flag when it syncs in and never sets it.
- **The push guard.** A device that later merges chats in from an own device with an older state is
  caught at push: a shared vault whose `main` tree holds `chat/` doesn't push and says why
  (`RemoteRelaySyncError.sharedVaultHoldsChats`, checked before every push of a round).
- `shared/vault-git-exclusions.json` is global and doesn't list `chat/`: it would stop personal
  vaults syncing chats.

## Tracker mirror in a shared vault

Each member's app mirrors the vault's linked project with that member's own tracker token.
The single runner device goes.

- **Merge base per device.** The records file was synced and written only by the runner; it
  is now device-local (`.poutine/tracker-mirror/records/<linkId>.json`), so each app keeps its own last-synced value per task field and
  no two apps ever write the same file.
- **Inbound changes** (made on GitLab): every member's app applies them to its copy. They are
  the same edit on every copy, so the git merge takes them without a conflict.
- **Outbound changes** (made in Poutine): pushed to GitLab by the app of the person who made
  them. An app sees a task field that differs from its merge base and pushes it only when this
  device made that change (the task file's latest commit names this device in its subject). A change that arrived through sync waits a grace period (10 minutes) for its author's
  app. If GitLab still doesn't have it after that, this app pushes it, so an author who went
  offline before their app pushed doesn't lose the change.
- **Creates** follow the same rule: the creator's app creates the issue, with the Poutine task
  marker. Other apps wait the grace period, then look the issue up by its marker before
  creating it (`findCreatedItem`, already there).
- The mirror runs for every vault the app has open, not only a window's primary vault.
- Adding a GitLab link to a vault whose remote is a GitLab project fills in that project
  (decision 8): the address and the project path come from the remote URL. A pasted project
  link or a typed path still wins.

## Where it lives

A round is `RemoteRelaySyncService` (`swift/PoutineGitCore/Sources/PoutineGitCore/RemoteRelaySyncService.swift`)
on `RemoteSyncScheduler`: fetch and push `refs/heads/main`, read the vault id from the remote
`settings/settings.yaml`, and never force-push. The Mac helper drives it from
`MacRemoteGitSyncService` (`mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/MacRemoteGitSyncService.swift`),
including Open shared vault. iPhone and iPad drive the same scheduler from
`PoutineRemoteSyncRuntime` (`ios/PoutinePlugins/Sources/PoutinePlugins/PoutineRemoteSyncRuntime.swift`).
There is no members type and no `settings/members.yaml`. Tracker records are device-local under
`.poutine/tracker-mirror/`, and the mirror starts for each mounted vault
(`src/app/useVaultBackgroundServices.ts`). A new GitLab link can start from the vault's remote
(`trackerLinkDraftFromRemote` in `src/app/trackerMirrorSettingsModel.ts`).

What is still open is under "Not done yet".

## Architecture principles touched

SYNC-3 (the round still writes the vault only under the repo write lock) and SYNC-7 (vault
joins: kept for LAN, and a remote clone only into an empty folder) stay as they are. SEC-1
for the tracker relay is unchanged. The members file is gone. Access is the git server's role,
as `docs/technical-guide.md` (SYNC-9) and `docs/remote-git-sync.md` describe.

No backwards compatibility (AGENTS.md "Product Rules"): existing device branches on remotes,
existing members files and synced tracker records are dropped outright, with no reader for the
old layout.

## What landed

What is still open is under "Not done yet" (person authors,
Open shared vault on iOS, iOS rounds after a save, the tracker's uncommitted-edit grace, and the
rest of the test harness). The mirror for every mounted vault has landed.

1. Remote round on shared `main` with retry, the vault id check, and server access level (Mac).
   Device branches and signatures are gone. Person authors are not.
2. Open shared vault (Mac).
3. Remove the members file and its checks.
4. Tracker mirror per person: device-local records, the own-changes and grace rule, every mounted vault.
5. iOS remote sync. Open shared vault on iOS is not built.
6. The GitLab multi-user test, Mac (gitlab-multi-user-test-plan.md). The harness environment and
   checker landed; the rest of that plan has not.

## Not done yet

- **Commit authors as the person.** Commits are still authored `Poutine` plus the device name or
  id, with email `<id>@poutine.local`, not the person's name and email. GitLab records the pusher,
  so who pushed is the token's user.
- **Open shared vault on iPhone and iPad.** iOS syncs a vault whose remote is set, but can't clone
  one yet; a member who only has an iPhone gets the vault from their Mac over LAN first.
- **iOS rounds after a save.** iOS runs a round on "Sync now", every 5 minutes in the foreground
  and in the background refresh, not 30 s after local commits settle as the Mac does. A background
  launch with no web view has no remote config yet, so it skips the remote.
- **An uncommitted local edit** counts as another device's change for the tracker mirror until it
  is committed (seconds after a save): the task file's latest commit decides.
- **The rest of the test harness**: the app profiles, the CDP steps, the GitLab-side actions and the
  runner (docs/gitlab-multi-user-test-plan.md "Building it").

