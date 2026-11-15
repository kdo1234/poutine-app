import Foundation
import Network
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

private struct StubHeadProvider: SyncHeadProvider {
  let summary: SyncHeadSummary
  func readLocalRefs() async throws -> SyncHeadSummary { summary }
}

private struct LoopbackIdentity {
  let id: String
  let name: String
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()

  var pairedDevice: PairedDevice {
    PairedDevice(
      id: id,
      name: name,
      publicKey: signing.publicKey.rawRepresentation,
      keyAgreementPublicKey: agreement.publicKey.rawRepresentation
    )
  }
}

/// End-to-end loopback: two transports exchange signed heads over real TCP on
/// 127.0.0.1. Exercises the active client, the passive server, length-prefixed
/// framing, the envelope codec, and P256 signature validation together.
/// A server transport listening on loopback (serving `serverHeads`) and a client pointed at
/// it, each knowing the other as the given trust record, without session security.
private func loopbackTransports(
  repoId: String, server: LoopbackIdentity, client: LoopbackIdentity, serverHeads: SyncHeadSummary,
  serverKnows clientRecord: PairedDevice, clientKnows serverRecord: PairedDevice, serverTagKeyGeneration: Int = 0, tmp: URL
) async throws -> (server: LanTcpSyncTransport, client: LanTcpSyncTransport, port: UInt16) {
  let serverTransport = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("server"),
    nonceStore: SyncNonceStore(fileURL: tmp.appendingPathComponent("server-nonces.json")),
    localRepoId: repoId,
    localDeviceId: server.id,
    headProvider: StubHeadProvider(summary: serverHeads),
    pairedPeerProvider: { id in id == clientRecord.id ? clientRecord : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { server.signing },
    keyAgreementPrivateKeyProvider: { server.agreement },
    tagKeyGenerationProvider: { serverTagKeyGeneration }
  )
  let port = try await serverTransport.startListener()
  let clientTransport = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("client"),
    nonceStore: SyncNonceStore(fileURL: tmp.appendingPathComponent("client-nonces.json")),
    localRepoId: repoId,
    localDeviceId: client.id,
    pairedPeerProvider: { id in id == serverRecord.id ? serverRecord : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { client.signing },
    keyAgreementPrivateKeyProvider: { client.agreement }
  )
  clientTransport.setEndpoint(host: "127.0.0.1", port: port, for: server.id)
  return (serverTransport, clientTransport, port)
}

@Test func lanTransportExchangesSignedHeadsOverLoopback() async throws {
  let repoId = "vault_loopback"
  let serverIdentity = LoopbackIdentity(id: "server", name: "Server")
  let clientIdentity = LoopbackIdentity(id: "client", name: "Client")
  let serverAsPeer = serverIdentity.pairedDevice
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let (server, client, port) = try await loopbackTransports(
    repoId: repoId, server: serverIdentity, client: clientIdentity,
    serverHeads: SyncHeadSummary(repoId: repoId, deviceId: "server", heads: ["main": "server_head_abc"]),
    serverKnows: clientIdentity.pairedDevice, clientKnows: serverAsPeer, tmp: tmp
  )
  #expect(port != 0)

  let localHeads = SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "client_head_xyz"])
  let remote = try await client.exchangeHeads(localHeads, with: serverAsPeer)

  #expect(remote.deviceId == "server")
  #expect(remote.repoId == repoId)
  #expect(remote.heads["main"] == "server_head_abc")
  // Each side records the other's envelope nonce in the store it was given, not in a store it
  // builds itself beside its bundle directory.
  #expect(FileManager.default.fileExists(atPath: tmp.appendingPathComponent("server-nonces.json").path))
  #expect(FileManager.default.fileExists(atPath: tmp.appendingPathComponent("client-nonces.json").path))
  #expect(!FileManager.default.fileExists(atPath: tmp.appendingPathComponent("lan-nonces.json").path))

  client.stop()
  server.stop()
  try? FileManager.default.removeItem(at: tmp)
}

/// Loopback TCP relay that records every byte crossing it in both directions,
/// so a test can assert what an on-path observer of the LAN would see.
private final class WireTap: Sendable {
  private struct State: Sendable {
    var captured = Data()
    var listener: NWListener?
  }

  private let state = Mutex(State())
  private let queue = DispatchQueue(label: "wire-tap")

  var bytes: Data { state.withLock { $0.captured } }

