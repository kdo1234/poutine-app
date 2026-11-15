import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// A pushed base that no longer fits the head this device tracks for the pusher is transient
/// only in the one case two overlapping syncs produce: this device's own pull from the pusher
/// moved that head moments before, and the base fits the head from before the move
/// (`OwnPullMoves`). Every other case is `invalidEnvelope` (security).
struct PassivePushBaseTests {
  /// `own*` are this device's commits (`own1` descends from `own0`). `peer*` are the pusher's
  /// history, unrelated to them: `peer2` and `peerSide` both descend from `peer1`.
  enum Commit: String, Sendable { case own0, own1, peer1, peer2, peerSide, missing }

  struct Move: Sendable {
    var before: Commit?
    var after: Commit
    var age: TimeInterval = 0
  }

  struct Case: Sendable, CustomTestStringConvertible {
    var name: String
    var tracked: Commit
    var moves: [Move]
    var base: Commit?
    var expected: SyncErrorClass
    var testDescription: String { name }
  }

  static let cases: [Case] = [
    // Kept (the overlap the join test produces): the tracked head was none when the peer planned.
    Case(name: "own pull moved the tracked head from none", tracked: .peer1, moves: [Move(before: nil, after: .peer1)], base: .own0, expected: .transient),
    Case(name: "own pull moved it from a head the base fits", tracked: .peer2, moves: [Move(before: .peer1, after: .peer2)], base: .peerSide, expected: .transient),
    Case(name: "a pull of two ranges records the head from before the sync", tracked: .peer2, moves: [Move(before: nil, after: .peer1), Move(before: nil, after: .peer2)], base: .own1, expected: .transient),
    // Security.
    Case(name: "no own pull moved the tracked head", tracked: .peer1, moves: [], base: .own0, expected: .security),
    Case(name: "the tracked head moved again after the own pull", tracked: .peer1, moves: [Move(before: nil, after: .peer2)], base: .own0, expected: .security),
    Case(name: "the base fits neither head", tracked: .peer2, moves: [Move(before: .peer1, after: .peer2)], base: .own0, expected: .security),
    Case(name: "the own pull is older than maxAge", tracked: .peer1, moves: [Move(before: nil, after: .peer1, age: OwnPullMoves.maxAge + 5)], base: .own0, expected: .security),
    Case(name: "a push with no base while a head is tracked", tracked: .peer1, moves: [Move(before: nil, after: .peer1)], base: nil, expected: .security),
    Case(name: "a base this device does not have", tracked: .peer1, moves: [Move(before: nil, after: .peer1)], base: .missing, expected: .security),
  ]

  final class Fixture {
    let tmp: URL
    let repository: LanTestRepo
    let peer = PairedDevice(id: "dev-b", name: "B")
    let trackingRef = GitRefPolicy.remoteTrackingBranch(deviceId: "dev-b")
    var commits: [Commit: String] = [:]
    let statusLog = StatusLog()

    init() {
      tmp = FileManager.default.temporaryDirectory.appendingPathComponent("passive-push-base-\(UUID().uuidString)")
      repository = LanTestRepo.initialized(at: tmp, repoId: "repo", deviceId: "dev-a")
      let tree = runGit(["rev-parse", "HEAD^{tree}"], cwd: tmp).out
      func commit(_ message: String, parent: String?) -> String {
        runGit(["commit-tree", tree, "-m", message] + (parent.map { ["-p", $0] } ?? []), cwd: tmp).out
      }
      commits[.own0] = runGit(["rev-parse", "HEAD"], cwd: tmp).out
      commits[.own1] = commit("own1", parent: commits[.own0])
      commits[.peer1] = commit("peer1", parent: nil)
      commits[.peer2] = commit("peer2", parent: commits[.peer1])
      commits[.peerSide] = commit("peerSide", parent: commits[.peer1])
      commits[.missing] = String(repeating: "d", count: 40)
    }

    deinit { try? FileManager.default.removeItem(at: tmp) }

    func sha(_ commit: Commit) -> String { commits[commit, default: ""] }

    func track(_ commit: Commit) { runGit(["update-ref", trackingRef, sha(commit)], cwd: tmp) }

