import Foundation
import PoutineGitCore
import Synchronization

/// Which worktree deletions an iOS vault's commits leave out, and who asks the user about them
/// (SD2, STORE-12): the iOS side of the desktop's cloud-vault deletion guard
/// (electron/cloudVaultRoots.ts).
///
/// A vault inside the app's own container only this app writes: a commit records every deletion
/// but an evicted iCloud file's (`.evictedFiles`). A vault outside it (iCloud Drive, a File
/// Provider, another app's folder picked in Files) is a folder other apps change: a commit
/// records the deletions this app made itself (the paths its write queue changed since they
/// were last committed) and holds every other missing file until the user answers the
/// desktop's question (`CloudDeletionQuestions`), asked by a window that has the vault open.
public enum MobileVaultDeletionHold {
  /// Asks the user about a vault's missing files; nil when this window can't (it does not have
  /// the vault open, or it has gone).
  public typealias Presenter = @Sendable (CloudDeletionQuestion) async -> Bool?

  private struct Askers {
    var questionsByRoot: [String: CloudDeletionQuestions] = [:]
    var presenters: [(id: UUID, present: Presenter)] = []
  }

  private static let askers = Mutex(Askers())

  /// The hold the app gives the vault at `repoPath`: by the app's container on iOS. Elsewhere
  /// (the macOS test host, whose temporary vaults lie outside any container) `.evictedFiles`.
  public static func appHold(repoPath: URL) -> WorktreeDeletionHold {
    #if os(iOS)
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return hold(
      repoPath: repoPath,
      appHome: URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true),
      keptFile: support.appendingPathComponent("Poutine/cloud-vault-kept-deletions.json")
    )
    #else
    return .evictedFiles
    #endif
  }

  /// The hold of the vault at `repoPath` for an app whose container is `appHome`, remembering
  /// "Keep in History" in `keptFile`. One `CloudDeletionQuestions` per vault for the process,
  /// so a remount keeps the answers given this launch.
  public static func hold(repoPath: URL, appHome: URL, keptFile: URL) -> WorktreeDeletionHold {
    guard let provider = CloudVaultFolders.sharedFolderProvider(root: repoPath, appHome: appHome) else { return .evictedFiles }
    let key = VaultWriteQueue.canonicalKey(repoPath)
    let questions = askers.withLock { askers -> CloudDeletionQuestions in
      if let existing = askers.questionsByRoot[key] { return existing }
      let made = CloudDeletionQuestions(
        root: repoPath,
        provider: provider,
        kept: KeptCloudDeletionsFile(url: keptFile),
        appMade: { Set(VaultWriteQueue.forVault(repoPath).pendingPaths) },
        onPending: { Task { await askPending(root: key) } }
      )
      askers.questionsByRoot[key] = made
      return made
    }
    return .sharedFolder(questions)
  }

  /// Whether the app asks about the missing files of the vault at `repoPath` (a shared-folder
  /// vault: `appHold` holds the deletions it did not make).
  public static func asksAboutMissingFiles(repoPath: URL) -> Bool {
    if case .sharedFolder = appHold(repoPath: repoPath) { return true }
    return false
  }

  /// A window that can ask (its PoutineGit plugin); remove it when the window goes.
  public static func addPresenter(_ present: @escaping Presenter) -> UUID {
    let id = UUID()
    askers.withLock { $0.presenters.append((id, present)) }
    return id
  }

  public static func removePresenter(_ id: UUID) {
    askers.withLock { $0.presenters.removeAll { $0.id == id } }
  }

  /// Asks about the vault's held files through the first window that can (outside the repo
  /// write lock). "Save as Deleted" commits them as a snapshot job of the vault's write queue.
  public static func askPending(root: String) async {
    let (questions, windows) = askers.withLock { ($0.questionsByRoot[root], $0.presenters.map(\.present)) }
    guard let questions else { return }
    let saved = await questions.askPending { question in
      for present in windows {
        if let answer = await present(question) { return answer }
      }
      return nil
    }
    if saved == true { VaultWriteQueue.forVault(questions.root).enqueueCommit(.snapshot, label: "cloud-deletions-saved") }
  }
}
