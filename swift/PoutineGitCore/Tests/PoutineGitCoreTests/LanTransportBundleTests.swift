import Foundation
import Network
import os
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore
import PoutineSyncTestSupport

private final class StubBundleProvider: SyncBundleProvider, Sendable {
  let headsValue: SyncHeadSummary
  let planValue: SyncBundlePlan
  let url: URL
  init(repoId: String, deviceId: String, plan: SyncBundlePlan, bytes: Data) {
    headsValue = SyncHeadSummary(repoId: repoId, deviceId: deviceId, heads: ["main": plan.headCommit])
    planValue = plan
    url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bundle")
    try? bytes.write(to: url)
  }
  func readLocalRefs() async throws -> SyncHeadSummary { headsValue }
  func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan { planValue }
  func createBundle(plan: SyncBundlePlan) async throws -> URL { url }
}

private final class DataBox: Sendable {
  private let value = Mutex<Data?>(nil)
  func set(_ data: Data) { value.withLock { $0 = data } }
  func get() -> Data? { value.withLock { $0 } }
}

/// A signing key that turns into a stranger's after `own` more uses once armed: the client signs
/// its own heads and manifest, then whatever comes after under a key the server never paired.
private final class KeySwitch: Sendable {
  private let own: P256.Signing.PrivateKey
  private let stranger = P256.Signing.PrivateKey()
  private let ownUsesLeft = Mutex<Int?>(nil)
  init(_ own: P256.Signing.PrivateKey) { self.own = own }
  func arm(ownUses: Int) { ownUsesLeft.withLock { $0 = ownUses } }
  func key() -> P256.Signing.PrivateKey {
    ownUsesLeft.withLock { left in
      guard let remaining = left else { return own }
      left = remaining - 1
      return remaining > 0 ? own : stranger
    }
  }
}

private struct Identity {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  func paired(id: String, name: String) -> PairedDevice {
    PairedDevice(id: id, name: name, publicKey: signing.publicKey.rawRepresentation, keyAgreementPublicKey: agreement.publicKey.rawRepresentation)
  }
}

private func makeLoopbackTransportPair(
  repoId: String,
  tmp: URL,
  server: Identity,
  client: Identity,
  serverId: String = "server",
  clientId: String = "client",
  serverConfiguration: LanTcpSyncTransport.Configuration = .init(),
  serverHeadProvider: SyncHeadProvider,
  serverBundleProvider: SyncBundleProvider? = nil,
  passiveBundleHandler: SyncPassiveBundleHandler? = nil,
  serverWriteLock: RepoWriteLocking,
  clientConfiguration: LanTcpSyncTransport.Configuration = .init(),
  clientSigningKey: (@Sendable () -> P256.Signing.PrivateKey)? = nil,
  serverSigningKey: (@Sendable () -> P256.Signing.PrivateKey)? = nil
) async throws -> (server: LanTcpSyncTransport, client: LanTcpSyncTransport, serverPeer: PairedDevice) {
  let serverSigning = server.signing
  let serverTransport = LanTcpSyncTransport(
    configuration: serverConfiguration,
    bundleDirectory: tmp.appendingPathComponent("s"),
    nonceStore: lanTestNonceStore(), localRepoId: repoId, localDeviceId: serverId,
    headProvider: serverHeadProvider, bundleProvider: serverBundleProvider,
    pairedPeerProvider: { id in id == clientId ? client.paired(id: clientId, name: "C") : nil },
    writeLock: serverWriteLock,
    passiveBundleHandler: passiveBundleHandler,
    signingPrivateKeyProvider: { serverSigningKey?() ?? serverSigning }, keyAgreementPrivateKeyProvider: { server.agreement }
  )
  let port = try await serverTransport.startListener()

  let clientTransport = bundleTestClient(
    tmp: tmp, repoId: repoId, server: server, client: client, serverId: serverId, clientId: clientId, configuration: clientConfiguration, signingKey: clientSigningKey
  )
  let serverPeer = server.paired(id: serverId, name: "S")
  clientTransport.setEndpoint(host: "127.0.0.1", port: port, for: serverId)
  return (serverTransport, clientTransport, serverPeer)
}

