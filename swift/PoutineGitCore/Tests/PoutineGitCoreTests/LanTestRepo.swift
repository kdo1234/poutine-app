import Foundation
import PoutineSyncTestSupport
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// A real on-disk git repository driven through the PRODUCTION stack (`LibGit2VaultRepository` +
/// `BundledLibGit2RepositoryDriver` + `StructuredPoutineGitConflictResolver`), so the real
/// transport + coordinator + libgit2 + resolver run together, plus the
/// file/inspection helpers the convergence tests need. The fixture layout is created
/// with the git CLI.
// isolation: an open class cannot be checked Sendable; the stored values are the immutable ids.
final class LanTestRepo: ForwardingGitVaultRepository, @unchecked Sendable {
  let repoId: String
  let deviceId: String

  init(repoPath: URL, repoId: String, deviceId: String) {
    TestJSRuntime.install()
    self.repoId = repoId
    self.deviceId = deviceId
    super.init(base: LibGit2VaultRepository(
      repoPath: repoPath, repoId: repoId, deviceId: deviceId, deviceName: deviceId,
      // Its lock sweep counts only this run's gits (thisRunsProcessScan says why).
      driver: BundledLibGit2RepositoryDriver(branchMoveHook: nil, lockScan: LanFaultInjectionSuite.thisRunsProcessScan),
      conflictResolver: StructuredPoutineGitConflictResolver()
    ))
  }

  static func initialized(at url: URL, repoId: String, deviceId: String) -> LanTestRepo {
    initializeGitFixture(at: url)
    return LanTestRepo(repoPath: url, repoId: repoId, deviceId: deviceId)
  }

  func clone(to url: URL, deviceId: String) -> LanTestRepo {
    runGit(["clone", "-q", repoPath.path, url.path], cwd: repoPath.deletingLastPathComponent())
    // A clone stands in for a device that shares history, not one that has
    // synced with a peer: drop git's origin tracking refs.
    runGit(["remote", "remove", "origin"], cwd: url)
    return LanTestRepo(repoPath: url, repoId: repoId, deviceId: deviceId)
  }

  func writeFile(_ name: String, _ contents: String) { writeData(name, Data(contents.utf8)) }

  func writeData(_ name: String, _ data: Data) {
    let url = repoPath.appendingPathComponent(name)
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: url)
  }

  func fileContents(_ name: String) -> String? {
    try? String(contentsOf: repoPath.appendingPathComponent(name), encoding: .utf8)
  }

  func fileBytes(_ name: String) -> Data? { try? Data(contentsOf: repoPath.appendingPathComponent(name)) }

  func removeFile(_ name: String) { try? FileManager.default.removeItem(at: repoPath.appendingPathComponent(name)) }

  func moveFile(_ from: String, to: String) {
    let destination = repoPath.appendingPathComponent(to)
    try? FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? FileManager.default.moveItem(at: repoPath.appendingPathComponent(from), to: destination)
  }

  func hasCommitMessage(_ message: String) -> Bool {
    runGit(["log", "--oneline"], cwd: repoPath).out.contains(message)
  }

  /// Paths staged in the index (differ from HEAD) — what a plain `git commit` would record.
  var stagedPaths: [String] {
    runGit(["diff", "--cached", "--name-only"], cwd: repoPath).out.split(separator: "\n").map(String.init)
  }

  /// Author emails of the non-merge commits on main that touched `path` (who "wrote" it).
  func commitAuthorsTouching(_ path: String) -> [String] {
    runGit(["log", "--no-merges", "--format=%ae", GitRefPolicy.mainBranch, "--", path], cwd: repoPath).out
      .split(separator: "\n").map(String.init)
  }

  /// `git rev-parse main^{tree}` — equal across devices ⇔ converged content.
  var treeHash: String { runGit(["rev-parse", "\(GitRefPolicy.mainBranch)^{tree}"], cwd: repoPath).out }

  /// Leftovers an interrupted/unclean merge would leave behind.
  var gitLeftovers: [String] {
    ["MERGE_HEAD", "index.lock", "CHERRY_PICK_HEAD", "REBASE_HEAD"].filter {
      FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(".git/\($0)").path)
    }
  }

  /// Committed files containing git conflict markers.
  var filesWithConflictMarkers: [String] {
    runGit(["grep", "-l", "-e", "^<<<<<<< ", "-e", "^>>>>>>> ", GitRefPolicy.mainBranch], cwd: repoPath).out
      .split(separator: "\n").map(String.init)
  }
}
