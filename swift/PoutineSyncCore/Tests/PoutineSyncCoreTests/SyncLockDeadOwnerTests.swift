import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineSyncCore

/// A sync process killed mid-sync (`kill -9`, crash) leaves `.poutine/sync/
/// lock.json` with a FRESH heartbeat. Waiting out the 30 s heartbeat window
/// made every sync right after a helper respawn fail with "Another sync is
/// already running". A lock whose owner process is gone is stale at once; a
/// live owner still blocks.
@Suite struct SyncLockDeadOwnerSuite {
  private func writeLock(_ record: SyncLockRecord, repo: URL) throws {
    let url = repo.appendingPathComponent(".poutine/sync/lock.json")
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    try encoder.encode(record).write(to: url)
  }

  @Test func freshLockOfDeadProcessIsRecoveredImmediately() async throws {
    let repo = FileManager.default.temporaryDirectory.appendingPathComponent("synclock-dead-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: repo) }
    var record = SyncLockRecord(deviceId: "killed-helper")
    record.processId = try exitedProcessId()
    try writeLock(record, repo: repo)
    let manager = SyncLockManager(repoPath: repo)
    let result = try await manager.acquire(deviceId: "respawned")
    guard case .staleLockRecovered = result else {
      Issue.record("a dead owner's lock must be recovered immediately, got \(result)")
      return
    }
    await manager.release()
  }

  @Test func freshLockOfLiveProcessStillBlocks() async throws {
    let repo = FileManager.default.temporaryDirectory.appendingPathComponent("synclock-live-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: repo) }
    let owner = try startSleepingProcess()
    defer { owner.terminate() }
    var record = SyncLockRecord(deviceId: "running-helper")
    record.processId = owner.processIdentifier
    record.processStart = SyncLockRecord.processStartSeconds(owner.processIdentifier)
    try writeLock(record, repo: repo)
    let result = try await SyncLockManager(repoPath: repo).acquire(deviceId: "other")
    guard case .alreadyLocked = result else {
      Issue.record("a live owner's fresh lock must still block, got \(result)")
      return
    }
  }
}
