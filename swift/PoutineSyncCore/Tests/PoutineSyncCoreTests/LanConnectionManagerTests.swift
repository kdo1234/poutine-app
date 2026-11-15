import Foundation
import Network
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

private struct CMIdentity {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  func paired(_ id: String) -> PairedDevice {
    PairedDevice(id: id, name: id, publicKey: signing.publicKey.rawRepresentation, keyAgreementPublicKey: agreement.publicKey.rawRepresentation)
  }
}

private final class StringBox: Sendable {
  private let value = Mutex<String?>(nil)
  func set(_ s: String) { value.withLock { $0 = s } }
  func get() -> String? { value.withLock { $0 } }
}

/// Whether our path to the peer is down: while it is, the manager dials with parameters
/// no interface on this Mac satisfies (cellular), so each dial waits out its dial timeout
/// and fails, while the peer keeps listening on its endpoint.
private final class PathGate: Sendable {
  private let down = Mutex(true)
  func open() { down.withLock { $0 = false } }
  func parameters(_: String) -> NWParameters? {
    let isDown = down.withLock { $0 }
    guard isDown else { return nil }
    let unroutable = NWParameters.tcp
    unroutable.requiredInterfaceType = .cellular
    return unroutable
  }
}

/// The suite's manager configuration: the waits of the manager's own connections (dial, send,
/// the pong) and its dial backoff end on events (`LanWaitClock.eventsOnly`), so load cannot time
/// a pong or a dial out, and a backed-off loop dials again only when something wakes it.
/// The 1 s dial timeout is only the wall clock's: a dial to a dead endpoint fails on its first
/// `.waiting` under `.eventsOnly`.
private func eventsOnlyManagerConfiguration(pingIntervalSeconds: TimeInterval = 0.3, backoffSeconds: TimeInterval = 1) -> LanConnectionManager.Configuration {
  .init(pingIntervalSeconds: pingIntervalSeconds, initialBackoffSeconds: backoffSeconds, maxBackoffSeconds: backoffSeconds,
        dialTimeoutSeconds: 1, waitClock: .eventsOnly())
}

private struct CMHeadProvider: SyncHeadProvider {
  let summary: SyncHeadSummary
  func readLocalRefs() async throws -> SyncHeadSummary { summary }
}

