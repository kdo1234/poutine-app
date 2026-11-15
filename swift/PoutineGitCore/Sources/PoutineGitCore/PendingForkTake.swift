import Foundation
import PoutineSyncCore

/// A "Use the peer's" answer to a forked question (FORK-CHOICE) whose steps may not all have run.
///
/// Taking the peer's new head drops the parked head `parkedHead` from the conflict: it goes under
/// `keptRef`, the merge output it left in the working tree goes back to `mainHead`'s bytes, the
/// files held for it are forgotten, the pending and incoming refs go, and the question and that
/// peer's conflicts settle. A process killed partway (after the working tree was restored but
/// before the pending ref went) left the conflict holding the parked head with its output gone,
/// so resolving it would commit main's bytes as the merge.
///
/// The driver records the answer here before any step and forgets it after the last one. Each
/// step is one a rerun finishes or finds done (`BundledLibGit2RepositoryDriver.finishForkTake`),
/// and the parked head is under `keptRef` before the pending ref goes (STORE-1), so the next
/// launch's `finishInterruptedCheckout` (every sync and save starts there, and the Mac helper as
/// its transport starts) runs the rest and no parked commit is lost (SYNC-4).
struct PendingForkTake: Codable, Equatable {
  static let relativePath = ".poutine/sync/fork-take-pending.json"

  var device: String
  var branch: String
  var parkedHead: String
  var mainHead: String
  var keptRef: String
  /// The merge output to put back to `mainHead`'s bytes: path to the digest the merge wrote.
  var restored: [String: String]
  /// The merge output `mainHead` does not hold, removed while it still holds those bytes.
  var removed: [String: String]

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// A record that exists but cannot be read throws (READ-2): never "nothing to finish".
  static func load(repoPath: URL) throws -> PendingForkTake? {
    let data: Data
    do { data = try Data(contentsOf: url(repoPath)) } catch where VaultMissingFile.matches(error) { return nil }
    return try JSONDecoder().decode(PendingForkTake.self, from: data)
  }

  static func record(_ take: PendingForkTake, repoPath: URL) throws {
    try SyncSidecarFile.write(take, to: url(repoPath))
  }

  static func forget(repoPath: URL) throws {
    try SyncSidecarFile.write(PendingForkTake?.none, to: url(repoPath))
  }

  /// One file check, no lock: whether an answer waits to be finished.
  static func isRecorded(repoPath: URL) -> Bool { FileManager.default.fileExists(atPath: url(repoPath).path) }
}
