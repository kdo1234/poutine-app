import Foundation
import Synchronization
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// A repository whose main reads as the head a `MovingMainWriter` moved it to while the writer
/// holds the lock; it records the head and roots of each push it plans a bundle for, and builds
/// none, and each walk of the roots: from which head, and whether the lock was held then.
// isolation: ForwardingGitVaultRepository is an open @unchecked Sendable class; this subclass's own state is the Mutex below.
private final class WriterMovedRepository: ForwardingGitVaultRepository, @unchecked Sendable {
  let writer: MovingMainWriter
  private struct State: Sendable {
    var planned: [SyncBundlePlan] = []
    var walks: [(head: String, underLock: Bool)] = []
  }
  private let state = Mutex(State())

  init(base: LanTestRepo, writer: MovingMainWriter) {
    self.writer = writer
    super.init(base: base)
  }

  var pushedHeads: [String] { state.withLock { $0.planned.map(\.headCommit) } }
  var pushedRoots: [[String]] { state.withLock { $0.planned.map(\.historyRoots) } }
  var rootWalks: [(head: String, underLock: Bool)] { state.withLock { $0.walks } }

  override func readLocalRefs() async throws -> SyncHeadSummary {
    var refs = try await base.readLocalRefs()
    refs.heads[GitRefPolicy.mainBranch] = refs.heads[GitRefPolicy.mainBranch].map(writer.main)
    return refs
  }

  override func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    var plan = try await base.commits(remoteNeeds: branch, remoteHeads: remoteHeads)
    plan.headCommit = writer.main(plan.headCommit)
    return plan
  }

  override func historyRoots(reachableFrom head: String) async throws -> [String] {
    let underLock = writer.gate.isHeld
    state.withLock { $0.walks.append((head, underLock)) }
    return try await base.historyRoots(reachableFrom: head)
  }

  override func createBundle(plan: SyncBundlePlan, hiding: [String]) async throws -> URL {
    state.withLock { $0.planned.append(plan) }
    throw SyncProtocolError.unavailable
  }
}

/// Where the writer starts: as the sync is about to read the heads it sends, or as the peer
/// answers them, before the push is planned.
enum LockReadWriterStart: Sendable { case beforeHeads, beforePushPlan }

private struct StartWriterSink: SyncStatusSink {
  let start: LockReadWriterStart
  let writer: MovingMainWriter
  func emit(_ status: SyncStatus) async {
    if start == .beforeHeads, status == .exchangingHeads { await writer.hold(movedTo: "moved-head") }
  }
}

private final class RecordingPeer: SyncTransport, Sendable {
  let start: LockReadWriterStart
  let writer: MovingMainWriter
  private let sent = Mutex<[SyncHeadSummary]>([])

  init(start: LockReadWriterStart, writer: MovingMainWriter) {
    self.start = start
    self.writer = writer
  }

  var sentHeads: [SyncHeadSummary] { sent.withLock { $0 } }

  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    sent.withLock { $0.append(localHeads) }
    guard start == .beforePushPlan else { throw SyncProtocolError.unavailable }
    await writer.hold(movedTo: "moved-head")
    // A new peer: nothing to receive, everything to push.
    return SyncHeadSummary(repoId: localHeads.repoId, deviceId: device.id, heads: [:])
  }

  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {}
  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL { throw SyncProtocolError.unavailable }
}

/// LAN-PULL-LOCK (SYNC-3): the active side of a sync reads the heads it sends, and plans the push,
/// under its write section, as the passive side serves a pull: a head another writer moves and
/// moves back inside its hold never reaches the peer. Each read waits only for a writer already
/// inside; the writer holds on until the sync reads main or asks for the lock, so without the
/// lock the moved head goes out every run. The push's roots are walked from the head read under
/// the lock, after it is released: the walk grows with the history (PULL-LOCK-2).
@Test(arguments: [LockReadWriterStart.beforeHeads, .beforePushPlan])
func aSyncSendsAndPushesOnlyAHeadReadUnderItsWriteSection(start: LockReadWriterStart) async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("write-lock-read-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let base = LanTestRepo.initialized(at: root.appendingPathComponent("vault"), repoId: "vault_lock_read", deviceId: "mac")
  let committed = try #require(try await base.readLocalRefs().heads[GitRefPolicy.mainBranch])
  let writer = MovingMainWriter(gatePath: base.repoPath.path)
  let repository = WriterMovedRepository(base: base, writer: writer)
  let peer = RecordingPeer(start: start, writer: writer)
  let coordinator = SyncCoordinator(
    repository: repository,
    transport: peer,
    draftState: EmptyDraftState(),
    statusSink: StartWriterSink(start: start, writer: writer),
    state: PersistentSyncState(repoId: "vault_lock_read", deviceId: "mac"),
    writeSection: writer
  )

  _ = await coordinator.syncWithDevice(PairedDevice(id: "ipad", name: "iPad"))
  await writer.released()

  #expect(peer.sentHeads.map { $0.heads[GitRefPolicy.mainBranch] } == [committed], "the sync sent the head a writer was moving")
  if start == .beforePushPlan {
    #expect(repository.pushedHeads == [committed], "the sync planned a push of the head a writer was moving")
    #expect(repository.pushedRoots == [[committed]], "the push did not name the roots of the head it sends")
    #expect(repository.rootWalks.map(\.head) == [committed], "the roots were not walked from the head read under the lock")
    #expect(repository.rootWalks.map(\.underLock) == [false], "the history walk held the write lock")
  }
}

/// A push with nothing to send has no history to name, so it walks none.
@Test func aPushPlanWithNothingToSendWalksNoHistory() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("push-plan-empty-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let base = LanTestRepo.initialized(at: root.appendingPathComponent("vault"), repoId: "vault_push_plan", deviceId: "mac")
  let repository = WriterMovedRepository(base: base, writer: MovingMainWriter(gatePath: base.repoPath.path))
  let head = try #require(try await base.readLocalRefs().heads[GitRefPolicy.mainBranch])

  let plan = try await repository.pushPlan(GitRefPolicy.mainBranch, remoteHeads: SyncHeadSummary(repoId: "vault_push_plan", deviceId: "ipad", heads: [GitRefPolicy.mainBranch: head]), under: NoopRepoWriteLock())

  #expect(!plan.hasCommits && plan.historyRoots.isEmpty)
  #expect(repository.rootWalks.isEmpty, "a push with nothing to send walked the history")
}
