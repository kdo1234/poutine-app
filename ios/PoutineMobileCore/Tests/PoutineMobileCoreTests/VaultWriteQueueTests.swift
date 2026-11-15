import Foundation
import Synchronization
import Testing
import PoutineSyncCore
@testable import PoutineLanApple
@testable import PoutineMobileCore

// STORE-9 on iOS: the vault write queue is the one path for every vault write. These run the
// real writers (the paper store, the capture writer, libgit2 commits, the sync lock) through it.

private func temporaryVault(_ label: String) throws -> URL {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-queue-\(label)-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  return root
}

private func bootstrappedVault(_ root: URL) async throws -> MobileMountedVault {
  let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: "vault_queue", deviceId: "ipad_queue", deviceName: "iPad")
  _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: "vault_queue", deviceId: "ipad_queue")
  return vault
}

/// The change reports one vault's queue sent, in order.
private final class EventLog: Sendable {

  private struct State {
    var stored: [VaultFilesChangedEvent] = []
    var token: UUID?
  }
  private let state = Mutex(State())
  init(root: URL) {
    let path = VaultWriteQueue.forVault(root).root.path
    let token = VaultWriteQueue.addChangeObserver { [weak self] event in
      guard event.root == path else { return }
      self?.state.withLock { s in s.stored.append(event) }
    }
    state.withLock { $0.token = token }
  }

  deinit {
    if let token = state.withLock({ $0.token }) { VaultWriteQueue.removeChangeObserver(token) }
  }

  var events: [VaultFilesChangedEvent] { state.withLock { s in s.stored } }
}

/// A one-shot gate a test opens to let a held job finish.
private actor Gate {
  private var open = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    if open { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  func release() {
    open = true
    for waiter in waiters { waiter.resume() }
    waiters = []
  }
}

private struct BoomError: Error, Equatable {}

@Test func nativePaperSavesInterleavedWithWebViewWritesRunOneAtATime() async throws {
  let root = try temporaryVault("interleave")
  defer { try? FileManager.default.removeItem(at: root) }
  let store = DigitalPaperFileStore(repoPath: root)
  let queue = VaultWriteQueue.forVault(root)
  let events = EventLog(root: root)
  let sidecar = root.appendingPathComponent(DigitalPaperInkDocument.sidecarPath(paperId: "paper_live"))
  let overlaps = OverlapCounter()

  try await withThrowingTaskGroup(of: Void.self) { group in
    for index in 0 ..< 20 {
      // The paper editor's autosave: drawings and the sidecar as one job.
      group.addTask {
        let document = DigitalPaperInkDocument(paperId: "paper_live", layout: .freeform, strokes: (0 ... index).map { stroke("s\($0)") })
        _ = try await store.saveInkDocumentMeasured(document, binaries: [
          DigitalPaperBinaryFile(relativePath: DigitalPaperBinaryFile.drawingPath(paperId: "paper_live"), data: Data(repeating: UInt8(index), count: 64)),
        ])
      }
      // The web view's save through the PoutineVault plugin, which must never see the
      // paper's files change under it.
      group.addTask {
        try await queue.perform(.write, source: .localNative) { session in
          overlaps.enter()
          defer { overlaps.leave() }
          let before = try? Data(contentsOf: sidecar)
          try session.write(Data("web \(index)\n".utf8), to: "note/note_web.md")
          await Task.yield() // the paper's save gets its turn here, if the queue would let it in
          #expect((try? Data(contentsOf: sidecar)) == before, "a paper save ran inside a web-view write")
        }
      }
    }
    try await group.waitForAll()
  }

  #expect(overlaps.maximum == 1)
  let reports = events.events
  #expect(reports.count == 40)
  #expect(reports.map(\.jobId) == reports.map(\.jobId).sorted(), "reports arrive in job order")
  #expect(Set(reports.filter { $0.source == .external }.flatMap(\.changes).map(\.relativePath)) == [
    "paper/paper_live.pkdrawing", "paper/paper_live.ink.json",
    // A freeform sidecar stamps the vault format marker in the same job.
    PoutineVaultFormatMarker.relativePath,
  ])
  #expect(reports.filter { $0.source == .localNative }.count == 20)
  #expect(try DigitalPaperInkDocument.decodeJSON(Data(contentsOf: sidecar)).layout == .freeform)
}

private func stroke(_ id: String) -> DigitalInkStroke {
  DigitalInkStroke(strokeId: id, points: [DigitalInkPoint(x: 0, y: 0), DigitalInkPoint(x: 10, y: 10)])
}

private final class OverlapCounter: Sendable {

  private struct State {
    var inside = 0
    var maximum = 0
  }
  private let state = Mutex(State())
  private(set) var maximum: Int {
    get { state.withLock { $0.maximum } }
    set { state.withLock { s in s.maximum = newValue } }
  }
  func enter() {
    state.withLock { s in
      s.inside += 1
      s.maximum = max(s.maximum, s.inside)
    }
  }

