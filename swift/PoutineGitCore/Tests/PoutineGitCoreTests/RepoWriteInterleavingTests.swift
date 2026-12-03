import Foundation
import PoutineChaosTestSupport
@testable import PoutineGitCore
import PoutineSyncCore
import Testing

/// iOS in-process interleaving (SYNC-3, SYNC-4). The app is the only git writer there, but
/// `LibGit2VaultRepository` is an actor and a save commit could run between a sync's awaits:
/// its start-of-commit sweep removed every ref lock under refs/poutine/ and refs/remotes/
/// with no age check — including one a running sync held. The sweep now runs on the driver's
/// actor and spares a lock younger than 2 s, and iOS saves wait for the sync under
/// `InProcessRepoWriteLock`.
@Suite("Repo write interleaving")
struct RepoWriteInterleavingTests {
  private actor Log {
    var events: [String] = []
    func add(_ event: String) { events.append(event) }
  }

  private func vault() async throws -> (root: URL, repo: LibGit2VaultRepository) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("interleave-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
    let driver = BundledLibGit2RepositoryDriver(branchMoveHook: nil, lockScan: LanFaultInjectionSuite.thisRunsProcessScan)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let repo = LibGit2VaultRepository(repoPath: root, repoId: "vault", deviceId: "iphone", deviceName: "iPhone", driver: driver)
    return (root, repo)
  }

  /// A ref lock libgit2 holds for a sync's import right now.
  private func takeSyncRefLock(in root: URL) throws -> URL {
    let lock = root.appendingPathComponent(".git/refs/poutine/pending-remotes/mac/main.lock")
    try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("0000000000000000000000000000000000000000\n".utf8).write(to: lock)
    return lock
  }

  private func commitCount(_ root: URL) -> Int {
    Int(runTestProcess(["git", "-C", root.path, "rev-list", "--count", "main"]).out) ?? 0
  }

  @Test func aSaveCommitLeavesALiveSyncRefLockAlone() async throws {
    let (root, repo) = try await vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let lock = try takeSyncRefLock(in: root)
    try Data("x".utf8).write(to: root.appendingPathComponent("task/task_interleave01.toml"))
    try await repo.commitLocalChanges(deviceId: "iphone")
    #expect(FileManager.default.fileExists(atPath: lock.path))
    #expect(commitCount(root) >= 1)

    // Once it is older than the grace it is crash residue, and the next commit clears it
    // (where the app clears it instead, the commit leaves it and still succeeds).
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -10)], ofItemAtPath: lock.path)
    try Data("y".utf8).write(to: root.appendingPathComponent("task/task_interleave01.toml"))
    try await repo.commitLocalChanges(deviceId: "iphone")
    #expect(FileManager.default.fileExists(atPath: lock.path) == !GitIndexLockRecovery.sweepsLocks)
  }

  @Test func anIOSSaveWaitsForARunningSyncAndNeverTouchesItsRefLock() async throws {
    let (root, repo) = try await vault()
    defer { try? FileManager.default.removeItem(at: root) }
    let log = Log()
    let writeLock = InProcessRepoWriteLock(repoPath: root)
    let sync = Task {
      try await writeLock.withLock {
        await log.add("sync start")
        // The sync commits its own local changes first (re-entering the lock), then holds a
        // ref lock across an await, as an import does.
        try await repo.commitLocalChanges(deviceId: "iphone")
        let lock = try takeSyncRefLock(in: root)
        try await Task.sleep(nanoseconds: 300_000_000)
        await log.add(FileManager.default.fileExists(atPath: lock.path) ? "ref lock held" : "ref lock lost")
        try FileManager.default.removeItem(at: lock)
        await log.add("sync end")
      }
    }
    while !writeLock.isHeld { await Task.yield() }
    try Data("saved".utf8).write(to: root.appendingPathComponent("task/task_interleave02.toml"))
    // The app's save path (PoutineGitPlugin's commitVault) commits under the same lock.
    try await InProcessRepoWriteLock(repoPath: root.path).withLock {
      await log.add("save start")
      try await repo.commitLocalChanges(deviceId: "iphone")
      await log.add("save end")
    }
    try await sync.value
    #expect(await log.events == ["sync start", "ref lock held", "sync end", "save start", "save end"])
    #expect(commitCount(root) >= 1)
  }
}
