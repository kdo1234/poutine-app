import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

// Exercises the shared ConflictResolutionService (used identically by iOS and the Mac
// helper) against a real git repo via LanTestRepo — so the moved orchestration
// is covered once for both platforms.
struct ConflictResolutionServiceTests {
  private func makeRepoWithConflict() throws -> (repo: LanTestRepo, root: URL, copyRel: String) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-crs-\(UUID().uuidString)", isDirectory: true)
    let repo = LanTestRepo.initialized(at: root, repoId: "r", deviceId: "mac")
    // Committed local object.
    let taskDir = root.appendingPathComponent("task")
    try FileManager.default.createDirectory(at: taskDir, withIntermediateDirectories: true)
    try "title = \"local\"\n".write(to: taskDir.appendingPathComponent("n.toml"), atomically: true, encoding: .utf8)
    runGit(["add", "-A"], cwd: root); runGit(["commit", "-q", "-m", "add note"], cwd: root)
    // A whole-object conflict copy (field omitted ⇒ whole object), as a sync import writes it.
    let copyRel = ".poutine/sync/conflicts/ipad_task_n.toml.json"
    let copyURL = root.appendingPathComponent(copyRel)
    try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    let record = ConflictRecord.wholeFile(id: "ipad:task/n.toml", path: "task/n.toml", objectType: "task", base: nil, local: Data("title = \"local\"\n".utf8), remote: Data("title = \"remote\"\n".utf8))
    try JSONEncoder().encode(record).write(to: copyURL)
    return (repo, root, copyRel)
  }

  private func addConflictInboxEntry(root: URL, copyRel: String) async throws -> ConflictInboxManager {
    let inbox = ConflictInboxManager(repoPath: root)
    try await inbox.add(ConflictInboxEntry(
      id: "ipad:task/n.toml", objectPath: "task/n.toml", objectType: "task",
      device: "iPad", conflictCopyPath: copyRel))
    return inbox
  }

  @Test func resolveGroupThrowsWhenEntriesBelongToDifferentObjects() async throws {
    let (repo, root, copyRel) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = try await addConflictInboxEntry(root: root, copyRel: copyRel)
    try await inbox.add(ConflictInboxEntry(
      id: "ipad:notes/other.toml", objectPath: "notes/other.toml", objectType: "task",
      device: "iPad", conflictCopyPath: copyRel))
    let service = ConflictResolutionService(repoPath: root, repository: repo)
    await #expect(throws: ConflictResolutionError.self) {
      try await service.resolveGroup([
        .init(id: "ipad:notes/n.toml", decision: .keepRemote, value: nil),
        .init(id: "ipad:notes/other.toml", decision: .keepRemote, value: nil),
      ], deviceId: "mac")
    }
    #expect(try await inbox.list().count == 2)
  }

  @Test func listConflictsEnrichesFieldProposalAndResolveKeepRemoteApplies() async throws {
    let (repo, root, copyRel) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = try await addConflictInboxEntry(root: root, copyRel: copyRel)

    let service = ConflictResolutionService(repoPath: root, repository: repo)

    // listConflicts enriches the entry with the stored local/remote proposal.
    let listed = try await service.listConflicts()
    #expect(listed.count == 1)
    #expect(listed[0].fieldChanges?.first?.field == "") // whole-object conflict
    #expect(listed[0].fieldChanges?.first?.remoteValue == "title = \"remote\"\n")

    // keepRemote writes the remote value, clears the inbox, and records the resolution.
    let outcome = try await service.resolve(id: "ipad:task/n.toml", decision: .keepRemote, deviceId: "mac")
    #expect(outcome.committed)
    #expect(outcome.events.first?.kind == .resolved)
    #expect(outcome.events.first?.objectPath == "task/n.toml")
    #expect(try String(contentsOf: root.appendingPathComponent("task/n.toml"), encoding: .utf8) == "title = \"remote\"\n")
    #expect(try await inbox.list().isEmpty)
    let store = try ConflictResolutionStore.load(repoPath: root)
    let key = ConflictResolutionStore.key(
      objectPath: "task/n.toml", field: nil,
      local: "blob:\(ConflictSide.blobOid(of: Data("title = \"local\"\n".utf8)))",
      remote: "blob:\(ConflictSide.blobOid(of: Data("title = \"remote\"\n".utf8)))")
    #expect(store.record(forKey: key)?.resolvedValue == "title = \"remote\"\n")
    #expect(store.record(forKey: key)?.resolvedSide == ConflictSide.reading(Data("title = \"remote\"\n".utf8)).side)
  }

  /// SD2: a copy of an object's file in the inbox lists the object's file against the copy, and
  /// keep local removes the copy and commits that.
  @Test func anObjectCopyFileListsBothTextsAndKeepLocalRemovesTheCopy() async throws {
    let (repo, root, _) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try "name = \"Mine\"\n".write(to: root.appendingPathComponent("task/task_a.toml"), atomically: true, encoding: .utf8)
    try "name = \"Theirs\"\n".write(to: root.appendingPathComponent("task/task_a 2.toml"), atomically: true, encoding: .utf8)
    runGit(["add", "-A"], cwd: root); runGit(["commit", "-q", "-m", "copy arrived"], cwd: root)
    let inbox = ConflictInboxManager(repoPath: root)
    try await inbox.add(ConflictInboxEntry(
      id: "object-copy:task/task_a 2.toml", objectPath: "task/task_a.toml", objectType: "task",
      device: "",
      conflictCopyPath: "task/task_a 2.toml", entryKind: .objectCopy))
    let service = ConflictResolutionService(repoPath: root, repository: repo)

    let listed = try #require(try await service.listConflicts().first)
    #expect(listed.entryKind == .objectCopy)
    let change = try #require(listed.fieldChanges?.first)
    #expect(change.localValue == "name = \"Mine\"\n")
    #expect(change.remoteValue == "name = \"Theirs\"\n")

    _ = try await service.resolve(id: "object-copy:task/task_a 2.toml", decision: .keepLocal, deviceId: "mac")
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("task/task_a 2.toml").path))
    #expect(try String(contentsOf: root.appendingPathComponent("task/task_a.toml"), encoding: .utf8) == "name = \"Mine\"\n")
    #expect(try await inbox.list().isEmpty)
  }

  /// SD2 + SY1: a copy of a binary object file lists both files as binary sides (blob OID and
  /// size, no text), and keep remote writes the copy's raw bytes over the object's file.
  @Test func aBinaryObjectCopyListsBinarySidesAndKeepRemoteWritesItsBytes() async throws {
    let (repo, root, _) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    let mine = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x0A])
    let theirs = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x0B, 0xFF])
    try FileManager.default.createDirectory(at: root.appendingPathComponent("attachment"), withIntermediateDirectories: true)
    try mine.write(to: root.appendingPathComponent("attachment/a.png"))
    try theirs.write(to: root.appendingPathComponent("attachment/a 2.png"))
    runGit(["add", "-A"], cwd: root); runGit(["commit", "-q", "-m", "copy arrived"], cwd: root)
    let inbox = ConflictInboxManager(repoPath: root)
    try await inbox.add(ConflictInboxEntry(
      id: "object-copy:attachment/a 2.png", objectPath: "attachment/a.png", objectType: "attachment",
      device: "",
      conflictCopyPath: "attachment/a 2.png", entryKind: .objectCopy))
    let service = ConflictResolutionService(repoPath: root, repository: repo)

    let change = try #require(try await service.listConflicts().first?.fieldChanges?.first)
    #expect(change.localValue == nil && change.remoteValue == nil && change.deleted == nil)
    #expect(change.localSide == ConflictSide.reading(mine).side && change.remoteSide == ConflictSide.reading(theirs).side)
    #expect(change.remoteSide?.binary == true && change.remoteSide?.size == 7)

    _ = try await service.resolve(id: "object-copy:attachment/a 2.png", decision: .keepRemote, deviceId: "mac")
    #expect(try Data(contentsOf: root.appendingPathComponent("attachment/a.png")) == theirs)
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("attachment/a 2.png").path))
    #expect(try await inbox.list().isEmpty)
  }

  // MARK: Finding 14 — shared files are never wiped when unreadable (STORE-4)

  @Test func anUnreadableResolutionStoreStopsTheResolutionAndIsLeftAsItIs() async throws {
    let (repo, root, copyRel) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = try await addConflictInboxEntry(root: root, copyRel: copyRel)
    let storeURL = root.appendingPathComponent(ConflictResolutionStore.relativePath)
    let garbage = Data("{ not a store".utf8)
    try garbage.write(to: storeURL)
    #expect(throws: ConflictResolutionStoreError.self) { try ConflictResolutionStore.load(repoPath: root) }

    let service = ConflictResolutionService(repoPath: root, repository: repo)
    await #expect(throws: ConflictResolutionStoreError.self) {
      try await service.resolve(id: "ipad:task/n.toml", decision: .keepRemote, deviceId: "mac")
    }
    #expect(try Data(contentsOf: storeURL) == garbage, "the store's records are never replaced by an empty store")
    #expect(try String(contentsOf: root.appendingPathComponent("task/n.toml"), encoding: .utf8) == "title = \"local\"\n")
    #expect(try await inbox.list().map(\.id) == ["ipad:task/n.toml"])
  }

  @Test func anUnreadableInboxIsNeverRewrittenFromAnEmptyList() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-inbox-unreadable-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let inboxURL = root.appendingPathComponent(".poutine/sync/conflict-inbox.json")
    try FileManager.default.createDirectory(at: inboxURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    // e.g. the renderer's local-save entry mid-edit by another writer, or a newer build's shape.
    let unreadable = Data("[{\"id\": \"local-save:task/t.toml\", \"objectPath\": ".utf8)
    try unreadable.write(to: inboxURL)
    let inbox = ConflictInboxManager(repoPath: root)
    await #expect(throws: ConflictInboxError.self) {
      try await inbox.add(ConflictInboxEntry(id: "ipad:task/t.toml#title", objectPath: "task/t.toml", objectType: "task", device: "iPad"))
    }
    await #expect(throws: ConflictInboxError.self) { try await inbox.settle(syncConflictsFrom: "ipad", keeping: []) }
    #expect(try Data(contentsOf: inboxURL) == unreadable)
  }

  @Test func aFieldConflictWithNoMergeEngineIsRefusedNotWrittenByLine() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-inbox-no-engine-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let objectURL = root.appendingPathComponent("task/t.toml")
    try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("title = \"local\"\n".utf8).write(to: objectURL)
    let copyPath = ".poutine/sync/conflicts/ipad_task_t.toml#title.json"
    let copyURL = root.appendingPathComponent(copyPath)
    try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(ConflictRecord(id: "task/t.toml#title", path: "task/t.toml", objectType: "task", field: "title", localValue: "\"local\"", remoteValue: "\"remote\"")).write(to: copyURL)
    let inbox = ConflictInboxManager(repoPath: root)
    try await inbox.add(ConflictInboxEntry(id: "ipad:task/t.toml#title", objectPath: "task/t.toml", objectType: "task", device: "iPad", conflictCopyPath: copyPath))
    await #expect(throws: ConflictInboxError.self) { try await inbox.resolve(id: "ipad:task/t.toml#title", decision: .keepRemote) }
    #expect(try String(contentsOf: objectURL, encoding: .utf8) == "title = \"local\"\n")
  }

  @Test func settlingDropsOnlyThatDevicesEntriesTheMergeNoLongerHas() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-inbox-settle-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = ConflictInboxManager(repoPath: root)
    for id in ["ipad:task/a.toml#title", "ipad:task/b.toml#title", "phone:task/a.toml#title", "local-save:task/a.toml", "tracker-mirror:l:t:status"] {
      try await inbox.add(ConflictInboxEntry(id: id, objectPath: "task/a.toml", objectType: "task", device: "d"))
    }
    let dropped = try await inbox.settle(syncConflictsFrom: "ipad", keeping: ["ipad:task/a.toml#title"])
    #expect(dropped == ["ipad:task/b.toml#title"])
    #expect(Set(try await inbox.list().map(\.id)) == ["ipad:task/a.toml#title", "phone:task/a.toml#title", "local-save:task/a.toml", "tracker-mirror:l:t:status"])
  }

  @Test func discardRemovesEntryWithoutChangingObject() async throws {
    let (repo, root, copyRel) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    let inbox = try await addConflictInboxEntry(root: root, copyRel: copyRel)

    let service = ConflictResolutionService(repoPath: root, repository: repo)
    let outcome = try await service.discard(id: "ipad:task/n.toml")

    #expect(!outcome.committed)
    #expect(try await inbox.list().isEmpty)
    // The local object is untouched by discard.
    #expect(try String(contentsOf: root.appendingPathComponent("task/n.toml"), encoding: .utf8) == "title = \"local\"\n")
    // The conflict copy is removed.
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(copyRel).path))
  }

  @Test func aCommitThatLandsBeforeALaterStepFailsDoesNotKeepMainThere() async throws {
    let (repo, root, copyRel) = try makeRepoWithConflict()
    defer { try? FileManager.default.removeItem(at: root) }
    _ = try await addConflictInboxEntry(root: root, copyRel: copyRel)
    let sidecar = root.appendingPathComponent(".poutine/sync/pending-merge-files.json")
    let sidecarBytes = Data("{\"task/n.toml\":\"held\"}".utf8)
    try sidecarBytes.write(to: sidecar)
    let headBefore = runGit(["rev-parse", "HEAD"], cwd: root).out
    let wrapped = MergeThenFailRepository(base: repo)
    let service = ConflictResolutionService(repoPath: root, repository: wrapped)

    await #expect(throws: ResolutionLaterStepError.self) {
      try await service.resolve(id: "ipad:task/n.toml", decision: .keepRemote, deviceId: "mac")
    }

    #expect(runGit(["rev-parse", "HEAD"], cwd: root).out == headBefore)
    #expect(!runGit(["log", "--oneline"], cwd: root).out.contains("resolve merge"))
    #expect(try String(contentsOf: root.appendingPathComponent("task/n.toml"), encoding: .utf8) == "title = \"local\"\n")
    #expect(try Data(contentsOf: sidecar) == sidecarBytes)
    #expect(try await ConflictInboxManager(repoPath: root).list().map(\.id) == ["ipad:task/n.toml"])
  }
}

private enum ResolutionLaterStepError: Error { case afterCommit }

/// `commitResolvedMerge` moves main, drops the pending-merge sidecar, then throws.
/// The service has to put main back before it restores the pre-decision bytes.
// isolation: ForwardingGitVaultRepository is an open @unchecked Sendable class; this final subclass adds no stored properties.
private final class MergeThenFailRepository: ForwardingGitVaultRepository, @unchecked Sendable {
  init(base: LanTestRepo) {
    super.init(base: base)
  }

  override func commitResolvedMerge(from remoteDeviceId: String, deviceId: String) async throws -> Bool {
    guard runGit(["add", "task/n.toml"], cwd: repoPath).status == 0 else { throw SyncProtocolError.unavailable }
    guard runGit(["commit", "-q", "-m", "resolve merge"], cwd: repoPath).status == 0 else { throw SyncProtocolError.unavailable }
    let sidecar = repoPath.appendingPathComponent(".poutine/sync/pending-merge-files.json")
    if FileManager.default.fileExists(atPath: sidecar.path) {
      try FileManager.default.removeItem(at: sidecar)
    }
    throw ResolutionLaterStepError.afterCommit
  }

  override func pendingMergeHead(from remoteDeviceId: String) async throws -> String? { "pending-head" }
}
