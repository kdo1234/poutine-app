import Clibgit2
import PoutineSyncCore
import XCTest
@testable import PoutineGitCore

/// DS2-14: `commitMergeResolution` puts other pending-merge paths back to main by exact
/// index name. A blob named `*` and a path `notes` must not rewrite the rest of the index.
final class PendingMergePathspecResetTests: XCTestCase {
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()
  private let excl = PoutineGitExclusions.defaultExcludedPaths
  private let conflict = "objects/conflict.toml"
  private let child = "notes/child.md"
  private let keep = "keep.md"
  private let star = "*"

  private func makeRepo() throws -> URL {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("poutine-pathspec-reset-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  private func write(_ repo: URL, _ path: String, _ text: String) throws {
    let url = repo.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: url, atomically: true, encoding: .utf8)
  }

  private func text(_ repo: URL, _ commit: String, _ path: String) async throws -> String? {
    guard let data = try await driver.fileData(repoPath: repo, atCommit: commit, path: path) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  /// Main holds the base. A pending peer commit changes only the conflict file.
  /// The index then carries the resolution plus other staged bytes a pathspec reset would clobber.
  private func resolve(
    pendingPaths: Set<String>,
    stageStar: Bool
  ) async throws -> (repo: URL, commit: String) {
    let repo = try makeRepo()
    try await driver.ensureRepository(at: repo, mainBranch: "main", deviceBranch: "main")
    try write(repo, conflict, "base\n")
    try write(repo, child, "child-main\n")
    try write(repo, keep, "keep-main\n")
    try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
    _ = try await driver.commit(repoPath: repo, message: "base", identity: identity, branch: "main")
    let mainRef = try await driver.refs(repoPath: repo, names: ["main"])["main"]
    let main = try XCTUnwrap(mainRef)

    let pending = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "peer")
    try await driver.updateLocalBranch(repoPath: repo, branch: pending, to: main)
    try write(repo, conflict, "peer\n")
    try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
    _ = try await driver.commit(repoPath: repo, message: "peer conflict", identity: identity, branch: pending)

    try write(repo, conflict, "resolved\n")
    try write(repo, child, "child-index\n")
    try write(repo, keep, "keep-index\n")
    if stageStar {
      try write(repo, star, "star-from-peer\n")
    }
    try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
    try recordPending(pendingPaths, repo: repo)

    let commit = try await driver.commitMergeResolution(
      repoPath: repo,
      branch: pending,
      into: "main",
      identity: identity,
      message: "Resolve unrelated conflict",
      excluding: excl
    )
    return (repo, try XCTUnwrap(commit))
  }

  /// Same map `PendingMergeFiles` writes. A path that is a directory on disk (`notes`
  /// beside `notes/child.md`) cannot be hashed with `record`, which reads the path as a file.
  private func recordPending(_ paths: Set<String>, repo: URL) throws {
    var entries: [String: String] = [:]
    for path in paths {
      let file = repo.appendingPathComponent(path)
      var isDirectory: ObjCBool = false
      if FileManager.default.fileExists(atPath: file.path, isDirectory: &isDirectory), !isDirectory.boolValue {
        entries[path] = SHA256.hash(data: try Data(contentsOf: file)).map { String(format: "%02x", $0) }.joined()
      } else {
        entries[path] = ""
      }
    }
    let sidecar = repo.appendingPathComponent(PendingMergeFiles.relativePath)
    try FileManager.default.createDirectory(at: sidecar.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    try encoder.encode(entries).write(to: sidecar, options: .atomic)
  }

  private func assertTree(
    _ resolved: (repo: URL, commit: String),
    keep expectedKeep: String
  ) async throws {
    let repo = resolved.repo
    let commit = resolved.commit
    let conflictText = try await text(repo, commit, conflict)
    let childText = try await text(repo, commit, child)
    let keepText = try await text(repo, commit, keep)
    XCTAssertEqual(conflictText, "resolved\n")
    XCTAssertEqual(childText, "child-index\n")
    XCTAssertEqual(keepText, expectedKeep)
  }

  // Not on Windows: no Windows file can be named `*`.
  #if !os(Windows)
  func testStarBlobInPendingMergeDoesNotResetOtherIndexPaths() async throws {
    // `keep.md` is an exact pending path that main already has: the resolution must
    // put that index entry back to main. `*` must not take `notes/child.md` with it.
    let resolved = try await resolve(pendingPaths: [star, keep], stageStar: true)
    defer { try? FileManager.default.removeItem(at: resolved.repo) }

    try await assertTree(resolved, keep: "keep-main\n")
    let starText = try await text(resolved.repo, resolved.commit, star)
    XCTAssertNil(starText, "the exact pending path * goes back to main, which has no such blob")
  }
  #endif

  func testNotesPendingPathDoesNotResetNotesChild() async throws {
    let resolved = try await resolve(pendingPaths: ["notes"], stageStar: false)
    defer { try? FileManager.default.removeItem(at: resolved.repo) }

    try await assertTree(resolved, keep: "keep-index\n")
  }

  /// CVE-2024-24577 takes two `git_index_add` calls with the same `/`-prefixed path. Both reset
  /// calls are refused before libgit2 sees the path, and the index keeps exactly its entries.
  func testSlashPrefixedIndexPathIsRefusedOnBothCalls() async throws {
    let repo = try makeRepo()
    defer { try? FileManager.default.removeItem(at: repo) }
    try await driver.ensureRepository(at: repo, mainBranch: "main", deviceBranch: "main")
    try write(repo, keep, "keep-main\n")
    try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
    _ = try await driver.commit(repoPath: repo, message: "base", identity: identity, branch: "main")
    let before = try indexPaths(repo)
    XCTAssertTrue(before.contains(keep))
    for _ in 0..<2 {
      do {
        try await driver.resetIndexPaths(repoPath: repo, branch: "main", paths: ["/a"])
        XCTFail("a /-prefixed index path must be refused")
      } catch LibGit2RepositoryError.unsafeIndexPath(let path) {
        XCTAssertEqual(path, "/a")
      }
    }
    XCTAssertEqual(try indexPaths(repo), before)
  }

  func testIndexPathGuardRefusesRootedAndDotDotPathsOnly() {
    for path in ["/a", "/", "//a", "..", "../a", "a/../b", "a/.."] {
      XCTAssertThrowsError(try requireSafeIndexPath(path), path) { error in
        XCTAssertEqual(error as? LibGit2RepositoryError, .unsafeIndexPath(path), path)
        XCTAssertTrue(error.localizedDescription.contains(path), path)
      }
    }
    for path in [keep, child, star, "..a", "a..", "a/..b/c", "~notes.md", ".gitignore"] {
      XCTAssertNoThrow(try requireSafeIndexPath(path), path)
    }
  }

  private func indexPaths(_ repo: URL) throws -> [String] {
    LibGit2Runtime.initialize()
    var repoPtr: OpaquePointer?
    XCTAssertEqual(git_repository_open(&repoPtr, repo.path), 0)
    let gitRepo = try XCTUnwrap(repoPtr)
    defer { git_repository_free(gitRepo) }
    var indexPtr: OpaquePointer?
    XCTAssertEqual(git_repository_index(&indexPtr, gitRepo), 0)
    let index = try XCTUnwrap(indexPtr)
    defer { git_index_free(index) }
    return (0..<git_index_entrycount(index)).compactMap { position in
      git_index_get_byindex(index, position).map { String(cString: $0.pointee.path) }
    }
  }
}
