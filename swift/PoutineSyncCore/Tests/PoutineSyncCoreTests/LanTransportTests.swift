import Foundation
import PoutineSyncTestSupport
import Network
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineSyncCore

@Test func lengthPrefixedFramerRoundTripsSingleFrame() throws {
  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 1024)
  let payload = Data("hello sync".utf8)

  let frames = try decoder.append(LengthPrefixedFramer.encode(payload))

  #expect(frames == [payload])
  #expect(decoder.pendingByteCount == 0)
}

@Test func lengthPrefixedFramerReassemblesAcrossSplitReads() throws {
  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 1024)
  let payload = Data((0 ..< 300).map { UInt8($0 % 256) })
  let wire = LengthPrefixedFramer.encode(payload)

  // Feed the wire bytes a few at a time; nothing emits until the frame is whole.
  var emitted: [Data] = []
  var offset = 0
  let step = 7
  while offset < wire.count {
    let end = min(wire.count, offset + step)
    emitted += try decoder.append(wire.subdata(in: offset ..< end))
    offset = end
  }

  #expect(emitted == [payload])
}

@Test func lengthPrefixedFramerSplitsCoalescedFrames() throws {
  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 1024)
  let a = Data("first".utf8)
  let b = Data("second".utf8)
  let c = Data("third".utf8)

  var combined = LengthPrefixedFramer.encode(a)
  combined.append(LengthPrefixedFramer.encode(b))
  combined.append(LengthPrefixedFramer.encode(c))

  let frames = try decoder.append(combined)

  #expect(frames == [a, b, c])
}

@Test func lengthPrefixedFramerRejectsOversizedDeclaredFrame() {
  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 8)
  // Declares a 1024-byte frame, over the 8-byte cap.
  let header = Data([0x00, 0x00, 0x04, 0x00])

  #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try decoder.append(header)
  }
}

@Test func lengthPrefixedFramerCarriesSyncEnvelopesViaSharedCodec() throws {
  let codec = SyncEnvelopeCodec() // alias for BluetoothEnvelopeCodec
  let envelope = SyncEnvelope.heads(SyncHeadSummary(repoId: "vault_lan", deviceId: "mac_alex", heads: ["main": "deadbeef"]))
  let wire = LengthPrefixedFramer.encode(try codec.encode(envelope))

  var decoder = LengthPrefixedFramer.Decoder(maxFrameBytes: 64 * 1024)
  let frames = try decoder.append(wire)

  #expect(frames.count == 1)
  #expect(try codec.decode(frames[0]) == envelope)
}

@Test func syncBundleSecurityRoundTripsViaMutualEcdh() throws {
  let senderAgreement = P256.KeyAgreement.PrivateKey()
  let receiverAgreement = P256.KeyAgreement.PrivateKey()
  let plaintext = Data("a git bundle's bytes".utf8)
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "head1", commits: ["head1"])

  let payload = try SyncBundleSecurity.encrypt(
    plaintext,
    agreementPrivateKey: senderAgreement,
    peerAgreementPublicKeyData: receiverAgreement.publicKey.rawRepresentation,
    repoId: "vault_lan",
    fromDeviceId: "mac",
    toDeviceId: "ipad",
    plan: plan
  )
  let manifest = BundleManifest(
    bundleId: "b1", repoId: "vault_lan", fromDeviceId: "mac",
    branch: plan.branch, baseCommit: plan.baseCommit, headCommit: plan.headCommit,
    byteLength: plaintext.count, chunkCount: 1, sha256: BundleChunk.sha256Hex(plaintext),
    nonce: payload.nonce
  )

  let decrypted = try SyncBundleSecurity.decrypt(
    ciphertext: payload.ciphertext,
    manifest: manifest,
    agreementPrivateKey: receiverAgreement,
    peerAgreementPublicKeyData: senderAgreement.publicKey.rawRepresentation,
    repoId: "vault_lan",
    localDeviceId: "ipad"
  )
  #expect(decrypted == plaintext)

  // A wrong receiver key derives a different secret and must fail to open.
  #expect(throws: (any Error).self) {
    _ = try SyncBundleSecurity.decrypt(
      ciphertext: payload.ciphertext,
      manifest: manifest,
      agreementPrivateKey: P256.KeyAgreement.PrivateKey(),
      peerAgreementPublicKeyData: senderAgreement.publicKey.rawRepresentation,
      repoId: "vault_lan",
      localDeviceId: "ipad"
    )
  }
}