/// The client side of a bundle test: it knows only `server`, and stages in `tmp/c`. It signs
/// with `client`'s key unless `signingKey` says otherwise.
private func bundleTestClient(
  tmp: URL, repoId: String, server: Identity, client: Identity, serverId: String = "server", clientId: String = "client", configuration: LanTcpSyncTransport.Configuration = .init(),
  signingKey: (@Sendable () -> P256.Signing.PrivateKey)? = nil
) -> LanTcpSyncTransport {
  let clientSigning = client.signing
  return LanTcpSyncTransport(
    configuration: configuration,
    bundleDirectory: tmp.appendingPathComponent("c"),
    nonceStore: lanTestNonceStore(), localRepoId: repoId, localDeviceId: clientId,
    pairedPeerProvider: { id in id == serverId ? server.paired(id: serverId, name: "S") : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { signingKey?() ?? clientSigning }, keyAgreementPrivateKeyProvider: { client.agreement }
  )
}

@Test func syncNonceStoreRejectsReplayAndPersists() throws {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("nonces.json")
  let nonce = Data("a-fresh-nonce".utf8)
  let store = SyncNonceStore(fileURL: url)
  try store.record(nonce)
  #expect(throws: SyncProtocolError.replayedNonce) { try store.record(nonce) }

  // A new store loaded from the same file still rejects the replayed nonce.
  let reloaded = SyncNonceStore(fileURL: url)
  #expect(throws: SyncProtocolError.replayedNonce) { try reloaded.record(nonce) }
  try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
}

// N1: a store file that lists one nonce twice (two writers, a hand edit) loads with the latest
// time instead of trapping, and still rejects that nonce.
@Test func syncNonceStoreLoadsDuplicateEntriesWithoutTrapping() throws {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("nonces.json")
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  let nonce = Data("a-duplicated-nonce".utf8)
  let now = Date()
  let key = nonce.base64EncodedString()
  let older = UtcTimestamp.string(from: now.addingTimeInterval(-10))
  let newer = UtcTimestamp.string(from: now.addingTimeInterval(-1))
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(#"[{"nonce":"\#(key)","seenAt":"\#(older)"},{"nonce":"\#(key)","seenAt":"\#(newer)"}]"#.utf8).write(to: url)
  let store = SyncNonceStore(fileURL: url, now: now)
  #expect(store.count == 1)
  #expect(throws: SyncProtocolError.replayedNonce) { try store.record(nonce, now: now) }
}

// N1: a store that cannot write its file fails the record instead of dropping the nonce silently.
@Test func syncNonceStoreSurfacesAWriteFailure() throws {
  let blocker = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: blocker) }
  try Data("not a folder".utf8).write(to: blocker)
  let store = SyncNonceStore(fileURL: blocker.appendingPathComponent("nonces.json"))
  #expect(throws: (any Error).self) { try store.record(Data("a-fresh-nonce".utf8)) }
}

/// With `doneUnderAnotherKey` the server signs its manifest but not its done marker (S32b): the
/// client never takes the bundle.
@Test(arguments: [false, true])
func lanTransportReceivesBundleOverLoopback(doneUnderAnotherKey: Bool) async throws {
  let repoId = "vault_recv"
  let server = Identity(), client = Identity()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h1", commits: ["h1"])
  let bundleBytes = Data((0 ..< 5000).map { UInt8($0 % 256) })
  let provider = StubBundleProvider(repoId: repoId, deviceId: "server", plan: plan, bytes: bundleBytes)
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let signing = KeySwitch(server.signing)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: provider, serverBundleProvider: provider,
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(requestTimeoutSeconds: 5),
    serverSigningKey: { signing.key() }
  )

  _ = try await transports.client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"]), with: transports.serverPeer)
  guard !doneUnderAnotherKey else {
    signing.arm(ownUses: 1)
    await #expect(throws: SyncProtocolError.invalidSignature) {
      _ = try await transports.client.receiveBundle(for: plan, from: transports.serverPeer)
    }
    transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp)
    return
  }
  let url = try await transports.client.receiveBundle(for: plan, from: transports.serverPeer)
  let received = try Data(contentsOf: url)

  #expect(received == bundleBytes)
  // The served bundle is the server's to delete once read: a device that only serves pulls
  // (the non-owner of a connection) must not accumulate them.
  #expect(!FileManager.default.fileExists(atPath: provider.url.path), "the served bundle was left on disk")
  transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp)
}