  func leave() {
    state.withLock { s in s.inside -= 1 }
  }
}

@Test func aCommitNeverIncludesAWriteAskedForAfterIt() async throws {
  let root = try temporaryVault("commit")
  defer { try? FileManager.default.removeItem(at: root) }
  let vault = try await bootstrappedVault(root)
  let driver = BundledLibGit2RepositoryDriver()
  let queue = VaultWriteQueue.forVault(root)

  // Asked for in this order without waiting: the commit is in flight when the later
  // write arrives, and must not pick it up.
  let before = queue.enqueue(.write, source: .localNative) { try $0.writeText("title = \"before\"\n", to: "task/task_before.toml") }
  queue.setCommitter({ _ in
    try await vault.repository.commitLocalChanges(deviceId: "ipad_queue")
    return true
  }, autoCommit: .manual)
  let commit = queue.enqueueCommit(.commit, label: "save")
  let after = queue.enqueue(.write, source: .localNative) { try $0.writeText("title = \"after\"\n", to: "task/task_after.toml") }
  _ = try await (before.value, commit.value, after.value)
  #expect(queue.pendingPaths == ["task/task_after.toml"])

  let latest = try #require(try await driver.commitLog(repoPath: root, maxCount: 1).first)
  let committed = Set(latest.changedFiles.map(\.path))
  #expect(committed.contains("task/task_before.toml"))
  #expect(!committed.contains("task/task_after.toml"))
  #expect(try await driver.hasWorkingTreeChanges(repoPath: root), "the later write waits for the next commit")

  try await queue.commit { try await vault.repository.commitLocalChanges(deviceId: "ipad_queue") }
  let next = try #require(try await driver.commitLog(repoPath: root, maxCount: 1).first)
  #expect(next.changedFiles.map(\.path) == ["task/task_after.toml"])
  #expect(queue.pendingPaths.isEmpty)
}

@Test func syncsExclusiveJobBlocksWritesUntilItEnds() async throws {
  let root = try temporaryVault("sync")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  // The lock LanSyncEngine and the passive handlers take (RepoWriteLocking).
  let syncLock: RepoWriteLocking = VaultWriteQueueRepoLock(repoPath: root, reason: .sync)
  let gate = Gate()
  let syncing = Task {
    try await syncLock.withLock {
      // The merge writes the working tree outside the file-job API, as libgit2 does.
      try Data("merged\n".utf8).write(to: root.appendingPathComponent("merged.md"))
      await gate.wait()
    }
  }
  try await waitUntil { queue.runningJob == .exclusive(.sync) }
  #expect(InProcessRepoWriteLock(repoPath: root).isHeld, "the sync holds the repo write lock (SYNC-3)")

  let write = Task { try await queue.write("note/note_during.md", text: "written during sync\n", source: .localNative) }
  try await waitUntil { queue.waitingCount == 1 }
  await Task.yield()
  #expect(queue.waitingCount == 1, "the write stays queued behind the sync")
  #expect(queue.runningJob == .exclusive(.sync))
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("note/note_during.md").path), "a write ran during the sync")

  await gate.release()
  try await syncing.value
  #expect(try await write.value.isWritten)
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("note/note_during.md").path))
  #expect(queue.runningJob == nil)
  #expect(!InProcessRepoWriteLock(repoPath: root).isHeld)
}

/// R11 beyond the shared vectors: a deleted folder can't be put back, so it stays deleted,
/// reported and pending, and the error names it; the batch's other ops are undone.
@Test func aBatchThatCannotUndoADeletedFolderReportsItAndUndoesTheRest() async throws {
  let root = try temporaryVault("undo-folder")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  queue.setCommitter({ _ in true }, autoCommit: .manual)
  let events = EventLog(root: root)
  try await queue.write("assets/old/a.png", text: "A", source: .localNative)
  _ = try await queue.commit(.commit)
  let missing = VaultWriteQueueError.missingSource("note/note_missing.md").localizedDescription
  await #expect(throws: VaultWriteQueueError.batchNotUndone(missing, paths: ["assets/old"])) {
    try await queue.batch([
      .write(path: "note/note_new.md", text: "new\n"),
      .delete(path: "assets/old"),
      .move(from: "note/note_missing.md", to: "note/note_moved.md"),
    ], source: .localNative)
  }
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("note/note_new.md").path))
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("assets/old").path))
  // F3: every path the batch touched, once, as it is on disk now.
  #expect(events.events.last?.changes == [
    VaultFileChange(relativePath: "note/note_new.md", event: .unlink),
    VaultFileChange(relativePath: "assets/old", event: .unlink),
  ])
  #expect(queue.pendingPaths == ["assets/old", "note/note_new.md"])
}