private func makeLanTestServer(
  tmp: URL,
  localId: String,
  local: CMIdentity,
  pairedId: String,
  paired: CMIdentity
) -> LanTcpSyncTransport {
  let signing = local.signing
  let agreement = local.agreement
  let pairedDevice = paired.paired(pairedId)
  return LanTcpSyncTransport(
    configuration: .init(waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent(localId.lowercased()),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: localId,
    headProvider: CMHeadProvider(summary: SyncHeadSummary(repoId: "vault", deviceId: localId, heads: ["main": localId.lowercased()])),
    pairedPeerProvider: { id in id == pairedId ? pairedDevice : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { signing }, keyAgreementPrivateKeyProvider: { agreement }
  )
}

private func startManagedLanTestServer(
  tmp: URL,
  localId: String,
  local: CMIdentity,
  pairedId: String,
  paired: CMIdentity
) async throws -> (LanTcpSyncTransport, LanConnectionManager, UInt16) {
  let server = makeLanTestServer(tmp: tmp, localId: localId, local: local, pairedId: pairedId, paired: paired)
  let manager = LanConnectionManager(
    configuration: eventsOnlyManagerConfiguration(), localRepoId: "vault", localDeviceId: localId, signingPrivateKeyProvider: { local.signing })
  server.onInboundConnection = { conn, peerId in manager.registerInbound(conn, for: peerId) }
  server.onInboundConnectionClosed = { conn, peerId in manager.deregisterInbound(conn, for: peerId) }
  manager.start()
  let port = try await server.startListener()
  return (server, manager, port)
}

@Suite(.serialized) struct LanConnectionManagerSuite {

  @Test func managerMarksPeerReachableViaKeepalivePing() async throws {
    let a = CMIdentity(), b = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let serverB = makeLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)
    let port = try await serverB.startListener()

    let manager = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(),
      localRepoId: "vault", localDeviceId: "A",
      signingPrivateKeyProvider: { a.signing }
    )
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()

    await waitFor { manager.isReachable("B") }
    #expect(manager.isReachable("B"))

    manager.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func higherIdManagerDoesNotDialLowerIdPeer() async throws {
    // B1: with the lexicographic tie-breaker, the higher-id device ("C") must NOT
    // dial the lower-id peer ("A") — it relies on A's inbound connection instead.
    let a = CMIdentity(), c = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let serverA = makeLanTestServer(tmp: tmp, localId: "A", local: a, pairedId: "C", paired: c)
    let port = try await serverA.startListener()
    // The probe: a higher-id peer "D" that C does dial. Once C has dialed D, its loops have run
    // their first pass, so A's missing dial is a fact, not a guess about a window.
    let d = CMIdentity()
    let serverD = makeLanTestServer(tmp: tmp, localId: "D", local: d, pairedId: "C", paired: c)
    let portD = try await serverD.startListener()

    let manager = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(),
      localRepoId: "vault", localDeviceId: "C",
      signingPrivateKeyProvider: { c.signing }
    )
    #expect(manager.shouldDial("A") == false)
    #expect(manager.shouldDial("D") == true)
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "A")
    manager.setEndpoint(host: "127.0.0.1", port: portD, for: "D")
    manager.start()

    await waitFor { manager.isReachable("D") }
    #expect(manager.isReachable("A") == false)
    #expect(manager.reachablePeers() == ["D"])

    manager.stop(); serverA.stop(); serverD.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func transientInboundClosingKeepsReachabilityWhilePersistentRemains() async throws {
    // OD1 follow-up: a finished per-sync connection closing must NOT drop "connected"
    // while the persistent control connection is still registered.
    let id = CMIdentity()
    let manager = LanConnectionManager(localRepoId: "vault", localDeviceId: "Z", signingPrivateKeyProvider: { id.signing })
    manager.start()
    let q = DispatchQueue(label: "test")
    func dummyConn() -> LanPeerConnection {
      LanPeerConnection(connection: NWConnection(to: .hostPort(host: "127.0.0.1", port: 9), using: .tcp), maxFrameBytes: 4096, queue: q)
    }
    let persistent = dummyConn(); let transient = dummyConn()
    manager.registerInbound(persistent, for: "A")
    manager.registerInbound(transient, for: "A")
    #expect(manager.isReachable("A"))

    manager.deregisterInbound(transient, for: "A") // a sync finished
    #expect(manager.isReachable("A")) // still connected via persistent

    manager.deregisterInbound(persistent, for: "A")
    #expect(manager.isReachable("A") == false)
    manager.stop()
  }

  @Test func failedOutboundDialKeepsReachabilityWhenPeerHasInbound() async throws {
    // The Mac↔iPad case: we (lower-id "A") are the designated dialer but can't reach the
    // peer ("B") — its endpoint never accepts — yet the peer dialed US (inbound). A futile
    // outbound dial timing/erroring out must NOT flip the peer to "unreachable"; the live
    // inbound connection keeps it reachable. (Regression: the dial-failure path used to
    // clear reachability unconditionally, so the Mac showed a connected iPad as offline.)
    let id = CMIdentity(), peer = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    // "B" really accepts on 127.0.0.1: only the injected result makes the dial fail.
    let serverB = makeLanTestServer(tmp: tmp, localId: "B", local: peer, pairedId: "A", paired: id)
    let port = try await serverB.startListener()
    struct InjectedDialFailure: Error {}
    var configuration = eventsOnlyManagerConfiguration(backoffSeconds: 0.2)
    configuration.injectedDialFailure = { _ in InjectedDialFailure() } // the dial fails; no real socket
    let manager = LanConnectionManager(
      configuration: configuration,
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { id.signing })
    let q = DispatchQueue(label: "test")
    let inbound = LanPeerConnection(connection: NWConnection(to: .hostPort(host: "127.0.0.1", port: 9), using: .tcp), maxFrameBytes: 4096, queue: q)
    let diag = StringBox()
    manager.onDiagnostic = { msg in diag.set((diag.get() ?? "") + "|" + msg) }
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    // The event to wait for: the injected dial failed and the loop parked in its backoff.
    await waitFor("the loop for B to park in its backoff") { manager.backoffParkCount(for: "B") == 1 }
    #expect(manager.dialAttemptCount(for: "B") == 1)
    #expect(!manager.isReachable("B")) // no inbound yet: the failed dial clears reachability
    manager.registerInbound(inbound, for: "B") // the peer reached us
    manager.reconnectNow() // the loop wakes from its backoff and sees the live inbound
    #expect(manager.isReachable("B")) // reachable via the inbound connection, not the failed dial
    manager.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func higherIdTracksReachabilityViaInboundAndPushesHeadsChanged() async throws {
    // B2: A (lower) dials B (higher). B doesn't dial — it registers A's inbound
    // connection (reachability) and can push headsChanged back over it; A receives.
    let a = CMIdentity(), b = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let (serverB, managerB, port) = try await startManagedLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)

    let pushedToA = StringBox()
    let managerA = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing }
    )
    managerA.onHeadsChangedReceived = { peerId, _ in pushedToA.set(peerId) }
    managerA.peerSigningPublicKey = { id in id == "B" ? b.signing.publicKey.rawRepresentation : nil }
    managerA.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    managerA.start()
    await waitFor { managerA.isReachable("B") }

    // A announces itself (headsChanged) so B identifies + registers the inbound.
    await managerA.broadcastHeadsChanged(SyncHeadSummary(repoId: "vault", deviceId: "A", heads: ["main": "a1"]))
    await waitFor { managerB.isReachable("A") }
    #expect(managerB.isReachable("A")) // higher-id reachability via inbound

    // B pushes its local change over the inbound connection; A receives it.
    await managerB.broadcastHeadsChanged(SyncHeadSummary(repoId: "vault", deviceId: "B", heads: ["main": "b2"]))
    await waitFor { pushedToA.get() != nil }
    #expect(pushedToA.get() == "B")

    managerA.stop(); managerB.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func dialerIdentifiesItselfOnConnectSoPeerSeesItReachable() async throws {
    // OD1 fix: the dialer (A, lower) sends a signed headsChanged on connect, so the
    // peer (B, higher) identifies it and marks it reachable WITHOUT a manual push —
    // the keepalive ping alone is anonymous.
    let a = CMIdentity(), b = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let (serverB, managerB, port) = try await startManagedLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)

    let managerA = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing }
    )
    managerA.localHeadsProvider = { SyncHeadSummary(repoId: "vault", deviceId: "A", heads: ["main": "a1"]) }
    managerA.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    managerA.start()

    // No manual broadcast — B should learn A is reachable purely from the connect.
    await waitFor { managerB.isReachable("A") }
    #expect(managerB.isReachable("A"))

    managerA.stop(); managerB.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func managerBroadcastsHeadsChangedToPeer() async throws {
    let a = CMIdentity(), b = CMIdentity()
    let notified = StringBox()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let serverB = makeLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)
    serverB.onHeadsChanged = { deviceId in notified.set(deviceId) }
    let port = try await serverB.startListener()

    let manager = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(),
      localRepoId: "vault", localDeviceId: "A",
      signingPrivateKeyProvider: { a.signing }
    )
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    await waitFor { manager.isReachable("B") }

    await manager.broadcastHeadsChanged(SyncHeadSummary(repoId: "vault", deviceId: "A", heads: ["main": "a1"]))
    await waitFor { notified.get() != nil }
    #expect(notified.get() == "A")

    manager.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  // L1 (live connections): a dial loop that backed off after the peer went away must not
  // sit out the rest of its backoff once the peer is back — Bonjour rediscovery (a new
  // endpoint) and wake / network change (reconnectNow) dial at once. On the events clock a
  // backoff never ends on its own, so the peer becoming reachable proves the wake dialed; the
  // short backoff is what the wall clock would sleep out within the test.
  @Test func rediscoveryDialsImmediatelyInsteadOfWaitingOutBackoff() async throws {
    let a = CMIdentity(), b = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    // Port 9 (discard) is privileged, so no test run can listen there: the first endpoint
    // stays dead. A port bound and released here could be handed to a concurrent run.
    let deadPort: UInt16 = 9
    let manager = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(pingIntervalSeconds: 0.5, backoffSeconds: 0.2),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing }
    )
    let diag = StringBox()
    manager.onDiagnostic = { msg in diag.set((diag.get() ?? "") + "|" + msg) }
    manager.setEndpoint(host: "127.0.0.1", port: deadPort, for: "B")
    manager.start()
    // The first dial fails on its first .waiting (refused) and the loop backs off.
    await waitFor { diag.get()?.contains("Disconnected from B") == true }
    #expect(!manager.isReachable("B"))

    let serverB = makeLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)
    let port = try await serverB.startListener()
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    await waitFor { manager.isReachable("B") }
    #expect(manager.isReachable("B"), "\(diag.get() ?? "")")

    manager.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  @Test func reconnectNowWakesABackedOffDialLoop() async throws {
    let a = CMIdentity(), b = CMIdentity()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    // B keeps the port 0 picked for it the whole test: a port released and bound again
    // could be taken by a concurrent run in between ("Address already in use").
    let serverB = makeLanTestServer(tmp: tmp, localId: "B", local: b, pairedId: "A", paired: a)
    let port = try await serverB.startListener()
    let path = PathGate()
    let manager = LanConnectionManager(
      configuration: eventsOnlyManagerConfiguration(pingIntervalSeconds: 0.5, backoffSeconds: 0.2),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing }
    )
    manager.clientParametersForPeer = { path.parameters($0) }
    let diag = StringBox()
    manager.onDiagnostic = { msg in diag.set((diag.get() ?? "") + "|" + msg) }
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    // The first dial fails on its first .waiting (no path) and the loop backs off.
    await waitFor { diag.get()?.contains("Disconnected from B") == true && !manager.isReachable("B") }
    #expect(!manager.isReachable("B"))

    // The path comes back to the SAME endpoint (e.g. our Mac woke up): no rediscovery event.
    path.open()
    // The loop has failed its one dial and parked in its backoff; under .eventsOnly nothing but
    // reconnectNow ends that, so no second attempt exists before the wake.
    await waitFor("the loop for B to park in its backoff") { manager.backoffParkCount(for: "B") == 1 }
    #expect(manager.dialAttemptCount(for: "B") == 1, "parked — nothing redials on its own")
    #expect(!manager.isReachable("B"))
    manager.reconnectNow()
    await waitFor("a second dial attempt after reconnectNow") { manager.dialAttemptCount(for: "B") == 2 }
    #expect(manager.dialAttemptCount(for: "B") == 2, "one new attempt follows reconnectNow")
    await waitFor { manager.isReachable("B") }
    #expect(manager.isReachable("B"), "port \(port): \(diag.get() ?? "")")

    manager.stop(); serverB.stop(); try? FileManager.default.removeItem(at: tmp)
  }
}

// Multi-peer concurrency: peers connect/sync concurrently, but the on-disk
// SyncLock serializes the actual repo writes so two simultaneous syncs can't
// corrupt the vault — the second contends until the first releases.
@Test func syncLockSerializesConcurrentSyncWrites() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  let lockA = SyncLockManager(repoPath: tmp)
  let lockB = SyncLockManager(repoPath: tmp)

  let r1 = try await lockA.acquire(deviceId: "A")
  var firstAcquired = false; if case .acquired = r1 { firstAcquired = true }
  #expect(firstAcquired)

  // A second concurrent sync attempt is blocked while A holds the lock.
  let r2 = try await lockB.acquire(deviceId: "B")
  var secondBlocked = false; if case .alreadyLocked = r2 { secondBlocked = true }
  #expect(secondBlocked)

  // After A releases, B can proceed — writes ran one at a time.
  await lockA.release()
  let r3 = try await lockB.acquire(deviceId: "B")
  var acquiredAfterRelease = true; if case .alreadyLocked = r3 { acquiredAfterRelease = false }
  #expect(acquiredAfterRelease)

  await lockB.release()
  try? FileManager.default.removeItem(at: tmp)
}