  func start(forwardingTo port: UInt16) async throws -> UInt16 {
    let listener = try NWListener(using: .tcp, on: .any)
    state.withLock { $0.listener = listener }
    listener.newConnectionHandler = { [weak self] inbound in
      guard let self else { return }
      guard let targetPort = NWEndpoint.Port(rawValue: port) else { return }
      let outbound = NWConnection(host: "127.0.0.1", port: targetPort, using: .tcp)
      inbound.start(queue: self.queue)
      outbound.start(queue: self.queue)
      self.pipe(from: inbound, to: outbound)
      self.pipe(from: outbound, to: inbound)
    }
    return try await withCheckedThrowingContinuation { continuation in
      listener.stateUpdateHandler = { update in
        if case .ready = update, let port = listener.port?.rawValue {
          listener.stateUpdateHandler = nil
          continuation.resume(returning: port)
        } else if case .failed(let error) = update {
          listener.stateUpdateHandler = nil
          continuation.resume(throwing: error)
        }
      }
      listener.start(queue: queue)
    }
  }

  private func pipe(from source: NWConnection, to destination: NWConnection) {
    source.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if let data, !data.isEmpty {
        self.state.withLock { $0.captured.append(data) }
        destination.send(content: data, completion: .contentProcessed { _ in })
      }
      if isComplete || error != nil {
        destination.cancel()
        return
      }
      self.pipe(from: source, to: destination)
    }
  }

  func stop() {
    let listener = state.withLock { $0.listener }
    listener?.cancel()
  }
}

/// Encrypted transport (S6 replacement for the two TLS-PSK tests that were
/// disabled on NWError -9816): with session security on, every sync frame is
/// sealed with ChaChaPoly under a per-pair, per-direction key derived from the
/// pairing key-agreement keys. The heads exchange still works end to end, and
/// an on-path observer sees neither the heads, the device's repo id, nor either
/// device's id (no sender id rides in the frame header).
@Test func lanTransportExchangesHeadsOverEncryptedFrames() async throws {
  let repoId = "vault_sealed_repo_marker"
  let serverIdentity = LoopbackIdentity(id: "server", name: "Server")
  let clientIdentity = LoopbackIdentity(id: "client", name: "Client")
  let serverHeads = SyncHeadSummary(repoId: repoId, deviceId: "server", heads: ["main": "server_head_secret_marker"])
  let serverAsPeer = serverIdentity.pairedDevice
  let clientAsPeer = clientIdentity.pairedDevice
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

  let server = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("server"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: "server",
    headProvider: StubHeadProvider(summary: serverHeads),
    pairedPeerProvider: { id in id == "client" ? clientAsPeer : nil },
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: .init(
      localAgreementPrivateKey: { serverIdentity.agreement },
      pairedPeers: { [clientAsPeer] }
    ),
    signingPrivateKeyProvider: { serverIdentity.signing },
    keyAgreementPrivateKeyProvider: { serverIdentity.agreement }
  )
  let serverPort = try await server.startListener()
  let tap = WireTap()
  let tapPort = try await tap.start(forwardingTo: serverPort)

  let client = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("client"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: "client",
    pairedPeerProvider: { id in id == "server" ? serverAsPeer : nil },
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: .init(
      localAgreementPrivateKey: { clientIdentity.agreement },
      pairedPeers: { [serverAsPeer] }
    ),
    signingPrivateKeyProvider: { clientIdentity.signing },
    keyAgreementPrivateKeyProvider: { clientIdentity.agreement }
  )
  client.setEndpoint(host: "127.0.0.1", port: tapPort, for: "server")

  let remote = try await client.exchangeHeads(
    SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "client_head_secret_marker"]),
    with: serverAsPeer
  )
  #expect(remote.deviceId == "server")
  #expect(remote.heads["main"] == "server_head_secret_marker")

  let wire = tap.bytes
  #expect(!wire.isEmpty, "the tap must have seen the session")
  for marker in ["server_head_secret_marker", "client_head_secret_marker", "vault_sealed_repo_marker", "\"heads\"", "server", "client"] {
    #expect(wire.range(of: Data(marker.utf8)) == nil, "\(marker) crossed the wire in cleartext")
  }

  client.stop(); server.stop(); tap.stop()
  try? FileManager.default.removeItem(at: tmp)
}

/// A dialer the listener has no pairing key for (not paired on the server
/// side) cannot open an encrypted session: the listener cannot derive the
/// frame key, drops the connection, and nothing is served.
@Test func lanEncryptedTransportRejectsUnpairedDialer() async throws {
  let repoId = "vault_sealed_reject"
  let serverSigning = P256.Signing.PrivateKey(); let serverAgreement = P256.KeyAgreement.PrivateKey()
  let clientSigning = P256.Signing.PrivateKey(); let clientAgreement = P256.KeyAgreement.PrivateKey()
  let serverAsPeer = PairedDevice(id: "server", name: "Server", publicKey: serverSigning.publicKey.rawRepresentation, keyAgreementPublicKey: serverAgreement.publicKey.rawRepresentation)
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

  let server = LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("server"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: "server",
    headProvider: StubHeadProvider(summary: SyncHeadSummary(repoId: repoId, deviceId: "server", heads: [:])),
    pairedPeerProvider: { _ in nil },
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: .init(
      localAgreementPrivateKey: { serverAgreement },
      pairedPeers: { [] } // server knows no peers → no frame key
    ),
    signingPrivateKeyProvider: { serverSigning },
    keyAgreementPrivateKeyProvider: { serverAgreement }
  )
  let port = try await server.startListener()

  let client = LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("client"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: "client",
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: .init(
      localAgreementPrivateKey: { clientAgreement },
      pairedPeers: { [serverAsPeer] }
    ),
    signingPrivateKeyProvider: { clientSigning },
    keyAgreementPrivateKeyProvider: { clientAgreement }
  )
  client.setEndpoint(host: "127.0.0.1", port: port, for: "server")

  var rejected = false
  do {
    _ = try await client.exchangeHeads(
      SyncHeadSummary(repoId: repoId, deviceId: "client", heads: [:]),
      with: serverAsPeer
    )
  } catch {
    rejected = true
  }
  #expect(rejected)

  client.stop(); server.stop()
  try? FileManager.default.removeItem(at: tmp)
}

