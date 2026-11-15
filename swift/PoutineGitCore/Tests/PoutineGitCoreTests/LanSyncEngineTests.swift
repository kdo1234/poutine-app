import Foundation
import Network
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// Tests the shared `LanSyncEngine` wiring once for both platforms: an active sync over
/// the connection manager's socket converges and reports changed paths; discovery
/// resolve/remove sets and clears the endpoint on BOTH the transport and the connection
/// manager and surfaces the right events with sanitized names; pairing-trust updates
/// serialize to a single warning; pairing-only mode is inert; and lifecycle (start/
/// restart) brings the listener up. Loopback (127.0.0.1) like the other LAN suites —
/// discovery is exercised by calling the engine's resolve/remove handlers directly so
/// the tests never depend on real Bonjour.

private struct EnginePeer: LanTestPeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
}

private final class EventBox: Sendable {
  private let events = Mutex<[LanSyncEngineEvent]>([])
  func record(_ e: LanSyncEngineEvent) { events.withLock { $0.append(e) } }
  func snapshot() -> [LanSyncEngineEvent] { events.withLock { $0 } }
  func deviceFoundName(_ id: String) -> String? {
    for case let .deviceFound(deviceId, name, _) in snapshot() where deviceId == id { return name }
    return nil
  }
  func sawSyncPeerFound(_ id: String) -> Bool {
    snapshot().contains { if case let .syncPeerFound(deviceId, _) = $0 { return deviceId == id }; return false }
  }
  func sawDeviceLost(_ id: String) -> Bool {
    snapshot().contains { if case let .deviceLost(deviceId) = $0 { return deviceId == id }; return false }
  }
  func advertiseFailedMessages() -> [String] {
    snapshot().compactMap { if case let .advertiseFailed(message) = $0 { return message }; return nil }
  }
  func sawTransportStarted() -> Bool {
    snapshot().contains { if case .transportStarted = $0 { return true }; return false }
  }
}

private func enginePoll(_ timeout: TimeInterval, _ cond: () -> Bool) async {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline { if cond() { return }; try? await Task.sleep(nanoseconds: 80_000_000) }
}

/// Counts the write sections a sync takes (SyncCoordinator.writeSection).
private final class SectionCountingLock: RepoWriteLocking, Sendable {
  private let count = Mutex(0)
  var sections: Int { count.withLock { $0 } }
  func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    count.withLock { $0 += 1 }
    return try await body()
  }
}

/// Fails the first sync that asks, after running the peer's sync while that one holds its sync
/// lock, so the two cross and this device's own sync then ends in a failure.
private final class CrossedThenFailingDraftState: DraftStateProvider, Sendable {
  private struct State: Sendable {
    var crossed = false
    var result: SyncResult?
  }
  private let state = Mutex(State())
  private let peerSync: @Sendable () async -> SyncResult
  init(peerSync: @escaping @Sendable () async -> SyncResult) { self.peerSync = peerSync }
  var peerResult: SyncResult? { state.withLock { $0.result } }
  func ensureNoUnsavedDraftsOrCommitThem() async throws {
    let first = state.withLock { state -> Bool in
      defer { state.crossed = true }
      return !state.crossed
    }
    guard first else { return }
    let outcome = await peerSync()
    state.withLock { $0.result = outcome }
    throw CocoaError(.fileWriteUnknown)
  }
}

private func makeEngine(for peer: EnginePeer, peerDevice: PairedDevice?,
                        repository: GitVaultRepository?, events: EventBox? = nil,
                        trust: PairingTrustStore? = nil, writeLock: RepoWriteLocking,
                        pairedPeers: (@Sendable () -> [PairedDevice])? = nil,
                        draftState: DraftStateProvider = EmptyDraftState(),
                        drivesBackgroundSync: Bool = false,
                        waitClock: LanWaitClock = .wall) -> LanSyncEngine {
  var t = trust ?? PairingTrustStore()
  if trust == nil, let peerDevice { _ = t.applyProvenPairing(peerDevice, keyId: "test") }
  let store = t
  return LanSyncEngine(
    localDeviceId: peer.id,
    localRepoId: "vault",
    deviceName: peer.id,
    port: 0,
    repository: repository,
    writeLock: writeLock,
    draftState: draftState,
    trustStore: InMemoryTrustedDeviceStore(store: t),
    pairedPeersSync: pairedPeers ?? { peerDevice.map { [$0] } ?? [] },
    signingPrivateKeyProvider: { peer.signing },
    keyAgreementPrivateKeyProvider: { peer.agreement },
    trustStoreSync: { store },
    loadSyncState: { PersistentSyncState(repoId: "vault", deviceId: peer.id) },
    drivesBackgroundSync: drivesBackgroundSync, // false: the test drives sync() explicitly
    advertises: false, // never broadcast onto the real LAN from tests
    waitClock: waitClock,
    onEvent: { event in events?.record(event) }
  )
}

