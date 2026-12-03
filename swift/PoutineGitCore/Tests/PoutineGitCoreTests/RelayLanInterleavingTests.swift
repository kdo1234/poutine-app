import Foundation
import PoutineSyncTestSupport
import Synchronization
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Relay + LAN interleaving (sync-test-depth §5.4): device A runs a relay
/// round and a LAN round against the SAME repository at the same time. The
/// shared per-repo sync lock must serialize them (one may be refused with
/// "another sync is running", never a half-merge), the vault must stay intact,
/// and plain follow-up rounds must converge all three devices.
@Suite(.serialized) struct RelayLanInterleavingSuite {
  init() { TestJSRuntime.install() }

  @Test func concurrentRelayAndLanRoundsOnOneRepoStayConsistentAndConverge() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-lan-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    a.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_interleave01\nname: Interleave\n")
    try await a.repo.commitLocalChanges(deviceId: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let c = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("c"), deviceId: "C"), id: "C")
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let relayA = RemoteRelaySyncService(repoPath: a.repo.repoPath, repoId: "vault", deviceId: "A", writeLock: NoopRepoWriteLock())
    let relayC = RemoteRelaySyncService(repoPath: c.repo.repoPath, repoId: "vault", deviceId: "C", writeLock: NoopRepoWriteLock())

    c.repo.writeFile("from-c.txt", "C\n")
    let seeded = await relayC.sync(remoteUrl: relay.path, credentials: nil)
    #expect(seeded.status != .error, "\(seeded.message)")
    a.repo.writeFile("from-a.txt", "A\n")
    b.repo.writeFile("from-b.txt", "B\n")

    // A: relay round and LAN round concurrently on one repo.
    async let lan = runLanSync(active: a, passive: b, tmp: tmp)
    async let relayed = relayA.sync(remoteUrl: relay.path, credentials: nil)
    let (lanResult, relayResult) = try await (lan, relayed)
    for peer in [a, b, c] {
      #expect(peer.repo.gitLeftovers.isEmpty, "\(peer.id) left \(peer.repo.gitLeftovers)")
      #expect(runGit(["fsck", "--no-dangling", "--no-progress"], cwd: peer.repo.repoPath).status == 0, "\(peer.id) fsck")
    }
    // Whatever raced must fail CLEANLY (see `isCleanConcurrentRefusal`). Never a half-merge.
    for message in [lanResult.status == .error ? lanResult.message ?? "" : nil, relayResult.status == .error ? relayResult.message : nil].compactMap(\.self) {
      #expect(Self.isCleanConcurrentRefusal(message), "unexpected failure: \(message)")
    }

    // Plain follow-up rounds converge everyone.
    for _ in 0 ..< 2 {
      _ = await relayA.sync(remoteUrl: relay.path, credentials: nil)
      _ = await relayC.sync(remoteUrl: relay.path, credentials: nil)
      let round = try await runLanSync(active: a, passive: b, tmp: tmp)
      #expect(round.status == .complete, "\(round.message ?? "nil")")
    }
    _ = await relayA.sync(remoteUrl: relay.path, credentials: nil)
    _ = await relayC.sync(remoteUrl: relay.path, credentials: nil)
    for peer in [a, b, c] {
      for (file, text) in [("from-a.txt", "A\n"), ("from-b.txt", "B\n"), ("from-c.txt", "C\n")] {
        #expect(peer.repo.fileContents(file) == text, "\(peer.id) lacks \(file)")
      }
    }
    #expect(Set([a, b, c].map(\.repo.treeHash)).count == 1, "trees must converge: \([a, b, c].map(\.repo.treeHash))")
  }

  /// The sync lock's refusal, or libgit2's compare-and-swap ref guard when the relay's pre-push
  /// commit races the LAN commit (no write lock here; production serializes both through
  /// MacRepoWriteLock). Depending on timing the loser hits one of libgit2's concurrent-writer
  /// guards, all of which refuse before writing anything: the ref compare-and-swap ("old reference
  /// value does not match"), the commit's parent check (GIT_EMODIFIED, "current tip is not the first
  /// parent"), or a lockfile the winner still holds (GIT_ELOCKED — "failed to lock file", "failed to
  /// create locked file" when the O_EXCL create of the ref's `.lock` loses, or "the index is
  /// locked"; the leftovers check proves no .lock survives).
  static func isCleanConcurrentRefusal(_ message: String) -> Bool {
    let cleanRefusals = [
      "already running",
      "old reference value does not match",
      "current tip is not the first parent",
      "failed to lock file",
      "failed to create locked file",
      "the index is locked",
    ]
    return cleanRefusals.contains { message.lowercased().contains($0) }
  }

  /// The open holds `RepoGitLock`, and the lock sweep blocks on that same lock instead of
  /// deleting an `index.lock` the open still has to rename.
  @Test func sharedRepoLockCoversTheOpenAndBlocksTheLockSweep() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("idx-lock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let repo = LanTestRepo.initialized(at: tmp.appendingPathComponent("repo"), repoId: "vault", deviceId: "A")
    let path = repo.repoPath
    let heldDuringOpen = LockedFlag()
    let opener = BundledLibGit2RepositoryDriver(branchMoveHook: nil, duringOpen: { repoPath in
      heldDuringOpen.set(RepoGitLock.isOwnedByCurrentThread(repoPath))
    })
    _ = try await opener.hasWorkingTreeChanges(repoPath: path)
    #expect(heldDuringOpen.get())

    let indexLock = path.appendingPathComponent(".git/index.lock")
    try Data("partial".utf8).write(to: indexLock)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -30)], ofItemAtPath: indexLock.path)
    let release = DispatchSemaphore(value: 0)
    let holding = AsyncEvent()
    let holder = Thread {
      let pathLock = RepoGitLock.lock(for: path)
      pathLock.lock()
      holding.fire()
      release.wait()
      pathLock.unlock()
    }
    holder.start()
    await holding.wait()
    let sawLock = LockedFlag()
    let blocked = AsyncEvent()
    // CH19: the block hook is the sweeping driver's, injected at init.
    let sweeper = BundledLibGit2RepositoryDriver(branchMoveHook: nil, onBlock: { key in
      guard key == RepoGitLock.key(for: path) else { return }
      sawLock.set(FileManager.default.fileExists(atPath: indexLock.path))
      blocked.fire()
    }, lockScan: LanFaultInjectionSuite.thisRunsProcessScan)
    let sweep = Task { await sweeper.removeAbandonedWriterLocks(repoPath: path) }
    await blocked.wait()
    #expect(sawLock.get())
    release.signal()
    _ = await sweep.value
    #expect(FileManager.default.fileExists(atPath: indexLock.path) == !GitIndexLockRecovery.sweepsLocks)
  }

  /// Two driver actors on one path (the relay's repository and the LAN peer's) both
  /// read and write `.git/index`. A torn read, or a lock sweep that renames another
  /// writer's partial `index.lock` into place, surfaces as "invalid data in index".
  @Test func twoDriversOnOneRepoNeverOpenAnInvalidGitIndex() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("idx-race-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let repo = LanTestRepo.initialized(at: tmp.appendingPathComponent("repo"), repoId: "vault", deviceId: "A")
    repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_indexrace01\nname: Race\n")
    try await repo.commitLocalChanges(deviceId: "A")
    let path = repo.repoPath
    let driverA = BundledLibGit2RepositoryDriver()
    let driverB = BundledLibGit2RepositoryDriver()
    let identity = poutineGitCommitIdentity(deviceId: "A", deviceName: "A")
    let failures = FailureBox()
    try await withThrowingTaskGroup(of: Void.self) { group in
      for round in 0..<40 {
        group.addTask {
          do {
            try Data("round \(round)\n".utf8).write(to: path.appendingPathComponent("f-\(round).txt"))
            try await driverA.stageAllVaultFiles(repoPath: path, excluding: PoutineGitExclusions.defaultExcludedPaths)
            _ = try await driverA.commit(repoPath: path, message: "save \(round)", identity: identity, branch: "main")
          } catch {
            await failures.record(String(describing: error))
          }
        }
        group.addTask {
          do {
            _ = try await driverB.listIndexedFiles(repoPath: path)
            _ = try await driverB.hasWorkingTreeChanges(repoPath: path)
          } catch {
            await failures.record(String(describing: error))
          }
        }
      }
      try await group.waitForAll()
    }
    let invalid = await failures.invalidIndex
    #expect(invalid.isEmpty, "invalid git index: \(invalid)")
  }

  @Test func libgit2LockRefusalsCountAsCleanAndOtherFailuresDoNot() {
    // The relay's commit can lose the O_EXCL race for main.lock.
    #expect(Self.isCleanConcurrentRefusal("Unable to create git commit. failed to create locked file '/private/var/folders/T/relay-lan-1/a/.git/refs/heads/main.lock': File exists"))
    #expect(Self.isCleanConcurrentRefusal("Another sync is already running for this vault."))
    #expect(Self.isCleanConcurrentRefusal("failed to lock file '/tmp/a/.git/index.lock' for writing"))
    #expect(!Self.isCleanConcurrentRefusal("Unable to create git commit. object not found - no match for id (abc)"))
    #expect(!Self.isCleanConcurrentRefusal("merge produced conflict markers in from-a.txt"))
  }

  /// Found by the convergence fuzzer (seed 2, 60 ops): B pushes to the relay,
  /// then syncs NEWER work to A over LAN. A's next relay round sees B's relay
  /// head, which is an ANCESTOR of what A already imported — that is "nothing
  /// new", not a backward move to refuse with an error.
  @Test func relayHeadOlderThanLanImportIsNotAnError() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-older-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    a.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_olderhead01\nname: Older\n")
    try await a.repo.commitLocalChanges(deviceId: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let relayA = RemoteRelaySyncService(repoPath: a.repo.repoPath, repoId: "vault", deviceId: "A", writeLock: NoopRepoWriteLock())
    let relayB = RemoteRelaySyncService(repoPath: b.repo.repoPath, repoId: "vault", deviceId: "B", writeLock: NoopRepoWriteLock())

    b.repo.writeFile("b1.txt", "B1\n")
    let pushed = await relayB.sync(remoteUrl: relay.path, credentials: nil)
    #expect(pushed.status != .error, "\(pushed.message)")
    b.repo.writeFile("b2.txt", "B2\n")
    let lan = try await runLanSync(active: b, passive: a, tmp: tmp)
    #expect(lan.status == .complete, "\(lan.message ?? "nil")")
    #expect(a.repo.fileContents("b2.txt") == "B2\n")

    let round = await relayA.sync(remoteUrl: relay.path, credentials: nil)
    #expect(round.status != .error, "an already-known older relay head must not fail the round: \(round.message)")
    #expect(round.peerOutcomes.allSatisfy { $0.result.status != .error }, "\(round.peerOutcomes.map(\.result.message))")
  }
}