private final class TagKeyBox<Value: Sendable>: Sendable {
  private let values = Mutex<[(String, Value)]>([])
  func record(_ deviceId: String, _ value: Value) { values.withLock { $0.append((deviceId, value)) } }
  var all: [(String, Value)] { values.withLock { $0 } }
}

/// A device that revoked a peer advertises under its next tag key generation. A peer still
/// paired learns that key from the signed heads exchange (sealed for it alone), the revoked
/// peer's old key no longer matches the tag, and an unchanged key is not re-reported. The dialer
/// learns its own key reached the peer (the peer answered those heads), so it drops that peer's
/// rotation hint. The answering side learns it when the dialer goes on after its answer (here
/// the dialer's next heads on that connection), never from its own answer alone.
@Test func headsExchangeHandsARotatedTagKeyToPeersStillPaired() async throws {
  let repoId = "vault_rotation"
  let serverIdentity = LoopbackIdentity(id: "server", name: "Server")
  let clientIdentity = LoopbackIdentity(id: "client", name: "Client")
  let oldServerKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: serverIdentity.agreement, generation: 0)
  let newServerKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: serverIdentity.agreement, generation: 1)
  var pinnedServerRecord = serverIdentity.pairedDevice
  pinnedServerRecord.tagKey = oldServerKey
  let serverAsPeer = pinnedServerRecord
  var pinnedClientRecord = clientIdentity.pairedDevice
  pinnedClientRecord.tagKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: clientIdentity.agreement, generation: 0)
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: tmp) }
  let (server, client, _) = try await loopbackTransports(
    repoId: repoId, server: serverIdentity, client: clientIdentity,
    serverHeads: SyncHeadSummary(repoId: repoId, deviceId: "server", heads: ["main": "s"]),
    serverKnows: pinnedClientRecord, clientKnows: serverAsPeer, serverTagKeyGeneration: 1, tmp: tmp
  )
  let serverLearned = TagKeyBox<Data>()
  server.onPeerTagKey = { serverLearned.record($0, $1) }
  let clientLearned = TagKeyBox<Data>()
  client.onPeerTagKey = { clientLearned.record($0, $1) }
  let serverDelivered = TagKeyBox<Int>()
  server.onTagKeyDelivered = { serverDelivered.record($0, $1) }
  let clientDelivered = TagKeyBox<Int>()
  client.onTagKeyDelivered = { clientDelivered.record($0, $1) }

  let clientHeads = SyncHeadSummary(repoId: repoId, deviceId: "client", heads: ["main": "c"])
  let remote = try await client.exchangeHeads(clientHeads, with: serverAsPeer)
  #expect(serverDelivered.all.isEmpty)
  var serverWithNewKey = serverAsPeer
  serverWithNewKey.tagKey = newServerKey
  _ = try await client.exchangeHeads(clientHeads, with: serverWithNewKey)
  client.stop()
  server.stop()

  let sealed = try #require(remote.sealedTagKey)
  #expect(sealed.range(of: newServerKey) == nil)
  #expect(clientLearned.all.map(\.0) == ["server"])
  #expect(clientLearned.all.map(\.1) == [newServerKey])
  #expect(serverLearned.all.isEmpty)
  #expect(clientDelivered.all.map(\.0) == ["server", "server"])
  #expect(clientDelivered.all.map(\.1) == [0, 0])
  #expect(serverDelivered.all.map(\.0) == ["client"])
  #expect(serverDelivered.all.map(\.1) == [1])
  let tag = try server.advertisementTxtRecord(deviceName: "Server")["tag"] ?? ""
  #expect(LanDiscoveryTag.match(tag, key: try #require(LanDiscoveryTag.key(newServerKey)), localVaultId: nil) != nil)
  #expect(LanDiscoveryTag.match(tag, key: try #require(LanDiscoveryTag.key(oldServerKey)), localVaultId: nil) == nil)
}