/// A recognised advertisement as the browser hands it to the engine.
private func advertisement(_ id: String, name: String? = nil, protocolVersion: String = LanDiscovery.protocolVersion,
                           servesThisVault: Bool = true) -> LanDiscovery.Advertisement {
  LanDiscovery.Advertisement(deviceId: id, deviceName: name ?? id, protocolVersion: protocolVersion, servesThisVault: servesThisVault)
}

/// A's engine, paired with B (cloned from A), under a fresh temp folder: the discovery tests
/// drive `handleResolvedAdvertisement` on it without real Bonjour.
private func discoveryEngine(_ prefix: String, events: EventBox) -> (tmp: URL, engine: LanSyncEngine) {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
  let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  return (tmp, makeEngine(for: a, peerDevice: b.paired, repository: a.repo, events: events, writeLock: NoopRepoWriteLock()))
}

@Suite(.serialized) struct LanSyncEngineSuite {
  init() { TestJSRuntime.install() }

  /// The whole active-sync path through the engine: refresh-skip (already connected) →
  /// managedSync over the leased socket → applyReportingChangedPaths → convergence.
  @Test func engineActiveSyncConvergesAndReportsChangedPaths() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("eng-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "hello\n")

    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    let port = try await bPassive.startListener()
    let writeLock = SectionCountingLock()
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, writeLock: writeLock)
    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await enginePoll(15) { aEngine.isPeerConnected("B") }

    // Sync over the managed connection. A sync attempted in the brief window right after
    // the socket comes up can return a transient error; production retries such errors,
    // so the test does too and asserts eventual convergence (the engine wiring is what's
    // under test — managedSync + applyReportingChangedPaths).
    var outcome = try await aEngine.sync(with: b.paired)
    var attempts = 1
    while outcome.result.status == .error && attempts < 4 {
      try? await Task.sleep(nanoseconds: 500_000_000)
      outcome = try await aEngine.sync(with: b.paired)
      attempts += 1
    }
    #expect(outcome.result.status == .complete)
    #expect(!outcome.result.headsOnly) // A owns the connection: a real exchange
    #expect(outcome.changedPaths != nil) // determinable delta hint (active push ⇒ [])
    #expect(b.repo.fileContents("a.txt") == "hello\n")
    // STORE-9/SYNC-3: the engine hands its write lock to the coordinator's write sections
    // (the commit, the results) instead of holding it across the exchange: on iOS that lock
    // is the vault write queue's exclusive job.
    #expect(writeLock.sections >= 2 * attempts)

