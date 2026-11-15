import Foundation
import PoutineSyncCore

/// What a merge that stopped on unresolved conflicts left in the working tree.
///
/// Such a merge writes the peer's clean changes (and partial merges of conflicted
/// objects) into the working tree without committing, for the resolution commit to
/// record with the peer as a merge parent. Those files are dirty but are NOT local
/// edits: the next round's local commit must not re-author them as this device's save
/// (`LibGit2VaultRepository.commitLocalChanges`), and the next merge may overwrite them
/// with a newer merge result instead of stopping on "local changes during sync".
/// Recorded per path as a digest of the bytes the merge left (empty = no file); a path
/// whose bytes changed since — someone edited it — is a local edit again.
/// Multi-device soak (scripts/sync-soak.mjs), PendingConflictSweepTests.
enum PendingMergeFilesError: Error {
  /// The sidecar is there, but it cannot be read or it is not the recorded map.
  case unreadable
}

enum PendingMergeFiles {
  static let relativePath = SyncSidecarPaths.pendingMergeFiles

  private static func url(_ repoPath: URL) -> URL { repoPath.appendingPathComponent(relativePath) }

  /// A missing file is an empty digest (the merge left no file). A file that exists but
  /// cannot be read throws: that is not "no file" and not a user edit (READ-2).
  private static func digest(_ repoPath: URL, _ path: String) throws -> String {
    try HeldDeletions.fileDigest(repoPath.appendingPathComponent(path))
  }

  /// The digest of `bytes` as the merge wrote or saw them (nil: no file), the same SHA-256 hex
  /// `HeldDeletions.fileDigest` takes of a file.
  static func digest(of bytes: Data?) -> String {
    ConflictResolutionAudit.contentHash(bytes) ?? ""
  }

  /// A missing sidecar means nothing is held. A sidecar that exists but cannot be read
  /// or decoded throws, so a commit does not treat the merge's files as free to take.
  private static func load(_ repoPath: URL) throws -> [String: String] {
    let file = url(repoPath)
    guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
    let data = try Data(contentsOf: file)
    guard let entries = SurfacedSyncFailure.optional("git.pending_merge_files.decode_43", { try JSONDecoder().decode([String: String].self, from: data) })else {
      throw PendingMergeFilesError.unreadable
    }
    return entries
  }

  private static func save(_ entries: [String: String], _ repoPath: URL) throws {
    try SyncSidecarFile.write(entries.isEmpty ? nil : entries, to: url(repoPath))
  }

  /// Record the current bytes of `paths` as left by a pending merge.
  static func record(_ paths: Set<String>, repoPath: URL) throws {
    try record(digests: try digests(paths, repoPath: repoPath), repoPath: repoPath)
  }

  /// The current bytes of `paths`, to record (`record(digests:)`) once the merge stops.
  static func digests(_ paths: Set<String>, repoPath: URL) throws -> [String: String] {
    try paths.reduce(into: [:]) { $0[$1] = try digest(repoPath, $1) }
  }

  /// Record bytes a pending merge left, digested (`digests`) when it wrote them.
  static func record(digests: [String: String], repoPath: URL) throws {
    try save(try load(repoPath).merging(digests) { _, left in left }, repoPath)
  }

  /// Every recorded path (what pending merges wrote, edited since or not).
  static func recorded(repoPath: URL) throws -> Set<String> {
    Set(try load(repoPath).keys)
  }

  /// Recorded paths nobody has changed since the merge left them.
  static func untouched(repoPath: URL) throws -> Set<String> {
    Set(try untouchedDigests(repoPath: repoPath).keys)
  }

  /// `untouched`, each with its recorded digest: what the next merge may write over.
  static func untouchedDigests(repoPath: URL) throws -> [String: String] {
    try load(repoPath).filter { path, recordedDigest in try digest(repoPath, path) == recordedDigest }
  }

  /// Forget `paths` (a merge committed them), or everything.
  static func forget(_ paths: Set<String>? = nil, repoPath: URL) throws {
    guard let paths else { try save([:], repoPath); return }
    try save(try load(repoPath).filter { !paths.contains($0.key) }, repoPath)
  }
}
