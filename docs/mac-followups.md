# Work waiting for a Mac

Read this before other work in a Mac session. It lists what was changed on Linux and could not be built or run there, and the fixes only a Mac can make. Delete an item once it is done; delete the file when it is empty.

Written 2026-11-26, from the Linux port work (testing scope: [testing-strategy.md](testing-strategy.md), "Linux test scope").

## 0. Run the Mac's share of the three-system check (added 2026-11-29)

None of the 2026-11-29 platform and speed work has run on a Mac, and nothing can land on `fix/review-findings` through `land.py` until the Mac has passed the tree ([testing-strategy.md](testing-strategy.md), "One commit, three systems").

- `node scripts/platform-verify.mjs record`, then bring the record to the landing checkout. It includes two suites that are new as separate suites: `swiftformat` and `ios-simulator-build`.
- Changed Swift to build and format-check: `swift/PoutineIndexCore/Package.swift` (Linux branch only), `ios/PoutineSpeechCore` `RecordedAudioRetention.swift` (the sweep takes its creation-date reader) and its tests, `swift/PoutineGitCore/Sources/PoutineGitRemote/main.swift`, and the regenerated `PoutineIndexBundle.generated.swift`.
- `PoutineGitCore` lock sweep: `BundledLibGit2RepositoryDriver`'s internal init takes the process scan (`lockScan`, default unchanged), and its tests count only their own run's gits (`LanTestRepo`, `RepoWriteInterleavingTests`, `RelayLanInterleavingTests`; the Mac branch of `thisRunsProcessScan` moved into `parentProcess`). Run `swift-git`.
- Take the Mac's speed baseline ([performance.md](performance.md)): Mac budgets are not set.

## 1. Verify the changes made on Linux

None of this has been compiled or run on a Mac.

Run `npm run test:platform -- --platform darwin --suite checks,typecheck,lint,swiftlint,vitest,browser,electron,python-sandbox,swift-sync,swift-git,swift-permission-words,swift-registry,swift-index,swift-file-protection,swift-mac`. `npm run test-platforms:check` and `node scripts/test-platforms.mjs list --platform darwin` show what belongs to the Mac.

### Swift that changed (build and test `PoutineSyncCore`, `PoutineGitCore`, `mac/BluetoothSyncHelper`, and the offline simulator build)

- Both `Package.swift` files now read `config/swift-test-platforms.json` and gained Linux test targets. The Apple branches should be unchanged: check they still resolve and build.
- `ChaosTcpProxy` (test support): `stop()` closed the listener on every call, and its `deinit` calls it again, so it could close the next proxy's socket (11 of 60 runs failed on Linux with "Bad file descriptor"). The Mac ran the same code. `testStoppingAProxyAgainLeavesALaterDescriptorOpen` covers it.
- `PoutineGitCore` sources:
  - `GitBackupTar.swift`: the symlink-ancestor check now reads each item's file type, replacing the Apple-shaped "not a link" error match. Security check (SEC-1): run `GitBackupTarTests`.
  - `GitIndexLockRecovery.swift`: Linux now walks `/proc`. The Mac branch is meant to be unchanged.
  - `PosixRestoreSymlinkWalk.swift`, `ChaosTcpProxy.swift`: conditional imports and socket calls.
- Two-device tests: `ConvergencePeer` and `LanSyncFaults` moved from `LanConvergenceTests.swift` to the new `PeerSyncHarness.swift`. `LanSyncFaults` gained `maxBundleBytes`, which the LAN `runLanSync` now applies. `UnrelatedHistoryTests` uses it, and `LanFaultInjectionTests` wraps `midBundleChunkFaultRecovers` in `#if canImport(Network)`.
- Test files touched for Linux: `TestJSRuntime`, `VaultIdentityTestRuntime` (they now pick a runtime factory by platform), `MergeContractTests`, `PackImportLimitsTests`, `RemoteRelayChaosTests`, `RemoteRelayPushRejectionTests` (starts `git-daemon` directly and stops it with a bounded wait), `RemoteRepositoryPrivacyCheckTests`, `SaveCommitPlatformTests`, `JSBundleHostTests`, `PeopleDirectoryLookupTests`, `PersonIdentityContractTests`, `RemoteImageFetchTests`, `SyncPeerActivityTests`, `WakeOnLanTests`.
- `LanLegacyCleartextTests.swift` is now `LanPlainDialRefusalTests.swift`.
- Three generated bundles were regenerated: run `npm run generated:check`.