    aEngine.stop(); bPassive.stop()
  }

  /// SYNC-CROSS: why the smaller id owes a sync back. The peer's crossed sync stops on the promise
  /// that the smaller id's own sync does the work, so when that sync fails, nothing else moves A's
  /// commit: the peer thinks it is done, a failed sync does not retry by itself and A's commit
  /// watch has already seen that head. With the sync back removed the file never reaches B.
  @Test func aChangeOnlyTheSmallerIdHoldsReachesThePeerThroughTheSyncBackWhenItsOwnSyncFails() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("eng-back-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "only on A\n")
    try await a.repo.commitLocalChanges(deviceId: "A") // before the engine's commit watch starts

    let bTransport = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let bPort = try await bTransport.startListener()
    let bCoordinator = SyncCoordinator(
      repository: b.repo, transport: bTransport, draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
      state: PersistentSyncState(repoId: "vault", deviceId: "B"),
      writeSection: NoopRepoWriteLock()
    )
    let crossing = CrossedThenFailingDraftState { await bCoordinator.syncWithDevice(a.paired) }
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, writeLock: NoopRepoWriteLock(), draftState: crossing, drivesBackgroundSync: true, waitClock: .eventsOnly())
    defer { aEngine.stop(); bTransport.stop() }
    try await aEngine.ensureStarted()
    bTransport.setEndpoint(host: "127.0.0.1", port: try #require(aEngine.listeningPort), for: "A")
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: bPort, for: "B") // connecting starts A's first sync

    // No deadline: what is awaited is a dial, B's sync and A's sync back, which take as long as the machine needs (the waits
    // are `.eventsOnly`, so none times out); a wait that never ends is the Swift test watchdog's to name.
    await waitFor { crossing.peerResult != nil }
    #expect(crossing.peerResult?.status == .complete)
    #expect(crossing.peerResult?.headsOnly == true, "B's sync did not yield to A's")
    #expect(b.repo.fileContents("a.txt") == nil)
    await waitFor { b.repo.fileContents("a.txt") != nil }
    #expect(b.repo.fileContents("a.txt") == "only on A\n", "A's commit never reached B")
  }

  /// SYNC-CLASS-2: a sync on the side that does not own the connection only pushes its heads
  /// for the owner to pull; its result says so natively (`headsOnly`), not only in its text.
  @Test func engineSyncWithoutTheConnectionIsHeadsOnly() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("eng-heads-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, writeLock: NoopRepoWriteLock())
    let bEngine = makeEngine(for: b, peerDevice: a.paired, repository: b.repo, writeLock: NoopRepoWriteLock())
    try await bEngine.ensureStarted()
    try await aEngine.ensureStarted()
    let port = try #require(bEngine.listeningPort)
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await enginePoll(15) { aEngine.isPeerConnected("B") && bEngine.isPeerConnected("A") }

    let pushed = try await bEngine.sync(with: a.paired)
    #expect(pushed.result.status == .complete)
    #expect(pushed.result.headsOnly)

    aEngine.stop(); bEngine.stop()
  }

  /// Discovery removal clears the endpoint on BOTH maps: after A is connected to B,
  /// handlePeerRemoved drops B from the transport (resolvedPeerIds) AND tears down the
  /// manager's connection (reachablePeers) — so the manager stops dialing the stale port
  /// — and emits deviceLost.
  @Test func discoveryRemovalClearsEndpointOnBothMaps() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("rm-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let events = EventBox()
    let bPassive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp)
    let port = try await bPassive.startListener()
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, events: events, writeLock: NoopRepoWriteLock())
    try await aEngine.ensureStarted()
    aEngine.setPeerEndpoint(host: "127.0.0.1", port: port, for: "B")
    await enginePoll(15) { aEngine.isPeerConnected("B") }
    #expect(aEngine.isPeerConnected("B"))

    aEngine.handlePeerRemoved("B")
    // Both maps clear: transport endpoint gone immediately, manager connection torn down
    // shortly after → reachablePeerIds (the union of both) no longer contains B.
    await enginePoll(10) { !aEngine.isPeerConnected("B") && !aEngine.reachablePeerIds().contains("B") }
    #expect(!aEngine.isPeerConnected("B"))
    #expect(!aEngine.reachablePeerIds().contains("B"))
    #expect(events.sawDeviceLost("B"))

    aEngine.stop(); bPassive.stop()
  }

  /// A resolved advertisement is surfaced with a sanitized (control-char-stripped) name,
  /// sets the transport endpoint, and emits syncPeerFound only for an already-paired peer.
  @Test func discoveryResolveSanitizesNameAndSurfacesPairedPeer() async throws {
    let events = EventBox()
    let (tmp, aEngine) = discoveryEngine("rs", events: events)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let endpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: 9)

    // Paired peer B with a spoofed control-char name.
    aEngine.handleResolvedAdvertisement(
      advertisement("B", name: "Bad\nName\u{07}"),
      endpoint: endpoint)
    #expect(events.deviceFoundName("B") == "BadName") // control chars stripped
    #expect(events.sawSyncPeerFound("B")) // paired ⇒ surfaced as reachable
    #expect(aEngine.reachablePeerIds().contains("B")) // transport endpoint set (no live socket here)

    // Unpaired peer C is discovered but NOT surfaced as a sync peer.
    aEngine.handleResolvedAdvertisement(
      advertisement("C"),
      endpoint: endpoint)
    #expect(events.deviceFoundName("C") == "C")
    #expect(!events.sawSyncPeerFound("C"))

    aEngine.stop()
  }

  /// Y1: a peer advertising another sync protocol version (`pv`) is never dialed, and the
  /// refusal names the device that is behind, once per version.
  @Test func discoveryRefusesAPeerOnAnotherSyncProtocol() async throws {
    let events = EventBox()
    let (tmp, aEngine) = discoveryEngine("pv", events: events)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let behind = advertisement("B", name: "Old iPad", protocolVersion: "0")
    aEngine.handleResolvedAdvertisement(behind, endpoint: NWEndpoint.hostPort(host: "127.0.0.1", port: 9))
    aEngine.handleResolvedAdvertisement(behind, endpoint: NWEndpoint.hostPort(host: "127.0.0.1", port: 9))
    let refusals = events.snapshot().compactMap { event -> String? in
      if case let .transportError(message, deviceId, _) = event, deviceId == "B" { return message }
      return nil
    }
    #expect(refusals.count == 1)
    #expect(refusals.first?.hasPrefix("Update Poutine on Old iPad.") == true)
    #expect(events.deviceFoundName("B") == nil)
    #expect(!events.sawSyncPeerFound("B"))
    #expect(!aEngine.reachablePeerIds().contains("B"))
    aEngine.stop()
  }

  /// A pairing advertisement names no device: it is recognised only for a locator this device
  /// asked for (the code it holds), is only dialed (no `deviceFound`), and ends the wait.
  @Test func discoveryFindsAPairingAdvertiserOnlyByTheLocatorOfTheCodeInHand() async throws {
    let events = EventBox()
    let (tmp, aEngine) = discoveryEngine("pl", events: events)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let code = PairingCode.generate()
    let locator = try #require(PairingLocator.token(code: code))
    let raw = LanDiscovery.RawAdvertisement(protocolVersion: LanDiscovery.protocolVersion, tag: nil, pairingLocator: locator)
    #expect(aEngine.recognise(raw) == nil) // nobody asked for this locator: a stranger's record

    let wait = Task { try await aEngine.awaitPairingEndpoint(locator: locator, displayName: "", timeout: 5) }
    var found: LanDiscovery.Advertisement?
    for _ in 0 ..< 100 where found == nil {
      found = aEngine.recognise(raw)
      if found == nil { try await Task.sleep(nanoseconds: 20_000_000) }
    }
    let advertisement = try #require(found)
    #expect(advertisement.deviceId == PairingLocator.endpointKey(token: locator) && advertisement.deviceName.isEmpty)
    aEngine.handleResolvedAdvertisement(advertisement, endpoint: NWEndpoint.hostPort(host: "127.0.0.1", port: 9))
    try await wait.value
    #expect(events.deviceFoundName(advertisement.deviceId) == nil)
    #expect(aEngine.recognise(raw) == nil) // the wait ended: the locator is no longer wanted
    aEngine.stop()
  }

  /// PV5: the engine recognises its paired peer's rotating tag (named from the trust store,
  /// with the vault half deciding the instance), its own reflected tag, and nothing else.
  @Test func discoveryRecognisesPairedTagsOnly() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("tag-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let stranger = EnginePeer(repo: b.repo, id: "S")
    try VaultIdentity.stamp(vaultRoot: a.repo.repoPath, vaultId: "vault_a")
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, writeLock: NoopRepoWriteLock())
    func raw(_ peer: EnginePeer, vault: String?) -> LanDiscovery.RawAdvertisement {
      let key = LanDiscoveryTag.ownKey(agreementPrivateKey: peer.agreement, generation: 0)
      return LanDiscovery.RawAdvertisement(protocolVersion: LanDiscovery.protocolVersion, tag: LanDiscoveryTag.tag(key: key, vaultId: vault))
    }
    #expect(aEngine.recognise(raw(b, vault: "vault_a")) == advertisement("B", servesThisVault: true))
    #expect(aEngine.recognise(raw(b, vault: "vault_other"))?.servesThisVault == false)
    #expect(aEngine.recognise(raw(a, vault: "vault_a"))?.deviceId == "A")
    #expect(aEngine.recognise(raw(stranger, vault: "vault_a")) == nil)
    // B rotated its tag key (generation 1) before A learned it: its rotation hint for A names B.
    var rotated = raw(b, vault: "vault_a")
    rotated.tag = LanDiscoveryTag.tag(key: LanDiscoveryTag.ownKey(agreementPrivateKey: b.agreement, generation: 1), vaultId: "vault_a")
    #expect(aEngine.recognise(rotated) == nil)
    let hintKey = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: b.agreement, peerAgreementPublicKey: a.agreement.publicKey.rawRepresentation, from: "B", to: "A")
    rotated.rotationHints = LanDiscoveryTag.encodeRotationHints([LanDiscoveryTag.rotationHint(key: hintKey, vaultId: "vault_a")])
    #expect(aEngine.recognise(rotated) == advertisement("B", servesThisVault: true))
    aEngine.stop()
  }

  /// A burst of browse results reads the trust store (the Keychain on device) once, not once
  /// per result; a trust-store save through the engine (a new pairing) is seen at the next one.
  @Test func discoveryReadsTheTrustStoreOncePerBurst() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("tag-cache-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = EnginePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let reads = ReadCounter()
    let aEngine = makeEngine(for: a, peerDevice: b.paired, repository: a.repo, writeLock: NoopRepoWriteLock(), pairedPeers: { reads.count(); return [b.paired] })
    let raw = LanDiscovery.RawAdvertisement(protocolVersion: LanDiscovery.protocolVersion,
                                            tag: LanDiscoveryTag.tag(key: LanDiscoveryTag.ownKey(agreementPrivateKey: b.agreement, generation: 0), vaultId: nil))
    for _ in 0 ..< 20 { #expect(aEngine.recognise(raw)?.deviceId == "B") }
    #expect(reads.value == 1)
    _ = try await aEngine.applyProvenPairingSerialized(b.paired, sessionId: "again")
    #expect(aEngine.recognise(raw)?.deviceId == "B")
    #expect(reads.value == 2)
    aEngine.stop()
  }

  /// Multi-vault: a device advertises one Bonjour instance per mounted vault (its tag's
  /// vault half differs). An engine only takes the endpoint of the instance serving ITS
  /// vault — otherwise vault B's engine could dial the peer's vault-A engine — and a
  /// removed instance of another vault leaves this vault's endpoint.
  @Test func discoveryRoutesAdvertisementsByVault() async throws {
    let events = EventBox()
    let (tmp, aEngine) = discoveryEngine("mv", events: events)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let endpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: 9)

    // B's instance for another vault: discovered, but not a sync peer of vault A.
    aEngine.handleResolvedAdvertisement(advertisement("B", servesThisVault: false), endpoint: endpoint)
    #expect(events.deviceFoundName("B") == "B")
    #expect(!events.sawSyncPeerFound("B"))
    #expect(!aEngine.reachablePeerIds().contains("B"))

    // B's instance for vault A: routed.
    aEngine.handleResolvedAdvertisement(advertisement("B"), endpoint: endpoint)
    #expect(events.sawSyncPeerFound("B"))
    #expect(aEngine.reachablePeerIds().contains("B"))

    // The other vault's instance going away does not drop vault A's endpoint...
    aEngine.handleAdvertisementRemoved(advertisement("B", servesThisVault: false))
    #expect(aEngine.reachablePeerIds().contains("B"))
    #expect(!events.sawDeviceLost("B"))
    // ...vault A's own instance going away does.
    aEngine.handleAdvertisementRemoved(advertisement("B"))
    #expect(!aEngine.reachablePeerIds().contains("B"))
    #expect(events.sawDeviceLost("B"))
    aEngine.stop()
  }

  /// Two concurrent proven-pairing completions (active + passive) must serialize to ONE
  /// consent warning, not two — and leave the store pinned/active (no lost write).
  @Test func concurrentPairingTrustUpdatesEmitOneWarning() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pt-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let local = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("l"), repoId: "vault", deviceId: "L"), id: "L")
    let peerSigning = P256.Signing.PrivateKey()
    let peerAgreement = P256.KeyAgreement.PrivateKey()
    let peer = PairedDevice(id: "B", name: "B",
                            publicKey: peerSigning.publicKey.rawRepresentation,
                            keyAgreementPublicKey: peerAgreement.publicKey.rawRepresentation)
    // Seed the store with B previously paired then REVOKED, so re-pairing warns once.
    var trust = PairingTrustStore()
    _ = trust.applyProvenPairing(peer, keyId: "k0")
    trust.revoke(deviceId: "B")
    let engine = makeEngine(for: local, peerDevice: peer, repository: nil, trust: trust, writeLock: NoopRepoWriteLock())

    async let w1 = engine.applyProvenPairingSerialized(peer, sessionId: "s1")
    async let w2 = engine.applyProvenPairingSerialized(peer, sessionId: "s2")
    let warnings = try await [w1, w2].compactMap { $0 }
    #expect(warnings.count == 1) // serialized ⇒ exactly one warning
    #expect(warnings.first == .revokedRepair)
    engine.stop()
  }

  /// Pairing-only mode (no repository): conflicts list is empty and an active sync is
  /// rejected rather than crashing.
  @Test func pairingOnlyEngineRejectsSyncAndHasNoConflicts() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("po-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let p = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("p"), repoId: "vault", deviceId: "P"), id: "P")
    let engine = makeEngine(for: p, peerDevice: nil, repository: nil, writeLock: NoopRepoWriteLock())

    let conflicts = try await engine.listConflicts()
    #expect(conflicts.isEmpty)
    await #expect(throws: (any Error).self) { _ = try await engine.sync(with: p.paired) }
    engine.stop()
  }

  /// SYNC-CLASS-2: a transport `advertiseFailed` reaches the engine's `onEvent` as `.advertiseFailed`,
  /// with the transport's message, or the engine's own sentence when it carries none.
  @Test func aTransportAdvertiseFailureReachesTheEngineEvent() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("af-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let p = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("p"), repoId: "vault", deviceId: "P"), id: "P")
    let events = EventBox()
    let engine = makeEngine(for: p, peerDevice: nil, repository: p.repo, events: events, writeLock: NoopRepoWriteLock())

    engine.transport.eventSink?(.advertiseFailed, nil, "No listener yet.")
    engine.transport.eventSink?(.advertiseFailed, nil, nil)
    #expect(events.advertiseFailedMessages() == ["No listener yet.", "Advertising this device for pairing failed."])
    engine.stop()
  }

  /// restart() rebuilds the transport from scratch (the iOS foreground re-arm) and the
  /// listener comes back up; ensureStarted() emits a transportStarted broadcast.
  @Test func engineRestartRebuildsListenerAndEmitsStarted() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("er-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let p = EnginePeer(repo: .initialized(at: tmp.appendingPathComponent("p"), repoId: "vault", deviceId: "P"), id: "P")
    let events = EventBox()
    let engine = makeEngine(for: p, peerDevice: nil, repository: p.repo, events: events, writeLock: NoopRepoWriteLock())

    try await engine.ensureStarted()
    #expect(engine.listeningPort != nil)
    await enginePoll(3) { events.sawTransportStarted() }
    #expect(events.sawTransportStarted())
    try await engine.restart()
    #expect(engine.listeningPort != nil)
    engine.stop()
  }
}

