import Foundation
import PoutineSyncCore

/// A branch move whose working-tree checkout may not have finished.
///
/// A sync moves `main` (a merge commit, a fast-forward, a rollback) and then checks the
/// new tree out into the index and the working tree: two steps. A process killed between
/// them (kill -9, a crash, power loss) left HEAD on the new commit while the index and the
/// working tree still held the old one, so every path the move changed showed as this
/// device's own revert. The next commit — a save, the desktop's snapshot — recorded the
/// peer's new files as deletions, and they synced back to the peer and deleted its copies
/// (HelperChaosE2ETests kill -9 seed 3, MergeWorkingTreeChaosTests).
///
/// The driver records the move here before the ref moves and forgets it once the checkout
/// is done. `LibGit2VaultRepository.commitLocalChanges`, where every sync and save starts,
/// finishes an interrupted one first (`finishInterruptedCheckout`), the Mac helper does as its
/// transport starts, and the desktop's
/// snapshot commit waits while the record is there (electron/pendingMergeHold.ts
/// `pendingCheckoutRelativePath`). Changing the order instead (checkout first, then the
/// ref) loses nothing, but the next save then re-authors the peer's changes without the
/// peer as a parent, and the peer's next edit of the same file conflicts with that copy.
struct PendingCheckout: Codable, Equatable {
  static let relativePath = SyncSidecarPaths.pendingCheckout

  var branch: String
  /// The branch's commit before the move; empty when it had none.
  var from: String
  var to: String
  /// The paths the checkout writes; nil when it writes the whole tree.
  var paths: [String]?

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// A record that exists but cannot be read throws (READ-2): never "no move pending".
  static func load(repoPath: URL) throws -> PendingCheckout? {
    guard isRecorded(repoPath: repoPath) else { return nil }
    return try JSONDecoder().decode(PendingCheckout.self, from: Data(contentsOf: url(repoPath)))
  }

  static func isRecorded(repoPath: URL) -> Bool { FileManager.default.fileExists(atPath: url(repoPath).path) }

  static func record(_ pending: PendingCheckout, repoPath: URL) throws {
    try SyncSidecarFile.write(pending, to: url(repoPath))
  }

  static func forget(repoPath: URL) throws {
    try SyncSidecarFile.write(PendingCheckout?.none, to: url(repoPath))
  }
}
