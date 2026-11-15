import Foundation
@testable import PoutineLanApple
@testable import PoutineSyncCore
import Testing

// Revoking or forgetting a trusted peer rotates this device's Bonjour tag key (PV5), and the
// rotated key reaches only the peers still paired, sealed for each one.

private func pairedStore() -> PairingTrustStore {
  var store = PairingTrustStore()
  for id in ["laptop", "phone"] {
    let signing = P256.Signing.PrivateKey()
    let agreement = P256.KeyAgreement.PrivateKey()
    store.pair(deviceId: id, publicKey: signing.publicKey.rawRepresentation, keyAgreementPublicKey: agreement.publicKey.rawRepresentation,
               tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: 0))
  }
  return store
}

@Test func revokingOrForgettingATrustedPeerRotatesTheTagKeyOnce() throws {
  var store = pairedStore()
  #expect(store.tagKeyGeneration == 0)
  store.revoke(deviceId: "laptop")
  #expect(store.tagKeyGeneration == 1)
  store.revoke(deviceId: "laptop")
  let changed1 = store.forget(deviceId: "laptop")
  #expect(changed1)
  #expect(store.tagKeyGeneration == 1) // already revoked: nothing new to hide from
  let changed2 = store.forget(deviceId: "phone")
  #expect(changed2)
  #expect(store.tagKeyGeneration == 2)
  let changed3 = store.forget(deviceId: "phone")
  #expect(!changed3)
  store.revoke(deviceId: "unknown")
  #expect(store.tagKeyGeneration == 2)

  let decoded = try JSONDecoder().decode(PairingTrustStore.self, from: JSONEncoder().encode(store))
  #expect(decoded.tagKeyGeneration == 2)
  var object = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(store)) as? [String: Any])
  object.removeValue(forKey: "tagKeyGeneration")
  #expect(throws: DecodingError.self) { try JSONDecoder().decode(PairingTrustStore.self, from: JSONSerialization.data(withJSONObject: object)) }
}

@Test func eachGenerationIsADifferentKeyAndTheOldOneStopsMatching() throws {
  let agreement = P256.KeyAgreement.PrivateKey()
  let old = LanDiscoveryTag.ownKey(agreementPrivateKey: agreement, generation: 0)
  let new = LanDiscoveryTag.ownKey(agreementPrivateKey: agreement, generation: 1)
  #expect(LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: 0) != LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: 1))
  let tag = LanDiscoveryTag.tag(key: new, vaultId: "vault_a")
  #expect(LanDiscoveryTag.match(tag, key: new, localVaultId: "vault_a") != nil)
  #expect(LanDiscoveryTag.match(tag, key: old, localVaultId: "vault_a") == nil)
}

@Test func aSealedTagKeyOpensOnlyForItsRecipientInItsDirection() throws {
  let sender = P256.KeyAgreement.PrivateKey()
  let recipient = P256.KeyAgreement.PrivateKey()
  let stranger = P256.KeyAgreement.PrivateKey()
  let tagKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: sender, generation: 3)
  let sealed = try LanDiscoveryTag.sealForPeer(tagKey, agreementPrivateKey: sender, peerAgreementPublicKey: recipient.publicKey.rawRepresentation,
                                              from: "mac", to: "phone")
  #expect(sealed.range(of: tagKey) == nil)
  let senderPublic = sender.publicKey.rawRepresentation
  #expect(LanDiscoveryTag.openFromPeer(sealed, agreementPrivateKey: recipient, peerAgreementPublicKey: senderPublic, from: "mac", to: "phone") == tagKey)
  // Reflected back as the recipient's own, or opened by anyone else: nothing.
  #expect(LanDiscoveryTag.openFromPeer(sealed, agreementPrivateKey: recipient, peerAgreementPublicKey: senderPublic, from: "phone", to: "mac") == nil)
  #expect(LanDiscoveryTag.openFromPeer(sealed, agreementPrivateKey: stranger, peerAgreementPublicKey: senderPublic, from: "mac", to: "phone") == nil)
  let short = try LanDiscoveryTag.sealForPeer(Data(tagKey.prefix(16)), agreementPrivateKey: sender,
                                             peerAgreementPublicKey: recipient.publicKey.rawRepresentation, from: "mac", to: "phone")
  #expect(LanDiscoveryTag.openFromPeer(short, agreementPrivateKey: recipient, peerAgreementPublicKey: senderPublic, from: "mac", to: "phone") == nil)
}

@Test func onlyAnActivePeersFullLengthChangedTagKeyIsRepinned() throws {
  var store = pairedStore()
  let fresh = LanDiscoveryTag.ownKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey(), generation: 1)
  let changed4 = store.updateTagKey(deviceId: "phone", to: fresh)
  #expect(changed4)
  #expect(store.devices["phone"]?.tagKey == fresh)
  let changed5 = store.updateTagKey(deviceId: "phone", to: fresh)
  #expect(!changed5)
  let changed6 = store.updateTagKey(deviceId: "phone", to: Data(fresh.prefix(16)))
  #expect(!changed6)
  store.revoke(deviceId: "laptop")
  let changed7 = store.updateTagKey(deviceId: "laptop", to: fresh)
  #expect(!changed7)
  let changed8 = store.updateTagKey(deviceId: "unknown", to: fresh)
  #expect(!changed8)
}

