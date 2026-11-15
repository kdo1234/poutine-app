# Portable Sync Core

A non-Apple sync client reuses one portable core rather than a port per platform.
Every device must compute the same merge result for the same inputs. A second
implementation of the merge, pairing, bundle crypto or ref policy would make that
a permanent two-codebase invariant.

## Current state

### Where the logic lives

- `swift/PoutineSyncCore` holds the sync protocol: wire frames (`BluetoothSyncProtocol.swift`:
  `HELLO`, `AUTH_CHALLENGE`, `BUNDLE_MANIFEST`, `BUNDLE_DONE`, `SYNC_RESULT` and others),
  length-prefixed framing, the pairing state machine, `SyncCoordinator`, conflict tracking,
  and bundle and session crypto (ChaChaPoly through swift-crypto).
- `swift/PoutineGitCore` holds the git work: a vendored libgit2 (v1.9.7, unmodified), bundle
  create, verify and import, the remote relay (`RemoteGitRelay`, `RemoteSyncScheduler`),
  and `MergeEngine`.
- The merge engine is TypeScript: `src/domain/vaultFileMerge.ts` and
  `src/domain/objectThreeWayMerge.ts`. The app calls it at the save boundary
  (`src/services/vaultSaveBoundary.ts`). `scripts/build-merge-bundle.mjs` bundles it for the
  Swift side, where `MergeEngine` runs it in a JavaScript runtime (`PoutineJSHost`, no platform
  framework). Swift keeps the git plumbing and the conflict inbox.
- Local commits in Electron go through `electron/gitCommand.ts`. Electron has no remote git
  code of its own.

### What is Apple-only, and why

- `swift/PoutineSyncCore/Sources/PoutineLanApple`: the LAN transport, connection manager and
  discovery use Network.framework (`NWConnection`, `NWBrowser`) and Bonjour
  (`_poutine-sync._tcp`).
- `PoutineKeychainApple`: device keys and pairing trust live in the Keychain.
- `PoutineJSHostJSC`: the merge runtime is JavaScriptCore.
- `PoutineLoggingOSLog`, `PoutinePairingQRApple` (Core Image) and `PoutineShareStagingApple`.

### What does not exist

- No portable core crate or library exists. There is no Rust, C++ or UniFFI/JNI sync core in
  the repo.
- Android has no sync and no git backend (`docs/mobile-android-mvp.md`).
- Nothing outside Apple platforms runs the Swift sync code.

## Requirements

A sync core for a non-Apple client (Android, Linux, Windows desktop) meets these.

1. **One merge.** The client runs the same merge engine as every other device, with the same
   inputs and the same field rules. It does not use a git library's stock merge.
   Not met today: only the Swift side and Electron's save boundary run the engine; Android
   runs none.
2. **Wire compatibility.** The client speaks the existing frames, framing and signed
   envelopes byte for byte, and passes the same golden fixtures as the Swift core.
   Not met today: no language-neutral fixtures exist; the Swift tests are the only contract.
3. **Same crypto.** Pairing, key exchange, bundle encryption and signatures match the Swift
   core.
   Not met today: only Swift implements them.
4. **Same ref policy and vault checks.** Relay refs, the vault-id check, erase tags and the
   passive-import validation (tree validation, mass-deletion guard, resolution records)
   behave as `PoutineGitCore` does.
   Not met today: only `PoutineGitCore` implements them.
5. **Conflict records converge.** Resolution records and the conflict inbox format are
   identical across devices.
   Not met today: only Swift reads and writes them.
6. **Platform glue stays native.** Discovery, sockets, key storage and background work are
   per-OS code that hands bytes and events to the core. The core names no platform framework.
   Not met today: `PoutineSyncCore` is split this way, but no non-Apple glue exists.
7. **Git plumbing is real git.** Fetch, push and refs use libgit2 or the system git. A
   different git implementation is acceptable only for plumbing, never for the merge.
   Not met today: no non-Apple client has a git backend.
8. **Free and self-hosted toolchain.** The core builds without paid services.

## Linux and Windows desktop

On a desktop that runs Electron, the merge is the TypeScript engine Electron already runs.
No second JavaScript engine is added. Repository work (fetch, push, the index) stays in
`PoutineGitCore`; Electron passes the merge result to it.

Not met today: no Linux or Windows build calls `PoutineGitCore`, and `electron/` has no remote
git code.
