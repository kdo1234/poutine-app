# Remote Sync (a vault's git remote)

A vault can sync through a git remote: GitLab, GitHub, Gitea or Forgejo, or a bare repository on a
path. The remote holds **one shared `main`**, pushed and fetched with standard git. It serves two
cases with the same code (docs/shared-vaults-design.md):

- **Your own devices**, when they are not on the same network, and as an off-site backup. Your
  devices also sync with each other over LAN (paired devices); both feed the same `main`.
- **A vault shared between people.** Each person's app pushes their own changes with their own
  token. Whoever the server lets push may change the vault: the server's access is the trust, and
  nobody pairs with anybody else.

Merging stays on the devices: every device fetches `main`, merges it through the same passive
import a LAN sync uses, and pushes `main` back. On Windows that round is `PoutineGitRemote`
(it links `PoutineGitCore`). Electron answers the merge calls in its own JavaScript engine.
The Mac helper and iOS keep JavaScriptCore.

## What the remote looks like

- `refs/heads/main`: the vault. Its `settings/settings.yaml` names the vault's id. **One remote
  maps to exactly one vault**: a remote whose `main` names another vault is refused, and so is a
  remote with refs but no Poutine `main` (an unrelated repository). An empty remote is created by
  the first push.
- `refs/poutine/erase/<head>` (`<head>-<n>` for the nth erase that ended at the same head): one
  annotated tag per "Erase a note from remote history", on the rewritten head, saying which note went
  and which head it replaced (see "Deleting"). Each erase push names every erase the device kept,
  each at the head this rewrite moved it to, and deletes the remote's other erase tags, so a peer that
  missed several erases finds all of them in the history it fetches and no tag keeps an erased note reachable.

Protect `main` on the server: Developers (or Write) may push, force pushes are off. GitLab CE can
do that (it protects by role, which is all this needs). Poutine never force-pushes, except an
erase on an unprotected `main`.

## Setup

### GitLab (gitlab.com or self-hosted, including Enterprise Edition)

1. Create an empty **private** project. Remote Sync reads its visibility with
   `GET https://<host>/api/v4/projects/<group>%2F<project>`, which any project member can do (no
   admin rights). Only `private` is accepted; `internal` (every signed-in user of the server can
   read it) is refused.
2. Add the people who share the vault as project members: **Developer** to change the vault,
   **Reporter** to read it only.
3. Each person creates a personal access token with the `write_repository` and `read_api` scopes
   (Reporter: `read_repository` and `read_api`).
4. In Poutine (Mac): *Sync panel → Remote Sync*: paste the HTTPS URL and the token, then
   **Connect**. A colleague uses **Open shared vault** with the same URL and their own token.

### GitHub (private repository)

1. Create a **private, empty** repository (no README, no .gitignore). On **Connect** and before
   every push Remote Sync asks `GET https://api.github.com/repos/<owner>/<repo>` with the token and
   pushes only when it answers private. A public or internal repository, or an answer that can't
   confirm it (not found, no access, moved, unreachable), is refused and nothing is pushed
   (`swift/PoutineGitCore/Sources/PoutineGitCore/RemoteRepositoryPrivacyCheck.swift`). A renamed or
   transferred repository answers a redirect, which is never followed: the refusal asks for the
   new URL.
2. A fine-grained personal access token scoped to that repository, with **Contents: Read and
   write** (read-only people: **Read**). A classic token with the `repo` scope also works.

### Other servers

- Gitea or Forgejo: an empty private repository and an access token.
- GitHub Enterprise Server: as GitHub, on your server (`GET https://<host>/api/v3/repos/<owner>/<repo>`).
- Any other HTTPS host is asked as GitLab, then Gitea, then GitHub Enterprise on its own host;
  when none confirms a private repository, nothing is pushed.
- A forge under a sub-path (`https://corp.example.com/gitlab/<group>/<project>.git`) is found too:
  after the host's root, each leading part of the path is tried as the forge's root.
- A server whose certificate comes from your organization's own certificate authority works once
  this device trusts that authority (installed in the system keychain); certificate checks are
  never turned off.
- A bare repository on a reachable path (external drive, NAS mount):
  `git init --bare /Volumes/NAS/poutine-vault.git`, then paste the path (or `file://` URL); no
  token. The integration tests use a local bare repository as the remote.

Tokens are stored device-locally (Electron `safeStorage`), never in the vault, never synced.
`git://` addresses are refused; SSH remotes are not supported.

## Who may change the vault

- **The server decides.** The privacy check's answer also says whether the token may push:
  GitLab access level 30 (Developer) or more, GitHub and Gitea `permissions.push`. A token that
  may only read gets a **read-only vault**: each round fetches and merges, never pushes, and the
  person's local edits stay local; the round says so. A push the server refuses for another reason
  (a protected branch, a pre-receive hook) fails the round with the server's reason.