/// A peer needs a rotation hint from the revoke that rotated the key until it answers heads at
/// the new generation; pairing hands it the current key; a revoked or forgotten peer never does.
@Test func aStillPairedPeerNeedsARotationHintUntilItAnswersHeadsAtTheCurrentGeneration() throws {
  var store = pairedStore()
  #expect(store.tagKeyUndeliveredPeers(excluding: "mac").isEmpty)
  store.revoke(deviceId: "laptop")
  #expect(store.tagKeyUndeliveredPeers(excluding: "mac").map(\.id) == ["phone"])
  #expect(store.tagKeyUndeliveredPeers(excluding: "phone").isEmpty)
  let marked1 = store.markTagKeyDelivered(deviceId: "phone", generation: 0)
  #expect(!marked1)
  let marked2 = store.markTagKeyDelivered(deviceId: "laptop", generation: 1)
  #expect(!marked2)
  let marked3 = store.markTagKeyDelivered(deviceId: "phone", generation: 1)
  #expect(marked3)
  #expect(store.tagKeyUndeliveredPeers(excluding: "mac").isEmpty)
  #expect(store.tagKeyDelivered["laptop"] == nil)

  let decoded = try JSONDecoder().decode(PairingTrustStore.self, from: JSONEncoder().encode(store))
  #expect(decoded.tagKeyDelivered == ["phone": 1])
  var object = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(store)) as? [String: Any])
  object.removeValue(forKey: "tagKeyDelivered")
  #expect(throws: DecodingError.self) { try JSONDecoder().decode(PairingTrustStore.self, from: JSONSerialization.data(withJSONObject: object)) }
  _ = store.forget(deviceId: "phone")
  #expect(store.tagKeyDelivered.isEmpty)
}

/// A hint recognises only under its pair's key, in its direction, in a neighbouring epoch.
@Test func aRotationHintMatchesOnlyItsPairInItsDirection() throws {
  let mac = P256.KeyAgreement.PrivateKey()
  let phone = P256.KeyAgreement.PrivateKey()
  let stranger = P256.KeyAgreement.PrivateKey()
  let now = Date(timeIntervalSince1970: 1_800_000_000)
  let advertised = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: phone, peerAgreementPublicKey: mac.publicKey.rawRepresentation, from: "phone", to: "mac")
  let other = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: phone, peerAgreementPublicKey: stranger.publicKey.rawRepresentation, from: "phone", to: "tablet")
  let encoded = try #require(LanDiscoveryTag.encodeRotationHints([LanDiscoveryTag.rotationHint(key: other, vaultId: "v", at: now), LanDiscoveryTag.rotationHint(key: advertised, vaultId: "v", at: now)]))
  let macView = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: mac, peerAgreementPublicKey: phone.publicKey.rawRepresentation, from: "phone", to: "mac")
  #expect(LanDiscoveryTag.matchRotationHint(encoded, key: macView, localVaultId: "v", at: now)?.servesVault == true)
  #expect(LanDiscoveryTag.matchRotationHint(encoded, key: macView, localVaultId: "v", at: now.addingTimeInterval(LanDiscoveryTag.epochSeconds)) != nil)
  #expect(LanDiscoveryTag.matchRotationHint(encoded, key: macView, localVaultId: "v", at: now.addingTimeInterval(3 * LanDiscoveryTag.epochSeconds)) == nil)
  let reversed = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: mac, peerAgreementPublicKey: phone.publicKey.rawRepresentation, from: "mac", to: "phone")
  #expect(LanDiscoveryTag.matchRotationHint(encoded, key: reversed, localVaultId: "v", at: now) == nil)
  let strangerView = try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: stranger, peerAgreementPublicKey: phone.publicKey.rawRepresentation, from: "phone", to: "mac")
  #expect(LanDiscoveryTag.matchRotationHint(encoded, key: strangerView, localVaultId: "v", at: now) == nil)
  #expect(LanDiscoveryTag.encodeRotationHints([]) == nil)
  let many = (0 ..< 20).map { _ in LanDiscoveryTag.rotationHint(key: SymmetricKey(size: .bits256), vaultId: nil, at: now) }
  #expect(try #require(LanDiscoveryTag.encodeRotationHints(many)).count + 3 <= 255)
}

/// The Bonjour instance rotates with the tag every epoch: a peer whose new instance shows a
/// few seconds after its old one went away (slow re-registration) is not reported lost and
/// found again, while a peer that really left mid-epoch is reported after the base grace.
@Test(arguments: [
  // (seconds after an epoch boundary the old instance went, seconds until the new one shows, reported lost)
  (2.0, 5.0, false), (2.0, 15.0, false), (-10.0, 8.0, false), (2.0, nil as Double?, true),
  (400.0, 2.0, false), (400.0, 5.0, true), (400.0, nil as Double?, true),
])
func lanRemovalNearATagRotationWaitsForTheReplacement(sinceBoundary: Double, replacementAfter: Double?, reportedLost: Bool) {
  let boundary = LanDiscoveryTag.nextRotation(after: Date(timeIntervalSince1970: 1_000_000_000))
  let removedAt = boundary.addingTimeInterval(sinceBoundary)
  let grace = LanRemovalGrace.seconds(removedAt: removedAt, base: 3)
  let removed = LanDiscovery.Advertisement(deviceId: "mac", deviceName: "Mac", protocolVersion: "5", servesThisVault: true)
  let liveAtGraceEnd = replacementAfter.map { $0 <= grace ? [removed] : [] } ?? []
  #expect(!LanRemovalGrace.isReplaced(removed, among: liveAtGraceEnd) == reportedLost)
}

/// Another vault's instance of the same device does not stand in for this vault's.
@Test func lanRemovalIsReplacedOnlyByTheSameVaultsInstance() {
  let removed = LanDiscovery.Advertisement(deviceId: "mac", deviceName: "Mac", protocolVersion: "5", servesThisVault: true)
  var otherVault = removed
  otherVault.servesThisVault = false
  #expect(!LanRemovalGrace.isReplaced(removed, among: [otherVault]))
  #expect(LanRemovalGrace.isReplaced(removed, among: [otherVault, removed]))
}