/// S32b: the server serves only a bundle request its paired client signed. Here the heads
/// exchange is the client's own, and the request after it is signed with another key.
@Test func lanTransportServesOnlyABundleRequestThePairedClientSigned() async throws {
  let repoId = "vault_signed_request"
  let server = Identity(), client = Identity()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h1", commits: ["h1"])
  let provider = StubBundleProvider(repoId: repoId, deviceId: "server", plan: plan, bytes: Data(repeating: 7, count: 100))
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let signing = KeySwitch(client.signing)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: provider, serverBundleProvider: provider,
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(requestTimeoutSeconds: 5),
    clientSigningKey: { signing.key() }
  )

  _ = try await transports.client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"]), with: transports.serverPeer)
  signing.arm(ownUses: 0)
  await #expect(throws: (any Error).self) {
    _ = try await transports.client.receiveBundle(for: plan, from: transports.serverPeer)
  }

  // Never served: the server deletes a bundle once it has sent it.
  #expect(FileManager.default.fileExists(atPath: provider.url.path))
  transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp)
  try? FileManager.default.removeItem(at: provider.url)
}

/// SY6 / S32b: a request the server verified but does not serve (a head it no longer has, a base
/// its history does not hold) gets the server's signed refusal with its reason, never a dropped
/// connection, and the session goes on: the next request on it is served.
@Test(arguments: [
  (SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h0", commits: ["h0"]), SyncBundleRefusalReason.staleHead),
  (SyncBundlePlan(branch: "main", baseCommit: "gone", headCommit: "h1", commits: ["h1"]), SyncBundleRefusalReason.unknownBase),
])
func lanTransportAnswersARequestItDoesNotServeWithItsSignedReasonAndServesTheNext(refused: SyncBundlePlan, reason: SyncBundleRefusalReason) async throws {
  let repoId = "vault_refused_request"
  let server = Identity(), client = Identity()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h1", commits: ["h1"])
  let bundleBytes = Data("the whole history".utf8)
  let provider = StubBundleProvider(repoId: repoId, deviceId: "server", plan: plan, bytes: bundleBytes)
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: provider, serverBundleProvider: provider,
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(requestTimeoutSeconds: 5)
  )
  defer { transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp); try? FileManager.default.removeItem(at: provider.url) }

  _ = try await transports.client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"]), with: transports.serverPeer)
  do {
    _ = try await transports.client.receiveBundle(for: refused, from: transports.serverPeer)
    Issue.record("a request off the server's plan was served")
  } catch let error as SyncBundleRefused {
    #expect(error.reason == reason)
    #expect(error.deviceName == transports.serverPeer.displayName)
    #expect(SyncErrorDescription.describe(error).hasPrefix("\(transports.serverPeer.displayName) did not send its changes: "))
  }
  let url = try await transports.client.receiveBundle(for: plan, from: transports.serverPeer)
  #expect(try Data(contentsOf: url) == bundleBytes)
}

