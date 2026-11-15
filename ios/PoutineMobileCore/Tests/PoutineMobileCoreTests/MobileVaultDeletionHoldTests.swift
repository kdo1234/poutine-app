import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore
import PoutineMobileTestSupport

/// SD2 (STORE-12) on iOS: a vault outside the app's container is a folder other apps change, so
/// its commits record the deletions the app made through its write queue and ask, through a
/// window that has the vault open, before saving any other missing file as deleted.
struct MobileVaultDeletionHoldTests {
  private func temporaryFolder(_ label: String) throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-hold-\(label)-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
  }

  @Test func onlyAVaultOutsideTheAppsContainerAsks() throws {
    let base = try temporaryFolder("choice")
    defer { try? FileManager.default.removeItem(at: base) }
    let vault = base.appendingPathComponent("Vault", isDirectory: true)
    let kept = base.appendingPathComponent("kept.json")
    #expect(MobileVaultDeletionHold.hold(repoPath: vault, appHome: base, keptFile: kept) == .evictedFiles)
    let elsewhere = URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP", isDirectory: true)
    guard case .sharedFolder(let questions) = MobileVaultDeletionHold.hold(repoPath: vault, appHome: elsewhere, keptFile: kept) else {
      Issue.record("expected the shared-folder hold")
      return
    }
    #expect(questions.provider == "Files")
    // One question owner per vault for the process: a remount keeps this launch's answers.
    #expect(MobileVaultDeletionHold.hold(repoPath: vault, appHome: elsewhere, keptFile: kept) == .sharedFolder(questions))
  }

  @Test func theAppsOwnDeletionCommitsAndAnotherWaitsForTheWindowsAnswer() async throws {
    let base = try temporaryFolder("ask")
    defer { try? FileManager.default.removeItem(at: base) }
    let vault = base.appendingPathComponent("Vault", isDirectory: true)
    try FileManager.default.createDirectory(at: vault, withIntermediateDirectories: true)
    let hold = MobileVaultDeletionHold.hold(
      repoPath: vault, appHome: URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP"), keptFile: base.appendingPathComponent("kept.json")
    )
    let driver = BundledLibGit2RepositoryDriver()
    try await driver.ensureRepository(at: vault, mainBranch: "main", deviceBranch: "main")
    let repository = LibGit2VaultRepository(repoPath: vault, repoId: "vault_hold", deviceId: "ipad_hold", driver: driver, deletionHold: hold)
    let queue = VaultWriteQueue.forVault(vault)
    queue.setCommitter({ _ in
      try await repository.commitLocalChanges(deviceId: "ipad_hold")
      return true
    }, autoCommit: .manual)
    defer { queue.setCommitter(nil) }
    let key = VaultWriteQueue.canonicalKey(vault)
    let asked = AskedQuestions()
    // The user answers once the test has seen the held commit: the question is asked from a
    // task after that commit, so an answer given at once could land (and commit) before the
    // test looked, as it did under the gate's load.
    let userAnswers = OnceGate()
    // Another window, without the vault, can't ask; this one saves the deletion.
    let otherWindow = MobileVaultDeletionHold.addPresenter { _ in nil }
    let window = MobileVaultDeletionHold.addPresenter { question in
      guard VaultWriteQueue.canonicalKey(URL(fileURLWithPath: question.root)) == key else { return nil }
      asked.add(question.paths)
      await userAnswers.wait()
      return true
    }
    defer {
      MobileVaultDeletionHold.removePresenter(otherWindow)
      MobileVaultDeletionHold.removePresenter(window)
    }
    func committed(_ path: String) async throws -> Bool {
      let head = try #require(try await driver.refs(repoPath: vault, names: ["main"])["main"])
      return try await driver.fileData(repoPath: vault, atCommit: head, path: path) != nil
    }

    for name in ["task_app", "task_gone"] { try await queue.write("task/\(name).toml", text: "name = \"\(name)\"\n", source: .localNative) }
    try await queue.enqueueCommit(.snapshot).value
    try await queue.delete("task/task_app.toml", source: .localNative)
    try FileManager.default.removeItem(at: vault.appendingPathComponent("task/task_gone.toml"))
    try await queue.enqueueCommit(.snapshot).value
    #expect(try await committed("task/task_app.toml") == false)
    #expect(try await committed("task/task_gone.toml"))
    userAnswers.open()

    // The commit asked (outside the write lock) and the saved answer commits the deletion.
    var recorded = false
    for _ in 0 ..< 200 where !recorded {
      try await Task.sleep(nanoseconds: 25_000_000)
      try await queue.enqueueCommit(.snapshot).value
      recorded = try await !committed("task/task_gone.toml")
    }
    #expect(recorded)
    #expect(asked.all == [["task/task_gone.toml"]])
  }
}

private final class AskedQuestions: Sendable {
  private struct State {
    var paths: [[String]] = []
  }
  private let state = Mutex(State())
  var all: [[String]] { state.withLock { s in s.paths } }
  func add(_ question: [String]) { state.withLock { s in s.paths.append(question) } }
}
