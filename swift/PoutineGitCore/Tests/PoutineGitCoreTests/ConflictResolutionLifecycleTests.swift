import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// The conflict inbox's resolutions on the production stack (libgit2, the merge engine through
/// JavaScriptCore, the LAN coordinator):
/// - a Markdown body or frontmatter conflict can be kept either way (the engine writes it);
/// - a resolution waits for its merge's other conflicts: the merge commit, with the peer as a
///   parent, is made only with the last of them, so the peer never fast-forwards its own
///   undecided edits away;
/// - conflicts no sync produced (an in-app save, the tracker mirror, quick capture) resolve
///   with a save commit;
/// - an entry a later sync settled leaves the inbox, and a stale side is never written;
/// - a sync that stops on a conflict reports what it wrote to the working tree.
@Suite(.serialized) struct ConflictResolutionLifecycleSuite {
  init() {
    TestJSRuntime.install()
  }

  private let x = "task/task_x.toml"
  private let y = "task/task_y.toml"
  private let note = "note/note_1.md"

  private func task(_ id: String, title: String, status: String = "open") -> String {
    "format = \"poutine.task.v1\"\nid = \"\(id)\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"T\"\nstatus = \"\(status)\"\ntitle = \"\(title)\"\n"
  }

  private func noteText(title: String, body: String) -> String {
    "+++\nformat = \"poutine.note.v1\"\nid = \"note_1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\ntitle = \"\(title)\"\n+++\n\(body)\n"
  }

  private func pair() async throws -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("conflict-lifecycle-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile(x, task("task_x", title: "base"))
    a.repo.writeFile(y, task("task_y", title: "base"))
    a.repo.writeFile(note, noteText(title: "base", body: "base body"))
    let seed = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(seed.status == .complete, "seed: \(seed.message ?? "nil")")
    return (tmp, a, b)
  }

  private func head(_ peer: ConvergencePeer) -> String {
    runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: peer.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  // MARK: Finding 1 — Markdown conflicts resolve either way

  @Test(arguments: [ConflictResolutionDecision.keepLocal, .keepRemote])
  func aMarkdownBodyAndFrontmatterConflictResolvesEitherWay(decision: ConflictResolutionDecision) async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(note, noteText(title: "from A", body: "body from A"))
    fx.b.repo.writeFile(note, noteText(title: "from B", body: "body from B"))
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .conflict)
    #expect(Set(first.conflicts.compactMap(\.field)) == ["title", "$body"])

    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    try await resolveAllThenSync(fx, service: service, entries: try await service.listConflicts(), decision: decision)