/// LAN-PULL-LOCK (SYNC-3): a writer holds the server's repo write lock and moves main to h2, a
/// head it rolls back to h1 before it lets go (a rejected resolution's resetMain). A pull the
/// server serves meanwhile, its heads and its bundle request, reads main only under that lock,
/// so the peer never gets h2: the heads say h1, and a request for h2 (a peer that read it
/// mid-write) is refused as stale. The writer holds on until the serve reads main or asks for
/// the lock, so without the lock the serve reads h2, every run. The serve's one wait is for the
/// writer already inside; the bundle is built after the lock is let go.
@Test(arguments: [false, true])
func aLanPullIsServedUnderTheWriteLockSoAHeadAWriterIsMovingNeverReachesThePeer(requestTheMovingHead: Bool) async throws {
  let repoId = "vault_pull_lock"
  let server = Identity(), client = Identity()
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let writer = MovingMainWriter(gatePath: tmp.appendingPathComponent("repo").path)
  let repository = MovingMainRepository(repoId: repoId, deviceId: "server", writer: writer)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: repository, serverBundleProvider: repository, serverWriteLock: writer,
    clientConfiguration: .init(requestTimeoutSeconds: 5)
  )
  defer { transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp) }
  let clientHeads = SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"])
  if requestTheMovingHead {
    _ = try await transports.client.exchangeHeads(clientHeads, with: transports.serverPeer)
  }
  await writer.hold(movedTo: "h2")

  guard requestTheMovingHead else {
    let heads = try await transports.client.exchangeHeads(clientHeads, with: transports.serverPeer)
    #expect(heads.heads["main"] == "h1", "the server sent the head its writer was moving")
    await writer.released()
    return
  }
  do {
    let url = try await transports.client.receiveBundle(for: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h2", commits: ["h2"]), from: transports.serverPeer)
    try? FileManager.default.removeItem(at: url)
    Issue.record("the server served the head its writer was moving")
  } catch let error as SyncBundleRefused {
    #expect(error.reason == .staleHead)
  }
  await writer.released()
  let url = try await transports.client.receiveBundle(for: SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h1", commits: ["h1"]), from: transports.serverPeer)
  #expect(try Data(contentsOf: url) == Data("h1".utf8))
  #expect(repository.bundles.map(\.head) == ["h1"])
  #expect(repository.bundles.allSatisfy { !$0.underLock }, "the server built the bundle while holding its write lock")
}

/// With `doneUnderAnotherKey` the client signs its manifest but not its done marker (S32b): the
/// server never applies the bundle.
@Test(arguments: [false, true])
func lanTransportSendsBundleOverLoopback(doneUnderAnotherKey: Bool) async throws {
  let repoId = "vault_send"
  let server = Identity(), client = Identity()
  let bundleBytes = Data("the git bundle payload".utf8)
  let received = DataBox()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h9", commits: ["h9"])
  let serverHeads = StubBundleProvider(repoId: repoId, deviceId: "server", plan: plan, bytes: Data())
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let signing = KeySwitch(client.signing)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: serverHeads,
    passiveBundleHandler: { url, _, _ in
      if let data = try? Data(contentsOf: url) { received.set(data) }
      return SyncResult(status: .complete)
    },
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(requestTimeoutSeconds: 5),
    clientSigningKey: { signing.key() }
  )
  let bundleURL = tmp.appendingPathComponent("out.bundle")
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  try bundleBytes.write(to: bundleURL)

  _ = try await transports.client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"]), with: transports.serverPeer)
  guard doneUnderAnotherKey else {
    try await transports.client.sendBundle(bundleURL, plan: plan, to: transports.serverPeer)
    #expect(received.get() == bundleBytes)
    transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp)
    return
  }
  signing.arm(ownUses: 1)
  await #expect(throws: (any Error).self) {
    try await transports.client.sendBundle(bundleURL, plan: plan, to: transports.serverPeer)
  }
  #expect(received.get() == nil)
  transports.client.stop(); transports.server.stop(); try? FileManager.default.removeItem(at: tmp)
}

/// 32h, 32j, S39: a device whose user kept its own history over the client's ("Keep this device's")
/// refuses the client's push at its manifest, with its signed reason, and takes no chunk of it
/// (the armed chunk fault must not fire). That is the declined head, a head that moved on when
/// every root the manifest names was already declined, and a manifest that names no roots when
/// that history was already declined. A moved head that names a new root is taken (the fault
/// fires on its first chunk): the merge asks about that history.
@Test(arguments: [
  (pushed: "declined-head", roots: ["client-root"], refused: true),
  (pushed: "moved-head", roots: ["client-root"], refused: true),
  (pushed: "moved-head", roots: ["new-root"], refused: false),
  (pushed: "moved-head", roots: [String](), refused: true),
])
func lanTransportRefusesAPushOfADeclinedHistoryAtItsManifest(pushed: String, roots: [String], refused: Bool) async throws {
  let repoId = "vault_declined"
  let server = Identity(), client = Identity()
  let received = DataBox()
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: tmp) }
  let vault = LanTestRepo.initialized(at: tmp.appendingPathComponent("server-vault"), repoId: repoId, deviceId: "server")
  _ = try UnrelatedHistories.ask(UnrelatedHistoryQuestion(
    id: "client", device: "client", deviceName: "C", localHead: "server-head", incomingHead: "declined-head",
    incomingRoots: ["client-root"], cause: .startedOver, askedAt: "2026-10-25T00:00:00Z"
  ), repoPath: vault.repoPath)
  try UnrelatedHistories.settle(id: "client", decision: .keepLocal, repoPath: vault.repoPath)
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: pushed, commits: [pushed], historyRoots: roots)
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client,
    serverHeadProvider: StubBundleProvider(repoId: repoId, deviceId: "server", plan: plan, bytes: Data()),
    serverBundleProvider: vault,
    passiveBundleHandler: { url, _, _ in
      if let data = try? Data(contentsOf: url) { received.set(data) }
      return SyncResult(status: .complete)
    },
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(chunkSize: 8, requestTimeoutSeconds: 5)
  )
  defer { transports.client.stop(); transports.server.stop() }
  let taken = SyncFaultInjector(.receivedBundleChunk)
  transports.server.faultInjector = taken
  let bundleURL = tmp.appendingPathComponent("out.bundle")
  try Data("a bundle of the declined history".utf8).write(to: bundleURL)

  _ = try await transports.client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": pushed]), with: transports.serverPeer)
  do {
    try await transports.client.sendBundle(bundleURL, plan: plan, to: transports.serverPeer)
    Issue.record("the push was delivered")
  } catch let error as SyncBundleRefused {
    #expect(refused, "\(error)")
    #expect(error.reason == .declinedHistory)
    #expect(error.errorDescription?.hasPrefix("S did not take this device's changes: its user kept its own history") == true, "\(error.errorDescription ?? "nil")")
  } catch {
    #expect(!refused, "\(error)")
  }
  #expect(received.get() == nil)
  #expect(taken.fired == (refused ? [] : [.receivedBundleChunk]), "a chunk of the declined push was taken")
}