/// R11: a move whose file protection throws has still moved. Its paths are kept, reported once
/// as they are on disk and named, in a batch and alone.
@Test func aMoveWhoseProtectionThrowsIsKeptReportedAndNamed() throws {
  let root = try temporaryVault("undo-partial")
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root.appendingPathComponent("note"), withIntermediateDirectories: true)
  try Data("a".utf8).write(to: root.appendingPathComponent("note/note_a.md"))
  let session = VaultWriteSession(root: root)
  session.applyProtection = { _ in throw BoomError() }
  #expect(throws: VaultWriteQueueError.batchNotUndone(BoomError().localizedDescription, paths: ["note/note_a.md", "note/note_b.md"])) {
    try VaultBatchOperation.apply([
      .write(path: "note/note_new.md", text: "new\n"),
      .move(from: "note/note_a.md", to: "note/note_b.md"),
    ], in: session)
  }
  #expect(session.changes.map { "\($0.relativePath) \($0.event)" } == ["note/note_new.md unlink", "note/note_a.md unlink", "note/note_b.md change"])
  #expect(session.changes.last?.contentHash != nil)
  #expect(try String(contentsOf: root.appendingPathComponent("note/note_b.md"), encoding: .utf8) == "a")

  // Alone, the job's changes are what it recorded before the throw: the queue reports them.
  let single = VaultWriteSession(root: root)
  single.applyProtection = { _ in throw BoomError() }
  #expect(throws: BoomError.self) { try single.move(from: "note/note_b.md", to: "note/note_c.md") }
  #expect(single.changes.map { "\($0.relativePath) \($0.event)" } == ["note/note_b.md unlink", "note/note_c.md change"])
}

/// R11: the undo holds a file's bytes mapped, not copied; the mapping outlives the delete's
/// unlink and the overwrite's atomic rename, and an empty file comes back empty.
@Test func aBatchUndoesFromMappedBytesThatOutliveTheUnlinkAndTheRename() async throws {
  let root = try temporaryVault("undo-mapped")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  queue.setCommitter({ _ in true }, autoCommit: .manual)
  let big = Data((0..<300_000).map { UInt8($0 % 251) })
  _ = try await queue.batch([.writeBinary(path: "assets/big.bin", data: big)], source: .localNative)
  try await queue.write("note/note_empty.md", text: "", source: .localNative)
  try await queue.write("note/note_kept.md", text: "kept\n", source: .localNative)
  await #expect(throws: (any Error).self) {
    try await queue.batch([
      .delete(path: "assets/big.bin"),
      .write(path: "note/note_empty.md", text: "filled\n"),
      .write(path: "note/note_kept.md", text: "changed\n"),
      .move(from: "note/note_missing.md", to: "note/note_moved.md"),
    ], source: .localNative)
  }
  #expect(try Data(contentsOf: root.appendingPathComponent("assets/big.bin")) == big)
  #expect(try Data(contentsOf: root.appendingPathComponent("note/note_empty.md")).isEmpty)
  #expect(try String(contentsOf: root.appendingPathComponent("note/note_kept.md"), encoding: .utf8) == "kept\n")
}

/// R11, SEC-1: the undo reads the item, never its target. A deleted in-vault link stays
/// deleted (reported, pending, named) instead of coming back as a copy of its target; a
/// dangling link fails containment, so deleting it fails the batch and leaves it in place.
@Test func aBatchNeverUndoesADeletedSymlinkIntoACopyOfItsTarget() async throws {
  let root = try temporaryVault("undo-link")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  queue.setCommitter({ _ in true }, autoCommit: .manual)
  let events = EventLog(root: root)
  try await queue.write("assets/a.png", text: "A", source: .localNative)
  _ = try await queue.commit(.commit)
  let link = root.appendingPathComponent("assets/link.png")
  let dangling = root.appendingPathComponent("assets/dangling.png")
  try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: "a.png")
  try FileManager.default.createSymbolicLink(atPath: dangling.path, withDestinationPath: "gone.png")
  let missing = VaultWriteQueueError.missingSource("note/note_missing.md").localizedDescription
  await #expect(throws: VaultWriteQueueError.batchNotUndone(missing, paths: ["assets/link.png"])) {
    try await queue.batch([
      .delete(path: "assets/link.png"),
      .move(from: "note/note_missing.md", to: "note/note_moved.md"),
    ], source: .localNative)
  }
  #expect((try? FileManager.default.attributesOfItem(atPath: link.path)) == nil, "the link came back as a file")
  #expect(try String(contentsOf: root.appendingPathComponent("assets/a.png"), encoding: .utf8) == "A")
  #expect(events.events.last?.changes == [VaultFileChange(relativePath: "assets/link.png", event: .unlink)])
  #expect(queue.pendingPaths == ["assets/link.png"])

  await #expect(throws: (any Error).self) {
    try await queue.batch([.write(path: "note/note_new.md", text: "new\n"), .delete(path: "assets/dangling.png")], source: .localNative)
  }
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("note/note_new.md").path))
  #expect(try FileManager.default.destinationOfSymbolicLink(atPath: dangling.path) == "gone.png")
}

