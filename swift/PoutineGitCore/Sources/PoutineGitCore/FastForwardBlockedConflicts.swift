import Foundation
import PoutineSyncCore

/// The conflicts a merge reports when a fast-forward would overwrite files a pending merge
/// still holds (undecided output of an earlier merge that stopped on a conflict).
///
/// An inbox entry this device already has for the peer is returned under the same id, so
/// `recordConflicts` writes the same ids and settle keeps them: its stored record when that
/// can be kept either way, a field record for a single pending field. Any other entry, and a
/// held path with no entry, becomes a whole-file record with both sides (SY1), never a
/// side-less placeholder that can't be kept until a re-sync: the local side is the held
/// working-tree bytes, the remote side the incoming branch's blob, the base HEAD's blob
/// (the fast-forward's start), each nil when that side has no file.
enum FastForwardBlockedConflicts {
  /// `held`: each held path the fast-forward would change, with its object type.
  static func records(
    repoPath: URL,
    branch: String,
    held: [String: String],
    headCommit: String,
    incomingCommit: String,
    driver: BundledLibGit2RepositoryDriver
  ) async throws -> [ConflictRecord] {
    func wholeFile(id: String, path: String, type: String) async throws -> ConflictRecord {
      ConflictRecord.wholeFile(
        id: id, path: path, objectType: type,
        base: try await driver.fileData(repoPath: repoPath, atCommit: headCommit, path: path),
        local: SurfacedSyncFailure.optional("git.fast_forward_blocked_conflicts.read_28", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(path)) }),
        remote: try await driver.fileData(repoPath: repoPath, atCommit: incomingCommit, path: path)
      )
    }
    var records: [ConflictRecord] = []
    var covered = Set<String>()
    if let deviceKey = pendingDeviceId(from: branch) {
      for entry in try await ConflictInboxManager(repoPath: repoPath).list() {
        guard let source = entry.sourcePrefix,
              source == deviceKey || GitRefPolicy.sanitizedRefComponent(source) == deviceKey else { continue }
        let prefix = "\(source):"
        let id = entry.id.hasPrefix(prefix) ? String(entry.id.dropFirst(prefix.count)) : entry.objectPath
        covered.insert(entry.objectPath)
        if let stored = storedRecord(of: entry, id: id, repoPath: repoPath) {
          records.append(stored)
        } else if entry.pendingFields.count == 1 {
          records.append(ConflictRecord(id: id, path: entry.objectPath, objectType: entry.objectType, field: entry.pendingFields[0]))
        } else {
          records.append(try await wholeFile(id: id, path: entry.objectPath, type: entry.objectType))
        }
      }
    }
    for (path, type) in held.sorted(by: { $0.key < $1.key }) where !covered.contains(path) {
      records.append(try await wholeFile(id: path, path: path, type: type))
    }
    return records
  }

  /// The entry's conflict copy as its record, when it is this conflict and can be kept either
  /// way: a field record, or a whole-file one with both sides.
  private static func storedRecord(of entry: ConflictInboxEntry, id: String, repoPath: URL) -> ConflictRecord? {
    guard let copyPath = entry.conflictCopyPath,
          let data = SurfacedSyncFailure.optional("git.fast_forward_blocked_conflicts.read_60", absentIfMissing: true, { try Data(contentsOf: repoPath.appendingPathComponent(copyPath)) }),
          let record = SurfacedSyncFailure.optional("git.fast_forward_blocked_conflicts.decode_61", { try JSONDecoder().decode(ConflictRecord.self, from: data) }),
          record.id == id else { return nil }
    if let field = record.field, !field.isEmpty { return record }
    return record.localSide != nil && record.remoteSide != nil ? record : nil
  }

  /// `refs/poutine/pending-remotes/<device>/<branch>` → the device component.
  static func pendingDeviceId(from branch: String) -> String? {
    let prefix = GitRefPolicy.pendingRemotesRefPrefix
    guard branch.hasPrefix(prefix) else { return nil }
    let rest = branch.dropFirst(prefix.count)
    guard let slash = rest.firstIndex(of: "/") else { return nil }
    let id = String(rest[..<slash])
    return id.isEmpty ? nil : id
  }
}
