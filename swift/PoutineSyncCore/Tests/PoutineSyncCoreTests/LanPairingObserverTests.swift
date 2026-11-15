import Crypto
import Foundation
import Network
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore
import Testing

// Attacker-style tests for the pairing advertisement (docs/mobile-ios-architecture.md, "Pairing
// advertisement: no keys, no identity"): an observer on the network sees every TXT record a
// device publishes, and a revoked peer still holds an old tag key.

private struct Device {
  let id: String
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
}

private func makeTransport(_ device: Device, generation: Int = 0, hintPeers: [PairedDevice] = []) -> LanTcpSyncTransport {
  LanTcpSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("lan-observer-\(UUID().uuidString)"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localVaultId: "vault_abc", localDeviceId: device.id,
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { device.signing }, keyAgreementPrivateKeyProvider: { device.agreement },
    tagKeyGenerationProvider: { generation },
    rotationHintPeersProvider: { hintPeers }
  )
}

private func trusted(_ device: Device, generation: Int = 0) -> PairedDevice {
  PairedDevice(id: device.id, name: device.id, publicKey: device.signing.publicKey.rawRepresentation,
               keyAgreementPublicKey: device.agreement.publicKey.rawRepresentation,
               tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: device.agreement, generation: generation))
}

private func observe(_ txt: [String: String]) throws -> LanDiscovery.RawAdvertisement {
  try #require(LanDiscovery.parseTxt(NWTXTRecord(txt)))
}

@Suite(.serialized)
struct LanPairingObserverSuite {
  /// Two pairing sessions of one device show nothing in common to an observer: no id, name or
  /// key, and a different locator each time; the observer's own guesses (a code that is not the
  /// shown one, a key built from public values) do not produce the locator or the tag.
  @Test func twoPairingAdvertisementsOfOneDeviceAreUnlinkableWithoutTheCode() throws {
    let mac = Device(id: "mac_alex")
    let transport = makeTransport(mac)
    transport.localPairingDeviceName = "Alex's Mac"
    var seen: [[String: String]] = []
    var codes: [String] = []
    for _ in 0 ..< 2 {
      let identity = try transport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
      seen.append(try transport.advertisementTxtRecord(deviceName: "Alex's Mac"))
      codes.append(try #require(identity.pairingCode))
      transport.stopPairing()
    }
    let secretData = [mac.signing.publicKey.rawRepresentation, mac.agreement.publicKey.rawRepresentation,
                      mac.agreement.rawRepresentation, mac.signing.rawRepresentation]
    let secrets = [mac.id, "Alex"] + secretData.flatMap { [$0.base64EncodedString(), $0.map { String(format: "%02x", $0) }.joined()] }
    for record in seen {
      #expect(Set(record.keys) == ["pv", "tag", "pt"])
      for value in record.values { for secret in secrets { #expect(!value.contains(secret)) } }
    }
    #expect(seen[0]["pt"] != seen[1]["pt"])
    // Without a code the observer cannot compute either locator; each is the one its own code makes.
    #expect(PairingLocator.token(code: PairingCode.generate()) != seen[0]["pt"])
    #expect(seen[0]["pt"] == PairingLocator.token(code: codes[0]))
    #expect(seen[1]["pt"] == PairingLocator.token(code: codes[1]))
    #expect(seen[0]["pt"] != PairingLocator.token(code: codes[1]))
    // The tag half is not linkable by a key built from what was published either.
    let tag = try #require(seen[0]["tag"])
    let publicGuess = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: mac.agreement.publicKey.rawRepresentation),
                                             salt: Data("poutine.lan.tag.v2".utf8), info: Data("tag|0".utf8), outputByteCount: LanDiscoveryTag.keyByteCount)
    #expect(LanDiscoveryTag.match(tag, key: publicGuess, localVaultId: nil) == nil)
  }

  /// The same device's tags differ from epoch to epoch (unlinkable without the tag key) and
  /// only the holder of the key recognises both.
  @Test func tagsOfOneDeviceAcrossEpochsAreUnlinkableWithoutTheKey() throws {
    let mac = Device(id: "mac_alex")
    let transport = makeTransport(mac)
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let first = try observe(try transport.advertisementTxtRecord(deviceName: "Mac", at: now))
    let second = try observe(try transport.advertisementTxtRecord(deviceName: "Mac", at: now.addingTimeInterval(3 * LanDiscoveryTag.epochSeconds)))
    #expect(first.tag != second.tag)
    let peer = trusted(mac)
    #expect(LanDiscovery.recognise(first, candidates: [peer], localVaultId: "vault_abc", at: now)?.deviceId == mac.id)
    let stranger = PairedDevice(id: "stranger", name: "x", tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey(), generation: 0))
    #expect(LanDiscovery.recognise(first, candidates: [stranger], localVaultId: "vault_abc", at: now) == nil)
    #expect(LanDiscovery.recognise(second, candidates: [stranger], localVaultId: "vault_abc", at: now.addingTimeInterval(3 * LanDiscoveryTag.epochSeconds)) == nil)
  }