@Test func aJobInsideAnExclusiveJobRunsInlineInsteadOfWaitingForItself() async throws {
  let root = try temporaryVault("reentrant")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let events = EventLog(root: root)
  let committed = try await queue.exclusive(.sync) {
    // A sync commits local changes and a conflict resolution rewrites files through its
    // own queue: both run inside the job, they don't deadlock waiting for it.
    try await queue.write("note/note_inside.md", text: "inside\n", source: .localNative)
    return try await queue.commit { "committed" }
  }
  #expect(committed == "committed")
  #expect(events.events.map { $0.changes.map(\.relativePath) } == [["note/note_inside.md"]])
}

@Test func aFailedJobReportsItsErrorAndTheQueueKeepsGoing() async throws {
  let root = try temporaryVault("failure")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let failing = queue.enqueue(.batch, source: .localNative) { session in
    try session.writeText("first\n", to: "note/note_partial.md")
    throw BoomError()
  }
  queue.setCommitter({ _ in throw BoomError() }, autoCommit: .manual)
  let commitFails = queue.enqueueCommit(.commit)
  let next = queue.enqueue(.write, source: .localNative) { try $0.writeText("next\n", to: "note/note_next.md") }

  await #expect(throws: BoomError.self) { try await failing.value }
  await #expect(throws: BoomError.self) { try await commitFails.value }
  #expect(try await next.value.isWritten)
  // What the failed job wrote before failing stays (and was reported).
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("note/note_partial.md").path))
  #expect(queue.runningJob == nil)
  #expect(queue.waitingCount == 0)
  // The failed commit kept its paths pending for the next auto commit (R8).
  #expect(queue.pendingPaths == ["note/note_next.md", "note/note_partial.md"])
}

/// The commit health events a queue sent (SD3).
private final class HealthLog: Sendable {
  private struct State {
    var stored: [VaultCommitHealth] = []
  }
  private let state = Mutex(State())
  func record(_ health: VaultCommitHealth) { state.withLock { s in s.stored.append(health) } }
  var events: [VaultCommitHealth] { state.withLock { s in s.stored } }
}

private func attempt(_ health: VaultCommitHealth) -> Int? {
  if case .retrying(let attempt, _, _) = health { return attempt }
  return nil
}

/// SD3 parity with the Mac queue: a failed commit is `retrying` with a doubling backoff and no
/// auto commit meanwhile, the retry runs at the settle step, after the bounded attempts it is
/// `failed`, and Retry or a successful commit makes it `ok`. Every change reaches the observer.
@Test func aFailedCommitIsRetriedWithBackoffAndReportsItsHealth() async throws {
  let root = try temporaryVault("health")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let health = HealthLog()
  let observer = VaultWriteQueue.addCommitHealthObserver { eventRoot, value in
    if eventRoot == queue.root.path { health.record(value) }
  }
  defer { VaultWriteQueue.removeCommitHealthObserver(observer) }
  let commits = CommitLog()
  let failing = FailSwitch(on: true)
  queue.setCommitter({ request in
    commits.record(request)
    if failing.on { throw NSError(domain: "git", code: 1, userInfo: [NSLocalizedDescriptionKey: "fatal: Unable to create index.lock.\nmore"]) }
    return true
  }, autoCommit: .manual)

  let before = Date()
  try await queue.write("note/note_a.md", text: "a", source: .localNative)
  _ = try? await queue.settleAutoCommit()?.value
  let after = Date()
  guard case .retrying(1, let nextAt, "Unable to create index.lock") = queue.commitHealth else {
    Issue.record("expected retrying attempt 1, got \(queue.commitHealth)")
    return
  }
  // The retry time is the failure time plus the delay, and the failure happened between the two clocks: no real-time tolerance.
  let delay = VaultCommitHealth.retryDelay(attempt: 1)
  #expect(nextAt >= before.addingTimeInterval(delay) && nextAt <= after.addingTimeInterval(delay))
  // The retry runs at the settle step, as an auto commit of the pending set.
  for _ in 2 ... VaultCommitHealth.maxAttempts + 1 { _ = try? await queue.settleAutoCommit()?.value }
  #expect(queue.commitHealth == .failed(reason: "Unable to create index.lock"))
  #expect(commits.requests.count == VaultCommitHealth.maxAttempts + 1)
  #expect(commits.requests.allSatisfy { $0.kind == .auto && $0.paths == ["note/note_a.md"] })
  // Given up: nothing more runs until a new write or Retry.
  #expect(queue.settleAutoCommit() == nil)
  #expect(health.events.compactMap(attempt) == Array(1 ... VaultCommitHealth.maxAttempts))

  failing.on = false
  #expect(await queue.retryCommits() == .ok)
  #expect(queue.pendingPaths.isEmpty)
  #expect(health.events.last == .ok)
  #expect([1, 2, 3, 4, 5, 6, 7].map(VaultCommitHealth.retryDelay(attempt:)) == [2, 4, 8, 16, 32, 60, 60])
}

