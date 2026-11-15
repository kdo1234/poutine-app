import Foundation
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// L2: which paired peers still lack this device's latest commit. The Mac helper
/// reports the set to Electron, which holds off idle sleep (bounded) and sends a
/// silent push to an iPhone while it is non-empty.
@Suite(.serialized) struct LanPendingPeersSuite {
  init() { TestJSRuntime.install() }

  @Test func pendingUnlessSyncedAtThisHeadOrThePeerAlreadyHasIt() async {
    let ancestry: Set<String> = ["h1>h2"] // h1 is an ancestor of h2
    let pending = await LanPendingPeers.compute(
      head: "h1",
      peers: ["synced", "tracking-equal", "tracking-descendant", "behind", "never"],
      syncedHead: ["synced": "h1", "behind": "h0"],
      trackingHead: ["tracking-equal": "h1", "tracking-descendant": "h2", "behind": "h0"],
      isAncestor: { ancestry.contains("\($0)>\($1)") }
    )
    #expect(pending == ["behind", "never"])
  }

  /// Every new local commit while a peer is behind is reported again (same set), so the
  /// Mac can push to a sleeping iPhone once per new change (the push is coalesced).
  @Test func eachNewCommitWhileAPeerIsAwayIsReported() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("away-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = PendingPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let away = PendingPeer(repo: a.repo, id: "phone") // never reachable
    var trust = PairingTrustStore()
    _ = trust.applyProvenPairing(away.paired, keyId: "test")
    let reports = PendingReports()
    let aEngine = LanSyncEngine(
      localDeviceId: "A", localRepoId: "vault", deviceName: "A", port: 0,
      repository: a.repo, writeLock: NoopRepoWriteLock(), draftState: EmptyDraftState(),
      trustStore: InMemoryTrustedDeviceStore(store: trust),
      pairedPeersSync: { [away.paired] },
      signingPrivateKeyProvider: { a.signing }, keyAgreementPrivateKeyProvider: { a.agreement }, trustStoreSync: { PairingTrustStore() },
      loadSyncState: { PersistentSyncState(repoId: "vault", deviceId: "A") },
      drivesBackgroundSync: true, advertises: false,
      onEvent: { event in if case let .pendingPeersChanged(ids) = event { reports.append(ids) } }
    )
    try await aEngine.ensureStarted()
    await pendingPoll(5) { reports.all.count == 1 }
    #expect(reports.all == [["phone"]])
    for n in 1...2 {
      a.repo.writeFile("n\(n).md", "\(n)\n")
      runGit(["add", "-A"], cwd: a.repo.repoPath)
      runGit(["commit", "-q", "-m", "edit \(n)"], cwd: a.repo.repoPath)
      await pendingPoll(5) { reports.all.count == n + 1 }
    }
    #expect(reports.all == [["phone"], ["phone"], ["phone"]])
    aEngine.stop()
  }

  /// Engine wiring (a host that drives background sync, like the Mac helper): a local
  /// commit marks the connected peer pending; the automatic push that follows clears it.
  @Test func localCommitMarksPeerPendingUntilTheAutoPushLands() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pend-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = PendingPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = PendingPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")

    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    let port = try await bPassive.startListener()
    var trust = PairingTrustStore()
    _ = trust.applyProvenPairing(b.paired, keyId: "test")
    let reports = PendingReports()
    let aEngine = LanSyncEngine(
      localDeviceId: "A", localRepoId: "vault", deviceName: "A", port: 0,
      repository: a.repo, writeLock: NoopRepoWriteLock(), draftState: EmptyDraftState(),
      trustStore: InMemoryTrustedDeviceStore(store: trust),
      pairedPeersSync: { [b.paired] },
      signingPrivateKeyProvider: { a.signing }, keyAgreementPrivateKeyProvider: { a.agreement }, trustStoreSync: { PairingTrustStore() },
      loadSyncState: { PersistentSyncState(repoId: "vault", deviceId: "A") },
      drivesBackgroundSync: true, advertises: false,
      onEvent: { event in if case let .pendingPeersChanged(ids) = event { reports.append(ids) } }
    )
    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await pendingPoll(15) { aEngine.isPeerConnected("B") }
    // The connect-driven sync settles first.
    await pendingPoll(10) { reports.last == [] }

    a.repo.writeFile("note.md", "new\n")
    runGit(["add", "-A"], cwd: a.repo.repoPath)
    runGit(["commit", "-q", "-m", "local edit"], cwd: a.repo.repoPath)
    await pendingPoll(10) { reports.all.contains(["B"]) }
    #expect(reports.all.contains(["B"]))
    await pendingPoll(15) { reports.last == [] && b.repo.fileContents("note.md") == "new\n" }
    #expect(reports.last == [])
    #expect(b.repo.fileContents("note.md") == "new\n")

    aEngine.stop(); bPassive.stop()
  }
}

private struct PendingPeer: LanTestPeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
}

private final class PendingReports: Sendable {
  private let values = Mutex<[[String]]>([])
  func append(_ ids: [String]) { values.withLock { $0.append(ids) } }
  var all: [[String]] { values.withLock { $0 } }
  var last: [String]? { all.last }
}

private func pendingPoll(_ timeout: TimeInterval, _ cond: () -> Bool) async {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline { if cond() { return }; try? await Task.sleep(nanoseconds: 80_000_000) }
}