private actor FailureBox {
  private var messages: [String] = []
  func record(_ message: String) { messages.append(message) }
  var invalidIndex: [String] { messages.filter { $0.contains("invalid data in index") } }
}

// A one-shot event awaited without blocking a cooperative thread: fire() resumes the waiter from
// whichever thread fires it, so no pool thread has to be free for the test to go on.
private final class AsyncEvent: Sendable {
  private let gate = Mutex(())
  // isolation: CheckedContinuation is not Sendable; every read and write holds `gate`, and resume runs after it is released.
  nonisolated(unsafe) private var fired = false
  nonisolated(unsafe) private var waiters: [CheckedContinuation<Void, Never>] = []

  func fire() {
    let pending = gate.withLock { _ -> [CheckedContinuation<Void, Never>] in
      fired = true
      defer { waiters = [] }
      return waiters
    }
    pending.forEach { $0.resume() }
  }

  func wait() async {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      let now = gate.withLock { _ -> Bool in
        if fired { return true }
        waiters.append(cont)
        return false
      }
      if now { cont.resume() }
    }
  }
}

private final class LockedFlag: Sendable {
  private let value = Mutex(false)
  func set(_ next: Bool) { value.withLock { $0 = next } }
  func get() -> Bool { value.withLock { $0 } }
}