/// In timer mode the backoff retry fires by itself after its delay; no auto commit runs before it.
@Test func theBackoffRetryRunsByItselfAfterItsDelay() async throws {
  let root = try temporaryVault("backoff")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let commits = CommitLog()
  let failing = FailSwitch(on: true)
  queue.setCommitter({ request in
    commits.record(request)
    if failing.on { throw BoomError() }
    return true
  }, autoCommit: .timer(delay: 0.01, maxDelay: 5))
  try await queue.write("note/note_a.md", text: "a", source: .localNative)
  try await waitUntil { if case .retrying = queue.commitHealth { true } else { false } }
  guard case .retrying(_, let retryAt, _) = queue.commitHealth else {
    Issue.record("the failed commit did not schedule a retry")
    return
  }
  failing.on = false
  try await queue.write("note/note_b.md", text: "b", source: .localNative)
  try await waitUntil { queue.commitHealth == .ok }
  #expect(queue.commitHealth == .ok)
  // Only the retry ran, at its time: an auto commit for note_b would have come 10 ms after the write.
  #expect(commits.requests.count == 2)
  #expect(commits.times.last.map { $0 >= retryAt.addingTimeInterval(-0.01) } == true)
  #expect(commits.requests.last == VaultCommitRequest(kind: .auto, paths: ["note/note_a.md", "note/note_b.md"], label: nil))
}

private final class FailSwitch: Sendable {
  private struct State {
    var value: Bool
  }
  private let state: Mutex<State>
  init(on: Bool) { state = Mutex(State(value: on)) }
  var on: Bool {
    get { state.withLock { s in s.value } }
    set { state.withLock { s in s.value = newValue } }
  }
}

/// The commits a test committer was asked for.
private final class CommitLog: Sendable {

  private struct State {
    var stored: [VaultCommitRequest] = []
    var stamps: [Date] = []
  }
  private let state = Mutex(State())
  func record(_ request: VaultCommitRequest) {
    state.withLock { s in
      s.stored.append(request)
      s.stamps.append(Date())
    }
  }

  var requests: [VaultCommitRequest] { state.withLock { s in s.stored } }
  var times: [Date] { state.withLock { s in s.stamps } }
}

@Test func theQueueCommitsWhatNativeWritersLeftPendingOnceItIsIdle() async throws {
  let root = try temporaryVault("auto")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let commits = CommitLog()
  queue.setCommitter({ commits.record($0); return true }, autoCommit: .timer(delay: 0.02, maxDelay: 5))

  // A paper autosave burst: one auto commit takes all of it once the queue is idle (R4).
  try await queue.write("paper/paper_a.ink.json", text: "{}", source: .external)
  try await queue.writeBinary("paper/paper_a.pkdrawing", data: Data([1, 2]), source: .external)
  try await queue.append(".poutine/logs/x.log", text: "not vault content\n", source: .localNative)
  try await waitUntil { !commits.requests.isEmpty && queue.isIdle }
  #expect(commits.requests == [VaultCommitRequest(kind: .auto, paths: ["paper/paper_a.ink.json", "paper/paper_a.pkdrawing"], label: nil)])
  #expect(queue.pendingPaths.isEmpty)

  // Going to the background drains what is pending (R6), without waiting for the timer.
  queue.setCommitter({ commits.record($0); return true }, autoCommit: .manual)
  try await queue.write("note/note_b.md", text: "b", source: .localNative)
  // (`VaultWriteQueue.drainAll()` does this for every vault; other tests' queues run in parallel here.)
  try await queue.commit(.drain)
  #expect(commits.requests.last == VaultCommitRequest(kind: .drain, paths: ["note/note_b.md"], label: nil))
  #expect(queue.pendingPaths.isEmpty)
}

@Test func movingAMissingSourceIsReportedAsNoSuchFile() async throws {
  let root = try temporaryVault("missing-move")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  do {
    try await queue.move(from: "attachments/note_gone", to: ".poutine/delete-undo/note_gone", source: .localNative)
    Issue.record("moving a missing source should throw")
  } catch {
    // The plugin rejects it with ErrorCode.enoent, which the web view reads as ENOENT.
    #expect(VaultMissingFile.matches(error))
    #expect(error as? VaultWriteQueueError == .missingSource("attachments/note_gone"))
  }
  let unreadable = VaultWriteQueueError.unreadableFile("task/task_a.toml")
  #expect(!VaultMissingFile.matches(unreadable))
}

