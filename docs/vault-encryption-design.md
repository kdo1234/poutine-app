# Vault Encryption At Rest Design (Phase 9.5, Theme 11)

> **Decision record.** v1 chose O1 (OS-level protection, verified and
> surfaced); O3 remote encryption is deferred. Built from v1: the Mac FileVault
> probe (`electron/securityPosture.ts`), explicit iOS protection classes
> (`VaultFileProtection.swift`), and password-protected `.tgz.enc` backups
> (AES-256-GCM, `electron/backupGcm.ts`). The `VaultMeta`
> directories this doc mentions were never built; derived state is still in the vault's
> `.poutine/`, so the VaultMeta parts of v1 step 1 and its tests do not apply yet.

Design doc evaluating encryption at rest for Poutine vaults. Grounded in the
sync and storage machinery as it stood then: bundled libgit2
(`swift/PoutineGitCore/Sources/PoutineGitCore/BundledLibGit2RepositoryDriver.swift`),
deterministic structured merge (`ConflictResolver.swift`), the remote git
relay (`RemoteGitRelay.swift`, `RemoteRelaySyncService.swift`,
`docs/remote-git-sync.md`), and existing key handling
(`KeychainItems.swift`, `src/services/apiKeys.ts`).

## Problem

Vault files — TOML objects, markdown notes, ink sidecars, assets, the full
git history under `.git/` — are plaintext on every device, and the remote
relay (Phase 4.5) now also stores that plaintext history on a third-party or
self-hosted git server. `docs/remote-git-sync.md` states this openly ("vault
content on the remote is not client-side encrypted; use a private
repository"). This doc decides what, if anything, to encrypt, per threat.

## Threat Models

### T1 — Lost or stolen device

**Already largely covered by the OS, and this doc says so plainly.**

- macOS: FileVault encrypts the whole volume. With FileVault on, a powered-off
  stolen Mac exposes nothing.
- iOS: the vault lives inside the app sandbox container
  (`MobileVaultBootstrap.swift`), which explicitly sets
  `.completeUntilFirstUserAuthentication` (`VaultFileProtection.swift` in
  the dependency-free `swift/PoutineFileProtection` package, the one owner
  of every protection class and POSIX permission; its applies throw, so a
  failed protection write fails the write; applied by `MobileVaultBootstrap`,
  `VaultWriteQueue`, and `BundledLibGit2RepositoryDriver`) rather than relying on iOS's default
  class — protected while the device is off or before first unlock,
  readable in the background after that (which sync needs). The same class
  protects the quick-capture outbox (`CaptureOutbox.swift`), the Watch
  outbox (`WatchCaptureOutbox.swift`), the speech transcript journal
  (`SpeechTranscriptJournal.swift`), and the listening log
  (`ListeningEventLog.swift`). A folder mounted from outside the
  container (M2) keeps whatever protection its own location has.
- Keys and tokens already use the right stores: pairing keys and relay
  tokens sit in Keychain with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
  (`KeychainItems.swift`); provider API keys, tracker-mirror credentials
  (J1), the people-directory token (H2, iOS keeps its own copy in Keychain
  bound to the directory's origin), and the APNs `.p8` push key (L2) all use
  Electron `safeStorage` on Mac (`electron/secretStore.ts`).

Residual gap: FileVault is user-enabled, not guaranteed.

### T2 — Shared machine (another local account, or same-account snooping)

FileVault does not help against another user on the same running Mac.
POSIX permissions isolate other accounts; nothing isolates same-account
processes or an administrator. App-level encryption of vault files would
raise the bar here, but the app must hold the key while running, so any
same-account attacker who can read files can generally also read the key
material — honest limit: this threat is only fully addressed by OS account
hygiene, not by app crypto.

### T3 — Untrusted git remote (the concrete new threat)

The relay makes this real: a GitHub/Gitea host holds the entire vault
history. Today's mitigation is "use a private repo" plus HTTPS + PAT.
Content encryption of pushed data is the only real answer if the host is not
trusted.

## Constraints (from the sync architecture)

- **The structured 3-way merge needs plaintext.** `mergeStructuredFields`
  parses TOML fields; markdown merge inspects content; conflict resolution
  records (`sync-resolutions.json`, synced at vault root) key on
  `sha256(path ␀ field ␀ sorted(local, remote))` over plaintext values.
  Encryption must therefore sit **below** the merge — every device that
  merges must see plaintext.
- **The relay never merges** — it stores one shared `main` (plus
  `refs/poutine/erase/` tags); all merging is
  local (`SyncCoordinator.applyPassiveBundle`). So remote-only content
  encryption is *architecturally* compatible with the relay: the server
  needs no plaintext for anything it does. This is the key positive finding.
- **Convergence depends on content-addressed equality.** Devices converge
  because deterministic merges produce byte-identical files, hence identical
  git blob/tree hashes. Any encryption layer that produces different
  ciphertext for the same plaintext on different devices (as standard
  age/AES-GCM does, via random nonces/file keys) breaks blob equality and
  with it dedup, delta compression, and cheap convergence checks.
  Ciphertext must be **deterministic** (convergent): key + content-derived
  nonce (AES-SIV or XChaCha with HMAC-derived nonce). Plain `age` via
  clean/smudge fails this requirement — a real incompatibility, noted
  honestly.
- Free/OSS only; bundled libgit2 on iOS (no git CLI, so any filter must be
  implementable via libgit2's filter registration on both platforms — the
  CLI clean/smudge config path does not exist on iOS).
- SQLite index, logs, caches are planned to move out of the vault (not done; still under `.poutine/`);
  they are derived and never leave
  the device — out of scope for vault encryption, in scope for OS-level
  protection.

## Options Evaluated

### O1 — OS-level only: document, verify, and nudge (chosen for v1)

- Mac: first-run/setup surface checks FileVault status
  (`fdesetup status`) and shows a persistent, dismissible recommendation in
  the sync/settings panel when off.
- iOS: set explicit protection on vault files —
  `.completeUntilFirstUserAuthentication` for the vault and git store
  (sync-compatible), consider `.complete` for exported archives. One change
  in the vault filesystem adapter (when written, the code relied on defaults;
  now done, see T1).
- Document the story in the user guide: local at-rest = OS crypto; remote =
  private repo.
- Covers T1 fully, T2 as well as anything app-level realistically can,
  T3 not at all.

### O2 — Encrypted container (sparse bundle / encrypted disk image on Mac)

Mount an encrypted APFS sparse bundle holding the vault; the app operates on
the mounted plaintext view.

- Pros: transparent to every byte of existing machinery (git, merge, watcher,
  SQLite); real protection for T2-at-rest and for vaults on external/NAS
  volumes; free (hdiutil).
- Cons: Mac-only (no iOS analog — the sandbox container *is* the iOS
  answer); mount/unmount lifecycle and password UX; watchers and instance
  locks need the mount to exist before vault open; backups/Time Machine
  interactions; does nothing for T3.
- Verdict: **offer as a documented power-user recipe** (open-vault-from-image
  works today since a vault is just a folder), with optional first-class
  mount UX later if demand appears. Not core.

### O3 — Git-level content encryption for the remote (deferred v2 candidate)

Transparent encrypt-on-push / decrypt-on-fetch so the relay stores only
ciphertext, while LAN sync and local storage stay plaintext-under-OS-crypto.

Two shapes considered:

1. **Filter-based (clean/smudge style) whole-repo encryption** — every blob
   encrypted in the object store; local checkout plaintext. Rejected:
   ciphertext lives in local history too, so *local* merge machinery still
   works (checkout is plaintext) but bundle exchange over LAN, conflict
   resolution records, and history inspection all churn; and both platforms
   would need libgit2 filter integration with the bundled driver plus
   deterministic encryption to keep convergence. High complexity, and it
   encrypts the one place (local disk) the OS already covers.
2. **Remote-boundary encryption (preferred shape if/when built)**: encrypt
   at the relay transport seam — `RemoteGitRelay` push translates commits
   into an encrypted mirror representation (encrypted pack/bundle objects,
   e.g. one deterministic-ciphertext blob per plaintext blob, tree/commit
   structure preserved or wrapped), fetch reverses it. Because the relay
   never merges and each device branch is single-writer force-push, the
   server needs zero plaintext semantics — this is the design that is
   actually compatible with the relay. The vault key is a symmetric key
   generated at first push, stored in each device's Keychain, and
   distributed to peers over the already-encrypted, authenticated LAN
   pairing channel (ChaChaPoly bundle encryption + P256 trust exists in
   `LanSessionSecurity.swift` / pairing store) — never on the remote.
   Costs: loses server-side delta compression (deterministic ciphertext
   preserves equal-blob dedup but not similar-blob deltas); repo size grows;
   `git-remote-age`-style tooling does not exist off the shelf for libgit2,
   so this is bespoke transport code; key loss = remote backup unreadable
   (must document that LAN peers + local disks remain the recovery path).

An existing-tool audit for O3: `git-crypt` (GPL, CLI-oriented, smudge-based,
non-deterministic per-file keys work only because it encrypts a fixed file
subset — unsuited to whole-vault + libgit2), `age` (great primitive, wrong
determinism default), `gcrypt` (git-remote-gcrypt, GPG-based, re-encrypts
whole packs — closest in spirit to the remote-boundary shape and evidence
the shape is sound, but GPG-heavy and unmaintained for our platforms). None
drop in; O3 is real engineering.

### O4 — Full-vault app-level file encryption (encrypt TOML/MD on disk)

Rejected. It sits *above* the OS and *below* the merge only if every device
decrypts to plaintext for merging anyway — meaning plaintext exists at rest
during operation, keys live beside data, and every subsystem (watcher, HTR
sidecars, asset thumbnails, MDXEditor, read-model indexing) pays complexity
for protection that FileVault/Data Protection already provide at T1 and that
evaporates at T2 while the app runs. All cost, marginal benefit.

## Decision — v1 and the recommended path

**v1 (Phase 9.5): O1.** Encryption at rest is the OS's job locally, and
Poutine's job is to verify and surface it:

1. FileVault status check + recommendation surface (Mac).
2. Explicit iOS file protection classes on vault + VaultMeta directories.
3. Backup/export archives (`gitRepoBackupService`) gain optional password
   protection (age or AES via existing archive tooling) — archives are the
   one artifact users move onto uncontrolled storage today.
4. Documentation: threat table above, private-repo requirement for the
   relay, sparse-bundle recipe (O2) for shared-machine-at-rest concerns.

**v2 (optional, demand-driven): O3 remote-boundary encryption.** It is
compatible with the relay's merge-free design — the honest caveat is not
architecture but engineering weight: deterministic-ciphertext mirroring,
bespoke fetch/push translation in `RemoteGitRelay`, key distribution over
pairing, and a recovery story. It should be attempted only after the relay
has real usage, and it changes nothing about local formats, so deferring it
costs no migration debt.

## Security Notes Beyond File Crypto

- `sync-resolutions.json` syncs plaintext resolved values by design (the
  convergence key requires it); under O3 it is encrypted on the remote like
  everything else, unencrypted locally like everything else. No special
  case. Records of deleted objects (and of files no longer under an object
  directory) are pruned at every local commit (Y4), so the current file does not
  keep deleted content; git history still does.
- Transit is already covered: LAN bundles are ChaChaPoly-encrypted and
  P256-signed; relay transport is HTTPS.
- Key inventory stays: pairing keys + relay token (Keychain), API keys
  (safeStorage) — the v2 vault key joins the Keychain set with the same
  `ThisDeviceOnly` policy, distributed peer-to-peer, never synced through
  the vault or the remote.

## Test Strategy

- v1: unit tests that vault/VaultMeta files on iOS carry the intended
  protection class after bootstrap and after sync writes (attribute checks
  in the vault plugin tests); Mac FileVault probe parsing; archive password
  round-trip + wrong-password failure in `gitRepoBackupStore` tests.
- v1 regression: sync, HTR sidecar writes, and background fetch continue to
  work with `completeUntilFirstUserAuthentication` (backgrounded-after-lock
  scenarios in the existing sync journal tests).
- v2 (when built): property test that encrypt→push→fetch→decrypt is
  identity; determinism test (same plaintext, same key ⇒ same ciphertext on
  two simulated devices); convergence harness (the Theme 1.4 three-device
  simulation) run over an encrypted relay stand-in (local bare repo), which
  the integration tests already model.

## Phased Implementation Plan

| Step | Work | Size |
|---|---|---|
| 1 | iOS protection classes on vault + VaultMeta; tests | S |
| 2 | Mac FileVault probe + settings recommendation surface | S |
| 3 | Password-protected backup/export archives | M |
| 4 | User-guide threat documentation + sparse-bundle recipe | S |
| 5 | (v2, separate go/no-go) Deterministic-ciphertext remote mirror in `RemoteGitRelay` + key distribution over pairing | XL |
