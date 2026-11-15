import Foundation

/// The outgoing-bundle staging folder of a vault (`.poutine/sync/outgoing-bundles`): the
/// bundles a device builds to push to a peer (`SyncCoordinator`) or to serve a peer's pull
/// (`LanTcpSyncTransport`'s `bundleRequest`). Device-local, never synced.
///
/// Every bundle gets its own file, so a push and a serve of the same head (or two peers
/// pulling at once) never overwrite or delete each other's bundle. Whoever asked for the
/// bundle owns the file and deletes it once it is sent; a bundle a crash left behind is swept
/// when it is older than `residueAge` the next time any bundle is staged or a sync starts,
/// so a device that only serves bundles does not accumulate them. The folder is created
/// through `VaultRuntimeFolder` (it is written outside a queue hold), never the vault folder
/// (SYNC-3).
public enum OutgoingBundles {
  /// A staged bundle is read right after it is written; one this old is a crash's residue.
  public static let residueAge: TimeInterval = 600

  public static func directory(repoPath: URL) -> URL {
    repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync", isDirectory: true)
      .appendingPathComponent("outgoing-bundles", isDirectory: true)
  }

  /// A fresh path for a bundle of `headCommit`, in a folder that exists; residue is swept first.
  public static func stagingURL(repoPath: URL, headCommit: String) throws -> URL {
    let folder = directory(repoPath: repoPath)
    try VaultRuntimeFolder.createDirectory(folder)
    sweepResidue(repoPath: repoPath)
    return folder.appendingPathComponent("\(headCommit)-\(UUID().uuidString).bundle")
  }

  /// Delete staged bundles older than `olderThan` (a bundle in use is seconds old).
  public static func sweepResidue(repoPath: URL, olderThan: TimeInterval = residueAge, now: Date = Date()) {
    let manager = FileManager.default
    let files = (try? manager.contentsOfDirectory( // best-effort: a folder that cannot be listed has nothing to sweep
      at: directory(repoPath: repoPath), includingPropertiesForKeys: [.contentModificationDateKey]
    )) ?? []
    for file in files {
      let modified = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast // best-effort: a file with no modification date sorts as the oldest
      if now.timeIntervalSince(modified) > olderThan { try? manager.removeItem(at: file) } // best-effort: an outgoing bundle the next sweep removes
    }
  }
}
