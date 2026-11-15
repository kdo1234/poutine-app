import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// Rule (F2), PROD-2: LAN sync refuses CLEARTEXT sync frames on both
/// ends of a session. The listener never downgrades to cleartext for a peer that
/// opens without frame encryption, and a dialer never accepts a cleartext reply.
/// There is no override.
private struct CleartextStubHeads: SyncHeadProvider {
  let summary: SyncHeadSummary
  func readLocalRefs() async throws -> SyncHeadSummary { summary }
}

private func sealedServer(_ server: LanTestIdentity, client: LanTestIdentity, repoId: String, tmp: URL) -> LanTcpSyncTransport {
  LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("server"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: server.id,
    headProvider: CleartextStubHeads(summary: SyncHeadSummary(repoId: repoId, deviceId: server.id, heads: ["main": "server_head"])),
    pairedPeerProvider: { id in id == client.id ? client.paired : nil },
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: server.sessionSecurity(trusting: [client]),
    signingPrivateKeyProvider: { server.signing },
    keyAgreementPrivateKeyProvider: { server.agreement }
  )
}

/// A dialer built without frame encryption (a legacy build): it opens with a
/// cleartext sync frame.
private func legacyCleartextClient(_ client: LanTestIdentity, server: LanTestIdentity, repoId: String, tmp: URL) -> LanTcpSyncTransport {
  LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("client"),
    nonceStore: lanTestNonceStore(),
    localRepoId: repoId, localDeviceId: client.id,
    pairedPeerProvider: { id in id == server.id ? server.paired : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { client.signing },
    keyAgreementPrivateKeyProvider: { client.agreement }
  )
}

@Suite(.serialized) struct LanLegacyCleartextSuite {
  /// Listener side: a paired peer that opens with a cleartext sync frame is
  /// refused (connection dropped, nothing served) by default.
  @Test func lanListenerRefusesLegacyCleartextDialerByDefault() async throws {
    let repoId = "vault_cleartext_refused"
    let serverId = LanTestIdentity(id: "server"), clientId = LanTestIdentity(id: "client")
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("cleartext-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let server = sealedServer(serverId, client: clientId, repoId: repoId, tmp: tmp)
    let port = try await server.startListener()
    let client = legacyCleartextClient(clientId, server: serverId, repoId: repoId, tmp: tmp)
    client.setEndpoint(host: "127.0.0.1", port: port, for: serverId.id)
    defer { client.stop(); server.stop() }

    var served: SyncHeadSummary?
    do {
      served = try await client.exchangeHeads(SyncHeadSummary(repoId: repoId, deviceId: clientId.id, heads: [:]), with: serverId.paired)
    } catch {}
    #expect(served == nil, "a sealed listener must not serve a cleartext dialer (got heads \(served?.heads ?? [:]))")
  }

  /// Dialer and listener side: a sealed cipher never accepts a cleartext (non-pairing) frame.
  @Test func lanDialerRefusesCleartextReply() throws {
    let local = LanTestIdentity(id: "client"), peer = LanTestIdentity(id: "server")
    let security = local.sessionSecurity(trusting: [peer])
    let codec = SyncEnvelopeCodec()
    let reply = try codec.encode(.heads(SyncHeadSummary(repoId: "v", deviceId: peer.id, heads: [:])))
    let dialer = LanFrameCipher(localDeviceId: local.id, security: security, peerId: peer.id)
    #expect(throws: LanFrameSecurityError.cleartextRejected) {
      _ = try dialer.inbound(reply, decodeCleartext: { try codec.decode($0) })
    }
    let listener = LanFrameCipher(localDeviceId: local.id, security: security, peerId: nil)
    #expect(throws: LanFrameSecurityError.cleartextRejected) {
      _ = try listener.inbound(reply, decodeCleartext: { try codec.decode($0) })
    }
  }
}
