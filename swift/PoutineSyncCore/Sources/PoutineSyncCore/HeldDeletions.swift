import Crypto
import Foundation
import PoutineFileProtection
import PoutineLogging

/// Deletions a peer's sync would have made that this device held back (Y2).
///
/// A merge whose incoming side deletes most of the vault (the incomplete-tree peer
/// signature, `BundledLibGit2RepositoryDriver.massDeletionHold`) applies every other
/// change and keeps those files. The hold is recorded here until the user decides in
/// the Sync panel: "Apply deletions" removes the files that are still as they were held
/// (and commits), "Keep mine" drops the hold and the files stay. The merge commit has
/// the peer as a parent, so the next round does not hold the same deletions again.
public struct HeldDeletion: Codable, Equatable, Sendable {
  /// The peer the deletions came from (one hold per peer: a later round adds to it).
  public var id: String
  public var device: String
  /// Path → SHA-256 of the bytes this device kept. "Apply deletions" removes a path only
  /// while its bytes still match: a file edited since the hold is a local edit and stays.
  public var files: [String: String]
  /// The vault's file count (system files left out) when the hold was recorded.
  public var vaultFileCount: Int
  public var heldAt: String

  public init(id: String, device: String, files: [String: String], vaultFileCount: Int, heldAt: String) {
    self.id = id
    self.device = device
    self.files = files
    self.vaultFileCount = vaultFileCount
    self.heldAt = heldAt
  }
}

public enum HeldDeletionDecision: String, Codable, Sendable {
  /// Remove the held files that are unchanged since the hold, then commit.
  case apply
  /// Drop the hold: the files stay (they reach the peer again with the next sync).
  case keep
}

public enum HeldDeletionsError: Error, Equatable, LocalizedError, Sendable {
  case unreadable
  case unknownHold(String)

  public var errorDescription: String? {
    switch self {
    case .unreadable:
      return "The held sync deletions can't be read; nothing was deleted."
    case .unknownHold(let id):
      return "No held deletions from \(id) (a later sync may have settled them)."
    }
  }
}

/// The sidecar paths more than one platform or package names, each once:
/// shared/contracts/sync-sidecars/paths.json (TS imports it; SyncSidecarPathsTests checks these).
public enum SyncSidecarPaths {
  /// A branch move whose checkout may not have finished (PoutineGitCore PendingCheckout).
  public static let pendingCheckout = ".poutine/sync/checkout-pending.json"
  /// Files a merge waiting on conflict resolution left uncommitted (PoutineGitCore PendingMergeFiles).
  public static let pendingMergeFiles = ".poutine/sync/pending-merge-files.json"
  /// The list of unresolved conflicts (ConflictInbox, ConflictResolutionService, the renderer inbox).
  public static let conflictInbox = ".poutine/sync/conflict-inbox.json"
  /// The vault ids this device took from peers, not yet carried at a vault open (`VaultIdentity.recordAdoption`).
  public static let vaultIdAdoptions = ".poutine/sync/vault-id-adoptions.json"
}

/// A device-local sync sidecar under `.poutine/sync/` (held deletions, pending-merge files).
public enum SyncSidecarFile {
  /// Writes `value` as sorted-key JSON, atomically; nil removes the file (nothing recorded).
  public static func write<Value: Encodable>(_ value: Value?, to file: URL) throws {
    guard let value else {
      if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
      return
    }
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try VaultFileAccess.replace(encoder.encode(value), at: file)
  }
}

public enum HeldDeletions {
  /// Device-local (under `.poutine/`, which never syncs): each device holds its own.
  public static let relativePath = ".poutine/sync/held-deletions.json"

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// SHA-256 of the file's bytes; "" when there is no file. A file that exists but can't
  /// be read throws (READ-2). Shared with the pending-merge sidecar.
  public static func fileDigest(_ file: URL) throws -> String {
    guard FileManager.default.fileExists(atPath: file.path) else { return "" }
    return SHA256.hash(data: try Data(contentsOf: file)).map { String(format: "%02x", $0) }.joined()
  }

  /// The peer a pending/imported sync branch belongs to
  /// (`refs/poutine/pending-remotes/<device>/<branch>`, `refs/remotes/<device>/<branch>`).
  public static func device(ofBranch branch: String) -> String {
    for prefix in [GitRefPolicy.pendingRemotesRefPrefix, "refs/remotes/"] where branch.hasPrefix(prefix) {
      if let device = branch.dropFirst(prefix.count).split(separator: "/").first { return String(device) }
    }
    return branch
  }

  /// Every hold, oldest first. A missing file is no hold; a file that can't be decoded
  /// throws, so nothing treats unreadable holds as none (STORE-4).
  public static func list(repoPath: URL) throws -> [HeldDeletion] {
    let file = url(repoPath)
    guard FileManager.default.fileExists(atPath: file.path) else { return [] }
    guard let holds = SurfacedSyncFailure.optional("sync.held_deletions.list_5102", absentIfMissing: true, { try JSONDecoder().decode([HeldDeletion].self, from: Data(contentsOf: file)) }) else {
      throw HeldDeletionsError.unreadable
    }
    return holds
  }

  private static func save(_ holds: [HeldDeletion], repoPath: URL) throws {
    try SyncSidecarFile.write(holds.isEmpty ? nil : holds, to: url(repoPath))
  }

  /// Records that `paths` (still in the working tree) were kept against `device`'s
  /// deletions. A peer that already has a hold gets these paths added to it.
  public static func hold(paths: Set<String>, device: String, vaultFileCount: Int, repoPath: URL) throws {
    guard !paths.isEmpty else { return }
    var holds = try list(repoPath: repoPath)
    var files: [String: String] = [:]
    for path in paths { files[path] = try fileDigest(repoPath.appendingPathComponent(path)) }
    let heldAt = UtcTimestamp.string(from: Date())
    if let index = holds.firstIndex(where: { $0.device == device }) {
      holds[index].files.merge(files) { _, new in new }
      holds[index].vaultFileCount = vaultFileCount
      holds[index].heldAt = heldAt
    } else {
      holds.append(HeldDeletion(id: device, device: device, files: files, vaultFileCount: vaultFileCount, heldAt: heldAt))
    }
    try save(holds, repoPath: repoPath)
  }

  /// Settles one hold and returns the paths it removed from the working tree (sorted).
  /// `.apply` removes only files whose bytes still match the hold; `.keep` removes none.
  public static func resolve(id: String, decision: HeldDeletionDecision, repoPath: URL) throws -> [String] {
    var holds = try list(repoPath: repoPath)
    guard let index = holds.firstIndex(where: { $0.id == id }) else { throw HeldDeletionsError.unknownHold(id) }
    var removed: [String] = []
    if decision == .apply {
      for (path, digest) in holds[index].files.sorted(by: { $0.key < $1.key }) {
        let file = repoPath.appendingPathComponent(path)
        guard !digest.isEmpty, try fileDigest(file) == digest else { continue }
        try FileManager.default.removeItem(at: file)
        removed.append(path)
      }
    }
    holds.remove(at: index)
    try save(holds, repoPath: repoPath)
    return removed
  }
}