/// A device's keys as its paired peers hold them (the tag key pinned at pairing).
private func tagPeer(_ id: String, name: String = "") -> (device: PairedDevice, key: SymmetricKey) {
  let agreement = P256.KeyAgreement.PrivateKey()
  return (PairedDevice(id: id, name: name, publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation,
                       keyAgreementPublicKey: agreement.publicKey.rawRepresentation,
                       tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: 0)),
          LanDiscoveryTag.ownKey(agreementPrivateKey: agreement, generation: 0))
}

private final class TrustBox: Sendable {
  private let value: Mutex<PairingTrustStore>
  init(_ store: PairingTrustStore) { value = Mutex(store) }
  var store: PairingTrustStore {
    get { value.withLock { $0 } }
    set { value.withLock { $0 = newValue } }
  }
}

/// PV5: two devices that both rotated their tag key (each revoked a third) before they next met
/// still find each other: while the Mac has not learned the phone's rotated key, the phone's
/// advertisement carries a rotation hint only the Mac can recognise; the revoked laptop
/// recognises neither the tag nor a hint, and the hint goes once the Mac answered heads.
@Test func devicesThatBothRotatedRecogniseEachOtherByARotationHintAndARevokedPeerDoesNot() throws {
  let agreements = ["mac": P256.KeyAgreement.PrivateKey(), "phone": P256.KeyAgreement.PrivateKey(), "laptop": P256.KeyAgreement.PrivateKey()]
  func agreement(_ id: String) -> P256.KeyAgreement.PrivateKey { agreements[id] ?? P256.KeyAgreement.PrivateKey() }
  func paired(_ id: String, generation: Int) -> PairedDevice {
    PairedDevice(id: id, name: id, publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation,
                 keyAgreementPublicKey: agreement(id).publicKey.rawRepresentation,
                 tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement(id), generation: generation))
  }
  var phoneStore = PairingTrustStore()
  for id in ["mac", "laptop"] { _ = phoneStore.applyProvenPairing(paired(id, generation: 0), keyId: "k") }
  #expect(phoneStore.tagKeyUndeliveredPeers(excluding: "phone").isEmpty)
  phoneStore.revoke(deviceId: "laptop")
  #expect(phoneStore.tagKeyUndeliveredPeers(excluding: "phone").map(\.id) == ["mac"])
  let trust = TrustBox(phoneStore)
  let phone = LanTcpSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("lan-hint-\(UUID().uuidString)"),
    nonceStore: lanTestNonceStore(), localRepoId: "vault_lan", localVaultId: "vault_abc", localDeviceId: "phone",
    writeLock: NoopRepoWriteLock(),
    keyAgreementPrivateKeyProvider: { [phoneAgreement = agreement("phone")] in phoneAgreement },
    tagKeyGenerationProvider: { trust.store.tagKeyGeneration },
    rotationHintPeersProvider: { trust.store.tagKeyUndeliveredPeers(excluding: "phone") }
  )
  let raw = try #require(LanDiscovery.parseTxt(NWTXTRecord(try phone.advertisementTxtRecord(deviceName: "Phone"))))
  #expect(raw.rotationHints != nil)
  // The Mac (which rotated too) still pins the phone's old key: the tag alone is a stranger's.
  let pinnedByOthers = [paired("phone", generation: 0)]
  func hintKey(as localId: String) -> (PairedDevice) -> SymmetricKey? {
    { candidate in
      candidate.keyAgreementPublicKey.flatMap {
        try? LanDiscoveryTag.rotationHintKey(agreementPrivateKey: agreement(localId), peerAgreementPublicKey: $0, from: candidate.id, to: localId)
      }
    }
  }
  #expect(LanDiscovery.recognise(raw, candidates: pinnedByOthers, localVaultId: "vault_abc") == nil)
  let found = LanDiscovery.recognise(raw, candidates: pinnedByOthers, localVaultId: "vault_abc", hintKey: hintKey(as: "mac"))
  #expect(found?.deviceId == "phone")
  #expect(found?.servesThisVault == true)
  #expect(LanDiscovery.recognise(raw, candidates: pinnedByOthers, localVaultId: "vault_other", hintKey: hintKey(as: "mac"))?.servesThisVault == false)
  #expect(LanDiscovery.recognise(raw, candidates: pinnedByOthers, localVaultId: "vault_abc", hintKey: hintKey(as: "laptop")) == nil)
  // The Mac answered a heads exchange at the new generation: no hint is advertised any more.
  var delivered = trust.store
  let marked1 = delivered.markTagKeyDelivered(deviceId: "laptop", generation: 1)
  #expect(!marked1)
  let marked2 = delivered.markTagKeyDelivered(deviceId: "mac", generation: 1)
  #expect(marked2)
  trust.store = delivered
  #expect(try phone.advertisementTxtRecord(deviceName: "Phone")["rh"] == nil)
}

