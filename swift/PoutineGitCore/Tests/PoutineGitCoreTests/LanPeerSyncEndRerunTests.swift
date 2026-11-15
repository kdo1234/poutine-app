import Foundation
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

private struct RerunPeer: LanTestPeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
}

/// A's transport as the coordinator sees it, with the events the test waits on: the moment A waits
/// for B's end signal, and how often A exchanged heads (once per attempt). `afterFirstExchange`
/// runs once, between A's exchange of heads and its request for B's bundle.
private final class WatchedTransport: SyncTransport, @unchecked Sendable {
  private let inner: LanTcpSyncTransport
  private let counts = Mutex((exchanges: 0, waits: 0))
  private let afterFirstExchange: (@Sendable () async throws -> Void)?

  init(_ inner: LanTcpSyncTransport, afterFirstExchange: (@Sendable () async throws -> Void)? = nil) {
    self.inner = inner
    self.afterFirstExchange = afterFirstExchange
  }

  var exchanges: Int { counts.withLock { $0.exchanges } }
  var waits: Int { counts.withLock { $0.waits } }
  var maxBundleBytes: Int { inner.maxBundleBytes }

  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    let first = counts.withLock { counts -> Bool in counts.exchanges += 1; return counts.exchanges == 1 }
    let heads = try await inner.exchangeHeads(localHeads, with: device)
    if first { try await afterFirstExchange?() }
    return heads
  }

  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {
    try await inner.sendBundle(bundleURL, plan: plan, to: device)
  }

  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    try await inner.receiveBundle(for: plan, from: device)
  }

  func waitForPeerSyncToEnd(_ device: PairedDevice) async throws {
    counts.withLock { $0.waits += 1 }
    try await inner.waitForPeerSyncToEnd(device)
  }

  func ownSyncStarted(with device: PairedDevice) { inner.ownSyncStarted(with: device) }
  func ownSyncEnded(with device: PairedDevice) { inner.ownSyncEnded(with: device) }
}

/// L2316: device A's sync meets B mid-sync, B refuses it as `remoteSyncTransient` or `staleHead`
/// (`SyncCoordinator.rerunsAfterPeerSync`), and A waits for B's end signal and reruns once. B's
/// sync is held with the transport's own-sync marker for a third device (what a running sync of
/// B with that device sets), so B's notice goes out only when the test ends it.
@Suite(.serialized) struct LanPeerSyncEndRerunSuite {
  private struct Setup {
    let tmp: URL
    let a: RerunPeer
    let b: RerunPeer
    let c: RerunPeer
    let aTransport: LanTcpSyncTransport
    let bTransport: LanTcpSyncTransport
  }

  private func makeSetup() async throws -> Setup {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("rerun-\(UUID().uuidString)")
    let a = RerunPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = RerunPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let c = RerunPeer(repo: a.repo, id: "C")
    let aTransport = makePassiveLanTransport(a, otherId: "B", otherPaired: b.paired, tmp: tmp, waitClock: .eventsOnly())
    let bTransport = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let bPort = try await bTransport.startListener()
    aTransport.setEndpoint(host: "127.0.0.1", port: bPort, for: "B")
    // B dials A back with its end signal, as two devices on one network do.
    bTransport.setEndpoint(host: "127.0.0.1", port: try await aTransport.startListener(), for: "A")
    bTransport.ownSyncStarted(with: c.paired) // B is mid-sync with another device
    return Setup(tmp: tmp, a: a, b: b, c: c, aTransport: aTransport, bTransport: bTransport)
  }

  private func coordinator(_ a: RerunPeer, _ transport: SyncTransport) -> SyncCoordinator {
    SyncCoordinator(
      repository: a.repo, transport: transport, draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
      state: PersistentSyncState(repoId: "vault", deviceId: a.id), writeSection: NoopRepoWriteLock()
    )
  }

  private func head(_ peer: RerunPeer) -> String {
    runGit(["rev-parse", "main"], cwd: peer.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// A pushes to B, whose sync lock its sync holds: the refusal is `remoteSyncTransient`. A's first
  /// attempt ends at it, A waits, B's sync ends (lock released, signal sent), A reruns once.
  @Test func aPushRefusedWhileThePeerSyncsReRunsOnceAfterThePeersSyncEnds() async throws {
    let s = try await makeSetup()
    defer { s.aTransport.stop(); s.bTransport.stop(); try? FileManager.default.removeItem(at: s.tmp) }
    let bLock = SyncLockManager(repoPath: s.b.repo.repoPath)
    guard case .acquired = try await bLock.acquire(deviceId: "B") else { Issue.record("B's sync lock was not free"); return }
    s.a.repo.writeFile("a.txt", "from A\n")
    let watched = WatchedTransport(s.aTransport)
    let sync = Task { await coordinator(s.a, watched).syncWithDevice(s.b.paired) }

    await waitFor("A to wait for B's end signal after the refused push") { watched.waits == 1 }
    #expect(watched.exchanges == 1, "A reran before B's sync ended")
    #expect(s.b.repo.fileContents("a.txt") == nil)
    await bLock.release()
    s.bTransport.ownSyncEnded(with: s.c.paired)

    let result = await sync.value
    #expect(result.status == .complete, "\(result.message ?? "")")
    #expect(watched.exchanges == 2 && watched.waits == 1, "A did not rerun exactly once")
    #expect(s.b.repo.fileContents("a.txt") == "from A\n")
    #expect(head(s.a) == head(s.b))
  }

  /// A asks B for its bundle, and B's head moves after the exchange: the refusal is `staleHead`.
  /// A waits for B's end signal and reruns once, pulling the newer head.
  @Test func aPullRefusedAsStaleWhileThePeerSyncsReRunsOnceAfterThePeersSyncEnds() async throws {
    let s = try await makeSetup()
    defer { s.aTransport.stop(); s.bTransport.stop(); try? FileManager.default.removeItem(at: s.tmp) }
    s.b.repo.writeFile("b1.txt", "first\n")
    try await s.b.repo.commitLocalChanges(deviceId: "B")
    let b = s.b
    let watched = WatchedTransport(s.aTransport, afterFirstExchange: {
      b.repo.writeFile("b2.txt", "second\n")
      try await b.repo.commitLocalChanges(deviceId: "B")
    })
    let sync = Task { await coordinator(s.a, watched).syncWithDevice(s.b.paired) }

    await waitFor("A to wait for B's end signal after the stale-head refusal") { watched.waits == 1 }
    #expect(watched.exchanges == 1, "A reran before B's sync ended")
    #expect(s.a.repo.fileContents("b2.txt") == nil)
    s.bTransport.ownSyncEnded(with: s.c.paired)

    let result = await sync.value
    #expect(result.status == .complete, "\(result.message ?? "")")
    #expect(watched.exchanges == 2 && watched.waits == 1, "A did not rerun exactly once")
    #expect(s.a.repo.fileContents("b1.txt") == "first\n" && s.a.repo.fileContents("b2.txt") == "second\n")
    #expect(head(s.a) == head(s.b))
  }
}
