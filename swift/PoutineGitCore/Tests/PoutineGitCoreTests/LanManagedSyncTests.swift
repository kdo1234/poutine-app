import Foundation
import Network
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

/// Stage 2 Phase C: a sync runs over the connection manager's persistent socket
/// (reuse), multiplexed with keepalive, with clean failure + reconnect.
private struct MSPeer: LanTestPeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
}

private final class ConnBox: Sendable {
  private let value = Mutex<SyncWireConnection?>(nil)
  func set(_ c: SyncWireConnection?) { value.withLock { $0 = c } }
  func get() -> SyncWireConnection? { value.withLock { $0 } }
}

private final class StrBox: Sendable {
  private let value = Mutex<String?>(nil)
  func set(_ s: String?) { value.withLock { $0 = s } }
  func get() -> String? { value.withLock { $0 } }
}

private actor OverlapCounter {
  private var current = 0
  private(set) var maxConcurrent = 0
  func enter() { current += 1; maxConcurrent = max(maxConcurrent, current) }
  func leave() { current -= 1 }
}

/// Run one active sync from `active` (lower id, dials) to `passive`, over the
/// connection manager's persistent socket. Returns (result, active transport,
/// active manager) so tests can assert on reuse/reconnect.
private func runManagedSync(active: MSPeer, passive: MSPeer, tmp: URL,
                            pingInterval: TimeInterval = 5, encrypted: Bool = false)
  async throws -> (SyncResult, LanTcpSyncTransport, LanConnectionManager) {
  func security(for local: MSPeer, other: MSPeer) -> LanTcpSyncTransport.SessionSecurity? {
    guard encrypted else { return nil }
    let otherPaired = other.paired
    return .init(localAgreementPrivateKey: { local.agreement }, pairedPeers: { [otherPaired] })
  }
  let passiveTransport = makePassiveLanTransport(passive, otherId: active.id, otherPaired: active.paired, tmp: tmp,
                                                 sessionSecurity: security(for: passive, other: active), waitClock: .eventsOnly())
  let port = try await passiveTransport.startListener()

  let manager = LanConnectionManager(
    configuration: .init(pingIntervalSeconds: pingInterval, pongTimeoutSeconds: 2, waitClock: .eventsOnly()),
    localRepoId: "vault", localDeviceId: active.id, signingPrivateKeyProvider: { active.signing })
  manager.frameSecurity = security(for: active, other: passive)
  manager.setEndpoint(host: "127.0.0.1", port: port, for: passive.id)
  manager.start()
  await waitFor { manager.isReachable(passive.id) }

  let box = ConnBox()
  let activeTransport = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("\(active.id)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: active.id,
    headProvider: active.repo, bundleProvider: active.repo,
    pairedPeerProvider: { id in id == passive.id ? passive.paired : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { active.signing }, keyAgreementPrivateKeyProvider: { active.agreement })
  activeTransport.leasedConnectionProvider = { id in id == passive.id ? box.get() : nil }

  let coordinator = SyncCoordinator(
    repository: active.repo, transport: activeTransport,
    draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
    state: PersistentSyncState(repoId: "vault", deviceId: active.id),
    writeSection: NoopRepoWriteLock())

  let result = try await manager.withConnection(passive.id) { conn -> SyncResult in
    box.set(conn)
    defer { box.set(nil) }
    return await coordinator.syncWithDevice(passive.paired)
  }
  // Keep the transports/manager alive for post-sync assertions; caller stops them.
  manager.stop(); passiveTransport.stop()
  return (result, activeTransport, manager)
}

@Suite(.serialized) struct LanManagedSyncSuite {

  // C1 + C4: a managed sync converges AND reuses the persistent socket — the
  // active transport never opens its own outbound connection.
  @Test func managedSyncReusesConnectionAndConverges() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ms-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "A\n")

    let (result, activeTransport, _) = try await runManagedSync(active: a, passive: b, tmp: tmp)
    #expect(result.status == .complete)
    #expect(b.repo.fileContents("a.txt") == "A\n")
    #expect(activeTransport.activeOutboundConnectionCount == 0) // reused, never self-opened
    try? FileManager.default.removeItem(at: tmp)
  }

  // S6: the managed (persistent-socket) path with session encryption on both
  // ends — manager dial + transport listener seal every frame and still converge.
  @Test func managedSyncConvergesOverEncryptedFrames() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ms-enc-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "A\n")
    b.repo.writeFile("b.txt", "B\n")

    let (result, activeTransport, _) = try await runManagedSync(active: a, passive: b, tmp: tmp, encrypted: true)
    #expect(result.status == .complete, "\(result.message ?? "nil")")
    #expect(b.repo.fileContents("a.txt") == "A\n")
    #expect(a.repo.fileContents("b.txt") == "B\n")
    #expect(activeTransport.activeOutboundConnectionCount == 0)
    try? FileManager.default.removeItem(at: tmp)
  }

  // C4: an UPDATE to an existing object propagates over the persistent socket.
  @Test func managedSyncPropagatesUpdate() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("msu-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("shared.txt", "v1\n")
    _ = try await runManagedSync(active: a, passive: b, tmp: tmp)
    #expect(b.repo.fileContents("shared.txt") == "v1\n")
    a.repo.writeFile("shared.txt", "v2\n")
    let (result, _, _) = try await runManagedSync(active: a, passive: b, tmp: tmp)
    #expect(result.status == .complete)
    #expect(b.repo.fileContents("shared.txt") == "v2\n")
    try? FileManager.default.removeItem(at: tmp)
  }

  // C2: keepalive pings interleave with the sync on the same socket — frequent
  // pings must not corrupt the sync framing.
  @Test func managedSyncWithFrequentPingsDoesNotCorrupt() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("msp-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "A\n"); b.repo.writeFile("b.txt", "B\n")
    let (result, _, _) = try await runManagedSync(active: a, passive: b, tmp: tmp, pingInterval: 0.2)
    #expect(result.status == .complete)
    #expect(b.repo.fileContents("a.txt") == "A\n")
    try? FileManager.default.removeItem(at: tmp)
  }

  // C3 (reconnect): the manager flips reachable false when the peer's listener
  // drops, and reconnects (true again) when it returns.
  @Test func managerReconnectsAfterListenerDrops() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("rc-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    var passive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let port = try await passive.startListener()

    let manager = LanConnectionManager(
      configuration: .init(pingIntervalSeconds: 0.3, pongTimeoutSeconds: 1, initialBackoffSeconds: 0.3, maxBackoffSeconds: 1, waitClock: .eventsOnly()),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing })
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    await waitFor { manager.isReachable("B") }
    #expect(manager.isReachable("B"))

    passive.stop() // drop the peer
    await waitFor { !manager.isReachable("B") }
    #expect(manager.isReachable("B") == false)

    // Peer returns (discovery re-resolves a fresh endpoint) → the manager
    // reconnects on the next maintenance cycle.
    passive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let newPort = try await passive.startListener()
    manager.setEndpoint(host: "127.0.0.1", port: newPort, for: "B")
    await waitFor { manager.isReachable("B") }
    #expect(manager.isReachable("B"))

    manager.stop(); passive.stop(); try? FileManager.default.removeItem(at: tmp)
  }

  // Concurrent syncs over one connection must NOT overlap (overlap corrupts the
  // frame stream → "invalid envelope"). withConnection serializes per peer.
  @Test func concurrentLeasesSerializePerPeer() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("lease-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let passive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let port = try await passive.startListener()
    let manager = LanConnectionManager(
      configuration: .init(pingIntervalSeconds: 5, pongTimeoutSeconds: 2, waitClock: .eventsOnly()),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing })
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    await waitFor { manager.isReachable("B") }

    let counter = OverlapCounter()
    async let r1: Void = manager.withConnection("B") { _ in await counter.enter(); try? await Task.sleep(nanoseconds: 200_000_000); await counter.leave() }
    async let r2: Void = manager.withConnection("B") { _ in await counter.enter(); try? await Task.sleep(nanoseconds: 200_000_000); await counter.leave() }
    _ = try await (r1, r2)
    #expect(await counter.maxConcurrent == 1) // never two leases at once

    manager.stop(); passive.stop()
  }

  // C3 (clean failure): a leased connection's reads fail cleanly (no hang) once
  // the manager tears the connection down.
  @Test func leasedConnectionFailsCleanlyWhenManagerStops() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("cf-\(UUID().uuidString)")
    let a = MSPeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = MSPeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let passive = makePassiveLanTransport(b, otherId: "A", otherPaired: a.paired, tmp: tmp, waitClock: .eventsOnly())
    let port = try await passive.startListener()
    let manager = LanConnectionManager(
      configuration: .init(pingIntervalSeconds: 1, pongTimeoutSeconds: 2, waitClock: .eventsOnly()),
      localRepoId: "vault", localDeviceId: "A", signingPrivateKeyProvider: { a.signing })
    manager.setEndpoint(host: "127.0.0.1", port: port, for: "B")
    manager.start()
    await waitFor { manager.isReachable("B") }

    var threw = false
    do {
      _ = try await manager.withConnection("B") { conn in
        manager.stop() // tears down the connection + lease channel mid-lease
        _ = try await conn.next(timeout: 3) // must throw promptly, not hang
      }
    } catch { threw = true }
    #expect(threw)
    passive.stop(); try? FileManager.default.removeItem(at: tmp)
  }
}