- **Who made a change** is the server's record of who pushed it, with that person's token.
- **Removing someone** is removing them from the project on the server. What they pushed before
  stays in the history.

## Behaviour once connected

- **A round** (`RemoteRelaySyncService.swift`): commit local edits (drafts flushed first, under the
  repo write lock, SYNC-3); check the remote is private and whether the token may push; fetch
  `main` into a scratch repository that borrows the vault's objects (the network exchange never
  writes the vault's `.git` and holds no write lock); check its vault id; import it through
  `SyncCoordinator.applyPassiveBundle` with the tracking ref `refs/remotes/origin/main` (tree
  validation, the vault-format gate, the mass-deletion hold, the structured merge, conflict and
  resolution records); push `main` without force.
- **Someone pushed in between**: the push is refused as behind; the round fetches, merges and
  pushes again, up to 5 tries with a short random pause, then says so. The next round tries again.
  A push that loses a race for the remote's ref lock counts as behind too. On a remote on a path,
  the push sends its objects to a scratch ref (`refs/poutine/incoming/<id>`, deleted after) and
  moves `main` only if it still is the head the round fetched: libgit2's local transport would
  write it with force, so two racing pushes could both land and the second drop the first's
  commits.
- **A conflict** stops the round before its push; it shows in the conflict inbox, and the
  resolution goes out with the next round.
- **A `main` that moved backwards**, or was rewritten without an erase tag (a force push, a
  restore), is refused: nothing is imported or pushed, and the round says what happened.
- **When**: about 30 s after local commits settle (the push goes first and falls back to a full
  round when the remote moved), every 5 minutes in the background, on app focus (throttled), and
  on **Sync now**.
- **Status**: the last successful round and any open error are kept per vault on this device,
  shown in the Remote Sync section and in the sidebar's sync status tooltip ("Remote: …"). Remote
  events are tagged `direction: "remote"`, so they never change LAN sync state.
- **iPhone and iPad** run the same round themselves (`ios/PoutinePlugins/Sources/PoutinePlugins/PoutineRemoteSyncRuntime.swift`):
  the token in the iOS Keychain under the vault's key, each round one exclusive job of the vault's
  write queue, on "Sync now", every 5 minutes while the app is in the foreground and in the
  background refresh (when the app set the vault's remote in this process).

## Deleting

- **Deleting does not erase the remote's history.** Deleting a note (or any other item) removes it
  from the vault and from later pushes, but every commit already pushed keeps it. The Remote Sync
  panel says so, and while Remote Sync is on every object and saved-chat delete confirmation says
  so too (`objectDeleteConfirmation` and `chatDeleteConfirmation` in
  `src/services/remoteSyncConfig.ts`).
- **Erase a note from remote history** works only when the remote's `main` is not protected
  (GitLab `GET …/protected_branches/main`, GitHub `GET …/branches/main`, Gitea
  `GET …/branch_protections/main`; a force push the server refuses says the same). It merges the
  remote first, rewrites one `note/<file>.md` and its `note/assets/<stem>` out of `main` in the
  app's libgit2 layer under the repo write lock (SYNC-3), and force-pushes `main` with its erase
  tag. It shows how many commits would change first. The pre-rewrite pack stays in
  `.poutine/restore-leftovers/history-erase/` (STORE-1). A failed push moves `main` back.
- **Other devices follow an erase**: a device whose `main` still holds the note rewrites it out the
  same way when it next syncs. The rewrite keeps every commit's author, committer and message, so
  the history it shares with the remote comes out as the same commits, and its own newer commits
  stay on top. The note never comes back with its next push.

## Scope notes

- The vault content on the remote is not client-side encrypted: the server holds every pushed
  version in plaintext. Use a **private** repository; a hosted remote is refused unless its forge
  confirms it is private.
- Architecture: transport in `swift/PoutineGitCore/Sources/PoutineGitCore/RemoteGitRelay.swift`
  (bundled libgit2 fetch and push of `main`, the vault id check, erase tags), the forge check in
  `RemoteRepositoryPrivacyCheck.swift`, the round in `RemoteRelaySyncService.swift` (reuses
  `SyncCoordinator.applyPassiveBundle`), the Mac adapter
  `mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/MacRemoteGitSyncService.swift`
  behind helper commands (`set_remote_sync_config`, `remote_sync_now`, `remote_sync_push`,
  `remote_sync_verify`, `erase_remote_note_history`), UI in `src/components/RemoteSyncSettings.tsx`
  with device-local config in `src/services/remoteSyncConfig.ts`.
