import Foundation
import PoutineSyncCore
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

/// STORE-9 on the Mac: the helper writes a vault only inside a vault write-queue hold that
/// Electron main grants (queue_hold_request → queue_hold_granted → … → queue_hold_release).
@Suite struct MacSyncWriteSectionTests {
  final class Log: Sendable {
    private struct State: Sendable {
      var entries: [String] = []
      var events: [SyncHelperEvent] = []
    }
    private let state = Mutex(State())
    func add(_ entry: String) { state.withLock { $0.entries.append(entry) } }
    func event(_ event: SyncHelperEvent) {
      state.withLock { state in
        state.events.append(event)
        state.entries.append(event.kind.rawValue)
      }
    }
    var all: [String] { state.withLock { $0.entries } }
    var requests: [SyncHelperEvent] { state.withLock { $0.events.filter { $0.kind == .queueHoldRequest } } }
    var lastFlushId: String? { state.withLock { $0.events.last { $0.kind == .flushDraftsRequest }?.commandId } }
  }

  private func waitUntil(_ condition: () -> Bool) async throws {
    for _ in 0 ..< 300 where !condition() { try await Task.sleep(nanoseconds: 10_000_000) }
  }

  @Test func theSectionWritesOnlyAfterMainGrantsTheHoldAndReleasesAfter() async throws {
    let log = Log()
    let grants = MacQueueHoldGrants()
    let section = MacSyncWriteSection(
      repoPath: "/vaults/work",
      repoLock: NoopRepoWriteLock(),
      draftFlush: nil,
      grants: grants,
      emit: { log.event($0) }
    )
    let task = Task { await section.withLock { log.add("helper wrote the vault") } }
    try await waitUntil { !log.requests.isEmpty }
    try await Task.sleep(nanoseconds: 50_000_000)
    #expect(log.all == ["queue_hold_request"], "nothing is written before the grant: \(log.all)")
    let request = try #require(log.requests.first)
    #expect(request.repoPath == "/vaults/work")
    grants.grant(try #require(request.commandId))
    await task.value
    #expect(log.all == ["queue_hold_request", "helper wrote the vault", "queue_hold_release"])
  }

  @Test func aDraftFlushInsideTheSectionIsSkippedSoItNeverWaitsBehindTheHold() async throws {
    let log = Log()
    let grants = MacQueueHoldGrants()
    let flush = MacDraftFlushCoordinator(emit: { log.event($0) })
    let section = MacSyncWriteSection(repoPath: "/vaults/work", repoLock: NoopRepoWriteLock(), draftFlush: flush, grants: grants, emit: { log.event($0) })
    let drafts = HelperDraftStateProvider(coordinator: flush)
    let task = Task {
      await section.withLock {
        try? await drafts.ensureNoUnsavedDraftsOrCommitThem()
        log.add("merged")
      }
    }
    // The flush before the hold request goes to the renderer; ack it.
    try await waitUntil { log.all.contains("flush_drafts_request") }
    #expect(log.all == ["flush_drafts_request"], "the drafts are flushed before the hold is asked for")
    flush.complete(requestId: try #require(log.lastFlushId))
    try await waitUntil { !log.requests.isEmpty }
    grants.grant(try #require(log.requests.first?.commandId))
    await task.value
    #expect(log.all == ["flush_drafts_request", "queue_hold_request", "merged", "queue_hold_release"])
  }

  @Test func aClosedChannelResumesEveryWaiter() async throws {
    let log = Log()
    let grants = MacQueueHoldGrants()
    let section = MacSyncWriteSection(repoPath: "/vaults/work", repoLock: NoopRepoWriteLock(), draftFlush: nil, grants: grants, emit: { log.event($0) })
    let task = Task { await section.withLock { log.add("wrote") } }
    try await waitUntil { !log.requests.isEmpty }
    grants.close()
    await task.value
    #expect(log.all.contains("wrote"))
  }

  @Test func theGrantJumpsTheCommandQueue() {
    #expect(HelperCommandPump.runsOutOfOrder(.queueHoldGranted))
  }
}