@Test func everyFileJobReportsItsChangesToTheWebView() async throws {
  let root = try temporaryVault("events")
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = VaultWriteQueue.forVault(root)
  let events = EventLog(root: root)
  let bytes = Data("title = \"Report\"\n".utf8)

  try await queue.writeBinary("task/task_r.toml", data: bytes, source: .external)
  try await queue.move(from: "task/task_r.toml", to: "task/task_moved.toml", source: .localNative)
  try await queue.delete("task/task_moved.toml", source: .git)
  try await queue.delete("task/never-there.toml", source: .localNative)
  // The runtime diagnostics log is never a vault change.
  try await queue.append(".poutine/logs/2026-10-13.log", text: "line\n", source: .localNative)

  let reports = events.events
  #expect(reports.map(\.source) == [.external, .localNative, .git])
  #expect(reports.allSatisfy { $0.root == queue.root.path })
  #expect(reports[0].changes == [VaultFileChange(relativePath: "task/task_r.toml", event: .change, contentHash: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())])
  #expect(reports[1].changes.map(\.event) == [.unlink, .change])
  #expect(reports[1].changes.map(\.relativePath) == ["task/task_r.toml", "task/task_moved.toml"])
  #expect(reports[2].changes == [VaultFileChange(relativePath: "task/task_moved.toml", event: .unlink)])
}

@Test func jobPathsStayInsideTheVault() async throws {
  let root = try temporaryVault("containment")
  let outside = try temporaryVault("outside")
  defer {
    try? FileManager.default.removeItem(at: root)
    try? FileManager.default.removeItem(at: outside)
  }
  try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("escape"), withDestinationURL: outside)
  let queue = VaultWriteQueue.forVault(root)
  for path in ["../x.md", "/etc/x", ".git/config", "escape/x.md"] {
    await #expect(throws: VaultPathContainmentError.self, "\(path)") {
      try await queue.write(path, text: "x", source: .localNative)
    }
  }
  #expect(!FileManager.default.fileExists(atPath: outside.appendingPathComponent("x.md").path))
}

@Test func anyPathSpellingOfAVaultIsOneQueue() throws {
  let root = try temporaryVault("spelling")
  defer { try? FileManager.default.removeItem(at: root) }
  let resolved = URL(fileURLWithPath: root.resolvingSymlinksInPath().path + "/", isDirectory: true)
  #expect(VaultWriteQueue.forVault(root) === VaultWriteQueue.forVault(resolved))
  #expect(VaultWriteQueue.forVault(root) === VaultWriteQueue.forVault(path: root.path + "/note/.."))
  // A vault keyed before its folder exists is the same queue afterwards.
  let later = root.appendingPathComponent("later", isDirectory: true)
  let early = VaultWriteQueue.forVault(later)
  try FileManager.default.createDirectory(at: later, withIntermediateDirectories: true)
  #expect(VaultWriteQueue.forVault(later.resolvingSymlinksInPath()) === early)
}

@Test func outOfProcessCapturesReachTheVaultOnlyThroughTheAppsQueue() async throws {
  PoutineMobileJSRuntime.install()
  let root = try temporaryVault("outbox-vault")
  let group = try temporaryVault("outbox-group")
  defer {
    try? FileManager.default.removeItem(at: root)
    try? FileManager.default.removeItem(at: group)
  }
  let vault = try await bootstrappedVault(root)
  let driver = BundledLibGit2RepositoryDriver()
  let events = EventLog(root: root)
  let vaultBefore = Set(FileManager.default.subpaths(atPath: root.path) ?? [])

  // The Share extension (another process) only writes the App Group outbox.
  let extensionOutbox = CaptureOutbox(directory: group)
  try extensionOutbox.add(CaptureItem(id: "cap-share", source: "share", target: .note, text: "Shared from Safari"))
  #expect(Set(FileManager.default.subpaths(atPath: root.path) ?? []) == vaultBefore, "nothing reached the vault yet")

  // The app drains it (launch, foreground, Darwin ping) through the vault's queue.
  let processor = CaptureProcessor(
    outbox: CaptureOutbox(directory: group),
    transcriber: SilentTranscriber(),
    vault: { QueuedCaptureVaultWriter(root: root) },
    publisher: CaptureVaultCommitPublisher(
      commit: { root in try await VaultWriteQueue.forVault(root).commit { try await vault.repository.commitLocalChanges(deviceId: "ipad_queue") } }
    )
  )
  let report = await processor.processOutstanding()

  #expect(report.saved == ["cap-share"])
  #expect(report.published == ["cap-share"])
  let notePath = "note/\(CaptureObjectIds(captureId: "cap-share").note).md"
  #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(notePath).path))
  let captureReports = events.events.filter { $0.source == .external }
  #expect(captureReports.flatMap(\.changes).map(\.relativePath).contains(notePath))
  #expect(captureReports.count == 1, "the whole capture is one queue job, so it never spans two commits")
  #expect(try await !driver.hasWorkingTreeChanges(repoPath: root), "the capture is committed by a queue commit job")
}