@Test func lanTransportRejectsUnpairedPeerKey() async throws {
  let repoId = "vault_unpaired"
  let server = Identity(), client = Identity(), impostor = Identity()
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

  // Server's record for "client" carries the WRONG (impostor) signing key, so
  // the real client's signed heads must fail validation server-side.
  let serverT = LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 3),
    bundleDirectory: tmp.appendingPathComponent("s"),
    nonceStore: lanTestNonceStore(), localRepoId: repoId, localDeviceId: "server",
    headProvider: StubBundleProvider(repoId: repoId, deviceId: "server", plan: SyncBundlePlan(branch: "main", headCommit: "h", commits: ["h"]), bytes: Data()),
    pairedPeerProvider: { _ in
      PairedDevice(id: "client", name: "C", publicKey: impostor.signing.publicKey.rawRepresentation, keyAgreementPublicKey: impostor.agreement.publicKey.rawRepresentation)
    },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { server.signing }, keyAgreementPrivateKeyProvider: { server.agreement }
  )
  let port = try await serverT.startListener()

  let clientT = bundleTestClient(tmp: tmp, repoId: repoId, server: server, client: client, configuration: .init(requestTimeoutSeconds: 3))
  clientT.setEndpoint(host: "127.0.0.1", port: port, for: "server")

  await #expect(throws: (any Error).self) {
    _ = try await clientT.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c1"]), with: server.paired(id: "server", name: "S"))
  }
  clientT.stop(); serverT.stop(); try? FileManager.default.removeItem(at: tmp)
}

// Session-key pinning property (deterministic): frame keys are derived from
// the pair's key-agreement keys, so both ends of a real pair derive the SAME
// per-direction key, while any wrong peer key derives a DIFFERENT key and
// cannot open or forge frames. The loopback exercise lives in
// LanTransportLoopbackTests (lanTransportExchangesHeadsOverEncryptedFrames).
@Test func lanFrameKeysAreSymmetricPerDirectionAndRejectWrongPeer() throws {
  let a = P256.KeyAgreement.PrivateKey()
  let b = P256.KeyAgreement.PrivateKey()
  let wrong = P256.KeyAgreement.PrivateKey()

  // A→B as derived by A (sender) equals A→B as derived by B (receiver).
  let aSends = try LanFrameSecurity.directionKey(localAgreementPrivateKey: a, peerAgreementPublicKey: b.publicKey.rawRepresentation, from: "A", to: "B")
  let bReceives = try LanFrameSecurity.directionKey(localAgreementPrivateKey: b, peerAgreementPublicKey: a.publicKey.rawRepresentation, from: "A", to: "B")
  #expect(aSends == bReceives)
  // The two directions use different keys.
  let bSends = try LanFrameSecurity.directionKey(localAgreementPrivateKey: b, peerAgreementPublicKey: a.publicKey.rawRepresentation, from: "B", to: "A")
  #expect(aSends != bSends)

  // A mismatched/forged peer derives a different key → cannot join the session.
  let forged = try LanFrameSecurity.directionKey(localAgreementPrivateKey: a, peerAgreementPublicKey: wrong.publicKey.rawRepresentation, from: "A", to: "B")
  #expect(forged != bReceives)
}

