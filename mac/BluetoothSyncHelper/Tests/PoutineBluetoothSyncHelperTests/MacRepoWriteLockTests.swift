import Darwin
import Foundation
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

private let protocolURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineBluetoothSyncHelperTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // BluetoothSyncHelper
  .deletingLastPathComponent() // mac
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/repo-write-lock/protocol.json")

/// shared/contracts/repo-write-lock/protocol.json — the one protocol Electron, the soak and
/// this helper share (SYNC-3); electron/repoWriteLock.test.ts runs the same cases.
private struct LockProtocol: Decodable {
  struct OwnerValue: Decodable, Equatable {
    var pid: Int32
    var token: String
    var start: Int?
  }

  struct OwnerCase: Decodable {
    var name: String
    var text: String
    var owner: OwnerValue?
  }

  struct StalenessCase: Decodable {
    var name: String
    var ownerReadable: Bool
    var lockAgeMs: Double
    var heartbeatAgeMs: Double?
    var ownerAlive: Bool
    var stale: Bool
  }

  var lockPath: String
  var ownerFile: String
  var claimSuffix: String
  var tombstoneSuffix: String
  var heartbeatIntervalMs: Double
  var staleHeartbeatMs: Double
  var ownerlessStaleMs: Double
  var claimStaleMs: Double
  var startToleranceSeconds: Int
  var ownerCases: [OwnerCase]
  var stalenessCases: [StalenessCase]

  static func load() throws -> LockProtocol {
    try JSONDecoder().decode(LockProtocol.self, from: Data(contentsOf: protocolURL))
  }
}

/// Counts concurrent holders; `maximum` is the most that ever held at once.
private final class Holders: Sendable {
  private struct State: Sendable {
    var current = 0
    var maximum = 0
    var total = 0
  }
  private let state = Mutex(State())
  var maximum: Int { state.withLock { $0.maximum } }
  var total: Int { state.withLock { $0.total } }

  func enter() {
    state.withLock { state in
      state.current += 1
      state.total += 1
      state.maximum = max(state.maximum, state.current)
    }
  }

  func exit() { state.withLock { $0.current -= 1 } }
}

/// How many times something happened, and an await that ends when it has happened often enough.
private final class Counter: Sendable {
  private struct State: Sendable {
    var count = 0
    var waiters: [(wanted: Int, resume: CheckedContinuation<Void, Never>)] = []
    var finished = false
  }
  private let state = Mutex(State())

  var value: Int { state.withLock { $0.count } }

  func increment() {
    let reached: [CheckedContinuation<Void, Never>] = state.withLock { state in
      state.count += 1
      let reached = state.waiters.filter { $0.wanted <= state.count }.map(\.resume)
      state.waiters.removeAll { $0.wanted <= state.count }
      return reached
    }
    for waiter in reached { waiter.resume() }
  }

  /// No more increments come: every wait ends now, so a waiter that took the lock without the
  /// polls a test waits for fails that test's expectation and does not hang it.
  func finish() {
    let reached: [CheckedContinuation<Void, Never>] = state.withLock { state in
      state.finished = true
      let reached = state.waiters.map(\.resume)
      state.waiters = []
      return reached
    }
    for waiter in reached { waiter.resume() }
  }

  func reach(_ wanted: Int) async {
    await withCheckedContinuation { (resume: CheckedContinuation<Void, Never>) in
      let ready = state.withLock { state -> Bool in
        if state.finished || state.count >= wanted { return true }
        state.waiters.append((wanted, resume))
        return false
      }
      if ready { resume.resume() }
    }
  }
}

private final class Flag: Sendable {
  private let value = Mutex(false)
  var isSet: Bool { value.withLock { $0 } }
  func set() { value.withLock { $0 = true } }
}

