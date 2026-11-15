import Foundation
@preconcurrency import PoutineGitCore
@preconcurrency import PoutineSyncCore

/// The vault-open step that finishes what a killed process left in the vault's git state: a
/// branch move's checkout (PendingCheckout) or a forked-history "Use the peer's" answer
/// (PendingForkTake). Without it iOS finished them at the next sync, save or re-answer, and the
/// stale question showed until then. It runs in the write section a sync takes (STORE-9,
/// SYNC-3), as the Mac helper's transport start does (`MacLanSyncService.finishInterruptedCheckout`).
public enum InterruptedCheckoutAtOpen {
  /// The event the window's conflict inbox listens to: it reads the inbox again, so the question
  /// the finished take settled is gone.
  public static let refreshEventId = "interrupted-checkout"

  /// Finishes a pending checkout of the vault at `root`. Returns the resolution to publish to
  /// every window when something was finished, nil when nothing was pending. A failure throws:
  /// the next sync's `commitLocalChanges` runs the same step and reports it.
  public static func finish(repository: GitVaultRepository, root: URL) async throws -> VaultConflictResolution? {
    // The iOS runtimes build every vault's repository as a LibGit2VaultRepository.
    guard let repository = repository as? LibGit2VaultRepository, repository.hasInterruptedCheckout else { return nil }
    try await VaultWriteQueueRepoLock(repoPath: root, reason: .sync).withLock {
      try await repository.finishInterruptedCheckout()
    }
    return VaultConflictResolution(root: root, events: [
      ConflictResolutionEvent(kind: .updated, id: refreshEventId, decision: "finish-checkout", objectPath: nil),
    ])
  }
}