/// L2 sync on wake: the Mac helper, told the system woke, syncs every reachable paired
/// peer at once instead of waiting for the peer to push or for a reconnect.
@Suite(.serialized) struct LanWakeSyncSuite {
  init() { TestJSRuntime.install() }

  @Test func syncReachablePeersPullsFromAConnectedPeerImmediately() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("wakesync-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = PendingPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = PendingPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    let port = try await bPassive.startListener()
    let autoSyncs = AutoSyncLog()
    let aEngine = makeDrivingEngine(a, pairedWith: b, onEvent: { autoSyncs.record($0) })
    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await pendingPoll(15) { aEngine.isPeerConnected("B") }
    // The connect-driven sync settles: it reported its end and nothing is in flight.
    await pendingPoll(15) { !autoSyncs.messages.isEmpty && !aEngine.isBackgroundSyncInFlight }

    // B changes while A is "asleep": B's passive transport never pushes on its own.
    b.repo.writeFile("from-b.md", "hi\n")
    runGit(["add", "-A"], cwd: b.repo.repoPath)
    runGit(["commit", "-q", "-m", "b edit"], cwd: b.repo.repoPath)
    try? await Task.sleep(nanoseconds: 1_000_000_000)
    #expect(a.repo.fileContents("from-b.md") == nil)

    aEngine.syncReachablePeers(trigger: "wake")
    await pendingPoll(15) { a.repo.fileContents("from-b.md") == "hi\n" }
    #expect(a.repo.fileContents("from-b.md") == "hi\n")

    aEngine.stop(); bPassive.stop()
  }
}

/// iOS gates the syncs an engine drives itself on an empty conflict inbox (`autoSyncAllowed`);
/// a gated trigger is dropped, not queued, and the next trigger after the gate opens syncs.
@Suite(.serialized) struct LanAutoSyncGateSuite {
  init() { TestJSRuntime.install() }

  @Test func aClosedGateSkipsDrivenSyncsUntilItOpens() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("autosyncgate-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = PendingPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = PendingPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    let port = try await bPassive.startListener()
    let gate = GateFlag()
    let autoSyncs = AutoSyncLog()
    let aEngine = makeDrivingEngine(a, pairedWith: b, autoSyncAllowed: { gate.isOpen }, onEvent: { autoSyncs.record($0) })
    b.repo.writeFile("from-b.md", "hi\n")
    runGit(["add", "-A"], cwd: b.repo.repoPath)
    runGit(["commit", "-q", "-m", "b edit"], cwd: b.repo.repoPath)

    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await pendingPoll(15) { aEngine.isPeerConnected("B") }
    // The connect would drive a pull; the closed gate skips it (and says so).
    await pendingPoll(15) { autoSyncs.messages.contains { $0.contains("skipped: unresolved conflicts") } }
    #expect(a.repo.fileContents("from-b.md") == nil)
    #expect(aEngine.isBackgroundSyncInFlight == false)

    gate.isOpen = true
    aEngine.syncReachablePeers(trigger: "wake")
    await pendingPoll(15) { a.repo.fileContents("from-b.md") == "hi\n" }
    #expect(a.repo.fileContents("from-b.md") == "hi\n")
    await pendingPoll(5) { !aEngine.isBackgroundSyncInFlight }
    #expect(aEngine.isBackgroundSyncInFlight == false)

    aEngine.stop(); bPassive.stop()
  }
}

/// A's engine, paired with B, driving its own syncs (like the Mac helper and iOS).
private func makeDrivingEngine(
  _ a: PendingPeer, pairedWith b: PendingPeer, autoSyncAllowed: (@Sendable () async -> Bool)? = nil,
  onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void = { _ in }
) -> LanSyncEngine {
  var trust = PairingTrustStore()
  _ = trust.applyProvenPairing(b.paired, keyId: "test")
  let peer = b.paired
  return LanSyncEngine(
    localDeviceId: a.id, localRepoId: "vault", deviceName: a.id, port: 0,
    repository: a.repo, writeLock: NoopRepoWriteLock(), draftState: EmptyDraftState(),
    trustStore: InMemoryTrustedDeviceStore(store: trust),
    pairedPeersSync: { [peer] },
    signingPrivateKeyProvider: { a.signing }, keyAgreementPrivateKeyProvider: { a.agreement }, trustStoreSync: { PairingTrustStore() },
    loadSyncState: { PersistentSyncState(repoId: "vault", deviceId: a.id) },
    drivesBackgroundSync: true, autoSyncAllowed: autoSyncAllowed, advertises: false,
    onEvent: onEvent
  )
}

/// The engine's "Auto-sync with …" lines (one per driven sync: done, failed or skipped), so a
/// test waits for a driven sync to end instead of sleeping a fixed time.
private final class AutoSyncLog: Sendable {
  private let lines = Mutex<[String]>([])
  var messages: [String] { lines.withLock { $0 } }
  func record(_ event: LanSyncEngineEvent) {
    guard case .progress(_, let message?, _, _, _) = event, message.hasPrefix("Auto-sync with ") else { return }
    lines.withLock { $0.append(message) }
  }
}

private final class GateFlag: Sendable {
  private let open = Mutex(false)
  var isOpen: Bool {
    get { open.withLock { $0 } }
    set { open.withLock { $0 = newValue } }
  }
}
