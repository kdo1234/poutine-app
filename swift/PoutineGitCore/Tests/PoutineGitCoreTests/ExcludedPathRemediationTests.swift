import XCTest
import PoutineSyncTestSupport
@testable import PoutineGitCore

/// Regression coverage for the sync-export robustness gap: a non-syncable path
/// (e.g. `logs/`) committed into the vault BEFORE it was excluded stays in
/// HEAD's tree, rides along in every exported bundle, and the receiving peer
/// rejects the import as non-syncable. `commitLocalChanges` must drop such a
/// path via an ancestry-safe forward commit even when the working tree is clean.
final class ExcludedPathRemediationTests: XCTestCase {
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()

  private func makeTempRepo() throws -> URL {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("poutine-git-core-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  func testCommitLocalChangesDropsLegacyCommittedExcludedPath() async throws {
    let repoPath = try makeTempRepo()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try await driver.ensureRepository(at: repoPath, mainBranch: "main", deviceBranch: "main")

    // Simulate a LEGACY commit: stage with NO exclusions so logs/ lands in HEAD,
    // exactly like a vault from before `logs/` was excluded.
    let logFile = repoPath.appendingPathComponent("logs/2026-05-25.log")
    try FileManager.default.createDirectory(at: logFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "diagnostic noise".write(to: logFile, atomically: true, encoding: .utf8)
    try "# note".write(to: repoPath.appendingPathComponent("notes.md"), atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: [])
    _ = try await driver.commit(repoPath: repoPath, message: "legacy", identity: identity, branch: "main")

    // The non-syncable path is now committed in HEAD, yet the working tree is clean.
    let detected = try await driver.hasTrackedExcludedPaths(
      repoPath: repoPath, branch: "main", excluding: PoutineGitExclusions.defaultExcludedPaths)
    XCTAssertTrue(detected, "logs/ committed in HEAD should be detected as a tracked excluded path")
    let cleanTree = try await driver.hasWorkingTreeChanges(repoPath: repoPath)
    XCTAssertFalse(cleanTree, "working tree should be clean (the log matches HEAD)")

    // commitLocalChanges must still remediate it via a forward commit.
    let repo = LibGit2VaultRepository(
      repoPath: repoPath, repoId: "repo", deviceId: "dev", driver: driver,
      excludedPaths: PoutineGitExclusions.defaultExcludedPaths)
    try await repo.commitLocalChanges(deviceId: "dev")

    let stillTracked = try await driver.hasTrackedExcludedPaths(
      repoPath: repoPath, branch: "main", excluding: PoutineGitExclusions.defaultExcludedPaths)
    XCTAssertFalse(stillTracked, "logs/ should no longer be in HEAD after remediation")
    XCTAssertTrue(FileManager.default.fileExists(atPath: logFile.path),
                  "the log file must remain on disk — only untracked, not deleted")
  }

  /// SEC-6: a `.gitattributes` in any folder is excluded (`**/.gitattributes`): staging never
  /// adds one, and one a legacy commit tracked is dropped by a forward commit.
  func testGitattributesAtAnyDepthIsNeverStagedAndIsRemediated() async throws {
    let repoPath = try makeTempRepo()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try await driver.ensureRepository(at: repoPath, mainBranch: "main", deviceBranch: "main")
    let nested = repoPath.appendingPathComponent("note/.gitattributes")
    try FileManager.default.createDirectory(at: nested.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "* filter=x".write(to: nested, atomically: true, encoding: .utf8)
    try "* filter=x".write(to: repoPath.appendingPathComponent(".gitattributes"), atomically: true, encoding: .utf8)
    try "# note".write(to: repoPath.appendingPathComponent("note/note_1.md"), atomically: true, encoding: .utf8)
    // A legacy commit with no exclusions tracks both.
    try? FileManager.default.removeItem(at: repoPath.appendingPathComponent(".gitignore"))
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: [])
    _ = try await driver.commit(repoPath: repoPath, message: "legacy", identity: identity, branch: "main")
    let detected = try await driver.hasTrackedExcludedPaths(
      repoPath: repoPath, branch: "main", excluding: ["**/.gitattributes"])
    XCTAssertTrue(detected, "a tracked note/.gitattributes is a tracked excluded path")

    let repo = LibGit2VaultRepository(
      repoPath: repoPath, repoId: "repo", deviceId: "dev", driver: driver,
      excludedPaths: PoutineGitExclusions.defaultExcludedPaths)
    try await repo.commitLocalChanges(deviceId: "dev")

    let stillTracked = try await driver.hasTrackedExcludedPaths(
      repoPath: repoPath, branch: "main", excluding: PoutineGitExclusions.defaultExcludedPaths)
    XCTAssertFalse(stillTracked, "no .gitattributes stays in HEAD after remediation")
    let onlyNote = try await driver.hasTrackedExcludedPaths(
      repoPath: repoPath, branch: "main", excluding: ["note/note_1.md"])
    XCTAssertTrue(onlyNote, "the object file is still committed")
    XCTAssertTrue(FileManager.default.fileExists(atPath: nested.path), "untracked, not deleted")
  }

  func testCommitLocalChangesIsNoOpForCleanSyncableVault() async throws {
    let repoPath = try makeTempRepo()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try await driver.ensureRepository(at: repoPath, mainBranch: "main", deviceBranch: "main")
    try "# note".write(to: repoPath.appendingPathComponent("notes.md"), atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: PoutineGitExclusions.defaultExcludedPaths)
    _ = try await driver.commit(repoPath: repoPath, message: "init", identity: identity, branch: "main")
    let headBefore = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]

    let repo = LibGit2VaultRepository(
      repoPath: repoPath, repoId: "repo", deviceId: "dev", driver: driver,
      excludedPaths: PoutineGitExclusions.defaultExcludedPaths)
    try await repo.commitLocalChanges(deviceId: "dev")

    let headAfter = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]
    XCTAssertEqual(headBefore, headAfter, "a clean, fully-syncable vault must not get a spurious commit")
  }

  /// FLAKE-Y: a vault write in flight leaves its temp file (`.ptmp-<pid>-<hex>`) beside the target
  /// until it is renamed over it. The stage never opens one: a temp file it could not read (here
  /// unreadable; in m129 renamed away between the walk and the stat) failed every sync's commit
  /// with "Unable to stage vault files.", and one it could read was committed and synced.
  func testAWritersTempFileIsNeverStagedOrOpened() async throws {
    let repoPath = try makeTempRepo()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try await driver.ensureRepository(at: repoPath, mainBranch: "main", deviceBranch: "main")
    try "# note".write(to: repoPath.appendingPathComponent("notes.md"), atomically: true, encoding: .utf8)
    let temp = repoPath.appendingPathComponent("settings/.ptmp-4242-0123456789ab")
    try FileManager.default.createDirectory(at: temp.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "vaultId: half-writ".write(to: temp, atomically: false, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: temp.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: temp.path) }

    let repo = LibGit2VaultRepository(
      repoPath: repoPath, repoId: "repo", deviceId: "dev", driver: driver,
      excludedPaths: PoutineGitExclusions.defaultExcludedPaths)
    try await repo.commitLocalChanges(deviceId: "dev")

    let tracked = runGit(["ls-files"], cwd: repoPath).out
    XCTAssertTrue(tracked.contains("notes.md"), tracked)
    XCTAssertFalse(tracked.contains(".ptmp-"), "a writer's temp file was staged: \(tracked)")
  }
}