  /// A revoked peer keeps the old tag key but not the new one, and gets no rotation hint, so
  /// it recognises neither the tag nor a hint; the peer still paired recognises the device.
  @Test func aRevokedPeerNoLongerRecognisesTheDevice() throws {
    let mac = Device(id: "mac_alex")
    let laptop = Device(id: "laptop")
    let phone = Device(id: "phone")
    var store = PairingTrustStore()
    for peer in [laptop, phone] {
      store.pair(deviceId: peer.id, publicKey: peer.signing.publicKey.rawRepresentation, keyAgreementPublicKey: peer.agreement.publicKey.rawRepresentation,
                 tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: peer.agreement, generation: 0))
    }
    store.revoke(deviceId: laptop.id)
    #expect(store.tagKeyGeneration == 1)
    let hintPeers = store.tagKeyUndeliveredPeers(excluding: mac.id)
    #expect(hintPeers.map(\.id) == [phone.id])
    let transport = makeTransport(mac, generation: store.tagKeyGeneration, hintPeers: hintPeers)
    let now = Date()
    let advertised = try observe(try transport.advertisementTxtRecord(deviceName: "Mac", at: now))

    // The revoked laptop pinned the generation-0 key; its hint key (its direction) is not in the record.
    let oldKey = PairedDevice(id: mac.id, name: "Mac", keyAgreementPublicKey: mac.agreement.publicKey.rawRepresentation,
                              tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: mac.agreement, generation: 0))
    let laptopHint: (PairedDevice) -> SymmetricKey? = { candidate in
      try? LanDiscoveryTag.rotationHintKey(agreementPrivateKey: laptop.agreement, peerAgreementPublicKey: candidate.keyAgreementPublicKey ?? Data(), from: mac.id, to: laptop.id)
    }
    #expect(LanDiscovery.recognise(advertised, candidates: [oldKey], localVaultId: "vault_abc", at: now, hintKey: laptopHint) == nil)

    // The phone still pairs: it learns the new key in the next heads exchange, and meanwhile its hint finds the device.
    let phoneHint: (PairedDevice) -> SymmetricKey? = { candidate in
      try? LanDiscoveryTag.rotationHintKey(agreementPrivateKey: phone.agreement, peerAgreementPublicKey: candidate.keyAgreementPublicKey ?? Data(), from: mac.id, to: phone.id)
    }
    #expect(LanDiscovery.recognise(advertised, candidates: [oldKey], localVaultId: "vault_abc", at: now, hintKey: phoneHint)?.deviceId == mac.id)
    var renewed = oldKey
    renewed.tagKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: mac.agreement, generation: 1)
    #expect(LanDiscovery.recognise(advertised, candidates: [renewed], localVaultId: "vault_abc", at: now)?.deviceId == mac.id)
  }

  /// Both devices rotated (each revoked a third) before they next met: neither holds the
  /// other's new key, yet each finds the other by the hint made under their shared pair key.
  @Test func twoDevicesThatBothRotatedRecogniseEachOtherByHint() throws {
    let mac = Device(id: "mac_alex")
    let phone = Device(id: "phone")
    func rotatedStore(_ own: Device, _ peer: Device) -> PairingTrustStore {
      var store = PairingTrustStore()
      for id in [peer.id, "third"] {
        let key = id == peer.id ? peer.agreement : P256.KeyAgreement.PrivateKey()
        store.pair(deviceId: id, publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation, keyAgreementPublicKey: key.publicKey.rawRepresentation,
                   tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: key, generation: 0))
      }
      store.revoke(deviceId: "third")
      return store
    }
    let macStore = rotatedStore(mac, phone)
    let phoneStore = rotatedStore(phone, mac)
    let now = Date()
    func advert(_ own: Device, _ store: PairingTrustStore) throws -> LanDiscovery.RawAdvertisement {
      try observe(try makeTransport(own, generation: store.tagKeyGeneration, hintPeers: store.tagKeyUndeliveredPeers(excluding: own.id)).advertisementTxtRecord(deviceName: own.id, at: now))
    }
    func seesOther(_ me: Device, _ other: Device, _ raw: LanDiscovery.RawAdvertisement) -> String? {
      let stale = PairedDevice(id: other.id, name: other.id, keyAgreementPublicKey: other.agreement.publicKey.rawRepresentation,
                               tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: other.agreement, generation: 0))
      return LanDiscovery.recognise(raw, candidates: [stale], localVaultId: "vault_abc", at: now) { candidate in
        try? LanDiscoveryTag.rotationHintKey(agreementPrivateKey: me.agreement, peerAgreementPublicKey: candidate.keyAgreementPublicKey ?? Data(), from: other.id, to: me.id)
      }?.deviceId
    }
    let macAdvert = try advert(mac, macStore)
    let phoneAdvert = try advert(phone, phoneStore)
    #expect(macAdvert.tag != nil && macAdvert.rotationHints != nil)
    #expect(seesOther(phone, mac, macAdvert) == mac.id)
    #expect(seesOther(mac, phone, phoneAdvert) == phone.id)
  }
}
