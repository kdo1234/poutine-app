import XCTest
@testable import PoutineGitCore
import PoutineSyncCore

/// A shared vault keeps `chat/` out of git on every device (`.git/info/exclude`, VaultChatExclude);
/// a push of a `main` that holds chats is refused. A personal vault is untouched. All on temp repos.
final class ChatExcludeTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let driver = BundledLibGit2RepositoryDriver()
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let excl = PoutineGitExclusions.defaultExcludedPaths

  private func makeRepo(shared: Bool, under tmp: URL, name: String = "vault") async throws -> URL {
    let root = tmp.appendingPathComponent(name)
    let flag = shared ? "sharedVault: true\n" : ""
    try write(root, "settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_chatexclude1\n\(flag)")
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  private func write(_ root: URL, _ path: String, _ text: String) throws {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: url, atomically: true, encoding: .utf8)
  }

  private func holdsChat(_ root: URL) async throws -> Bool {
    try await driver.hasTrackedExcludedPaths(repoPath: root, branch: "main", excluding: ["chat"])
  }

  func testChatExcludeKeepsChatOutOfStageAll() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("chat-exclude-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let shared = try await makeRepo(shared: true, under: tmp)
    try VaultChatExclude.ensure(repoPath: shared)
    try VaultChatExclude.ensure(repoPath: shared)
    let exclude = try String(contentsOf: VaultChatExclude.excludeURL(repoPath: shared), encoding: .utf8)
    XCTAssertEqual(exclude.components(separatedBy: "/chat/").count - 1, 1, "the line is written once")
    try write(shared, "chat/chat_a.json", "{}\n")
    try write(shared, "note.md", "note\n")
    try await driver.stageAllVaultFiles(repoPath: shared, excluding: excl)
    _ = try await driver.commit(repoPath: shared, message: "save", identity: identity, branch: "main")
    let sharedHoldsChat = try await holdsChat(shared)
    XCTAssertFalse(sharedHoldsChat)
    let sharedFiles = try await driver.listFilesAtHead(repoPath: shared)
    XCTAssertTrue(sharedFiles.contains("note.md"))
    XCTAssertTrue(FileManager.default.fileExists(atPath: shared.appendingPathComponent("chat/chat_a.json").path), "the chat stays on disk")

    // A personal vault, the same files: chats are committed.
    let personal = try await makeRepo(shared: false, under: tmp, name: "personal")
    try write(personal, "chat/chat_a.json", "{}\n")
    try await driver.stageAllVaultFiles(repoPath: personal, excluding: excl)
    _ = try await driver.commit(repoPath: personal, message: "save", identity: identity, branch: "main")
    let personalHoldsChat = try await holdsChat(personal)
    XCTAssertTrue(personalHoldsChat)
  }

  /// `git_index_add_bypath` adds an ignored path, so the merge-resolution staging asks first.
  func testChatExcludeKeepsChatOutOfStageWorktreePaths() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("chat-exclude-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    for shared in [true, false] {
      let repo = try await makeRepo(shared: shared, under: tmp, name: shared ? "shared" : "personal")
      try write(repo, "note.md", "base\n")
      try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
      _ = try await driver.commit(repoPath: repo, message: "base", identity: identity, branch: "main")
      let mainRef = try await driver.refs(repoPath: repo, names: ["main"])["main"]
      let pending = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "peer")
      try await driver.updateLocalBranch(repoPath: repo, branch: pending, to: try XCTUnwrap(mainRef))
      // The peer's commit carries a chat (made before this device marked the vault shared).
      try write(repo, "chat/chat_peer.json", "{}\n")
      try write(repo, "note.md", "peer\n")
      try await driver.stageAllVaultFiles(repoPath: repo, excluding: excl)
      _ = try await driver.commit(repoPath: repo, message: "peer", identity: identity, branch: pending)
      // The index is main's again, as after the checkout a sync does before it resolves.
      try await driver.resetIndexPaths(repoPath: repo, branch: "main", paths: ["chat/chat_peer.json", "note.md"])
      if shared { try VaultChatExclude.ensure(repoPath: repo) }
      let commit = try await driver.commitMergeResolution(repoPath: repo, branch: pending, into: "main", identity: identity, message: "Resolve", excluding: excl)
      let resolved = try XCTUnwrap(commit)
      let chat = try await driver.fileData(repoPath: repo, atCommit: resolved, path: "chat/chat_peer.json")
      XCTAssertEqual(chat != nil, !shared, shared ? "a shared vault's resolution commit holds no chat" : "a personal vault's holds it")
      let note = try await driver.fileData(repoPath: repo, atCommit: resolved, path: "note.md")
      XCTAssertEqual(note.flatMap { String(data: $0, encoding: .utf8) }, "peer\n")
    }
  }

  func testPushGuardRefusesTreeWithChat() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("chat-exclude-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    // Marked shared, but this device committed a chat before it kept chats local.
    let root = try await makeRepo(shared: true, under: tmp)
    try write(root, "chat/chat_a.json", "{}\n")
    let service = RemoteRelaySyncService(repoPath: root, repoId: "chat-guard-repo", deviceId: "a", writeLock: NoopRepoWriteLock())
    let summary = await service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .error)
    XCTAssertEqual(summary.message, RemoteRelaySyncError.sharedVaultHoldsChats.errorDescription)
    XCTAssertNil(summary.pushedHead)
    let relayRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    XCTAssertTrue(relayRefs.isEmpty, "nothing reached the remote: \(relayRefs)")
  }

  func testSharedVaultWithChatsKeptLocalPushes() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("chat-exclude-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let root = try await makeRepo(shared: true, under: tmp)
    try VaultChatExclude.ensure(repoPath: root)
    try write(root, "chat/chat_a.json", "{}\n")
    try write(root, "note.md", "note\n")
    let service = RemoteRelaySyncService(repoPath: root, repoId: "chat-guard-repo", deviceId: "a", writeLock: NoopRepoWriteLock())
    let summary = await service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .complete, summary.message)
    XCTAssertNotNil(summary.pushedHead)
  }

  func testPersonalVaultPushesChats() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("chat-exclude-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let root = try await makeRepo(shared: false, under: tmp)
    try write(root, "chat/chat_a.json", "{}\n")
    let service = RemoteRelaySyncService(repoPath: root, repoId: "chat-guard-repo", deviceId: "a", writeLock: NoopRepoWriteLock())
    let summary = await service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .complete, summary.message)
    let pushed = try XCTUnwrap(summary.pushedHead)
    let chat = try await driver.fileData(repoPath: relay, atCommit: pushed, path: "chat/chat_a.json")
    XCTAssertNotNil(chat)
  }
}