/// PV5: the TXT record carries only `pv` and the rotating tag — no device id, name, repo,
/// vault id or Ollama port reaches strangers on the network.
@Test func lanDiscoveryTxtCarriesOnlyVersionAndTag() throws {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let transport = LanTcpSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("lan-txt-\(UUID().uuidString)"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault_lan", localVaultId: "vault_abc", localDeviceId: "mac_alex",
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { signing }, keyAgreementPrivateKeyProvider: { agreement }
  )
  transport.setOllamaForwarder(LanOllamaLoopbackForwarder(port: 11434))
  let txt = try transport.advertisementTxtRecord(deviceName: "Alex's Mac")
  #expect(Set(txt.keys) == ["pv", "tag"])
  #expect(txt["pv"] == LanDiscovery.protocolVersion)
  for value in txt.values {
    for secret in ["mac_alex", "Alex", "vault_lan", "vault_abc", "11434"] { #expect(!value.contains(secret)) }
  }
  let parsed = try #require(LanDiscovery.parseTxt(NWTXTRecord(txt)))
  #expect(parsed.tag == txt["tag"])
  #expect(parsed.pairingLocator == nil)
}

@Test func lanDiscoveryRejectsTxtWithoutVersionOrTag() {
  #expect(LanDiscovery.parseTxt(NWTXTRecord(["tag": "abc"])) == nil)
  #expect(LanDiscovery.parseTxt(NWTXTRecord(["pv": LanDiscovery.protocolVersion])) == nil)
  // The old stable fields alone are not an advertisement any more.
  #expect(LanDiscovery.parseTxt(NWTXTRecord(["pv": "1", "did": "mac_alex", "dn": "Mac", "repo": "vault"])) == nil)
}

@Test func lanDiscoveryAdvertisesNoCapabilityNegotiation() {
  // PROD-2: JS and native ship together, so there is no version range or capability set to negotiate.
  let txt = LanDiscovery.makeTxtRecord(tag: "t")
  #expect(txt["cap"] == nil)
  #expect(txt["pv"] == LanDiscovery.protocolVersion)
}

/// The tag changes every 15-minute epoch, a paired peer recognises it (with one epoch of
/// skew either way), and a stranger's keys never match.
@Test func lanDiscoveryTagRotatesAndOnlyPairedPeersRecogniseIt() {
  let mac = tagPeer("mac_alex", name: "Alex's Mac")
  let stranger = tagPeer("stranger")
  let now = Date(timeIntervalSince1970: 1_800_000_000)
  let tag = LanDiscoveryTag.tag(key: mac.key, vaultId: "vault_abc", at: now)
  #expect(tag != LanDiscoveryTag.tag(key: mac.key, vaultId: "vault_abc", at: now.addingTimeInterval(LanDiscoveryTag.epochSeconds)))
  let raw = LanDiscovery.RawAdvertisement(protocolVersion: LanDiscovery.protocolVersion, tag: tag)
  let seen = LanDiscovery.recognise(raw, candidates: [stranger.device, mac.device], localVaultId: "vault_abc", at: now)
  #expect(seen?.deviceId == "mac_alex")
  #expect(seen?.deviceName == "Alex's Mac")
  #expect(seen?.servesThisVault == true)
  #expect(LanDiscovery.recognise(raw, candidates: [stranger.device], localVaultId: "vault_abc", at: now) == nil)
  let skew = LanDiscoveryTag.epochSeconds
  #expect(LanDiscoveryTag.match(tag, key: mac.key, localVaultId: nil, at: now.addingTimeInterval(skew)) != nil)
  #expect(LanDiscoveryTag.match(tag, key: mac.key, localVaultId: nil, at: now.addingTimeInterval(-skew)) != nil)
  #expect(LanDiscoveryTag.match(tag, key: mac.key, localVaultId: nil, at: now.addingTimeInterval(3 * skew)) == nil)
}

/// The tag's vault half picks the instance serving this vault; an unstamped vault on
/// either side matches any instance (the handshake still refuses a mismatch).
@Test(arguments: [
  (advertised: "vault_abc" as String?, local: "vault_abc" as String?, serves: true),
  (advertised: "vault_other", local: "vault_abc", serves: false),
  (advertised: nil, local: "vault_abc", serves: true),
  (advertised: "vault_other", local: nil, serves: true),
])
func lanDiscoveryTagNamesTheVault(advertised: String?, local: String?, serves: Bool) {
  let mac = tagPeer("mac_alex")
  let tag = LanDiscoveryTag.tag(key: mac.key, vaultId: advertised)
  #expect(LanDiscoveryTag.match(tag, key: mac.key, localVaultId: local)?.servesVault == serves)
}

/// The instance name rotates with the tag (a stable name would be a tracking id of its
/// own) and stays distinct per mounted vault.
@Test func lanBonjourInstanceNameFollowsTheTagAndScope() {
  let a = LanTcpSyncTransport.bonjourInstanceName(tag: "tag-1")
  #expect(a == LanTcpSyncTransport.bonjourInstanceName(tag: "tag-1"))
  #expect(a != LanTcpSyncTransport.bonjourInstanceName(tag: "tag-2"))
  #expect(a.hasPrefix("ptn-") && !a.contains("tag-1"))
  let work = LanTcpSyncTransport.bonjourInstanceName(tag: "tag-1", scope: "vault_work")
  let home = LanTcpSyncTransport.bonjourInstanceName(tag: "tag-1", scope: "vault_home")
  #expect(Set([a, work, home]).count == 3)
  #expect(!work.contains("vault_work"))
}

@Test func syncBundleSecurityMakesSignedManifest() throws {
  let signing = P256.Signing.PrivateKey()
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "head2", commits: ["head2"])
  let data = Data("ciphertext".utf8)
  let device = PairedDevice(id: "ipad", name: "iPad")

  let transfer = try SyncBundleSecurity.makeSignedTransfer(
    bundleData: data, chunkSize: 4, plan: plan,
    repoId: "vault_lan", fromDeviceId: "mac", toDevice: device,
    encryptionNonce: Data("nonce-1234567".utf8), signingPrivateKey: signing
  )
  let manifest = transfer.manifest
  // "ciphertext" in 4-byte chunks: three, each the one the manifest signed for its index.
  #expect(transfer.chunks.map(\.payload) == [Data("ciph".utf8), Data("erte".utf8), Data("xt".utf8)])
  #expect(manifest.chunkSha256s == transfer.chunks.map(\.checksum))
  #expect(try BundleReassembler.reassemble(manifest: manifest, chunks: transfer.chunks) == data)

  #expect(manifest.hasValidSignature(publicKey: signing.publicKey))
  #expect(manifest.recipientKeyId == "ipad")
  #expect(manifest.securityPolicyFailures().isEmpty)
}

