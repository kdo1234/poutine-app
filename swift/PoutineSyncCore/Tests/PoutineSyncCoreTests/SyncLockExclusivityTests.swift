import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineSyncCore

/// SYNC-3 for the sync lock (`.poutine/sync/lock.json`): one holder at a time, a live
/// holder is never reclaimed on a timer, and only the holder releases it.
///
/// `SyncCoordinator.withSyncLock` builds a fresh `SyncLockManager` per sync, so two syncs
/// started together (two peers, an auto sync beside a manual one) race on the file itself:
/// acquiring used to read the file and then write it, so both could see it free and both
/// "acquire"; any manager's `release()` deleted whatever lock was there; and a lock whose
/// heartbeat had lapsed for 30 s (an iOS app suspended mid-sync) was taken over while its
/// sync was still running.
@Suite struct SyncLockExclusivitySuite {
  private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("synclock-excl-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  private func lockURL(_ repo: URL) -> URL { repo.appendingPathComponent(".poutine/sync/lock.json") }

  private static func isAcquired(_ result: SyncLockManager.AcquireResult) -> Bool {
    if case .alreadyLocked = result { return false }
    return true
  }

  @Test func concurrentAcquiresYieldExactlyOneHolder() async throws {
    for round in 0 ..< 40 {
      let repo = try scratch()
      defer { try? FileManager.default.removeItem(at: repo) }
      let managers = (0 ..< 12).map { _ in SyncLockManager(repoPath: repo) }
      let holders = await withTaskGroup(of: Int.self) { group in
        for (index, manager) in managers.enumerated() {
          group.addTask {
            guard let result = try? await manager.acquire(deviceId: "peer-\(index)") else { return 0 }
            return Self.isAcquired(result) ? 1 : 0
          }
        }
        var total = 0
        for await held in group { total += held }
        return total
      }
      #expect(holders == 1, "round \(round): \(holders) syncs held the lock at once")
      for manager in managers { await manager.release() }
    }
  }

  @Test func onlyTheHolderReleasesTheLock() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let holder = SyncLockManager(repoPath: repo)
    #expect(Self.isAcquired(try await holder.acquire(deviceId: "mac")))
    // Another sync's manager (refused, or never acquired) must not delete the holder's lock.
    let other = SyncLockManager(repoPath: repo)
    #expect(!Self.isAcquired(try await other.acquire(deviceId: "ipad")))
    await other.release()
    #expect(FileManager.default.fileExists(atPath: lockURL(repo).path), "a non-holder's release deleted the lock")
    #expect(!Self.isAcquired(try await SyncLockManager(repoPath: repo).acquire(deviceId: "ipad")))
    await holder.release()
    #expect(!FileManager.default.fileExists(atPath: lockURL(repo).path))
    let next = SyncLockManager(repoPath: repo)
    #expect(Self.isAcquired(try await next.acquire(deviceId: "ipad")))
    await next.release()
  }

