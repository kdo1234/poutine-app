import Foundation
import os
import PoutineSyncCore

/// The hold ids waiting for Electron main's `queue_hold_granted`, process-wide (one stdio
/// channel). A grant resumes its waiter; stdin closing (main is gone) resumes every waiter,
/// since nothing else can write the vault any more.
public final class MacQueueHoldGrants: Sendable {
  public static let shared = MacQueueHoldGrants()

  private struct State: Sendable {
    var waiters: [String: CheckedContinuation<Void, Never>] = [:]
    var closed = false
  }

  private let state = OSAllocatedUnfairLock(initialState: State())

  public init() {}

  /// Registers `id`, calls `request` (which emits the request event), and waits for its grant.
  func wait(for id: String, request: () -> Void) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let isClosed = state.withLock { state -> Bool in
        if state.closed { return true }
        state.waiters[id] = continuation
        return false
      }
      if isClosed {
        continuation.resume()
        return
      }
      request()
    }
  }

  public func grant(_ id: String) {
    state.withLock { $0.waiters.removeValue(forKey: id) }?.resume()
  }

  /// The channel to main closed: no grant will come, and no other writer is left.
  public func close() {
    let pending = state.withLock { state -> [CheckedContinuation<Void, Never>] in
      state.closed = true
      defer { state.waiters.removeAll() }
      return Array(state.waiters.values)
    }
    for continuation in pending { continuation.resume() }
  }
}

/// One sync write section on the Mac (STORE-9, SYNC-3): the helper writes a vault's files and
/// `.git` only inside an exclusive `sync` job of that vault's write queue in Electron main, like
/// iOS's `VaultWriteQueueRepoLock`. Order: flush the renderer's drafts (their saves must reach
/// the queue before the hold, or they would wait behind it), ask main for the hold
/// (`queue_hold_request`) and wait for `queue_hold_granted`, then take the cross-process repo
/// write lock (queue first, then lock, as main's own commit jobs do), write, and release
/// (`queue_hold_release`). A heartbeat (`queue_hold_heartbeat`, every 2 s) tells main the
/// helper is alive; main ends a hold whose heartbeat lapsed or whose helper exited (SYNC-4).
/// Every LAN sync section, inbound sync, remote relay round and conflict resolution takes it.
struct MacSyncWriteSection: RepoWriteLocking, Sendable {
  /// The repos whose hold the current task holds: a draft flush inside a section is skipped
  /// (a save would wait behind the hold; the section flushed before it asked).
  @TaskLocal static var heldRepos: Set<String> = []

  static let heartbeatSeconds: TimeInterval = 2

  let repoPath: String
  let repoLock: RepoWriteLocking
  let draftFlush: MacDraftFlushCoordinator?
  let grants: MacQueueHoldGrants
  let emit: @Sendable (SyncHelperEvent) -> Void

  init(
    repoPath: String,
    repoLock: RepoWriteLocking,
    draftFlush: MacDraftFlushCoordinator?,
    grants: MacQueueHoldGrants = .shared,
    emit: @escaping @Sendable (SyncHelperEvent) -> Void
  ) {
    self.repoPath = repoPath
    self.repoLock = repoLock
    self.draftFlush = draftFlush
    self.grants = grants
    self.emit = emit
  }

  func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    if Self.heldRepos.contains(repoPath) {
      // Already inside this repo's section (a nested take): the hold and the lock are ours.
      return try await body()
    }
    await draftFlush?.requestFlush()
    let holdId = UUID().uuidString
    let repoPath = repoPath
    let emit = emit
    await grants.wait(for: holdId) {
      emit(SyncHelperEvent(commandId: holdId, kind: .queueHoldRequest, repoPath: repoPath))
    }
    // isolation: detached so the holder's cancellation never stops the beat while its body still holds the lock (a stale-looking lock is taken over); cancelled when the body returns.
    let heartbeat = Task.detached(priority: .utility) {
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: UInt64(Self.heartbeatSeconds * 1_000_000_000)) // best-effort: the heartbeat wait ends when the task is cancelled
        if Task.isCancelled { break }
        emit(SyncHelperEvent(commandId: holdId, kind: .queueHoldHeartbeat, repoPath: repoPath))
      }
    }
    defer {
      heartbeat.cancel()
      emit(SyncHelperEvent(commandId: holdId, kind: .queueHoldRelease, repoPath: repoPath))
    }
    return try await Self.$heldRepos.withValue(Self.heldRepos.union([repoPath])) {
      try await repoLock.withLock(body)
    }
  }
}
