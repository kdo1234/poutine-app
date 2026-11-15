import Foundation
import Synchronization
import PoutineFileProtection
import PoutineSyncCore

/// The question asked before missing files of a vault in a cloud folder are saved as deleted
/// (SD2, STORE-12): the twin of `cloudVaultDeletionQuestion` in electron/cloudVaultRoots.ts.
/// Both are held to the `questions` of shared/contracts/cloud-vault-folders/cases.json.
public struct CloudDeletionQuestion: Equatable, Sendable {
  /// The answer that keeps the files in the vault's history (the default and the cancel).
  public static let keepButton = "Keep in History"
  /// The answer that commits the files' deletion.
  public static let saveButton = "Save as Deleted"

  public let root: String
  public let paths: [String]
  public let message: String
  public let detail: String

  public init(root: String, provider: String, paths: [String]) {
    self.root = root
    self.paths = paths
    let one = paths.count == 1
    let them = one ? "it" : "them"
    let shown = paths.prefix(10).joined(separator: "\n")
    let more = paths.count > 10 ? "\n…and \(paths.count - 10) more" : ""
    message = "\(one ? "1 file is" : "\(paths.count) files are") missing from this vault in \(provider)."
    detail = "\(provider) or another device may have removed \(them). Save the deletion only if you removed \(them) yourself; until then the vault's history keeps \(them).\n\n\(shown)\(more)"
  }
}

/// The paths of each vault the user chose "Keep in History" for, kept across launches:
/// `{ "<vault root>": ["task/task_a.toml", …] }`, the twin of `createKeptCloudDeletionsFile`
/// (electron/cloudVaultRoots.ts). An unreadable file reads as nothing kept, so the question is
/// asked again; it is never a reason to save a deletion.
public struct KeptCloudDeletionsFile: Sendable {
  public let url: URL

  public init(url: URL) {
    self.url = url
  }

  private func all() -> [String: [String]] {
    guard let data = SurfacedSyncFailure.optional("git.cloud_deletion_questions.read_42", absentIfMissing: true, { try Data(contentsOf: url) }),
          let parsed = { do { return try JSONSerialization.jsonObject(with: data) as? [String: Any] } catch { SurfacedSyncFailure.log("git.cloud_deletion_questions.decode_43", error); return nil } }()else { return [:] }
    return parsed.compactMapValues { value in (value as? [Any])?.compactMap { $0 as? String } }
  }

  public func read(_ root: String) -> [String] {
    all()[root] ?? []
  }

  public func write(_ root: String, _ paths: [String]) {
    var next = all()
    next[root] = paths.isEmpty ? nil : paths
    guard let data = SurfacedSyncFailure.optional("git.cloud_deletion_questions.encode_54", { try JSONSerialization.data(withJSONObject: next, options: [.prettyPrinted, .sortedKeys]) })else { return }
    _ = SurfacedSyncFailure.optional("git.cloud_deletion_questions.mkdir_55", { try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true) })
    _ = SurfacedSyncFailure.optional("git.cloud_deletion_questions.call_56", { try VaultFileAccess.replace(data, at: url) })
  }
}

/// One iOS vault in a folder other apps share (iCloud Drive, a File Provider, another app's
/// folder in Files): which of its worktree deletions a commit leaves out, and the one question
/// about them, the twin of `createCloudVaultDeletionGuard` (electron/cloudVaultRoots.ts).
///
/// `hold` runs inside the commit (under the repo write lock) and never waits for the user. It
/// holds an evicted iCloud file always, never a deletion this app made itself (`appMade`: the
/// paths its write queue changed since they were last committed), and every other missing file
/// until the user saves it as deleted. When a held file is not one the user chose to keep, it
/// calls `onPending`, which asks outside the lock (`askPending`). "Keep in History" is
/// remembered in `kept`; a kept file that comes back is forgotten, so going missing again asks
/// again. "Save as Deleted" lets the next commit record those deletions.
public final class CloudDeletionQuestions: Sendable, Equatable {
  public let root: URL
  public let provider: String
  private let kept: KeptCloudDeletionsFile
  private let appMade: @Sendable () -> Set<String>
  private let onPending: @Sendable () -> Void

  private struct State: Sendable {
    var confirmed = Set<String>()
    var pending: [String] = []
    var asking = false
  }

  private let state = Mutex(State())

  public init(
    root: URL,
    provider: String,
    kept: KeptCloudDeletionsFile,
    appMade: @escaping @Sendable () -> Set<String>,
    onPending: @escaping @Sendable () -> Void
  ) {
    self.root = root
    self.provider = provider
    self.kept = kept
    self.appMade = appMade
    self.onPending = onPending
  }

  public static func == (lhs: CloudDeletionQuestions, rhs: CloudDeletionQuestions) -> Bool { lhs === rhs }

  /// The kept-deletions key of this vault.
  private var key: String { root.standardizedFileURL.path }

  /// The worktree deletions (vault-relative) of this vault the commit must leave out.
  func hold(deleted: [String]) -> Set<String> {
    let evicted = WorktreeDeletionHold.evicted(repoPath: root, deleted: deleted)
    let made = appMade()
    let ask: Bool = state.withLock { state in
      let unconfirmed = deleted.filter { !state.confirmed.contains($0) && !made.contains($0) && !evicted.contains($0) }
      let remembered = kept.read(key)
      let still = remembered.filter(unconfirmed.contains)
      if still.count != remembered.count { kept.write(key, still) }
      state.pending = unconfirmed
      return !unconfirmed.isEmpty && !state.asking && !unconfirmed.allSatisfy(still.contains)
    }
    if ask { onPending() }
    return evicted.union(state.withLock { $0.pending })
  }

  /// Asks about the files the last commit held (outside the repo write lock). nil: nothing to
  /// ask (no held file, all of them kept, a question already open) or `ask` could not ask (it
  /// answers nil: no window has the vault open), so a later commit asks again. true: the user
  /// saved the deletions, and the caller commits them; false: they stay in history, remembered.
  public func askPending(_ ask: (CloudDeletionQuestion) async -> Bool?) async -> Bool? {
    let question: CloudDeletionQuestion? = state.withLock { state in
      let remembered = kept.read(key)
      guard !state.asking, !state.pending.isEmpty, !state.pending.allSatisfy(remembered.contains) else { return nil }
      state.asking = true
      return CloudDeletionQuestion(root: key, provider: provider, paths: state.pending)
    }
    guard let question else { return nil }
    let answer = await ask(question)
    state.withLock { state in
      state.asking = false
      switch answer {
      case true?:
        state.confirmed.formUnion(question.paths)
        state.pending.removeAll { question.paths.contains($0) }
      case false?:
        kept.write(key, Array(Set(kept.read(key)).union(question.paths)).sorted())
      case nil:
        break
      }
    }
    return answer
  }
}
