import Crypto
import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineSyncCore

// Swift half of shared/contracts/sync-ended/vectors.json: the signing payload of SYNC_ENDED (the
// signed end of a peer's sync, `SyncPeerActivity`), its wire kind, and the rule that a notice is
// bound to its sender, recipient and nonce. A change to these bytes fails here, and the vectors
// are the spec for any other reader.

private struct SyncEndedVectors: Decodable {
  var kind: String
  var fromDeviceId: String
  var toDeviceId: String
  var refusals: Int
  var createdAt: String
  var expiresAt: String
  var nonce: Data
  var signingPayload: String

  static func load() throws -> SyncEndedVectors {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/sync-ended/vectors.json")
    return try JSONDecoder().decode(SyncEndedVectors.self, from: Data(contentsOf: url))
  }

  func message() throws -> SyncEnded {
    var message = SyncEnded(body: SyncEndedBody(refusals: refusals), fromDeviceId: fromDeviceId, toDeviceId: toDeviceId)
    message.createdAt = try #require(ISO8601DateFormatter().date(from: createdAt))
    message.expiresAt = try #require(ISO8601DateFormatter().date(from: expiresAt))
    message.nonce = nonce
    message.senderKeyId = fromDeviceId
    message.recipientKeyId = toDeviceId
    return message
  }
}

@Test func theSyncEndedKindAndSigningPayloadAreTheFixedText() throws {
  let v = try SyncEndedVectors.load()
  #expect(BluetoothSyncMessageKind.syncEnded.rawValue == v.kind)
  #expect(String(decoding: try v.message().signingPayload, as: UTF8.self) == v.signingPayload)
}

@Test func aSyncEndedNoticeVerifiesOnlyForItsSenderRecipientAndNonceUse() throws {
  let v = try SyncEndedVectors.load()
  let key = P256.Signing.PrivateKey()
  let signed = try SyncEnded.signed(SyncEndedBody(refusals: v.refusals), from: v.fromDeviceId, to: v.toDeviceId, with: key)
  let sender = PairedDevice(id: v.fromDeviceId, name: "Sender", publicKey: key.publicKey.rawRepresentation)
  let nonces = lanTestNonceStore()
  #expect(try signed.verifiedBody(from: sender, to: v.toDeviceId, nonceStore: nonces).refusals == v.refusals)
  #expect(throws: (any Error).self) { _ = try signed.verifiedBody(from: sender, to: v.toDeviceId, nonceStore: nonces) }
  #expect(throws: (any Error).self) { _ = try signed.verifiedBody(from: sender, to: "other", nonceStore: lanTestNonceStore()) }
  var forged = signed
  forged.body = SyncEndedBody(refusals: v.refusals + 1)
  #expect(throws: (any Error).self) { _ = try forged.verifiedBody(from: sender, to: v.toDeviceId, nonceStore: lanTestNonceStore()) }
}

@Test func aSyncEndedEnvelopeSurvivesTheWireCodecWithItsSignature() throws {
  let v = try SyncEndedVectors.load()
  let key = P256.Signing.PrivateKey()
  let signed = try SyncEnded.signed(SyncEndedBody(refusals: v.refusals), from: v.fromDeviceId, to: v.toDeviceId, with: key)
  let codec = BluetoothEnvelopeCodec()
  guard case .syncEnded(let decoded) = try codec.decode(try codec.encode(.syncEnded(signed))) else {
    Issue.record("expected a syncEnded envelope")
    return
  }
  #expect(decoded == signed)
  try decoded.validateSignature(publicKey: key.publicKey, from: v.fromDeviceId, to: v.toDeviceId)
}