// The helper's cross-process `.git` write lock (MacRepoWriteLock): holding it proves no
// Poutine writer is live, so the git lock files a writer killed mid-write left are swept
// as soon as it is acquired, and a lock whose creator died before writing its pid is
// reclaimed after a few seconds instead of the 600 s backstop.
@Suite("MacRepoWriteLock")
struct MacRepoWriteLockTests {
  // MARK: - Shared protocol

  @Test func usesTheSharedProtocolsPathAndTimings() throws {
    let contract = try LockProtocol.load()
    #expect(MacRepoWriteLock.lockPath == contract.lockPath)
    #expect(MacRepoWriteLock.ownerFile == contract.ownerFile)
    #expect(MacRepoWriteLock.claimSuffix == contract.claimSuffix)
    #expect(MacRepoWriteLock.tombstoneSuffix == contract.tombstoneSuffix)
    #expect(MacRepoWriteLock.heartbeatSeconds * 1000 == contract.heartbeatIntervalMs)
    #expect(MacRepoWriteLock.staleHeartbeatSeconds * 1000 == contract.staleHeartbeatMs)
    #expect(MacRepoWriteLock.ownerlessStaleSeconds * 1000 == contract.ownerlessStaleMs)
    #expect(MacRepoWriteLock.claimStaleSeconds * 1000 == contract.claimStaleMs)
    #expect(MacRepoWriteLock.startToleranceSeconds == contract.startToleranceSeconds)
  }

  @Test func ownerFileCases() throws {
    for testCase in try LockProtocol.load().ownerCases {
      let parsed = MacRepoWriteLock.parseOwner(testCase.text)
      #expect(parsed.map { LockProtocol.OwnerValue(pid: $0.pid, token: $0.token, start: $0.start) } == testCase.owner, "\(testCase.name)")
      if let parsed {
        #expect(MacRepoWriteLock.parseOwner(MacRepoWriteLock.formatOwner(parsed)) == parsed, "\(testCase.name)")
      }
    }
  }

  @Test func stalenessCases() throws {
    for testCase in try LockProtocol.load().stalenessCases {
      let stale = MacRepoWriteLock.isStale(
        ownerReadable: testCase.ownerReadable,
        lockAge: testCase.lockAgeMs / 1000,
        heartbeatAge: testCase.heartbeatAgeMs.map { $0 / 1000 },
        ownerAlive: testCase.ownerAlive
      )
      #expect(stale == testCase.stale, "\(testCase.name)")
    }
  }

  @Test func anOwnerIsAliveOnlyWhileItsPidRunsTheProcessThatStartedThen() throws {
    let pid = ProcessInfo.processInfo.processIdentifier
    let start = try #require(MacRepoWriteLock.processStartSeconds(pid))
    #expect(MacRepoWriteLock.ownerAlive(.init(pid: pid, token: "t", start: start)))
    #expect(MacRepoWriteLock.ownerAlive(.init(pid: pid, token: "t", start: nil)))
    #expect(!MacRepoWriteLock.ownerAlive(.init(pid: pid, token: "t", start: start - 3600)))
    #expect(try !MacRepoWriteLock.ownerAlive(.init(pid: deadPid(), token: "t", start: start)))
  }

  // MARK: - Behaviour

