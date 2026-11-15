import Foundation
import PoutineGitCore
import PoutineSyncCore
import PoutineCapture

/// The web view's boot catch-up (STORE-9, `PoutineGit.changesSince`; the Mac twin is
/// electron/vaultGitCatchUp.ts). Only Poutine writes the vault: the web view indexes every
/// queue change and sync report as it happens, so what its persisted index can lack is commits
/// made while it was not running (a background sync, the bootstrap migration's commit). The
/// index records the commit it holds every change up to; this answers HEAD and the paths that
/// changed between that commit and HEAD (a libgit2 tree diff, never a vault scan), plus the
/// paths the vault's write queue wrote and has not committed yet.
///
/// `pending` names those uncommitted queue paths. They are also in `changes`, but the queue's
/// own batch reads them: the catch-up must not (a window write between a sync report and the
/// catch-up would otherwise be read again, and again by the commit that stages it, S21d).
///
/// `changes` is nil when there is nothing to diff from (no `since`) or `since` is not a commit
/// of this repo (a restore replaced the history): the web view then rebuilds the index.
public enum VaultGitCatchUp {
  public struct Result: Equatable, Sendable {
    public var head: String?
    public var changes: [SyncChangedPath]?
    /// Queue paths written and not committed at this diff. Also listed in `changes`.
    public var pending: [String]

    public init(head: String?, changes: [SyncChangedPath]?, pending: [String] = []) {
      self.head = head
      self.changes = changes
      self.pending = pending
    }
  }

  public static func changes(
    repoPath: URL,
    since: String?,
    driver: LibGit2RepositoryDriver,
    branch: String = "main"
  ) async throws -> Result {
    let head = try await driver.refs(repoPath: repoPath, names: [branch])[branch]
    guard let since, !since.isEmpty, let head,
          (await SurfacedMobileFailure.optional("mobile.vault_git_catch_up.object_exists", { try await driver.objectExists(repoPath: repoPath, commit: since) })) == true
    else { return Result(head: head, changes: nil) }
    var order: [String] = []
    var statusByPath: [String: String] = [:]
    func add(_ path: String, _ status: String) {
      if statusByPath[path] == nil { order.append(path) }
      statusByPath[path] = status
    }
    if since != head {
      for change in try await driver.changedPaths(repoPath: repoPath, from: since, to: head) {
        add(change.path, change.isDeletion ? "D" : String(change.status.prefix(1)))
      }
    }
    let pending = VaultWriteQueue.forVault(repoPath).pendingPaths
    for path in pending {
      add(path, FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(path).path) ? "M" : "D")
    }
    return Result(head: head, changes: order.map { SyncChangedPath(path: $0, status: statusByPath[$0] ?? "M") }, pending: pending)
  }

  /// What a queue commit changed (STORE-11; the Mac twin is `vaultCommitChanges`): the paths
  /// that differ between `from` (the commit the index records) and `head` (the commit the queue
  /// made; a save commit stages the whole dirty tree, so it can hold more than the queue's
  /// writes), and the queue's uncommitted paths. `changes` is nil when libgit2 can't say
  /// (`from` or `head` unknown): the owner then records nothing, and the next catch-up repairs it.
  public struct CommitChanges: Equatable, Sendable {
    public var changes: [SyncChangedPath]?
    public var pending: [String]
  }

  public static func commitChanges(
    repoPath: URL,
    from: String,
    head: String,
    driver: LibGit2RepositoryDriver
  ) async -> CommitChanges {
    let pending = VaultWriteQueue.forVault(repoPath).pendingPaths
    if from == head { return CommitChanges(changes: [], pending: pending) }
    guard (await SurfacedMobileFailure.optional("mobile.vault_git_catch_up.object_exists_2", { try await driver.objectExists(repoPath: repoPath, commit: from) })) == true,
          (await SurfacedMobileFailure.optional("mobile.vault_git_catch_up.object_exists_3", { try await driver.objectExists(repoPath: repoPath, commit: head) })) == true,
          let diff = await SurfacedMobileFailure.optional("mobile.vault_git_catch_up.changed_paths", { try await driver.changedPaths(repoPath: repoPath, from: from, to: head) })
    else { return CommitChanges(changes: nil, pending: pending) }
    var order: [String] = []
    var statusByPath: [String: String] = [:]
    for change in diff {
      if statusByPath[change.path] == nil { order.append(change.path) }
      statusByPath[change.path] = change.isDeletion ? "D" : String(change.status.prefix(1))
    }
    return CommitChanges(changes: order.map { SyncChangedPath(path: $0, status: statusByPath[$0] ?? "M") }, pending: pending)
  }
}