/// No device id rides in a sealed frame (a stable id in the clear would track the device):
/// the listener finds its peer by which paired peer's key opens the first frame, refuses a
/// sender none of them opens, and a second device's frame on a bound session does not open.
@Test func lanSealedFramesCarryNoSenderIdAndTheListenerFindsItsPeerByKey() throws {
  let mac = LanTestIdentity(id: "listener_mac"), ipad = LanTestIdentity(id: "other_ipad")
  let iphone = LanTestIdentity(id: "dialer_iphone"), stranger = LanTestIdentity(id: "stranger_phone")
  let codec = SyncEnvelopeCodec()
  let envelope = SyncEnvelope.heads(SyncHeadSummary(repoId: "v", deviceId: "d", heads: [:]))
  let payload = try codec.encode(envelope)
  func firstFrame(from sender: LanTestIdentity) throws -> Data {
    try LanFrameCipher(localDeviceId: sender.id, security: sender.sessionSecurity(trusting: [mac]), peerId: mac.id)
      .outbound(payload, envelope: envelope)
  }
  func listener() -> LanFrameCipher {
    LanFrameCipher(localDeviceId: mac.id, security: mac.sessionSecurity(trusting: [ipad, iphone]), peerId: nil)
  }
  let frame = try firstFrame(from: iphone)
  #expect(frame.range(of: Data(iphone.id.utf8)) == nil)
  #expect(frame.range(of: Data(mac.id.utf8)) == nil)

  let bound = listener()
  #expect(try bound.inbound(frame, decodeCleartext: { try codec.decode($0) }) == envelope)
  #expect(bound.peerId == iphone.id)
  #expect(throws: LanFrameSecurityError.malformedFrame) {
    _ = try bound.inbound(try firstFrame(from: ipad), decodeCleartext: { try codec.decode($0) })
  }
  let refusing = listener()
  #expect(throws: LanFrameSecurityError.unknownPeer) {
    _ = try refusing.inbound(try firstFrame(from: stranger), decodeCleartext: { try codec.decode($0) })
  }
  #expect(refusing.peerId == nil)
}

/// A peer's final frame (a signed refusal) followed immediately by its close
/// must still be read: buffered frames are delivered before the close error.
@Test func frameChannelDeliversBufferedFramesBeforeTheCloseError() async throws {
  let channel = SyncFrameChannel()
  channel.deliver(.ping)
  channel.close()
  guard case .ping = try await channel.next(timeout: 1) else {
    Issue.record("expected the buffered frame")
    return
  }
  await #expect(throws: SyncProtocolError.self) { _ = try await channel.next(timeout: 1) }
}

/// SYNC-CROSS: a pair whose push the server records, and a bundle for the client to push.
private func crossedSyncPair(serverId: String, clientId: String, tmp: URL, serverConfiguration: LanTcpSyncTransport.Configuration = .init()) async throws
  -> (server: LanTcpSyncTransport, client: LanTcpSyncTransport, serverPeer: PairedDevice, clientPeer: PairedDevice, heads: SyncHeadSummary, plan: SyncBundlePlan, bundle: URL, received: DataBox) {
  let repoId = "vault_crossed"
  let server = Identity(), client = Identity()
  let received = DataBox()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "h9", commits: ["h9"])
  let transports = try await makeLoopbackTransportPair(
    repoId: repoId, tmp: tmp, server: server, client: client, serverId: serverId, clientId: clientId, serverConfiguration: serverConfiguration,
    serverHeadProvider: StubBundleProvider(repoId: repoId, deviceId: serverId, plan: plan, bytes: Data()),
    passiveBundleHandler: { url, _, _ in
      if let data = try? Data(contentsOf: url) { received.set(data) }
      return SyncResult(status: .complete)
    },
    serverWriteLock: NoopRepoWriteLock(),
    clientConfiguration: .init(requestTimeoutSeconds: 5)
  )
  let bundle = tmp.appendingPathComponent("out.bundle")
  try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
  try Data("pushed".utf8).write(to: bundle)
  let heads = SyncHeadSummary(repoId: repoId, deviceId: clientId, heads: ["main": "c1"])
  return (transports.server, transports.client, transports.serverPeer, client.paired(id: clientId, name: "C"), heads, plan, bundle, received)
}

