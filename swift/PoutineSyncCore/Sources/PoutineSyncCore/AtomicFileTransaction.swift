import Foundation
import PoutineFileProtection

/// A captured pre-mutation state of a single file. `data == nil` and `unreadable == false`
/// means the file did not exist (so restoring removes it). `unreadable` means the read failed
/// for another reason: the file may still be there, and restoring must not delete it (READ-2).
public struct FileSnapshot: Sendable {
  public let url: URL
  public let data: Data?
  public let unreadable: Bool
  public init(url: URL, data: Data?, unreadable: Bool = false) {
    self.url = url
    self.data = data
    self.unreadable = unreadable
  }
}

/// Snapshot-and-restore for an all-or-nothing multi-file mutation (used by the atomic
/// conflict resolve: object + inbox + resolution store + conflict-copy files). Capture
/// BEFORE mutating; on failure, restore EVERY file to its captured bytes so a partial
/// mutation can't be left behind.
public enum AtomicFileTransaction {
  /// Capture each file's current bytes (nil for a file that doesn't exist).
  public static func snapshot(_ urls: [URL]) -> [FileSnapshot] {
    urls.map { url in
      do {
        return FileSnapshot(url: url, data: try Data(contentsOf: url))
      } catch {
        if VaultMissingFile.matches(error) { return FileSnapshot(url: url, data: nil) }
        SurfacedSyncFailure.log("sync.file_snapshot_unreadable", error, path: url)
        return FileSnapshot(url: url, data: nil, unreadable: true)
      }
    }
  }

  /// Restore every snapshot to its captured state. Returns true iff every restore
  /// succeeded; a false result means the tree may be partially rolled back and the caller
  /// should surface a hard error rather than pretend the operation was a clean no-op.
  @discardableResult
  public static func restore(_ snapshots: [FileSnapshot]) -> Bool {
    var allSucceeded = true
    for snapshot in snapshots {
      if snapshot.unreadable {
        allSucceeded = false
        continue
      }
      do {
        if let data = snapshot.data {
          try FileManager.default.createDirectory(at: snapshot.url.deletingLastPathComponent(), withIntermediateDirectories: true)
          try VaultFileAccess.replace(data, at: snapshot.url)
        } else if FileManager.default.fileExists(atPath: snapshot.url.path) {
          try FileManager.default.removeItem(at: snapshot.url)
        }
      } catch {
        allSucceeded = false
      }
    }
    return allSucceeded
  }
}