    let side = decision == .keepLocal ? "A" : "B"
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents(note) == noteText(title: "from \(side)", body: "body from \(side)"), "\(peer.id): \(peer.repo.fileContents(note) ?? "nil")")
    }
    #expect(fx.a.repo.treeHash == fx.b.repo.treeHash)
  }

  // MARK: Finding 2 — the merge commit waits for every conflict of its merge

  @Test func resolvingOneObjectNeverSendsThePeerAMergeThatDropsItsOtherEdits() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let service = try await conflictOnXAndY(fx)
    let entries = try await service.listConflicts()
    let xId = try #require(entries.first { $0.objectPath == x }?.id)
    let first = try await service.resolve(id: xId, decision: .keepLocal, deviceId: "A")
    #expect(!first.committed, "x's resolution must wait for y's")
    #expect(first.waitsForMerge)
    #expect(try await fx.a.repo.pendingMergeHead(from: "B") != nil, "B's merge is still pending: no merge commit pinned y to A's value")

    // A syncs again before deciding y: B must keep its y edit (no merge reached it).
    let again = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(again.status == .conflict)
    #expect(again.conflicts.allSatisfy { $0.path == y }, "x stays resolved through the re-merge: \(again.conflicts.map(\.path))")
    #expect(fx.b.repo.fileContents(y) == task("task_y", title: "y from B"), "B lost its y edit: \(fx.b.repo.fileContents(y) ?? "nil")")
    #expect(fx.a.repo.fileContents(x) == task("task_x", title: "x from A"))

    let yId = try #require(try await service.listConflicts().first { $0.objectPath == y }?.id)
    let last = try await service.resolve(id: yId, decision: .keepRemote, deviceId: "A")
    #expect(last.committed)
    #expect(!last.waitsForMerge)
    #expect(try await fx.a.repo.pendingMergeHead(from: "B") == nil)
    _ = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents(x) == task("task_x", title: "x from A"), "\(peer.id) x")
      #expect(peer.repo.fileContents(y) == task("task_y", title: "y from B"), "\(peer.id) y")
    }
    #expect(fx.a.repo.treeHash == fx.b.repo.treeHash)
  }

  // MARK: Finding 3 — conflicts no sync produced

  @Test(arguments: ["local-save:task/task_x.toml", "capture:cap_1:task/task_x.toml"])
  func aWholeObjectConflictNoSyncProducedResolvesWithASaveCommit(id: String) async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let disk = task("task_x", title: "base")
    let inApp = task("task_x", title: "unsaved in-app edit")
    try await recordWholeObjectConflict(in: fx.a, id: id, path: x, local: disk, remote: inApp)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    let headBefore = head(fx.a)
    let outcome = try await service.resolve(id: id, decision: .keepRemote, deviceId: "A")
    #expect(outcome.committed)
    #expect(fx.a.repo.fileContents(x) == inApp)
    #expect(head(fx.a) != headBefore)
    let committed = try await fx.a.repo.fileData(atCommit: head(fx.a), path: x)
    #expect(committed == Data(inApp.utf8), "the kept version is committed")
    #expect(try await service.listConflicts().isEmpty)
  }

  @Test func aTrackerMirrorFieldConflictKeepsEitherSide() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let id = "tracker-mirror:link_1:task_x:status"
    let copyPath = ".poutine/sync/conflicts/tracker-mirror_link_1_task_x_status.json"
    try writeCopy(ConflictRecord(id: id, path: x, objectType: "task", field: "status", localValue: "\"open\"", remoteValue: "\"done\""), at: copyPath, in: fx.a)
    try await ConflictInboxManager(repoPath: fx.a.repo.repoPath).add(ConflictInboxEntry(
      id: id, objectPath: x, objectType: "task", device: "Jira (example.atlassian.net)", pendingFields: ["status"], conflictCopyPath: copyPath))
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    let outcome = try await service.resolve(id: id, decision: .keepRemote, deviceId: "A")
    #expect(outcome.committed)
    #expect(fx.a.repo.fileContents(x) == task("task_x", title: "base", status: "done"))
  }

  // MARK: Finding 4 — settled entries leave; stale sides are refused

  @Test func anEntryALaterSyncSettledLeavesTheInbox() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let service = try await conflictOnXAndY(fx)
    #expect(Set(try await service.listConflicts().map(\.objectPath)) == [x, y])

    // B comes round to A's y: the next merge no longer conflicts on y.
    fx.b.repo.writeFile(y, task("task_y", title: "y from A"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    #expect(try await service.listConflicts().map(\.objectPath) == [x], "the settled y entry is dropped")

    // And to A's x: the merge is clean, and nothing is left to resolve.
    fx.b.repo.writeFile(x, task("task_x", title: "x from A"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .complete)
    #expect(try await service.listConflicts().isEmpty)
    #expect(try FileManager.default.contentsOfDirectory(atPath: fx.a.repo.repoPath.appendingPathComponent(".poutine/sync/conflicts").path).isEmpty)
  }

  @Test func keepRemoteRefusesASideTheFileNoLongerHolds() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let id = "local-save:\(x)"
    try await recordWholeObjectConflict(in: fx.a, id: id, path: x, local: task("task_x", title: "base"), remote: task("task_x", title: "in-app"))
    let newer = task("task_x", title: "edited again since")
    fx.a.repo.writeFile(x, newer)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    await #expect(throws: ConflictInboxError.self) { try await service.resolve(id: id, decision: .keepRemote, deviceId: "A") }
    #expect(fx.a.repo.fileContents(x) == newer, "a stale side is never written over a newer file")
    #expect(try await service.listConflicts().map(\.id) == [id], "the entry stays for the user")
  }

  // MARK: SY1 — a binary file changed on both sides

  private let photo = "attachment/photo.png"

  private func pngBytes(_ tag: UInt8) -> Data {
    Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0xFF, 0xFE, tag, 0x00])
  }

  private func writeBytes(_ data: Data?, to path: String, in peer: ConvergencePeer) throws {
    let url = peer.repo.repoPath.appendingPathComponent(path)
    guard let data else { try FileManager.default.removeItem(at: url); return }
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url)
  }

  private func fileData(_ path: String, in peer: ConvergencePeer) -> Data? {
    try? Data(contentsOf: peer.repo.repoPath.appendingPathComponent(path))
  }

  /// Modify/modify of an attachment: the dialog sees two binary sides (blob OID and size, no
  /// text), either side can be kept (its raw bytes), and both peers end on those bytes. Then a
  /// local delete against a remote edit: "Keep remote" puts the remote bytes back, never a
  /// deletion.
  @Test(arguments: [ConflictResolutionDecision.keepLocal, .keepRemote])
  func aBinaryFileChangedOnBothSidesResolvesEitherWay(decision: ConflictResolutionDecision) async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    try writeBytes(pngBytes(0), to: photo, in: fx.a)
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .complete)
    try writeBytes(pngBytes(0xA), to: photo, in: fx.a)
    try writeBytes(pngBytes(0xB), to: photo, in: fx.b)
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .conflict)

    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    let entries = try await service.listConflicts()
    let change = try #require(entries.first { $0.objectPath == photo }?.fieldChanges?.first)
    #expect(change.localValue == nil && change.remoteValue == nil && change.deleted == nil)
    #expect(change.localSide == ConflictSide.reading(pngBytes(0xA)).side)
    #expect(change.remoteSide == ConflictSide.reading(pngBytes(0xB)).side)
    #expect(change.localSide?.binary == true && change.remoteSide?.size == 16)

    try await resolveAllThenSync(fx, service: service, entries: entries, decision: decision)
    let kept = pngBytes(decision == .keepLocal ? 0xA : 0xB)
    for peer in [fx.a, fx.b] {
      #expect(fileData(photo, in: peer) == kept, "\(peer.id) holds the kept bytes")
    }
    #expect(try await service.listConflicts().isEmpty)

    try writeBytes(nil, to: photo, in: fx.a)
    try writeBytes(pngBytes(0xC), to: photo, in: fx.b)
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let deleted = try await service.listConflicts()
    #expect(deleted.first?.fieldChanges?.first?.deleted == "local")
    _ = try await service.resolveGroup(deleted.map { .init(id: $0.id, decision: .keepRemote) }, deviceId: "A")
    #expect(fileData(photo, in: fx.a) == pngBytes(0xC), "keep remote restores the remote bytes")
  }

  // MARK: Finding 5 — a conflicted sync reports what it wrote

  @Test func aSyncThatStopsOnAConflictReportsTheFilesItWrote() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(x, task("task_x", title: "x from A"))
    fx.b.repo.writeFile(x, task("task_x", title: "x from B", status: "done"))
    fx.b.repo.writeFile("task/task_new.toml", task("task_new", title: "new on B"))
    let outcome = try await fx.a.repo.applyReportingChangedPaths {
      try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    }
    #expect(outcome.result.status == .conflict)
    let reported = Set(try #require(outcome.changedPaths).map(\.path))
    #expect(reported.contains("task/task_new.toml"), "B's clean add is on disk: \(reported)")
    #expect(reported.contains(x), "the partial merge of x is on disk: \(reported)")
  }

  // MARK: Finding 14 — an unreadable side of the resolution store is never merged as empty

  @Test func aStoreSideThatIsNoStoreStaysAConflictAndKeepsTheOtherSidesRecords() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("store-conflict-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var remote = ConflictResolutionStore()
    remote.put(ConflictResolutionRecord(objectPath: x, field: "title", resolvedValue: "\"t\"", decision: "keepRemote", deviceId: "B", at: "2026-10-01T00:00:00.000Z"), forKey: "k")
    let remoteText = String(decoding: try JSONEncoder().encode(remote), as: UTF8.self)
    let local = "{ half written"
    try Data(local.utf8).write(to: root.appendingPathComponent(ConflictResolutionStore.relativePath))
    let conflict = ConflictRecord(id: ConflictResolutionStore.relativePath, path: ConflictResolutionStore.relativePath, objectType: "file", localValue: local, remoteValue: remoteText)
    let unresolved = try await StructuredPoutineGitConflictResolver().resolveConflicts(repoPath: root, branch: "refs/poutine/pending-remotes/B/main", nativeConflicts: [conflict]).unresolved
    #expect(unresolved.map(\.path) == [ConflictResolutionStore.relativePath])
    #expect(try String(contentsOf: root.appendingPathComponent(ConflictResolutionStore.relativePath), encoding: .utf8) == local, "nothing is saved over it")
  }

  // MARK: S4 — a recorded binary resolution is audited with the bytes it wrote

  @Test(arguments: [false, true])
  func anAppliedBinaryResolutionIsAuditedWithTheHashesOfBothSidesBytes(keepDeletion: Bool) async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("binary-audit-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let local = pngBytes(0xA)
    let remote: Data? = keepDeletion ? nil : pngBytes(0xB)
    try local.write(to: root.appendingPathComponent("photo.png"))
    let conflict = ConflictRecord.wholeFile(id: photo, path: "photo.png", objectType: "attachment", base: pngBytes(0), local: local, remote: remote)
    var store = ConflictResolutionStore()
    let kept = try #require(conflict.remoteSide)
    store.put(ConflictResolutionRecord(objectPath: "photo.png", field: nil, resolvedValue: nil, resolvedSide: kept, decision: "keepRemote", deviceId: "B", at: "2026-10-01T00:00:00.000Z"), forKey: try #require(conflict.resolutionKey))
    try store.save(repoPath: root)

    let unresolved = try await StructuredPoutineGitConflictResolver().resolveConflicts(repoPath: root, branch: "refs/remotes/B/main", nativeConflicts: [conflict]).unresolved

    #expect(unresolved.isEmpty)
    #expect(fileData("photo.png", at: root) == remote)
    let log = try String(contentsOf: root.appendingPathComponent(".poutine/diagnostics/\(ConflictResolutionAudit.fileName)"), encoding: .utf8)
    let line = try #require(log.split(separator: "\n").last.flatMap { try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] })
    #expect(line["decision"] as? String == "resolution-applied")
    #expect(line["beforeHash"] as? String == ConflictResolutionAudit.contentHash(local))
    #expect(line["afterHash"] as? String == ConflictResolutionAudit.contentHash(remote))
  }

  private func fileData(_ path: String, at root: URL) -> Data? {
    try? Data(contentsOf: root.appendingPathComponent(path))
  }

  // MARK: Helpers

  /// A keeps `decision` for every listed conflict in one commit, then syncs with B again.
  private func resolveAllThenSync(_ fx: (tmp: URL, a: ConvergencePeer, b: ConvergencePeer), service: ConflictResolutionService, entries: [EnrichedConflictEntry], decision: ConflictResolutionDecision) async throws {
    let outcome = try await service.resolveGroup(entries.map { .init(id: $0.id, decision: decision) }, deviceId: "A")
    #expect(outcome.committed)
    _ = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
  }

  /// A and B both retitle x and y: A's sync with B stops on both. A's resolution service.
  private func conflictOnXAndY(_ fx: (tmp: URL, a: ConvergencePeer, b: ConvergencePeer)) async throws -> ConflictResolutionService {
    for (peer, side) in [(fx.a, "A"), (fx.b, "B")] {
      peer.repo.writeFile(x, task("task_x", title: "x from \(side)"))
      peer.repo.writeFile(y, task("task_y", title: "y from \(side)"))
    }
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    return ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
  }

  private func writeCopy(_ record: ConflictRecord, at copyPath: String, in peer: ConvergencePeer) throws {
    let url = peer.repo.repoPath.appendingPathComponent(copyPath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(record).write(to: url)
  }

  private func recordWholeObjectConflict(in peer: ConvergencePeer, id: String, path: String, local: String, remote: String) async throws {
    let copyPath = ".poutine/sync/conflicts/\(id.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")).json"
    try writeCopy(ConflictRecord.wholeFile(id: id, path: path, objectType: "task", base: nil, local: Data(local.utf8), remote: Data(remote.utf8)), at: copyPath, in: peer)
    try await ConflictInboxManager(repoPath: peer.repo.repoPath).add(ConflictInboxEntry(
      id: id, objectPath: path, objectType: "task", device: "This device (unsaved in-app edit)", conflictCopyPath: copyPath))
  }
}
