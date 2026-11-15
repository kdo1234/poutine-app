import Foundation
import Testing
@testable import PoutineGitCore
import PoutineSyncCore

@Suite struct FileHistoryDeletionSuite {
  private let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.app")

  /// The iOS History list marks the commit that removed the file, so it offers no restore of it.
  @Test func fileLogMarksTheDeletingCommit() async throws {
    let driver = BundledLibGit2RepositoryDriver()
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("file-history-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let url = root.appendingPathComponent("note/a.md")
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "one\n".write(to: url, atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: root, excluding: [])
    _ = try await driver.commit(repoPath: root, message: "add", identity: identity, branch: "main")
    try FileManager.default.removeItem(at: url)
    try await driver.stageAllVaultFiles(repoPath: root, excluding: [])
    _ = try await driver.commit(repoPath: root, message: "remove", identity: identity, branch: "main")

    let log = try await driver.fileLog(repoPath: root, filePath: "note/a.md")
    #expect(log.map(\.subject) == ["remove", "add"])
    #expect(log.map { $0.deletes(path: "note/a.md") } == [true, false])
  }
}
