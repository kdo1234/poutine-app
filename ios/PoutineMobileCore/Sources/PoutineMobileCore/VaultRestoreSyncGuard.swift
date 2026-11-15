import Foundation
import PoutineSyncCore

/// A restore must not land in the middle of an active sync (SYNC-3, STORE-9).
///
/// The vault write queue already keeps a restore and every single write section of a sync
/// apart (both are exclusive jobs of the vault's queue). But an active LAN sync is several
/// sections with network between them: it commits, exchanges heads and transfers a bundle
/// outside any section, then imports and merges. A restore that ran in such a gap would have
/// the sync merge and record a plan made against the vault it replaced. An active sync holds
/// the sync lock (`.poutine/sync/lock.json`, `SyncLockManager`) for its whole exchange, so the
/// restore checks it inside its own exclusive job: a sync that started before is still
/// holding it (the restore is refused); one that starts after waits for the restore at its
/// first write section and then runs entirely against the restored vault. The lock's holder
/// is checked for liveness, so a crashed sync's lock never blocks a restore.
///
/// (The process-wide restore gate used to follow sync notifications that only the never
/// started CoreBluetooth transport posted, so this refusal never fired.)
public enum VaultRestoreSyncGuard {
  public static let refusal = "Cannot restore while sync is active. Please wait for sync to complete."

  public struct SyncActive: LocalizedError, Equatable {
    public var errorDescription: String? { VaultRestoreSyncGuard.refusal }
  }

  /// Run `restore` as the vault queue's exclusive restore job, or throw `SyncActive` without
  /// running it while a live sync holds the vault's sync lock.
  public static func run<T>(root: URL, _ restore: () async throws -> T) async throws -> T {
    try await VaultWriteQueue.forVault(root).exclusive(.restore) {
      if await SyncLockManager(repoPath: root).isHeldByLiveOwner() { throw SyncActive() }
      return try await restore()
    }
  }
}