@Test func aCaptureThatClashesWithAnotherFileGoesToTheConflictInbox() async throws {
  PoutineMobileJSRuntime.install()
  let root = try temporaryVault("capture-clash")
  defer { try? FileManager.default.removeItem(at: root) }
  let path = "task/task_clash.toml"
  try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
  try "id = \"task_clash\"\ncreatedAt = \"2020-01-01T00:00:00.000Z\"\nname = \"Theirs\"\n".write(to: root.appendingPathComponent(path), atomically: true, encoding: .utf8)
  let prior = ConflictInboxEntry(id: "local-save:note/kept.md", objectPath: "note/kept.md", objectType: "note", device: "This device (unsaved in-app edit)")
  let inboxURL = root.appendingPathComponent(".poutine/sync/conflict-inbox.json")
  try FileManager.default.createDirectory(at: inboxURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  let inboxEncoder = JSONEncoder()
  inboxEncoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
  try inboxEncoder.encode([prior]).write(to: inboxURL)
  let change = CaptureVaultChange(captureId: "cap-clash", writes: [
    CaptureFileWrite(relativePath: path, content: .text("id = \"task_clash\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nname = \"Mine\"\n"), rule: .create(marker: CaptureFileMarker(id: "task_clash", createdAt: "2026-01-01T00:00:00.000Z"))),
  ])

  let events = EventLog(root: root)
  let outcome = try await QueuedCaptureVaultWriter(root: root).apply(change)

  #expect(outcome == .refused(.clash(path: path, conflictRecorded: true)))
  #expect(try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8).contains("Theirs"), "never written over")
  let entries = try await ConflictInboxManager(repoPath: root).list()
  #expect(entries.map(\.objectPath).sorted() == ["note/kept.md", path])
  let copy = try #require(entries.first { $0.objectPath == path }?.conflictCopyPath)
  #expect(try String(contentsOf: root.appendingPathComponent(copy), encoding: .utf8).contains("Mine"), "the capture's version is kept")
  let clash = try #require(events.events.last)
  #expect(clash.changes.map(\.relativePath).sorted() == [copy, ".poutine/sync/conflict-inbox.json"].sorted())
  #expect(!clash.changes.map(\.relativePath).contains(path))
  for directory in [".poutine/sync", ".poutine/sync/conflicts"] {
    let names = (try? FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent(directory).path)) ?? []
    #expect(!names.contains { $0.contains(".sb-") }, "\(directory): \(names)")
  }
}

@Test func aCaptureClashFailsInsteadOfRewritingAnUnreadableConflictInbox() async throws {
  PoutineMobileJSRuntime.install()
  let root = try temporaryVault("capture-clash-unreadable")
  defer { try? FileManager.default.removeItem(at: root) }
  let path = "task/task_clash.toml"
  try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
  let object = "id = \"task_clash\"\ncreatedAt = \"2020-01-01T00:00:00.000Z\"\nname = \"Theirs\"\n"
  try object.write(to: root.appendingPathComponent(path), atomically: true, encoding: .utf8)
  let inboxURL = root.appendingPathComponent(".poutine/sync/conflict-inbox.json")
  try FileManager.default.createDirectory(at: inboxURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  let garbage = Data("not json".utf8)
  try garbage.write(to: inboxURL)
  let change = CaptureVaultChange(captureId: "cap-clash", writes: [
    CaptureFileWrite(relativePath: path, content: .text("id = \"task_clash\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nname = \"Mine\"\n"), rule: .create(marker: CaptureFileMarker(id: "task_clash", createdAt: "2026-01-01T00:00:00.000Z"))),
  ])

  await #expect(throws: ConflictInboxError.self) {
    try await QueuedCaptureVaultWriter(root: root).apply(change)
  }
  #expect(try Data(contentsOf: inboxURL) == garbage, "an unreadable inbox is left unchanged")
  #expect(try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8) == object)
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(".poutine/sync/conflicts").path))
}

private struct SilentTranscriber: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}