    func record(_ move: Move) {
      OwnPullMoves.record(peerId: peer.id, trackingRef: trackingRef, before: move.before.map(sha), after: sha(move.after), repoPath: tmp, at: Date().addingTimeInterval(-move.age))
    }

    /// The pusher's bundle is refused before it is read, so no bundle file is needed.
    func push(base: Commit?) async -> SyncResult {
      let coordinator = SyncCoordinator(
        repository: repository,
        transport: UnavailableSyncTransport(reason: "passive apply only"),
        draftState: EmptyDraftState(),
        statusSink: statusLog,
        state: PersistentSyncState(repoId: "repo", deviceId: "dev-a"),
        writeSection: NoopRepoWriteLock()
      )
      let manifest = BundleManifest(
        bundleId: UUID().uuidString, repoId: "repo", fromDeviceId: peer.id, branch: GitRefPolicy.mainBranch,
        baseCommit: base.map(sha), headCommit: String(repeating: "e", count: 40), byteLength: 1, chunkCount: 1, sha256: String(repeating: "0", count: 64)
      )
      return await coordinator.applyReceivedBundle(tmp.appendingPathComponent("absent.bundle"), manifest: manifest, from: peer)
    }
  }

  @Test(arguments: cases) func aPushedBaseThatNoLongerFitsIsTransientOnlyAfterThisDevicesOwnPull(_ testCase: Case) async {
    let fixture = Fixture()
    fixture.track(testCase.tracked)
    testCase.moves.forEach(fixture.record)
    let result = await fixture.push(base: testCase.base)
    #expect(result.status == .error)
    #expect(result.errorClass == testCase.expected, "\(result.message ?? "")")
    // Refused at the plan, before the bundle is imported.
    #expect(await !fixture.statusLog.statuses.contains(.importing))
  }

  /// The overlap itself: this device's sync pulls the peer's history, which it tracked none of,
  /// while the peer's own sync, planned against this device's head before that pull, pushes.
  /// This device's next sync with the peer, which pulls nothing, ends the excuse.
  @Test(arguments: [false, true]) func thePushPlannedBeforeThisDevicesOwnPullFromThePeerIsTransient(syncedAgain: Bool) async throws {
    let fixture = Fixture()
    let peerPath = URL(fileURLWithPath: fixture.tmp.path + "-peer")
    defer { try? FileManager.default.removeItem(at: peerPath) }
    let peerRepository = LanTestRepo.initialized(at: peerPath, repoId: "repo", deviceId: fixture.peer.id)
    // Its own first commit, so its history is unrelated to this device's.
    runGit(["commit", "--amend", "-q", "-m", "peer init"], cwd: peerPath)
    let coordinator = SyncCoordinator(
      repository: fixture.repository,
      transport: DirectPeerTransport(peer: peerRepository),
      draftState: EmptyDraftState(),
      statusSink: SilentStatusSink(),
      state: PersistentSyncState(repoId: "repo", deviceId: "dev-a"),
      writeSection: NoopRepoWriteLock()
    )

    let own = await coordinator.syncWithDevice(fixture.peer)

    #expect(own.status == .complete, "\(own.message ?? "")")
    #expect(try await fixture.repository.readLocalRefs().heads[fixture.trackingRef] == peerRepository.readLocalRefs().heads[GitRefPolicy.mainBranch])
    if syncedAgain { #expect(await coordinator.syncWithDevice(fixture.peer).status == .complete) }
    #expect(await fixture.push(base: .own0).errorClass == (syncedAgain ? .security : .transient))
  }

  @Test func anOwnPullExcusesOnePushOnly() async {
    let fixture = Fixture()
    fixture.track(.peer1)
    fixture.record(Move(before: nil, after: .peer1))
    #expect(await fixture.push(base: .own0).errorClass == .transient)
    #expect(await fixture.push(base: .own0).errorClass == .security)
  }
}

actor StatusLog: SyncStatusSink {
  var statuses: [SyncStatus] = []
  func emit(_ status: SyncStatus) async { statuses.append(status) }
}

/// A peer this device syncs with in-process: its heads, and bundles of its history.
struct DirectPeerTransport: SyncTransport {
  let peer: LanTestRepo
  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    try await peer.readLocalRefs()
  }
  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {}
  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    try await peer.createBundle(plan: plan)
  }
}
