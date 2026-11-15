# Path safety and the one atomic writer

`electron/atomicWrite.ts` publishes a file. `electron/vaultPathTrust.ts` re-exports it and still owns trusted-root checks and `openNoFollow`. `VaultPathContainment.swift` is the Swift writer (`writeAtomically`, `createExclusive`, `renameReplacing`). Its POSIX calls live in `swift/PoutineSyncCore/Sources/PoutineVaultPathApple/DarwinVaultPathFiles.swift` (`PoutineVaultPathApple`), which the platform edge installs. Scripts import `electron/atomicWrite.ts` by its path because Node can strip types and the module has no extensionless imports.

## What the owner guarantees

- The destination is a complete previous file or a complete new file. Bytes are written to a temp inode, fsync'd, then `rename`d (or `link`ed when the publish must not replace). `writeAllSync` repeats a short `writeSync` and throws `ENOSPC` when a write returns no bytes. The publishers `fstat` the file and refuse to rename when the size is not the requested length. A move through `movePathNoReplaceSync` does not replace an existing path.
- Failures from this module are `FsError` (`noSpace`, `permission`, `exists`, `notFound`, `io`) or `UntrustedPathError`. `code` remains the errno string. A compare-before-write that sees different bytes refuses with `reason: 'changed'` and does not replace the file.
- The mode is set on that inode before publish. The default is `0o600`. Callers that are user files (vault notes, gitignore, learn audio, lock owner files) pass `0o644`.
- Every existing ancestor is `lstat`ed. A symlink is refused. `follow: 'inVault'` is the only opt-in, and only when the resolved path stays inside `root`. The macOS root links `/var`, `/tmp`, and `/etc` are the same exception `openNoFollow` already had.
- The temp file is opened with `O_NOFOLLOW` and `O_EXCL`. The parent directory is fsync'd after a successful publish. A read-only parent cannot be synced; that failure does not undo a publish that already succeeded, because a writable file in a read-only folder is still saved in place through `O_NOFOLLOW`.
- `createExclusive` is the lock claim (`O_EXCL` on the final name). `renameReplacing` moves a directory entry and does not follow it.
- An exclusive new file streamed by the caller is `openExclusiveOwnerWriteStream`: the name is claimed with `O_EXCL`, the mode is `0o600`, and a symlink component is refused. Before the stream emits `finish`, the file is fsynced and the parent directory is fsynced best-effort, as `writeFileAtomic` does; a failed file fsync errors the stream and does not emit `finish`. `gitRepoTar` writes a backup archive through it, so `pipeline` resolves only after that sync.

Node has no `openat`. A symlink that appears in an ancestor and is gone again before `lstat` can still win. The design note in `atomicWrite.ts` says so. This does not close SEC-1.

## What is banned

A production file other than `electron/atomicWrite.ts`, `VaultPathContainment.swift`, and `swift/PoutineSyncCore/Sources/PoutineVaultPathApple/DarwinVaultPathFiles.swift` may not combine an octal mode or a `.tmp` suffix with `writeFile`, `rename(`, `Data.write`, `openSync(..., 'wx')`, `O_NOFOLLOW`, or the split string `'write'+'File'`. `scripts/check-concern-owners.mjs` fails the gate. A parameter named `mode` and `func writeFile(` do not count. `src/tests/concernOwners.test.ts` plants a file that uses those evasions and asserts the check fails.

`vault-fs-raw` fails when a production file that imports `node:fs` calls `writeFile`, `appendFile`, `copyFile`, `rename`, `unlink`, `rm`, or `fs.writeSync` outside `electron/atomicWrite.ts`. Existing call sites are pinned in `config/concern-owner-allowlist.json` and may only shrink. A one-argument `writeSync(patch)` is the settings method, not a filesystem write. The Swift owner is `VaultPathContainment`; plan item 54 moves it onto `NSFileCoordinator`.

## Call sites

| Site | Writer |
| --- | --- |
| `appSettingsFile.ts` `writeFileAtomicallySync` | `writeFileAtomicSync` |
| `vaultRootTrust.ts` `save` | `writeFileAtomicSync` |
| `routineLeaseOwner.ts` `writeTextAtomic` | `writeFileAtomicSync` mode `0o600` |
| `claudeSandboxLaunch.ts` and `sandboxBroker.ts` `writeOwnerOnly` | `writeFileAtomicSync` exclusive |
| `gitCommand.ts` `writeRegularFileNoFollow`, `replaceSymlinkWithFile`, sanitized git config | `writeFileAtomic` |
| `components/componentInstaller.ts` installed.json and staging swap | `writeFileAtomicSync`, `renamePathSync` |
| `vaultDurableWrite.ts` | `writeFileAtomic` |
| `repoWriteLock.ts`, `vaultInstanceLock.ts`, soak `vaultWriter.mjs` | `createExclusiveSync`, `renamePathSync`, `writeFileAtomicSync` |
| `agentRunServices.ts` hold file | `writeFileAtomic` |
| `gitRepoBackupStore.ts` directory swaps | `renamePath` / `renamePathSync` |
| `gitRepoTar.ts` backup archive | `openExclusiveOwnerWriteStream` |
| learn `audioBuild.ts` / `audioCache.ts` | `writeFileAtomicSync` / `publishExistingSync` |
| `sync-soak.mjs` vault seed and checkpoints | `writeFileAtomicSync` mode `0o644` |
| iOS `writeFileAtomically` | `lexicalURL` + `writeAtomically` (an in-vault link is refused) |
| `VaultStagedWrite.swift`, `CaptureOutbox.swift` | `VaultPathContainment.writeAtomically` (staging directory kept) |
| `SyncLock.swift`, `MacRepoWriteLock.swift` | `createExclusive`, `renameReplacing` |

`heavy-run.sh` locks are symlinks whose target is the holder's pid, created atomically by `ln -s`, so a waiter killed at any moment never leaves a lock with no holder (FLAKE-AM). `take_lock` removes a dead holder's lock only under a reclaim guard, after reading the pid again inside it (item 6.2). It is not a file publisher.

## Still open

DS-25's filename rule stays with share names (concern map section 9). SEC-1 stays the documented `openat` gap.

## Tests

`electron/vaultPathTrust.test.ts` and `VaultPathContainmentTests.swift` use a real filesystem and real symlinks: a final symlink, an in-vault symlink, a symlink that leaves the vault, a symlink ancestor, an exclusive second publish, and a publish that throws before rename (the previous file stays). They do not mock `open` or `rename`.