@Test func inkSidecarsWriteMillisecondUtcTimestamps() throws {
  // STORE-10: as `new Date().toISOString()` writes them; whole-second sidecars still load.
  var document = DigitalPaperInkDocument(paperId: "paper_ms", layout: .freeform)
  document.createdAt = Date(timeIntervalSince1970: 1_791_873_116.25)
  document.updatedAt = Date(timeIntervalSince1970: 1_791_873_117.5)
  let json = try #require(String(data: document.encodedJSON(), encoding: .utf8))
  #expect(json.contains("\"createdAt\":\"2026-10-13T06:31:56.250Z\""))
  #expect(json.contains("\"updatedAt\":\"2026-10-13T06:31:57.500Z\""))
  let decoded = try DigitalPaperInkDocument.decodeJSON(document.encodedJSON())
  #expect(decoded.updatedAt == document.updatedAt)

  let wholeSeconds = Data(#"{"format":"poutine.paperInk.v2","pageId":"paper_old","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}"#.utf8)
  #expect(try DigitalPaperInkDocument.decodeJSON(wholeSeconds).updatedAt == Date(timeIntervalSince1970: 1_767_225_600))
}

@Test func sidecarTimestampsMatchTheUtcTimestampForm() throws {
  // The hand-rolled sidecar form is UtcTimestamp's (and JavaScript's toISOString) form.
  for seconds in [0.0, 951_782_400.007, 1_767_225_599.999, 1_791_873_116.25, 4_102_444_800.5, -86_400.5] {
    let date = Date(timeIntervalSince1970: seconds)
    let text = DigitalPaperSidecarTimestamp.string(from: date)
    #expect(text == UtcTimestamp.string(from: Date(timeIntervalSince1970: (seconds * 1000).rounded() / 1000)), "\(seconds)")
    #expect(DigitalPaperSidecarTimestamp.date(from: text) == Date(timeIntervalSince1970: (seconds * 1000).rounded() / 1000))
  }
  #expect(DigitalPaperSidecarTimestamp.date(from: "2026-01-01T00:00:00Z") == Date(timeIntervalSince1970: 1_767_225_600))
  #expect(DigitalPaperSidecarTimestamp.date(from: "2026-01-01T01:00:00+01:00") == Date(timeIntervalSince1970: 1_767_225_600))
  #expect(DigitalPaperSidecarTimestamp.date(from: "not a date") == nil)
}

/// Every file under `root` except `.git/` (vault-relative, sorted).
private func allFiles(_ root: URL) -> [String] {
  let prefix = root.resolvingSymlinksInPath().path + "/"
  return (FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? [])
    .filter { !$0.hasDirectoryPath }
    .map { $0.resolvingSymlinksInPath().path.replacingOccurrences(of: prefix, with: "") }
    .filter { !$0.hasPrefix(".git/") }
    .sorted()
}

// A kill -9 mid-write (capture.kill9 chaos, seed 3) left Foundation's atomic-write staging
// file (`<name>.sb-*`) next to the object, where the next commit and sync took it as a vault
// file. The queue stages under `.poutine/staging/` and sweeps what a killed write left there.
@Test func aKilledWritesStagingFileNeverLandsInAnObjectFolderAndTheQueueSweepsIt() async throws {
  let root = try temporaryVault("staging")
  // What a process killed between staging and rename leaves behind.
  let staging = root.appendingPathComponent(".poutine/staging", isDirectory: true)
  try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
  try Data("torn".utf8).write(to: staging.appendingPathComponent("0F2E.tmp"))
  let queue = VaultWriteQueue.forVault(root)
  #expect(allFiles(root).isEmpty, "the queue sweeps a killed write's staging file when it starts")
  try await queue.write("note/note_staged.md", text: "staged\n", source: .localNative)
  try await queue.writeBinary("note/note_staged.png", data: Data([1, 2, 3]), source: .localNative)
  try await queue.append("note/note_log.md", text: "line\n", source: .localNative)
  try await queue.append("note/note_log.md", text: "two\n", source: .localNative)
  #expect(allFiles(root) == ["note/note_log.md", "note/note_staged.md", "note/note_staged.png"])
  #expect(try String(contentsOf: root.appendingPathComponent("note/note_staged.md"), encoding: .utf8) == "staged\n")
  #expect(try String(contentsOf: root.appendingPathComponent("note/note_log.md"), encoding: .utf8) == "line\ntwo\n")
}

// A messages file a sync landed cut off mid-line after this device last looked: the next
// append starts on a line of its own and the fragment stays in the file (L15).
@Test func anAppendAfterATornTailStartsOnItsOwnLineAndKeepsTheFragment() async throws {
  let root = try temporaryVault("torn-tail")
  let queue = VaultWriteQueue.forVault(root)
  try await queue.append("chat/c.jsonl", text: "{\"id\":\"m1\"}\n", source: .localNative)
  let file = root.appendingPathComponent("chat/c.jsonl")
  let handle = try FileHandle(forWritingTo: file)
  try handle.seekToEnd()
  try handle.write(contentsOf: Data("{\"id\":\"m2\",\"ro".utf8))
  try handle.close()
  try await queue.append("chat/c.jsonl", text: "{\"id\":\"m3\"}\n", source: .localNative)
  #expect(try String(contentsOf: file, encoding: .utf8) == "{\"id\":\"m1\"}\n{\"id\":\"m2\",\"ro\n{\"id\":\"m3\"}\n")
}