/// SYNC-CROSS: while the smaller id's own sync with a peer runs, it refuses that peer's heads and
/// push at once, as a yield and not a failure, and syncs back once when its own sync ends.
@Test func crossedSyncsTheSmallerIdRefusesThePeersFramesAndSyncsBackOnce() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let pair = try await crossedSyncPair(serverId: "a-device", clientId: "z-device", tmp: tmp)
  defer { pair.client.stop(); pair.server.stop(); try? FileManager.default.removeItem(at: tmp) }
  let syncBacks = OSAllocatedUnfairLock<[String]>(initialState: [])
  pair.server.onSyncBackDue = { id in syncBacks.withLock { $0.append(id) } }

  _ = try await pair.client.exchangeHeads(pair.heads, with: pair.serverPeer) // nothing crossed yet
  pair.server.ownSyncStarted(with: pair.clientPeer)
  await #expect(throws: SyncProtocolError.peerDrivesSync) { try await pair.client.sendBundle(pair.bundle, plan: pair.plan, to: pair.serverPeer) }
  #expect(pair.received.get() == nil, "the refused push was applied")
  await #expect(throws: SyncProtocolError.peerDrivesSync) { _ = try await pair.client.exchangeHeads(pair.heads, with: pair.serverPeer) }
  #expect(syncBacks.withLock { $0.isEmpty }, "the sync back must wait for the own sync to end")
  pair.server.ownSyncEnded(with: pair.clientPeer)
  #expect(syncBacks.withLock { $0 } == ["z-device"])

  _ = try await pair.client.exchangeHeads(pair.heads, with: pair.serverPeer)
  try await pair.client.sendBundle(pair.bundle, plan: pair.plan, to: pair.serverPeer)
  #expect(pair.received.get() == Data("pushed".utf8))
  pair.server.ownSyncStarted(with: pair.clientPeer)
  pair.server.ownSyncEnded(with: pair.clientPeer)
  #expect(syncBacks.withLock { $0 } == ["z-device"], "an own sync nothing yielded to owes no sync back")
}

/// SYNC-CROSS: while the larger id's own sync with a peer runs, it answers that peer's heads and
/// holds its push until that sync ends, or until a bound below the peer's own wait for the answer.
@Test(arguments: [false, true])
func crossedSyncsTheLargerIdHoldsThePeersPushForItsOwnSync(ownSyncEnds: Bool) async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let pair = try await crossedSyncPair(
    serverId: "server", clientId: "client", tmp: tmp,
    serverConfiguration: .init(requestTimeoutSeconds: ownSyncEnds ? 30 : 0.3)
  )
  defer { pair.client.stop(); pair.server.stop(); try? FileManager.default.removeItem(at: tmp) }
  let (waiting, waitingStarted) = AsyncStream<Void>.makeStream()
  pair.server.eventSink = { kind, _, message in
    if case .progress = kind, message?.hasPrefix("A push waits") == true { waitingStarted.yield() }
  }
  let syncBacks = OSAllocatedUnfairLock<[String]>(initialState: [])
  pair.server.onSyncBackDue = { id in syncBacks.withLock { $0.append(id) } }

  pair.server.ownSyncStarted(with: pair.clientPeer)
  _ = try await pair.client.exchangeHeads(pair.heads, with: pair.serverPeer)
  let push = Task { try await pair.client.sendBundle(pair.bundle, plan: pair.plan, to: pair.serverPeer) }
  // Ends with the push too, so a push that never waited fails the expectation below, not hangs here.
  let pushEnded = Task { _ = try? await push.value; waitingStarted.finish() }
  _ = await waiting.first { _ in true }
  if ownSyncEnds {
    #expect(pair.received.get() == nil, "the push was applied while the own sync held the lock")
    pair.server.ownSyncEnded(with: pair.clientPeer)
  }
  try await push.value
  await pushEnded.value
  #expect(pair.received.get() == Data("pushed".utf8))
  #expect(syncBacks.withLock { $0.isEmpty })
}