### Shared and Mac code paths that changed

- Sandbox tests now read the shared rules in `shared/contracts/sandbox-containment/rules.json`. **New on the Mac:** the `process-limit`, `file-size-limit` and `cpu-limit` tests in `electron/sandboxEscape.test.ts` have only run against Linux. If the Mac helper behaves differently, fix the helper or the shared test, not by dropping the rule.
- `sandbox/tests/test_tools.py`: the shared process rules, with stricter timing.
- `electron/preload.ts` reads installed memory from main (`app:system-memory`) instead of `process.getSystemMemoryInfo()`. Check Settings → On-device models still recommends a model.
- `src/components/AnchoredPopover.tsx` measures a popover by its layout size, not its animating size. Check popover placement.
- `src/components/useListWindow.ts` (`holdEnd`): a list with a footer stays at its end while rows are measured. Check "Load more", on the Mac and in the iPad and iPhone lists.
- `src/learn/hooks/useQuickCheckFlow.ts` and `QuickCheckSheet`: a finished quick check saves once and shows "Saving…".
- `electron/repoWriteLock.ts`: a claim file that cannot be created now rejects. Its test makes a folder read-only: confirm it passes on APFS.
- Tests rewritten to branch by system, whose Mac branch needs a run: `commandRunnerOwnership.test.ts` (disk image), `vaultDurableWrite.chaos.test.ts`, `workspaceObjectMutations.test.ts` (`chflags`), `repoWriteLock.test.ts`, `lineBuffer.test.mjs`, `audioCache.test.ts`, `audioBuild.test.ts`, and every test whose skip became `itOnOs` or `onlyOnOs` (`scripts/dev/codemods/os-scoped-skips.py`).
- Electron specs now press `ControlOrMeta` where they pressed `Meta`.
- `src/tests/principleRatchets.test.ts` lints in parts on a machine with under 16 GB. Confirm the other path, which a bigger Mac takes, still passes.

### Swift and styles changed on Windows (2026-11-27)

None of this has been compiled or run on a Mac, and the shared manifests have not been run on Linux since.

- `Package.swift` of `PoutineSyncCore`, `PoutineGitCore` (Windows and Linux now share `portableHostTargets`),
  `PoutineIndexCore`, `PoutineSpeechCore` (Apple targets are declared on Apple platforms only) and
  `PoutineWatchCore`.
- Sources: `VaultPathContainment`, `MountedVaultRegistry`, `ConflictInbox`, `VaultIdentity`, `VaultFileAccess`,
  `SQLiteJSON`, `ListeningEventLog` (now `Synchronization.Mutex`), `WatchCaptureTransfer`, `WatchGlyphSize`,
  `StreamingClip`, and in `PoutineGitCore` `BundledLibGit2RepositoryDriver`, `GitBackupTar`,
  `GitIndexLockRecovery`, `InPlaceGitRestore`, `RemoteGitRelay`, `UntrustedGitDir`, `PosixRestoreSymlinkWalk`
  and the chaos test support. Run each package's tests and the offline simulator build, with
  `swift-listening`, `swift-watch` and `swift-speech` added to the command above.
- `PoutineSpeechCore`'s journal test reads `shared/contracts/speech-journal` in place; its symlink is gone.
- Fitted workspace tabs have a minimum width: check the macOS UI walk and its screenshot baselines.

## 2. Fixes only a Mac can make

### The Mac helper's repo write lock can wait forever

`MacRepoWriteLock.reclaim` (`mac/BluetoothSyncHelper/Sources/PoutineBluetoothSyncHelperCore/MacRepoWriteLock.swift`) does `do { claim = try VaultPathContainment.createExclusive(...) } catch { return false }`. `createExclusive` returns false for an existing file and throws for everything else, so an unwritable folder or a full disk makes `acquire` poll forever. A failed rename of the stale lock also reports the path as free and retries. The desktop lock (`electron/repoWriteLock.ts`) now rejects with `repo write lock could not be reclaimed at <dir>: <code>` for any error but "exists" or "missing"; its test is "rejects, and does not wait forever". Swift's `withLock` is `rethrows` (`RepoWriteLocking`), so check the protocol and every caller.

### Probe the Mac sandbox for host processes

In `rules.json`, `host-processes-private` is a gap on the Mac because the probe does not try to signal a host process there. Add the check to `electron/testFixtures/sandbox-escape-probe.py` for macOS and enforce the rule.
