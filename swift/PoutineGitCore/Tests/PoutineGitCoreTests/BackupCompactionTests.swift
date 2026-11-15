import XCTest
@testable import PoutineGitCore

final class BackupCompactionTests: XCTestCase {
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()

  private func tempRepo() throws -> URL {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("poutine-backup-compaction-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  private func looseObjectCount(in repo: URL) throws -> Int {
    let objectsURL = repo.appendingPathComponent(".git/objects", isDirectory: true)
    let entries = try FileManager.default.contentsOfDirectory(
      at: objectsURL,
      includingPropertiesForKeys: [.isDirectoryKey],
      options: [.skipsHiddenFiles]
    )
    var count = 0
    for directory in entries where directory.lastPathComponent.count == 2 {
      let values = try directory.resourceValues(forKeys: [.isDirectoryKey])
      guard values.isDirectory == true else { continue }
      count += try FileManager.default.contentsOfDirectory(
        at: directory,
        includingPropertiesForKeys: nil,
        options: [.skipsHiddenFiles]
      ).count
    }
    return count
  }

  private func packFileCount(in repo: URL) throws -> Int {
    let packURL = repo.appendingPathComponent(".git/objects/pack", isDirectory: true)
    guard FileManager.default.fileExists(atPath: packURL.path) else { return 0 }
    return try FileManager.default.contentsOfDirectory(
      at: packURL,
      includingPropertiesForKeys: nil,
      options: [.skipsHiddenFiles]
    ).filter { $0.lastPathComponent.hasSuffix(".pack") }.count
  }

  func testBackupCompactionWritesPackWithoutPruningLooseObjects() async throws {
    let repo = try tempRepo()
    defer { try? FileManager.default.removeItem(at: repo) }
    try await driver.ensureRepository(at: repo, mainBranch: "main", deviceBranch: "main")

    for i in 0..<12 {
      let path = repo.appendingPathComponent("notes/n\(i).txt")
      try FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
      try "note \(i)".write(to: path, atomically: true, encoding: .utf8)
      try await driver.stageAllVaultFiles(repoPath: repo, excluding: [])
      _ = try await driver.commit(repoPath: repo, message: "note \(i)", identity: identity, branch: "main")
    }

    let refsBefore = try await driver.refs(repoPath: repo, names: ["main"])
    let headBefore = try XCTUnwrap(refsBefore["main"])
    XCTAssertEqual(try packFileCount(in: repo), 0)
    let looseBefore = try looseObjectCount(in: repo)
    XCTAssertGreaterThan(looseBefore, 0)

    let packed = try await driver.compactReachableObjectsForBackup(repoPath: repo)

    XCTAssertTrue(packed)
    XCTAssertGreaterThan(try packFileCount(in: repo), 0)
    XCTAssertEqual(try looseObjectCount(in: repo), looseBefore)
    let headStillExists = try await driver.objectExists(repoPath: repo, commit: headBefore)
    XCTAssertTrue(headStillExists)
    let refsAfter = try await driver.refs(repoPath: repo, names: ["main"])
    XCTAssertEqual(refsAfter["main"], headBefore)
  }
}