private final class ReadCounter: Sendable {
  private let reads = Mutex(0)
  func count() { reads.withLock { $0 += 1 } }
  var value: Int { reads.withLock { $0 } }
}

private final class TestClock: Sendable {
  private let date = Mutex(Date(timeIntervalSince1970: 1_000_000))
  func advance(_ seconds: TimeInterval) { date.withLock { $0 += seconds } }
  var now: Date { date.withLock { $0 } }
}

/// The cached paired-device list expires after its TTL, so a change another process made to
/// the trust store is seen within it.
@Test func lanPairedPeersCacheExpiresAfterItsTtl() {
  let reads = ReadCounter()
  let clock = TestClock()
  let cache = LanPairedPeersCache(ttl: 2, now: { clock.now }, read: { reads.count(); return [] })
  _ = cache.peers()
  clock.advance(1.9)
  _ = cache.peers()
  #expect(reads.value == 1)
  clock.advance(0.2)
  _ = cache.peers()
  #expect(reads.value == 2)
  cache.invalidate()
  _ = cache.peers()
  #expect(reads.value == 3)
}

/// SYNC-CROSS: the sync back a crossed sync promised reaches the engine's pull trigger, past the
/// guard `onHeadsChanged` has for a peer that drives (a host that drives syncs is told by event).
@Test func aSyncBackDueReachesTheEnginesPullTrigger() throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: tmp) }
  let peer = EnginePeer(repo: try .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let events = EventBox()
  let engine = makeEngine(for: peer, peerDevice: nil, repository: nil, events: events, writeLock: NoopRepoWriteLock())
  engine.transport.onSyncBackDue?("B")
  #expect(events.snapshot().contains { if case .headsChanged("B") = $0 { true } else { false } })
}
