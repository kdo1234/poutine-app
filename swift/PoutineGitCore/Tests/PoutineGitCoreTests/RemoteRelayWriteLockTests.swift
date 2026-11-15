import Foundation
import Synchronization
import Testing
@testable import PoutineGitCore
import PoutineSyncCore

/// SYNC-3 for the remote relay: every write a relay round makes to the vault's `.git` (its
/// commit, the fetch of peer branches into `refs/poutine/remote-relay/…` and their objects,
/// each peer's import and merge) happens while the repo write lock is held. The fetch used to
/// run outside it, beside an Electron autocommit on the Mac.
@Suite struct RemoteRelayWriteLockSuite {
  /// A write lock that notes every change to the repository's refs made while nobody held it.
  private final class RefWatchingLock: RepoWriteLocking, Sendable {
    private let gitDir: URL
    private struct State: Sendable {
      var lastRelease: [String: String]
      var unlockedChanges: [String] = []
    }
    private let state: Mutex<State>

    init(repoPath: URL) {
      gitDir = repoPath.appendingPathComponent(".git", isDirectory: true)
      state = Mutex(State(lastRelease: [:]))
      let initial = snapshot()
      state.withLock { $0.lastRelease = initial }
    }

    var changesOutsideTheLock: [String] { state.withLock { $0.unlockedChanges } }

    /// Every ref file (loose refs, packed-refs, FETCH_HEAD) and what it names, and every
    /// object file (packs and loose objects).
    func snapshot() -> [String: String] {
      var files: [String: String] = [:]
      let objects = FileManager.default.enumerator(at: gitDir.appendingPathComponent("objects", isDirectory: true), includingPropertiesForKeys: nil)
      while let url = objects?.nextObject() as? URL {
        files[url.path.components(separatedBy: "/.git/").last ?? url.path] = "object"
      }
      for name in ["packed-refs", "FETCH_HEAD", "HEAD"] {
        if let text = try? String(contentsOf: gitDir.appendingPathComponent(name), encoding: .utf8) { files[name] = text }
      }
      let refs = gitDir.appendingPathComponent("refs", isDirectory: true)
      let walker = FileManager.default.enumerator(at: refs, includingPropertiesForKeys: [.isRegularFileKey])
      while let url = walker?.nextObject() as? URL {
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else { continue }
        files[url.path.components(separatedBy: "/.git/").last ?? url.path] = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
      }
      return files
    }

    func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
      let atAcquire = snapshot()
      state.withLock { fields in
        let changed = Set(atAcquire.keys).union(fields.lastRelease.keys).filter { atAcquire[$0] != fields.lastRelease[$0] }
        fields.unlockedChanges.append(contentsOf: changed.sorted())
      }
      defer {
        let atRelease = snapshot()
        state.withLock { $0.lastRelease = atRelease }
      }
      return try await body()
    }

    /// Check for writes after the last release too.
    func finish() {
      let now = snapshot()
      state.withLock { fields in
        let changed = Set(now.keys).union(fields.lastRelease.keys).filter { now[$0] != fields.lastRelease[$0] }
        fields.unlockedChanges.append(contentsOf: changed.sorted())
      }
    }
  }

  private func makeRepo(_ id: String, under tmp: URL, vaultId: String) async throws -> URL {
    let root = tmp.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await BundledLibGit2RepositoryDriver().ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  @Test func everyGitWriteOfARelayRoundHoldsTheRepoWriteLock() async throws {
    TestJSRuntime.install()
    let vaultId = "vault_relaylock01"
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-lock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)

    let rootA = try await makeRepo("a", under: tmp, vaultId: vaultId)
    try "from a\n".write(to: rootA.appendingPathComponent("from-a.md"), atomically: true, encoding: .utf8)
    let seeded = await RemoteRelaySyncService(repoPath: rootA, repoId: "relay-lock", deviceId: "a", writeLock: NoopRepoWriteLock()).sync(remoteUrl: relay.path, credentials: nil)
    #expect(seeded.status == .complete, "\(seeded.message)")

    let rootB = try await makeRepo("b", under: tmp, vaultId: vaultId)
    let lock = RefWatchingLock(repoPath: rootB)
    let serviceB = RemoteRelaySyncService(repoPath: rootB, repoId: "relay-lock", deviceId: "b", writeLock: lock)
    let summary = await serviceB.sync(remoteUrl: relay.path, credentials: nil)
    lock.finish()
    #expect(summary.status == .complete, "\(summary.message)")
    #expect(summary.peerOutcomes.map(\.deviceId) == ["origin"], "the round fetched and applied the remote's main")
    #expect(lock.changesOutsideTheLock.isEmpty, "refs written without the repo write lock: \(lock.changesOutsideTheLock)")
  }
}