  /// A holder whose lock was broken and taken by another sync (it was deemed gone) must not
  /// delete the new holder's lock when it finally releases.
  @Test func aHolderWhoseLockWasTakenOverLeavesTheNewLockAlone() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let first = SyncLockManager(repoPath: repo)
    #expect(Self.isAcquired(try await first.acquire(deviceId: "mac")))
    let url = lockURL(repo)
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    try encoder.encode(SyncLockRecord(deviceId: "taken-over", token: "the-new-holder")).write(to: url)
    await first.release()
    #expect(try String(contentsOf: url, encoding: .utf8).contains("the-new-holder"), "a stale holder's release deleted the new lock")
  }

  @Test func aFailedPutBackKeepsTheDisplacedLock() throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let tombstone = repo.appendingPathComponent("displaced.lock")
    try Data("the-holder".utf8).write(to: tombstone)
    let missingParent = repo.appendingPathComponent("missing-dir/lock.json")
    restoreDisplacedLock(tombstone: tombstone.path, lockPath: missingParent.path)
    #expect(try String(contentsOf: tombstone, encoding: .utf8) == "the-holder")

    let lock = repo.appendingPathComponent("lock.json")
    try Data("already-there".utf8).write(to: lock)
    restoreDisplacedLock(tombstone: tombstone.path, lockPath: lock.path)
    #expect(try String(contentsOf: lock, encoding: .utf8) == "already-there")
    #expect(!FileManager.default.fileExists(atPath: tombstone.path))
  }

  /// The holder is this very process (an iOS app suspended mid-sync for minutes): however
  /// old its heartbeat, the lock is not stale.
  @Test func aLiveHolderWhoseHeartbeatLapsedIsNeverReclaimed() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let url = lockURL(repo)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let hourAgo = UtcTimestamp.string(from: Date(timeIntervalSinceNow: -3600))
    let pid = ProcessInfo.processInfo.processIdentifier
    let start = SyncLockRecord.processStartSeconds(pid).map { "\($0)" } ?? "null"
    let json = """
    {"acquiredAt":"\(hourAgo)","heartbeatAt":"\(hourAgo)","deviceId":"suspended","processId":\(pid),"processStart":\(start),"token":"held-by-a-suspended-sync"}
    """
    try Data(json.utf8).write(to: url)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3600)], ofItemAtPath: url.path)
    let manager = SyncLockManager(repoPath: repo)
    #expect(await manager.isStale() == false)
    #expect(!Self.isAcquired(try await manager.acquire(deviceId: "other")), "a live holder's lock was reclaimed on a timer")
    #expect(try String(contentsOf: url, encoding: .utf8).contains("held-by-a-suspended-sync"))
  }

  /// A lock file that can't be read (a holder between creating the file and writing it, or
  /// residue of an older format) holds while young and is crash residue once old (SYNC-4).
  @Test func anUnreadableLockHoldsWhileYoungAndIsResidueOnceOld() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let url = lockURL(repo)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data().write(to: url)
    #expect(!Self.isAcquired(try await SyncLockManager(repoPath: repo).acquire(deviceId: "mac")))
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -60)], ofItemAtPath: url.path)
    let manager = SyncLockManager(repoPath: repo)
    let result = try await manager.acquire(deviceId: "mac")
    guard case .staleLockRecovered = result else {
      Issue.record("an old unreadable lock must be recovered, got \(result)")
      return
    }
    await manager.release()
  }

  /// The holder's heartbeat keeps the file's age fresh and never rewrites a lock it no
  /// longer holds.
  @Test func theHeartbeatTouchesOnlyTheHoldersLock() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let manager = SyncLockManager(repoPath: repo, heartbeatInterval: 0.02)
    #expect(Self.isAcquired(try await manager.acquire(deviceId: "mac")))
    let url = lockURL(repo)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -600)], ofItemAtPath: url.path)
    // Wait for the touch itself (an event), not a fixed sleep a loaded machine can outrun.
    var touched = Date(timeIntervalSinceNow: -600)
    let deadline = Date().addingTimeInterval(20)
    while Date().timeIntervalSince(touched) >= 60, Date() < deadline {
      try await Task.sleep(nanoseconds: 10_000_000)
      // Windows refuses a look that lands on the touch itself; the next one answers.
      if let modified = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date { touched = modified }
    }
    #expect(Date().timeIntervalSince(touched) < 60, "the heartbeat never touched the lock")
    await manager.release()
    try await Task.sleep(nanoseconds: 100_000_000)
    #expect(!FileManager.default.fileExists(atPath: url.path), "the heartbeat recreated a released lock")
  }

  @Test func isHeldByLiveOwnerFollowsTheHolder() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let holder = SyncLockManager(repoPath: repo)
    #expect(Self.isAcquired(try await holder.acquire(deviceId: "mac")))
    #expect(await SyncLockManager(repoPath: repo).isHeldByLiveOwner())
    await holder.release()
    #expect(await SyncLockManager(repoPath: repo).isHeldByLiveOwner() == false)
  }

  @Test func isHeldByOtherProcessSeesOnlyALiveHolderThatIsNotThisProcess() async throws {
    let repo = try scratch()
    defer { try? FileManager.default.removeItem(at: repo) }
    let own = SyncLockManager(repoPath: repo)
    #expect(await own.isHeldByOtherProcess() == false)
    #expect(Self.isAcquired(try await own.acquire(deviceId: "mac")))
    #expect(await SyncLockManager(repoPath: repo).isHeldByOtherProcess() == false, "this process's own lock was taken for another's")
    await own.release()
    let helper = try startSleepingProcess()
    defer { helper.terminate() }
    var record = SyncLockRecord(deviceId: "helper")
    record.processId = helper.processIdentifier
    record.processStart = SyncLockRecord.processStartSeconds(helper.processIdentifier)
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    try encoder.encode(record).write(to: lockURL(repo))
    #expect(await SyncLockManager(repoPath: repo).isHeldByOtherProcess())
  }
}
