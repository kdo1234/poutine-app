import Foundation
import Synchronization
import XCTest
@testable import PoutineGitCore
import PoutineSyncCore

/// Relay rounds must be serialized: the periodic loop, focus rounds, manual
/// "Sync now" and debounced pushes can all call `sync()` at once, and the
/// actor is re-entrant at every `await`. Overlapping rounds race on libgit2
/// ref locks, the sync lock ("Another sync is already running") and import the
/// same peer head more than once.
final class RemoteRelayConcurrencyTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let vaultId = "vault_concurrency01"
  private let driver = BundledLibGit2RepositoryDriver()

  private final class RoundTracker: Sendable {
    private struct State: Sendable {
      var active = 0
      var maxActive = 0
      var peerImports: [String] = []
    }

    private let state = Mutex(State())

    var maxActive: Int { state.withLock { $0.maxActive } }
    var peerImports: [String] { state.withLock { $0.peerImports } }

    func imported(_ id: String) { state.withLock { $0.peerImports.append(id) } }
    func enter() {
      state.withLock { fields in
        fields.active += 1
        fields.maxActive = max(fields.maxActive, fields.active)
      }
    }
    func leave() { state.withLock { $0.active -= 1 } }
  }

  /// Draft provider that marks the start of a round's commit phase and holds it
  /// briefly so overlapping rounds become observable.
  private struct SlowDraftState: DraftStateProvider {
    let tracker: RoundTracker
    func ensureNoUnsavedDraftsOrCommitThem() async throws {
      tracker.enter()
      try? await Task.sleep(nanoseconds: 50_000_000)
      tracker.leave()
    }
  }

  private func makeRepo(_ id: String, under tmp: URL) async throws -> URL {
    let root = tmp.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  func testConcurrentRoundsAreSerializedAndImportPeerHeadOnce() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-concurrency-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)

    let rootA = try await makeRepo("a", under: tmp)
    try "from a\n".write(to: rootA.appendingPathComponent("from-a.md"), atomically: true, encoding: .utf8)
    let serviceA = RemoteRelaySyncService(repoPath: rootA, repoId: "relay-concurrency", deviceId: "a", writeLock: NoopRepoWriteLock())
    let seeded = await serviceA.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(seeded.status, .complete, seeded.message)

    let rootB = try await makeRepo("b", under: tmp)
    let tracker = RoundTracker()
    let serviceB = RemoteRelaySyncService(
      repoPath: rootB,
      repoId: "relay-concurrency",
      deviceId: "b", writeLock: NoopRepoWriteLock(),
      draftState: SlowDraftState(tracker: tracker),
      onEvent: { event in
        if case .peerSynced(let deviceId, _, _) = event { tracker.imported(deviceId) }
      }
    )

    let summaries = await withTaskGroup(of: RemoteRelaySyncSummary.self) { group in
      for _ in 0..<4 {
        group.addTask { await serviceB.sync(remoteUrl: relay.path, credentials: nil) }
      }
      var all: [RemoteRelaySyncSummary] = []
      for await summary in group { all.append(summary) }
      return all
    }

    for summary in summaries {
      XCTAssertEqual(summary.status, .complete, summary.message)
    }
    XCTAssertEqual(tracker.maxActive, 1, "relay rounds overlapped")
    // Joined callers may share one round's summary, so count actual imports.
    XCTAssertEqual(tracker.peerImports, ["origin"], "the remote's main must be imported exactly once across concurrent rounds")
    XCTAssertEqual(try String(contentsOf: rootB.appendingPathComponent("from-a.md"), encoding: .utf8), "from a\n")
  }
}
