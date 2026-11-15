import Foundation
import Testing
@testable import PoutineSyncCore

// Swift half of shared/contracts/pairing-offer/vectors.json: the pairing locator (`pt`), the sealed
// pairing offer and its digest, the acceptance v3 signing payload and the signed heads that carry
// `pv`. A change to any of these bytes fails here, and the vectors are the spec for any other reader.

struct PairingOfferVectors: Decodable {
  struct Identity: Decodable {
    var deviceId: String
    var deviceName: String
    var pairingSessionId: String
    var nonce: String
    var publicKey: Data
    var syncKeyAgreementPublicKey: Data
  }

  struct Offer: Decodable {
    var identity: Identity
    var sealed: Data
    var digest: String
  }

  struct AcceptanceInput: Decodable {
    var pairingSessionId: String
    var acceptingDeviceId: String
    var acceptingDeviceName: String
    var acceptingPublicKey: Data
    var acceptingSyncKeyAgreementPublicKey: Data
    var acceptedDeviceId: String
    var acceptedDeviceName: String
    var acceptedPublicKey: Data
    var acceptedSyncKeyAgreementPublicKey: Data
    var tagBlob: Data
    var acceptedAtMs: Double
    var nonce: Data
  }

  struct Acceptance: Decodable {
    var input: AcceptanceInput
    var signingPayload: String
  }

  struct HeadsInput: Decodable {
    var repoId: String
    var vaultId: String
    var deviceId: String
    var deviceName: String
    var heads: [String: String]
    var createdAtMs: Double
    var nonce: Data
    var senderKeyId: String
    var recipientKeyId: String
    var platform: String
    var timeZone: String
  }

  struct Heads: Decodable {
    var input: HeadsInput
    var protocolVersion: String
    var signingPayload: String
  }

  var codeBody: String
  var code: String
  var pt: String
  var offer: Offer
  var acceptance: Acceptance
  var heads: Heads

  static func load() throws -> PairingOfferVectors {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/pairing-offer/vectors.json")
    return try JSONDecoder().decode(PairingOfferVectors.self, from: Data(contentsOf: url))
  }

  func identity() -> BluetoothPairingIdentity {
    BluetoothPairingIdentity(
      deviceId: offer.identity.deviceId, deviceName: offer.identity.deviceName,
      pairingSessionId: offer.identity.pairingSessionId, nonce: offer.identity.nonce,
      publicKey: offer.identity.publicKey, syncKeyAgreementPublicKey: offer.identity.syncKeyAgreementPublicKey
    )
  }

  func acceptanceMessage() -> BluetoothPairingAcceptance {
    let a = acceptance.input
    return BluetoothPairingAcceptance(
      pairingSessionId: a.pairingSessionId, acceptingDeviceId: a.acceptingDeviceId, acceptingDeviceName: a.acceptingDeviceName,
      acceptingPublicKey: a.acceptingPublicKey, acceptingSyncKeyAgreementPublicKey: a.acceptingSyncKeyAgreementPublicKey,
      acceptedDeviceId: a.acceptedDeviceId, acceptedDeviceName: a.acceptedDeviceName, acceptedPublicKey: a.acceptedPublicKey,
      acceptedSyncKeyAgreementPublicKey: a.acceptedSyncKeyAgreementPublicKey, sealedTagKey: a.tagBlob,
      locator: pt, offerDigest: offer.digest, acceptedAt: Date(timeIntervalSince1970: a.acceptedAtMs / 1000), nonce: a.nonce
    )
  }

  func headsMessage() -> SyncHeadSummary {
    let h = heads.input
    return SyncHeadSummary(
      repoId: h.repoId, deviceId: h.deviceId, deviceName: h.deviceName, heads: h.heads,
      createdAt: Date(timeIntervalSince1970: h.createdAtMs / 1000), nonce: h.nonce,
      senderKeyId: h.senderKeyId, recipientKeyId: h.recipientKeyId, vaultId: h.vaultId,
      platform: DevicePlatform(rawValue: h.platform) ?? .mac, timeZone: h.timeZone, protocolVersion: heads.protocolVersion
    )
  }
}

@Test func theVectorCodeIsTheSecretPlusItsCheckCharacters() throws {
  let v = try PairingOfferVectors.load()
  #expect(v.code == v.codeBody + PairingCode.checkCharacters(for: v.codeBody))
  #expect(try PairingCode.normalized(PairingCode.grouped(v.code).lowercased()) == v.code)
}

@Test func theLocatorForTheVectorCodeIsTheFixedToken() throws {
  let v = try PairingOfferVectors.load()
  #expect(PairingLocator.token(code: v.code) == v.pt)
  #expect(PairingLocator.token(code: PairingCode.grouped(v.code).lowercased()) == v.pt)
}

@Test func theSealedOfferAndItsDigestAreTheFixedBytes() throws {
  let v = try PairingOfferVectors.load()
  let sealed = try PairingOffer.seal(v.identity(), code: v.code)
  #expect(sealed == v.offer.sealed)
  #expect(PairingOffer.digest(sealed) == v.offer.digest)
  #expect(try PairingOffer.open(v.offer.sealed, code: v.code).deviceId == v.offer.identity.deviceId)
}

@Test func theAcceptanceV3SigningPayloadIsTheFixedText() throws {
  let v = try PairingOfferVectors.load()
  #expect(String(decoding: v.acceptanceMessage().signingPayload, as: UTF8.self) == v.acceptance.signingPayload)
}

@Test func theSignedHeadsCarryTheProtocolVersion() throws {
  let v = try PairingOfferVectors.load()
  #expect(String(decoding: v.headsMessage().signingPayload, as: UTF8.self) == v.heads.signingPayload)
  #expect(v.heads.protocolVersion == VaultFormatContract.lanProtocolVersion)
  var other = v.headsMessage()
  other.protocolVersion = "0"
  #expect(other.signingPayload != v.headsMessage().signingPayload)
}
