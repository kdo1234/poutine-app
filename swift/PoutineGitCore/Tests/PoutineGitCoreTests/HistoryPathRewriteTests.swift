import Foundation
import Testing
@testable import PoutineGitCore
import PoutineSyncCore

@Suite struct HistoryPathRewriteSuite {
  private let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.app")

  /// v1 stays, the note-only commit drops, v2 is rewritten, and `device/b` still has the note.
  @Test func v1StaysNoteADropsV2RewritesAndDeviceBKeepsTheNote() async throws {
    let driver = BundledLibGit2RepositoryDriver()
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("history-path-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let v1 = try await commit(driver, root, "keep.md", "one\n", "v1")
    _ = try await commit(driver, root, "note/a.md", "secret\n", "note_a")
    let v2 = try await commit(driver, root, "keep.md", "two\n", "v2")
    try await driver.updateLocalBranch(repoPath: root, branch: "device/b", to: v2)

    let outcome = try await HistoryPathRewrite.rewrite(
      driver: driver, repoPath: root, branch: "main", objectPath: "note/a.md", previewOnly: false
    )
    #expect(outcome.changed)
    #expect(outcome.rewrittenCommits == 2)
    #expect(FileManager.default.fileExists(atPath: outcome.packPath ?? ""))

    let log = try await driver.commitLog(repoPath: root)
    #expect(log.map(\.subject) == ["v2", "v1"])
    #expect(log.contains { $0.revision == v1 })
    #expect(!log.contains { $0.subject == "note_a" })
    let rewritten = try #require(log.first { $0.subject == "v2" }?.revision)
    #expect(rewritten != v2)
    #expect(try await driver.fileData(repoPath: root, atCommit: rewritten, path: "note/a.md") == nil)
    #expect(try await driver.fileContentAtCommit(repoPath: root, filePath: "keep.md", commitSha: rewritten) == "two\n")
    #expect(try await driver.fileDataAtCommit(repoPath: root, filePath: "keep.md", commitSha: rewritten) == Data("two\n".utf8))
    await #expect(throws: LibGit2RepositoryError.operationFailed("File note/a.md not found in commit \(rewritten).")) {
      try await driver.fileDataAtCommit(repoPath: root, filePath: "note/a.md", commitSha: rewritten)
    }

    let peer = try #require(try await driver.refs(repoPath: root, names: ["device/b"])["device/b"])
    #expect(peer == v2)
    #expect(try await driver.fileContentAtCommit(repoPath: root, filePath: "note/a.md", commitSha: peer) == "secret\n")
  }

  /// ERASE-LAN: a commit whose `note/` folder holds other notes but not this one is rewritten
  /// as it is; libgit2's "not in the tree" error failed the whole erase.
  @Test func aNoteFolderWithoutTheNoteInAnEarlierCommitStaysAsItIs() async throws {
    let driver = BundledLibGit2RepositoryDriver()
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("history-path-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let other = try await commit(driver, root, "note/other.md", "other\n", "other")
    _ = try await commit(driver, root, "note/a.md", "secret\n", "note_a")

    let outcome = try await HistoryPathRewrite.rewrite(
      driver: driver, repoPath: root, branch: "main", objectPath: "note/a.md", previewOnly: false
    )
    #expect(outcome.changed)
    #expect(outcome.newHead == other)
  }

  @Test func onlyASingleNotePathCanBeErased() {
    #expect(throws: Error.self) { try HistoryPathRewrite.requireNotePath("settings/members.yaml") }
    #expect(throws: Error.self) { try HistoryPathRewrite.requireNotePath("note/../settings/members.yaml") }
    let paths = try? HistoryPathRewrite.requireNotePath("note/a.md")
    #expect(paths?.note == "note/a.md")
    #expect(paths?.asset == "note/assets/a")
  }

  @Test func eraseDropsTheNoteHereAndOnTheOtherDevice() async throws {
    TestJSRuntime.install()
    let vaultId = "vault_histerase01"
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("history-erase-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)

    let rootB = try await makeRepo("b", under: tmp, vaultId: vaultId)
    try "from b\n".write(to: rootB.appendingPathComponent("keep.md"), atomically: true, encoding: .utf8)
    try FileManager.default.createDirectory(at: rootB.appendingPathComponent("note"), withIntermediateDirectories: true)
    try "secret\n".write(to: rootB.appendingPathComponent("note/a.md"), atomically: true, encoding: .utf8)
    let seeded = await RemoteRelaySyncService(repoPath: rootB, repoId: "history-erase", deviceId: "b", writeLock: NoopRepoWriteLock())
      .sync(remoteUrl: relay.path, credentials: nil)
    #expect(seeded.status == .complete, "\(seeded.message)")

    let rootA = try await makeRepo("a", under: tmp, vaultId: vaultId)
    let serviceA = RemoteRelaySyncService(repoPath: rootA, repoId: "history-erase", deviceId: "a", writeLock: NoopRepoWriteLock())
    let pulled = await serviceA.sync(remoteUrl: relay.path, credentials: nil)
    #expect(pulled.status == .complete, "\(pulled.message)")
    #expect(FileManager.default.fileExists(atPath: rootA.appendingPathComponent("note/a.md").path))

    let preview = await serviceA.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: "note/a.md", previewOnly: true)
    #expect(preview.status == .complete, "\(preview.message)")
    #expect((preview.rewrittenCommits ?? 0) > 0, "\(preview.message)")
    #expect(FileManager.default.fileExists(atPath: rootA.appendingPathComponent("note/a.md").path))

    let erased = await serviceA.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: "note/a.md", previewOnly: false)
    #expect(erased.status == .complete, "\(erased.message)")
    #expect(!FileManager.default.fileExists(atPath: rootA.appendingPathComponent("note/a.md").path))
    #expect(FileManager.default.fileExists(atPath: rootA.appendingPathComponent("keep.md").path))

    let driver = BundledLibGit2RepositoryDriver()
    let refs = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    let main = try #require(refs["refs/heads/main"])
    #expect(try await driver.fileData(repoPath: relay, atCommit: main, path: "note/a.md") == nil)
    #expect(refs[RemoteSyncRefPolicy.eraseRef(newHead: main)] != nil, "the erase tag names the rewritten head")

    // B still holds the note; its next sync erases it from its copy too, and pushing never
    // brings it back.
    let serviceB = RemoteRelaySyncService(repoPath: rootB, repoId: "history-erase", deviceId: "b", writeLock: NoopRepoWriteLock())
    let followed = await serviceB.sync(remoteUrl: relay.path, credentials: nil)
    #expect(followed.status == .complete, "\(followed.message)")
    #expect(!FileManager.default.fileExists(atPath: rootB.appendingPathComponent("note/a.md").path))
    let after = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")
    #expect(try await driver.fileData(repoPath: relay, atCommit: try #require(after["refs/heads/main"]), path: "note/a.md") == nil)
    let packs = try FileManager.default.contentsOfDirectory(
      at: rootA.appendingPathComponent(".poutine/restore-leftovers/history-erase"),
      includingPropertiesForKeys: nil
    )
    #expect(packs.contains { $0.pathExtension == "pack" })
  }

  private func makeRepo(_ id: String, under tmp: URL, vaultId: String) async throws -> URL {
    let root = tmp.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await BundledLibGit2RepositoryDriver().ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  private func commit(_ driver: BundledLibGit2RepositoryDriver, _ root: URL, _ path: String, _ contents: String, _ message: String) async throws -> String {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try contents.write(to: url, atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: root, excluding: [])
    return try #require(try await driver.commit(repoPath: root, message: message, identity: identity, branch: "main"))
  }
}