  private func deadPid() throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/true")
    try process.run()
    process.waitUntilExit()
    return process.processIdentifier
  }

  /// A lock held by `owner`, its directory `lockAge` and its heartbeat `heartbeatAge` seconds old.
  @discardableResult
  private func plantLock(in root: URL, owner: MacRepoWriteLock.Owner, lockAge: TimeInterval, heartbeatAge: TimeInterval) throws -> URL {
    let dir = root.appendingPathComponent(MacRepoWriteLock.lockPath, isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let ownerURL = dir.appendingPathComponent(MacRepoWriteLock.ownerFile)
    try Data(MacRepoWriteLock.formatOwner(owner).utf8).write(to: ownerURL)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -heartbeatAge)], ofItemAtPath: ownerURL.path)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -lockAge)], ofItemAtPath: dir.path)
    return dir
  }

  /// Whether `withLock` gets the planted stale lock reclaimed: a waiter that never reclaims it waits
  /// out the 600 s backstop, so the deadline turns that hang into a failure.
  private func reclaims(_ root: URL, timings: MacRepoWriteLock.Timings = .contract) async -> Bool {
    let lock = MacRepoWriteLock(repoPath: root.path, timings: timings)
    return await withDeadline(seconds: 30) { await lock.withLock {} } != nil
  }

  /// A lock that counts its waiters' polls, so a test can say "a waiter looked and did not take it".
  private func countingLock(_ root: URL, _ polls: Counter) -> MacRepoWriteLock {
    var timings = MacRepoWriteLock.Timings.contract
    timings.onWaiterPoll = { polls.increment() }
    return MacRepoWriteLock(repoPath: root.path, timings: timings)
  }

  /// Whether `withLock` acquires before the waiter has looked at the lock `polls` times; afterwards
  /// the planted lock is removed so the waiter finishes. Polls, not seconds: a loaded machine only slows them.
  private func acquiresWithin(polls wanted: Int, root: URL, removing dir: URL) async -> Bool {
    let acquired = Flag()
    let polls = Counter()
    let lock = countingLock(root, polls)
    let waiter = Task { await lock.withLock { acquired.set() }; polls.finish() }
    // A waiter that takes the lock never polls again, so the wait has a deadline and counts as acquiring.
    let reached = await withDeadline(seconds: 30) { await polls.reach(wanted) }
    let result = acquired.isSet || reached == nil
    try? FileManager.default.removeItem(at: dir)
    await waiter.value
    return result
  }

  // SYNC-3: a fresh restore swaps the vault folder in with two renames. Taking the writer lock
  // in the instant between them used to recreate `<vault>/.poutine/sync` (and take a lock in
  // that empty folder), so the restore's second rename failed. It waits for the vault instead.
  @Test func takingTheLockWhileTheVaultFolderIsAbsentNeverRecreatesItAndWaitsForTheVault() async throws {
    let parent = FileManager.default.temporaryDirectory.appendingPathComponent("writer-lock-swap-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: parent) }
    let root = parent.appendingPathComponent("Vault", isDirectory: true)
    let acquired = Flag()
    let polls = Counter()
    let lock = countingLock(root, polls)
    let waiter = Task { await lock.withLock { acquired.set() }; polls.finish() }
    await polls.reach(3)
    #expect(!FileManager.default.fileExists(atPath: root.path), "taking the lock recreated the absent vault folder")
    #expect(!acquired.isSet)
    // The restored vault arrives (with no lock in it here): the waiter takes the lock in it.
    try FileManager.default.createDirectory(at: root.appendingPathComponent(".git/refs/heads"), withIntermediateDirectories: true)
    await waiter.value
    #expect(acquired.isSet)
  }

  @Test func aLiveHolderIsNeverBrokenOnATimerHoweverOldItsLock() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let pid = ProcessInfo.processInfo.processIdentifier
    let live = MacRepoWriteLock.Owner(pid: pid, token: "other", start: MacRepoWriteLock.processStartSeconds(pid))
    // A LAN exchange holding the lock for 11+ minutes, heartbeating.
    var dir = try plantLock(in: root, owner: live, lockAge: 700, heartbeatAge: 1)
    #expect(await !acquiresWithin(polls: 3, root: root, removing: dir))
    // Its heartbeat lapsed (a blocked thread), but the process still runs.
    dir = try plantLock(in: root, owner: live, lockAge: 700, heartbeatAge: 700)
    #expect(await !acquiresWithin(polls: 3, root: root, removing: dir))
  }

  @Test func aDeadOwnerIsReclaimedOnceItsHeartbeatAgesOut() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let dead = try MacRepoWriteLock.Owner(pid: deadPid(), token: "dead", start: nil)
    let dir = try plantLock(in: root, owner: dead, lockAge: 1, heartbeatAge: 0)
    #expect(await !acquiresWithin(polls: 3, root: root, removing: dir))

    try plantLock(in: root, owner: dead, lockAge: 60, heartbeatAge: MacRepoWriteLock.staleHeartbeatSeconds + 5)
    #expect(await reclaims(root))
    #expect(!FileManager.default.fileExists(atPath: dir.path))
  }

  @Test func aLockWhosePidNowRunsAnotherProcessIsReclaimed() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let reused = MacRepoWriteLock.Owner(pid: ProcessInfo.processInfo.processIdentifier, token: "old", start: 1_000_000_000)
    try plantLock(in: root, owner: reused, lockAge: 60, heartbeatAge: MacRepoWriteLock.staleHeartbeatSeconds + 5)
    #expect(await reclaims(root))
  }

  @Test func theHolderHeartbeatsItsOwnerFile() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let ownerPath = root.appendingPathComponent(MacRepoWriteLock.lockPath).appendingPathComponent(MacRepoWriteLock.ownerFile).path
    // A 0.3 s heartbeat instead of the contract's 2 s: the same check, in under a second.
    let timings = MacRepoWriteLock.Timings(heartbeatSeconds: 0.3, ownerlessStaleSeconds: MacRepoWriteLock.ownerlessStaleSeconds)
    let age: TimeInterval = await MacRepoWriteLock(repoPath: root.path, timings: timings).withLock {
      try? FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -60)], ofItemAtPath: ownerPath)
      let beatAge = { () -> TimeInterval in
        let beat = (try? FileManager.default.attributesOfItem(atPath: ownerPath))?[.modificationDate] as? Date
        return beat.map { Date().timeIntervalSince($0) } ?? .infinity
      }
      pollUntil(timeout: 30) { beatAge() < 30 }
      return beatAge()
    }
    // The file was set 60 s old, so an age under 30 s can only come from a heartbeat.
    #expect(age < 30)
  }

  @Test func releaseLeavesALockThatNoLongerNamesUs() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let ownerURL = root.appendingPathComponent(MacRepoWriteLock.lockPath).appendingPathComponent(MacRepoWriteLock.ownerFile)
    let other = MacRepoWriteLock.Owner(pid: ProcessInfo.processInfo.processIdentifier, token: "someone-else", start: nil)
    await MacRepoWriteLock(repoPath: root.path).withLock {
      try? Data(MacRepoWriteLock.formatOwner(other).utf8).write(to: ownerURL)
    }
    let left = try String(contentsOf: ownerURL, encoding: .utf8)
    #expect(MacRepoWriteLock.parseOwner(left) == other)
  }

  @Test func aClaimLeftByADeadReclaimerIsClearedAndTheStaleLockStillReclaimed() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let dead = try MacRepoWriteLock.Owner(pid: deadPid(), token: "dead", start: nil)
    let dir = try plantLock(in: root, owner: dead, lockAge: 60, heartbeatAge: MacRepoWriteLock.staleHeartbeatSeconds + 5)
    let claim = dir.path + MacRepoWriteLock.claimSuffix
    try Data().write(to: URL(fileURLWithPath: claim))
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -(MacRepoWriteLock.claimStaleSeconds + 5))], ofItemAtPath: claim)
    #expect(await reclaims(root))
  }

  @Test func aLockWhoseOwnerBeatsBetweenTheObservationAndTheClaimIsNotBroken() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let dead = try MacRepoWriteLock.Owner(pid: deadPid(), token: "dead", start: nil)
    let dir = try plantLock(in: root, owner: dead, lockAge: 60, heartbeatAge: MacRepoWriteLock.staleHeartbeatSeconds + 5)
    let ownerFile = dir.appendingPathComponent(MacRepoWriteLock.ownerFile).path
    let acquired = Flag()
    let polls = Counter()
    var timings = MacRepoWriteLock.Timings.contract
    timings.onWaiterPoll = { polls.increment() }
    // The first waiter to claim finds the owner has beaten since it looked.
    timings.onReclaimClaimed = { try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: ownerFile) }
    let lock = MacRepoWriteLock(repoPath: root.path, timings: timings)
    let waiter = Task { await lock.withLock { acquired.set() } }
    // A waiter that breaks the lock takes it without a third poll, so the wait has a deadline.
    #expect(await withDeadline(seconds: 30) { await polls.reach(3) } != nil)
    #expect(!acquired.isSet)
    try? FileManager.default.removeItem(at: dir)
    await waiter.value
  }

  @Test func waitersRacingToReclaimOneStaleLockNeverHoldItTogether() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let dead = try MacRepoWriteLock.Owner(pid: deadPid(), token: "dead", start: nil)
    try plantLock(in: root, owner: dead, lockAge: 60, heartbeatAge: MacRepoWriteLock.staleHeartbeatSeconds + 5)
    let holders = Holders()
    let polls = Counter()
    // A deadline: if no waiter reclaims the stale lock, they all wait out the 600 s backstop.
    let finished = await withDeadline(seconds: 60) {
      await withTaskGroup(of: Void.self) { group in
        for _ in 0 ..< 8 {
          group.addTask {
            await countingLock(root, polls).withLock {
              let seen = polls.value
              holders.enter()
              // Held until another waiter looked at it (the last holder has none left to wait for).
              pollUntil(timeout: 5) { polls.value > seen || holders.total == 8 }
              holders.exit()
            }
          }
        }
      }
    }
    #expect(finished != nil)
    #expect(holders.total == 8)
    #expect(holders.maximum == 1)
    #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent(MacRepoWriteLock.lockPath).path))
  }

  private func vault() throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("writer-lock-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root.appendingPathComponent(".git/refs/heads"), withIntermediateDirectories: true)
    return root
  }

  private func plant(_ path: String, in root: URL, age: TimeInterval) throws {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    if path.hasSuffix("/") {
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    } else {
      try Data().write(to: url)
    }
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -age)], ofItemAtPath: url.path)
  }

  @Test func acquiringTheLockSweepsGitLocksAKilledWriterLeft() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let stale = [".git/refs/heads/main.lock", ".git/HEAD.lock", ".git/packed-refs.lock", ".git/index.lock"]
    for path in stale { try plant(path, in: root, age: 10) }
    let lock = MacRepoWriteLock(repoPath: root.path)
    let leftInBody = await lock.withLock {
      stale.filter { FileManager.default.fileExists(atPath: root.appendingPathComponent($0).path) }
    }
    #expect(leftInBody.isEmpty)
  }

  @Test func anOwnerlessLockIsReclaimedAfterAFewSecondsNotTenMinutes() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    // A writer killed between mkdir and writing its pid: no owner file.
    try plant(".poutine/sync/.writer.lock/", in: root, age: MacRepoWriteLock.ownerlessStaleSeconds + 5)
    #expect(await reclaims(root))
  }

  @Test func aFreshOwnerlessLockIsNotBrokenAtOnce() async throws {
    let root = try vault()
    defer { try? FileManager.default.removeItem(at: root) }
    try plant(".poutine/sync/.writer.lock/", in: root, age: 0)
    // A 1.5 s ownerless age instead of the contract's 5 s: the lock still waits it out, not at once.
    let timings = MacRepoWriteLock.Timings(heartbeatSeconds: MacRepoWriteLock.heartbeatSeconds, ownerlessStaleSeconds: 1.5)
    let started = Date()
    let lock = MacRepoWriteLock(repoPath: root.path, timings: timings)
    await lock.withLock {}
    let waited = Date().timeIntervalSince(started)
    #expect(waited > timings.ownerlessStaleSeconds - 0.5 && waited < timings.ownerlessStaleSeconds + 3, "waited \(waited) s")
  }
}
