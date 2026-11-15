import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// "Cannot restore while sync is active": a restore never lands between the write sections of
/// an active sync (VaultRestoreSyncGuard). It used to follow notifications only the never
/// started CoreBluetooth transport posted, so it never fired for a LAN sync.
@Suite struct VaultRestoreSyncGuardSuite {
  private final class Order: Sendable {
    private struct State {
      var steps: [String] = []
    }
    private let state = Mutex(State())
    func append(_ step: String) { state.withLock { s in s.steps.append(step) } }
    var values: [String] { state.withLock { s in s.steps } }
  }

  private func vault() throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("restore-guard-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  @Test func aRestoreIsRefusedWhileASyncIsMidExchange() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    // An active sync holds the sync lock for its whole exchange (SyncCoordinator.withSyncLock).
    let sync = SyncLockManager(repoPath: root)
    _ = try await sync.acquire(deviceId: "mac")
    let order = Order()
    await #expect(throws: VaultRestoreSyncGuard.SyncActive()) {
      try await VaultRestoreSyncGuard.run(root: root) { order.append("restored") }
    }
    #expect(order.values.isEmpty, "the restore ran beside an active sync")
    await sync.release()
    try await VaultRestoreSyncGuard.run(root: root) { order.append("restored") }
    #expect(order.values == ["restored"])
  }

  @Test func aCrashedSyncsLockDoesNotBlockARestore() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let url = root.appendingPathComponent(".poutine/sync/lock.json")
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    var record = SyncLockRecord(deviceId: "killed")
    record.processId = 999_999
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    try encoder.encode(record).write(to: url)
    let order = Order()
    try await VaultRestoreSyncGuard.run(root: root) { order.append("restored") }
    #expect(order.values == ["restored"])
  }

  @Test func aSyncThatStartsDuringARestoreWritesOnlyAfterIt() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let order = Order()
    var syncWrite: Task<Void, Never>?
    try await VaultRestoreSyncGuard.run(root: root) {
      // The sync's first write section (its commit) is a job of the same queue.
      syncWrite = Task.detached { await VaultWriteQueue.forVault(root).exclusive(.sync) { order.append("sync wrote") } }
      try await Task.sleep(nanoseconds: 50_000_000)
      order.append("restored")
    }
    await syncWrite?.value
    #expect(order.values == ["restored", "sync wrote"])
  }
}
