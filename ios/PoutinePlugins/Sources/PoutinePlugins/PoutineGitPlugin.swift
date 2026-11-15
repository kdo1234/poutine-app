import Foundation
import Capacitor
import UIKit
import PoutineCapture
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutineGit.ErrorCode

/// Capacitor plugin that bridges vault Git operations to JS.
///
/// JS name: "PoutineGit"
/// Requires PoutineVaultPlugin.bootstrap() to have been called first.
// isolation: the claimant and observers are written in load and cleared in deinit; callbacks only notify or ask.
@objc(PoutineGitPlugin)
public class PoutineGitPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineGitPlugin"
@objc public let jsName = "PoutineGit"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "commitVault", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "vaultHistory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "fileHistory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "fileAtRevision", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "restoreFileVersion", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "vaultCommitHealth", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "retryVaultCommits", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "answerCloudDeletionQuestion", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "dismissCloudDeletionQuestion", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pendingCloudDeletionQuestions", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  private let driver = BundledLibGit2RepositoryDriver()
  /// This web view's id: only the primary and the vaults it mounted resolve (SEC-1).
  private var claimant = ""

  private var commitHealthObserver: UUID?
  private var deletionPresenter: UUID?
  private var foregroundObserver: NSObjectProtocol?
  /// SD2: this window's open cloud-deletion questions, answered by their web notices.
  private let deletionQuestions = CloudDeletionWebQuestions()

  public override func load() {
    claimant = webViewVaultClaimant()
    // SD3: every vault write queue's commit health reaches this web view's notice.
    commitHealthObserver = VaultWriteQueue.addCommitHealthObserver { [weak self] root, health in
      self?.notifyListeners("vaultCommitHealth", data: ["root": root, "health": health.jsObject])
    }
    // SD2: this window asks about the missing files of a shared-folder vault it has open.
    deletionPresenter = MobileVaultDeletionHold.addPresenter { [weak self] question in
      await self?.askAboutMissingFiles(question)
    }
    // S16: it asks when it opens the vault and each time the app comes back to the
    // foreground, not only once something writes or syncs it.
    foregroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
      Task { await self?.askAboutOpenVaultsMissingFiles() }
    }
    Task { [weak self] in await self?.askAboutOpenVaultsMissingFiles() }
  }

  /// The vaults this window has open (the primary and the ones it mounted), checked for
  /// missing files (`MobileVaultCommits.askAboutMissingFiles`).
  private func askAboutOpenVaultsMissingFiles() async {
    let primary = await store.vaultRoot
    let mounted = MobileMountedVaults.registry.mountedPaths(claimedBy: claimant).map { URL(fileURLWithPath: $0, isDirectory: true) }
    await MobileVaultCommits.askAboutMissingFiles(roots: [primary] + mounted)
  }

  deinit {
    if let commitHealthObserver { VaultWriteQueue.removeCommitHealthObserver(commitHealthObserver) }
    if let deletionPresenter { MobileVaultDeletionHold.removePresenter(deletionPresenter) }
    if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
    deletionQuestions.close()
  }

  /// The desktop's question about a shared-folder vault's missing files (SD2, STORE-12), as a
  /// notice in this window's web view (UI-4): nil when this window does not have the vault open
  /// or closes before the user answers (a later commit asks again), else whether the user saved
  /// the deletions.
  private func askAboutMissingFiles(_ question: CloudDeletionQuestion) async -> Bool? {
    let primary = await store.vaultRoot
    guard MobileMountedVaults.webViewHasVault(claimant, root: question.root, primary: primary) else { return nil }
    return await deletionQuestions.ask(question) { [weak self] open in
      self?.notifyListeners("cloudDeletionQuestion", data: open.payload)
    }
  }

  /// A cloud-deletion notice's answer: `save` saves the deletions, else the files stay in history.
  @objc func answerCloudDeletionQuestion(_ call: CAPPluginCall) {
    guard let id = call.getString("id"), let save = call.getBool("save") else {
      return call.reject("id and save are required", code: ErrorCode.invalidRequest)
    }
    call.resolve(["ok": deletionQuestions.answer(id, save: save)])
  }

  /// A cloud-deletion notice the user closed: no answer yet, so the question ends unanswered and is asked again.
  @objc func dismissCloudDeletionQuestion(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    call.resolve(["ok": deletionQuestions.dismiss(id)])
  }

  /// The questions still waiting in this window, for a web view that (re)loads.
  @objc func pendingCloudDeletionQuestions(_ call: CAPPluginCall) {
    call.resolve(["questions": deletionQuestions.pending.map(\.payload)])
  }

  /// Whether the vault's history is being saved (SD3): its write queue's commit health.
  @objc func vaultCommitHealth(_ call: CAPPluginCall) {
    Task {
      do {
        call.resolve(VaultWriteQueue.forVault(try await repository(for: call)).commitHealth.jsObject)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// The notice's Retry: the vault's failed commit runs again now.
  @objc func retryVaultCommits(_ call: CAPPluginCall) {
    Task {
      do {
        call.resolve(await VaultWriteQueue.forVault(try await repository(for: call)).retryCommits().jsObject)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// The repository a call names with `root` (required): the primary, or a vault this web view
  /// mounted. Never "whatever is primary now" for a window that has not followed a switch yet.
  private func repository(for call: CAPPluginCall) async throws -> URL {
    guard let root = call.getString("root"), !root.isEmpty else { throw VaultCallError.rootRequired }
    let resolved = try MobileMountedVaults.resolveRoot(root, primary: await store.vaultRoot, claimant: claimant)
    return try await MobileVaultCommits.repoPath(root: resolved.path)
  }

  private func historyPagePayload(_ entries: [[String: Any]], maxCount: Int) -> [String: Any] {
    let limit = max(1, maxCount - 1)
    let pageEntries = Array(entries.prefix(limit))
    let hasMore = entries.count > pageEntries.count
    var payload: [String: Any] = [
      "entries": pageEntries,
      "hasMore": hasMore,
    ]
    if hasMore, let nextCursor = pageEntries.last?["revision"] as? String {
      payload["nextCursor"] = nextCursor
    }
    return payload
  }

  @objc func commitVault(_ call: CAPPluginCall) {
    let reason = call.getString("reason") ?? "Manual commit"
    Task {
      do {
        try await MobileVaultCommits.commitLocalChanges(root: try await repository(for: call).path)
        call.resolve(["ok": true, "reason": reason])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func vaultHistory(_ call: CAPPluginCall) {
    let maxCount = call.getInt("maxCount") ?? 100
    let cursor = call.getString("cursor")
    Task {
      do {
        let root = try await repository(for: call)
        let records = try await driver.commitLog(repoPath: root, maxCount: maxCount, cursor: cursor)
        let entries: [[String: Any]] = records.map {
          ["revision": $0.revision, "shortRevision": $0.shortRevision,
           "committedAt": $0.committedAt, "author": $0.author,
           "subject": $0.subject,
           "changedFiles": $0.changedFiles.map { ["status": $0.status, "path": $0.path] }]
        }
        call.resolve(historyPagePayload(entries, maxCount: maxCount))
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func fileHistory(_ call: CAPPluginCall) {
    guard let filePath = call.getString("path") else {
      return call.reject("path is required", code: ErrorCode.invalidRequest)
    }
    let maxCount = call.getInt("maxCount") ?? 100
    let cursor = call.getString("cursor")
    Task {
      do {
        let root = try await repository(for: call)
        let records = try await driver.fileLog(repoPath: root, filePath: filePath, maxCount: maxCount, cursor: cursor)
        let entries: [[String: Any]] = records.map {
          ["revision": $0.revision, "shortRevision": $0.shortRevision,
           "committedAt": $0.committedAt, "subject": $0.subject,
           "relativePath": filePath, "deleted": $0.deletes(path: filePath)]
        }
        call.resolve(historyPagePayload(entries, maxCount: maxCount))
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func fileAtRevision(_ call: CAPPluginCall) {
    guard let filePath = call.getString("path"),
          let revision = call.getString("revision") else {
      return call.reject("path and revision are required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        call.resolve(try await MobileGitHistory.versionPayload(driver: driver, root: repository(for: call), path: filePath, revision: revision))
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func restoreFileVersion(_ call: CAPPluginCall) {
    guard let filePath = call.getString("path"),
          let revision = call.getString("revision") else {
      return call.reject("path and revision are required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        call.resolve(try await MobileGitHistory.restore(driver: driver, root: repository(for: call), path: filePath, revision: revision))
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }
}

/// The vault commit every save goes through: the web layer's auto-commit after a
/// save (PoutineGit.commitVault) and native writers such as quick captures.
enum MobileVaultCommits {
  static var deviceId: String { MobileRuntimeStore.deviceIdentity.current() }

  /// Gives a vault's write queue its git work (STORE-9 R4–R6): its auto commits, drains and
  /// committer jobs commit every dirty path of `repository` (libgit2 stages the whole tree,
  /// so a commit of listed or pending paths commits the other dirty paths too). Every commit
  /// is reported to the device index (`reportingCommit`: the commit the vault is indexed up to).
  static func attachCommitter(root: URL, repository: GitVaultRepository) {
    let queue = VaultWriteQueue.forVault(root)
    queue.setCommitter { request in
      if request.paths?.isEmpty == true { return false }
      try await commitReporting(queue, repository)
      return true
    }
  }

  /// SD2 (S16): a shared-folder vault's missing files are asked about now, not only once
  /// something writes or syncs the vault: a commit job holds them, and its question goes to a
  /// window that has the vault open (a clean tree commits nothing). A failed commit reaches the
  /// vault's commit health notice through its write queue, so it is not reported again here.
  static func askAboutMissingFiles(roots: [URL]) async {
    for root in roots where MobileVaultDeletionHold.asksAboutMissingFiles(repoPath: root) {
      _ = await SurfacedMobileFailure.optional("plugin.poutine_git_plugin.call_249", { try await commitLocalChanges(root: root.path) })
    }
  }

  /// One commit of `repository` inside a commit job of `queue`, reported with its parent.
  private static func commitReporting(_ queue: VaultWriteQueue, _ repository: GitVaultRepository) async throws {
    try await queue.reportingCommit(head: { await PoutineDeviceIndex.head(repository.repoPath) }) {
      try await repository.commitLocalChanges(deviceId: deviceId)
    }
  }

  /// Commits the working tree of the primary vault, or of `root` when that names a
  /// vault mounted beside it (its own repository), as a commit job of the vault's write
  /// queue (STORE-9): it holds every write asked for before it and none asked for after
  /// it, and waits for a running sync or conflict resolution (SYNC-3). Works before the
  /// web layer booted.
  /// The repository folder of the primary vault, or of `root` when that names a vault mounted beside it.
  static func repoPath(root: String?) async throws -> URL {
    let primary = await MobileRuntimeStore.shared.vaultRoot
    guard let root, !root.isEmpty,
          MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true))
          != MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary)
    else { return primary }
    guard let vault = MobileMountedVaults.registry.context(for: root) else { throw MountedVaultRegistryError.notMounted(root) }
    return vault.repository.repoPath
  }

  static func commitLocalChanges(root: String?) async throws {
    let store = MobileRuntimeStore.shared
    let primary = await store.vaultRoot
    if let root, !root.isEmpty,
       MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true))
       != MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary) {
      guard let vault = MobileMountedVaults.registry.context(for: root) else {
        throw MountedVaultRegistryError.notMounted(root)
      }
      let queue = VaultWriteQueue.forVault(vault.repository.repoPath)
      try await queue.commit { try await commitReporting(queue, vault.repository) }
      return
    }
    let runtime = try await store.bootstrappedRuntime()
    let queue = VaultWriteQueue.forVault(runtime.repository.repoPath)
    try await queue.commit { try await commitReporting(queue, runtime.repository) }
  }
}