/// Wave 7 (two Macs): after "Create Pairing Code", any other re-advertise (device name
/// pushed by the app, a tag rotation) republished the TXT WITHOUT the pairing locator, so the
/// other device could not find the advertiser. A re-advertise keeps the live pairing code until
/// pairing stops or the code expires; the record never names the device, before or during.
@Test func lanReadvertiseKeepsTheActivePairingCode() throws {
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let transport = LanTcpSyncTransport(
    bundleDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("lan-readvertise-\(UUID().uuidString)"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: "mac_alex",
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { signing }, keyAgreementPrivateKeyProvider: { agreement }
  )
  #expect(LanDiscovery.parseTxt(NWTXTRecord(try transport.advertisementTxtRecord(deviceName: "Alex's Mac")))?.pairingLocator == nil)

  let identity = try transport.beginPairing(pairingSessionId: UUID().uuidString, nonce: UUID().uuidString)
  let expected = try #require(identity.pairingCode.flatMap { PairingLocator.token(code: $0) })
  // A plain re-advertise (name change, tag rotation) still carries the locator, and only that.
  let renamed = try transport.advertisementTxtRecord(deviceName: "Alex's Mac (renamed)")
  #expect(renamed["pt"] == expected)
  #expect(Set(renamed.keys) == ["pv", "tag", "pt"])

  transport.stopPairing()
  let after = try transport.advertisementTxtRecord(deviceName: "Alex's Mac")
  #expect(after["pt"] == nil)
  #expect(LanDiscovery.parseTxt(NWTXTRecord(after))?.pairingLocator == nil)
}
