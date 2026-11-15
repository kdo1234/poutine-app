import Foundation
import PoutineGitCore
import PoutineSyncCore

/// The web view's History reads (shared/contracts/native/plugins/PoutineGit.json `fileAtRevision`).
public enum MobileGitHistory {
  /// One version of a file: `{content}`, or `{binary: true, byteCount}` for a binary file, whose
  /// size History shows and whose exact bytes it restores (the Mac answers the same, electron/workspaceGit.ts).
  public static func versionPayload(driver: BundledLibGit2RepositoryDriver, root: URL, path: String, revision: String) async throws -> [String: Any] {
    payload(for: try await driver.fileDataAtCommit(repoPath: root, filePath: path, commitSha: revision))
  }

  /// Writes a version back through the vault's write queue (STORE-9), reported as a `git` change
  /// so the web view reindexes it: a text file's text, or a binary file's exact bytes.
  public static func restore(driver: BundledLibGit2RepositoryDriver, root: URL, path: String, revision: String) async throws -> [String: Any] {
    let data = try await driver.fileDataAtCommit(repoPath: root, filePath: path, commitSha: revision)
    let queue = VaultWriteQueue.forVault(root)
    if let text = ConflictSide.reading(data).text {
      try await queue.write(path, text: text, source: .git)
    } else {
      try await queue.writeBinary(path, data: data, source: .git)
    }
    return ["ok": true].merging(payload(for: data)) { current, _ in current }
  }

  private static func payload(for data: Data) -> [String: Any] {
    if let text = ConflictSide.reading(data).text { return ["content": text] }
    return ["binary": true, "byteCount": data.count]
  }
}
