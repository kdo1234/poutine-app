import Foundation
import PoutineFileProtection
import PoutineSyncTestSupport
import PoutineSyncCore
import Testing

@Test func envelopeCodecRoundTripsHeads() throws {
  let codec = BluetoothEnvelopeCodec()
  let envelope = BluetoothSyncEnvelope.heads(SyncHeadSummary(repoId: "vault_abc", deviceId: "ipad_alex", heads: ["main": "abc"]))

  let decoded = try codec.decode(try codec.encode(envelope))

  #expect(decoded == envelope)
}

@Test func syncTransportUsesUUIDsSeparateFromPairingDiscovery() {
  let configuration = BluetoothSyncConfiguration()

  #expect(configuration.serviceUUID != "7E70B663-B546-4D18-9A90-17D1972CF7EE")
  #expect(configuration.envelopeCharacteristicUUID != "3DCE31E9-3DB0-48B9-8A7D-A73D37E72591")
}

@Test func bundleChunksReassembleOnlyWhenManifestAndChunksMatch() throws {
  let payload = Data("bundle".utf8)
  let privateKey = P256.Signing.PrivateKey()
  let manifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "macbook_alex",
    branch: GitRefPolicy.deviceBranch(deviceId: "macbook_alex"),
    baseCommit: nil,
    headCommit: "head",
    byteLength: payload.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(payload),
    chunkSha256s: [BundleChunk.sha256Hex(payload)],
    nonce: Data("nonce-1234567".utf8)
  ).signed(with: privateKey)

  #expect(try BundleReassembler.reassemble(manifest: manifest, chunks: [BundleChunk(bundleId: manifest.bundleId, chunkIndex: 0, totalChunks: 1, payload: payload)]) == payload)
  #expect(manifest.hasValidSignature(publicKey: privateKey.publicKey))
}

@Test func pairingTrustStoreRejectsReplaysAndRevokedDevices() throws {
  let privateKey = P256.Signing.PrivateKey()
  let nonce = Data("nonce-1234567".utf8)
  let signature = try privateKey.signature(for: nonce).derRepresentation
  let agreementKey = P256.KeyAgreement.PrivateKey()
  var store = PairingTrustStore()

  store.pair(deviceId: "ipad_alex", publicKey: privateKey.publicKey.rawRepresentation, keyAgreementPublicKey: agreementKey.publicKey.rawRepresentation)
  #expect(try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature))
  #expect(throws: SyncProtocolError.replayedNonce) {
    _ = try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: nonce, signature: signature)
  }
  store.revoke(deviceId: "ipad_alex")
  #expect(throws: SyncProtocolError.revokedDevice("ipad_alex")) {
    _ = try store.validateSignedChallenge(deviceId: "ipad_alex", nonce: Data("fresh".utf8), signature: signature)
  }
}

@Test func pairingTrustStoreRotatesKeysAndTracksAuditEvents() throws {
  let firstKey = P256.Signing.PrivateKey()
  let secondKey = P256.Signing.PrivateKey()
  let agreementKey = P256.KeyAgreement.PrivateKey()
  var store = PairingTrustStore()

  store.pair(deviceId: "ipad_alex", publicKey: firstKey.publicKey.rawRepresentation, keyAgreementPublicKey: agreementKey.publicKey.rawRepresentation, keyId: "first")
  let newKey = secondKey.publicKey.rawRepresentation
  // Not signed by the pinned key (signed by the NEW key, or by a stranger): refused.
  for signer in [secondKey, P256.Signing.PrivateKey()] {
    let forged = try PairingKeyRotation.sign(deviceId: "ipad_alex", newPublicKey: newKey, keySequence: 1, with: signer)
    #expect(throws: SyncProtocolError.invalidSignature) {
      try store.rotateKey(deviceId: "ipad_alex", publicKey: newKey, keyId: "second", oldKeySignature: forged)
    }
  }
  #expect(throws: SyncProtocolError.invalidSignature) {
    try store.rotateKey(deviceId: "ipad_alex", publicKey: newKey, keyId: "second", oldKeySignature: Data("junk".utf8))
  }
  #expect(store.devices["ipad_alex"]?.publicKey == firstKey.publicKey.rawRepresentation)

  let signature = try PairingKeyRotation.sign(deviceId: "ipad_alex", newPublicKey: newKey, keySequence: 1, with: firstKey)
  try store.rotateKey(deviceId: "ipad_alex", publicKey: newKey, keyId: "second", oldKeySignature: signature)

  #expect(store.devices["ipad_alex"]?.publicKey == newKey)
  #expect(store.devices["ipad_alex"]?.keySequence == 2)
  #expect(store.auditLog.map(\.kind) == [.paired, .keyRotated])
  // The same signature can't be replayed (it is bound to key sequence 1).
  #expect(throws: SyncProtocolError.invalidSignature) {
    try store.rotateKey(deviceId: "ipad_alex", publicKey: newKey, keyId: "again", oldKeySignature: signature)
  }
}

@Test func bluetoothPairingStateMachineCompletesMutualPairing() throws {
  let deviceASigningKey = P256.Signing.PrivateKey()
  let deviceBSigningKey = P256.Signing.PrivateKey()
  let deviceASyncKey = P256.KeyAgreement.PrivateKey()
  let deviceBSyncKey = P256.KeyAgreement.PrivateKey()
  let sessionStartedAt = Date(timeIntervalSince1970: 1_800)
  let code = PairingCode.generate()
  let sessionIdentity = BluetoothPairingIdentity(
    deviceId: "deviceA",
    deviceName: "Device A",
    pairingSessionId: "session_1",
    pairingCode: code,
    nonce: "nonce_1",
    publicKey: deviceASigningKey.publicKey.rawRepresentation,
    syncKeyAgreementPublicKey: deviceASyncKey.publicKey.rawRepresentation
  )
  var deviceASession: BluetoothPairingActiveSession? = try BluetoothPairingStateMachine.advertiseIdentitySession(
    identity: sessionIdentity,
    now: sessionStartedAt
  )
  let advertisedIdentity = try #require(deviceASession?.identity)
  // The responder types the code in lower case, grouped: it normalizes to the same secret.
  let response = try BluetoothPairingStateMachine.createPairingResponse(
    discoveredIdentity: advertisedIdentity,
    responderDeviceId: "deviceB",
    responderDeviceName: "Device B",
    responderSigningPublicKey: deviceBSigningKey.publicKey.rawRepresentation,
    responderSyncKeyAgreementPublicKey: deviceBSyncKey.publicKey.rawRepresentation,
    responderTagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: deviceBSyncKey, generation: 0),
    credential: try PairingCredential.parse(PairingCode.grouped(code).lowercased())
  ).response
  var deviceATrust = PairingTrustStore()
  var deviceBTrust = PairingTrustStore()

  // Each side pins the other the way every platform's trust updater does (applyProvenPairing),
  // tag key included: the initiator's comes sealed in its acceptance, the responder's in its response.
  let deviceATagKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: deviceASyncKey, generation: 0)
  deviceBTrust.applyProvenPairing(PairedDevice(
    id: advertisedIdentity.deviceId,
    name: advertisedIdentity.deviceName,
    publicKey: try #require(advertisedIdentity.publicKey),
    keyAgreementPublicKey: try #require(advertisedIdentity.syncKeyAgreementPublicKey),
    tagKey: deviceATagKey
  ), keyId: try #require(advertisedIdentity.pairingSessionId))
  let completion = try BluetoothPairingCompletion(
    pairingSessionId: try #require(advertisedIdentity.pairingSessionId),
    acceptingDeviceId: advertisedIdentity.deviceId,
    acceptedDeviceId: response.deviceId,
    acceptanceSignatureDigest: BluetoothPairingCompletion.acceptanceSignatureDigest(for: BluetoothPairingAcceptance(
      pairingSessionId: try #require(advertisedIdentity.pairingSessionId),
      acceptingDeviceId: advertisedIdentity.deviceId,
      acceptingDeviceName: advertisedIdentity.deviceName,
      acceptingPublicKey: try #require(advertisedIdentity.publicKey),
      acceptingSyncKeyAgreementPublicKey: try #require(advertisedIdentity.syncKeyAgreementPublicKey),
      acceptedDeviceId: response.deviceId,
      acceptedDeviceName: response.deviceName,
      acceptedPublicKey: deviceBSigningKey.publicKey.rawRepresentation,
      acceptedSyncKeyAgreementPublicKey: deviceBSyncKey.publicKey.rawRepresentation,
      sealedTagKey: Data("sealed_tag_key".utf8),
      locator: "pt",
      offerDigest: "offer-digest",
      nonce: Data("acceptance_nonce".utf8)
    ).signed(with: deviceASigningKey)),
    completedAt: sessionStartedAt.addingTimeInterval(4),
    nonce: Data("completion_nonce".utf8)
  ).signed(with: deviceBSigningKey)
  try completion.validateSignature(publicKey: deviceBSigningKey.publicKey)
  let payload = try BluetoothPairingStateMachine.acceptPairingResponse(
    response,
    session: &deviceASession,
    sessionLifetime: 120,
    now: sessionStartedAt.addingTimeInterval(5)
  ).payload
  deviceATrust.applyProvenPairing(PairedDevice(
    id: response.deviceId,
    name: response.deviceName,
    publicKey: payload.publicKey,
    keyAgreementPublicKey: payload.syncKeyAgreementPublicKey,
    tagKey: payload.tagKey
  ), keyId: response.pairingSessionId)

  #expect(deviceATrust.devices["deviceB"]?.publicKey == deviceBSigningKey.publicKey.rawRepresentation)
  #expect(deviceATrust.devices["deviceB"]?.keyAgreementPublicKey == deviceBSyncKey.publicKey.rawRepresentation)
  #expect(deviceBTrust.devices["deviceA"]?.publicKey == deviceASigningKey.publicKey.rawRepresentation)
  #expect(deviceBTrust.devices["deviceA"]?.keyAgreementPublicKey == deviceASyncKey.publicKey.rawRepresentation)
  #expect(deviceATrust.devices["deviceB"]?.tagKey == LanDiscoveryTag.ownKeyData(agreementPrivateKey: deviceBSyncKey, generation: 0))
  #expect(deviceBTrust.devices["deviceA"]?.tagKey == deviceATagKey)
  #expect(deviceASession.map { _ in false } ?? true)
}

@Test func bluetoothPairingAcceptanceIsSignedAndRejectsTampering() throws {
  let acceptingPrivateKey = P256.Signing.PrivateKey()
  let acceptedPrivateKey = P256.Signing.PrivateKey()
  let acceptingSyncKey = P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  let acceptedSyncKey = P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  let acceptance = try BluetoothPairingAcceptance(
    pairingSessionId: "session_1",
    acceptingDeviceId: "ipad_alex",
    acceptingDeviceName: "Alex's iPad",
    acceptingPublicKey: acceptingPrivateKey.publicKey.rawRepresentation,
    acceptingSyncKeyAgreementPublicKey: acceptingSyncKey,
    acceptedDeviceId: "iphone_alex",
    acceptedDeviceName: "Alex's iPhone",
    acceptedPublicKey: acceptedPrivateKey.publicKey.rawRepresentation,
    acceptedSyncKeyAgreementPublicKey: acceptedSyncKey,
    sealedTagKey: Data("sealed_tag_key".utf8),
    locator: "pt",
    offerDigest: "offer-digest",
    acceptedAt: Date(timeIntervalSince1970: 1_800_000_000),
    nonce: Data("acceptance_nonce".utf8)
  ).signed(with: acceptingPrivateKey)

  try acceptance.validateSignature(publicKey: acceptingPrivateKey.publicKey)

  var tampered = acceptance
  tampered.acceptedDeviceId = "attacker"
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) {
    try tampered.validateSignature(publicKey: acceptingPrivateKey.publicKey)
  }
}

@Test func bluetoothPairingCompletionIsSignedAndRejectsTampering() throws {
  let completingPrivateKey = P256.Signing.PrivateKey()
  let acceptingPrivateKey = P256.Signing.PrivateKey()
  let acceptedPrivateKey = P256.Signing.PrivateKey()
  let acceptance = try BluetoothPairingAcceptance(
    pairingSessionId: "session_1",
    acceptingDeviceId: "ipad_alex",
    acceptingDeviceName: "Alex's iPad",
    acceptingPublicKey: acceptingPrivateKey.publicKey.rawRepresentation,
    acceptingSyncKeyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation,
    acceptedDeviceId: "iphone_alex",
    acceptedDeviceName: "Alex's iPhone",
    acceptedPublicKey: acceptedPrivateKey.publicKey.rawRepresentation,
    acceptedSyncKeyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation,
    sealedTagKey: Data("sealed_tag_key".utf8),
    locator: "pt",
    offerDigest: "offer-digest",
    acceptedAt: Date(timeIntervalSince1970: 1_800_000_000),
    nonce: Data("acceptance_nonce".utf8)
  ).signed(with: acceptingPrivateKey)
  let completion = try BluetoothPairingCompletion(
    pairingSessionId: "session_1",
    acceptingDeviceId: "ipad_alex",
    acceptedDeviceId: "iphone_alex",
    acceptanceSignatureDigest: BluetoothPairingCompletion.acceptanceSignatureDigest(for: acceptance),
    completedAt: Date(timeIntervalSince1970: 1_800_000_010),
    nonce: Data("completion_nonce".utf8)
  ).signed(with: completingPrivateKey)

  try completion.validateSignature(publicKey: completingPrivateKey.publicKey)
  try completion.validateAcceptanceBinding(acceptance)

  var tampered = completion
  tampered.acceptedDeviceId = "attacker"
  #expect(throws: BluetoothPairingError.invalidPairingCompletion) {
    try tampered.validateSignature(publicKey: completingPrivateKey.publicKey)
  }
  var unbound = completion
  unbound.acceptanceSignatureDigest = "wrong"
  #expect(throws: BluetoothPairingError.invalidPairingCompletion) {
    try unbound.validateAcceptanceBinding(acceptance)
  }
}

@Test func bluetoothPairingRejectionIsSignedAndRejectsTampering() throws {
  let acceptingPrivateKey = P256.Signing.PrivateKey()
  let rejection = try BluetoothPairingRejection(
    pairingSessionId: "session_1",
    acceptingDeviceId: "ipad_alex",
    rejectedDeviceId: "iphone_alex",
    reason: "tooManyPairingFailures",
    message: "Too many wrong pairing codes. Show a new pairing code and try again.",
    rejectedAt: Date(timeIntervalSince1970: 1_800_000_020),
    nonce: Data("rejection_nonce".utf8)
  ).signed(with: acceptingPrivateKey)

  try rejection.validateSignature(publicKey: acceptingPrivateKey.publicKey)

  var tampered = rejection
  tampered.message = "Pairing worked."
  #expect(throws: BluetoothPairingError.invalidPairingRejection) {
    try tampered.validateSignature(publicKey: acceptingPrivateKey.publicKey)
  }
}

@Test func signedPairingMessagesRejectMalformedSignaturesWithTheirOwnError() throws {
  let key = P256.Signing.PrivateKey()
  var rejection = BluetoothPairingRejection(pairingSessionId: "s", acceptingDeviceId: "a", rejectedDeviceId: "b", reason: "r", message: "m")
  rejection.signature = Data("not der".utf8)
  #expect(throws: BluetoothPairingError.invalidPairingRejection) { try rejection.validateSignature(publicKey: key.publicKey) }
  var completion = BluetoothPairingCompletion(pairingSessionId: "s", acceptingDeviceId: "a", acceptedDeviceId: "b")
  #expect(throws: BluetoothPairingError.invalidPairingCompletion) { try completion.validateSignature(publicKey: key.publicKey) }
  completion = try completion.signed(with: key)
  try completion.validateSignature(publicKey: key.publicKey)
  #expect(throws: BluetoothPairingError.invalidPairingCompletion) { try completion.validateSignature(publicKey: P256.Signing.PrivateKey().publicKey) }
}

@Test func bluetoothPairingStateMachineRejectsWrongCodeStaleSessionReplayAndTampering() throws {
  let deviceASigningKey = P256.Signing.PrivateKey()
  let deviceBSigningKey = P256.Signing.PrivateKey()
  let deviceASyncKey = P256.KeyAgreement.PrivateKey()
  let deviceBSyncKey = P256.KeyAgreement.PrivateKey()
  let sessionStartedAt = Date(timeIntervalSince1970: 2_000)
  let code = PairingCode.generate()
  let sessionIdentity = BluetoothPairingIdentity(
    deviceId: "deviceA",
    deviceName: "Device A",
    pairingSessionId: "session_2",
    pairingCode: code,
    nonce: "nonce_2",
    publicKey: deviceASigningKey.publicKey.rawRepresentation,
    syncKeyAgreementPublicKey: deviceASyncKey.publicKey.rawRepresentation
  )
  let activeSession = try BluetoothPairingStateMachine.advertiseIdentitySession(
    identity: sessionIdentity,
    now: sessionStartedAt
  )
  let response = try BluetoothPairingStateMachine.createPairingResponse(
    discoveredIdentity: activeSession.identity,
    responderDeviceId: "deviceB",
    responderDeviceName: "Device B",
    responderSigningPublicKey: deviceBSigningKey.publicKey.rawRepresentation,
    responderSyncKeyAgreementPublicKey: deviceBSyncKey.publicKey.rawRepresentation,
    responderTagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: deviceBSyncKey, generation: 0),
    credential: .typedCode(code)
  ).response

  var wrongCodeSession = activeSession
  wrongCodeSession.identity.pairingCode = PairingCode.generate()
  var optionalWrongCodeSession: BluetoothPairingActiveSession? = wrongCodeSession
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(
      response,
      session: &optionalWrongCodeSession,
      sessionLifetime: 120,
      now: sessionStartedAt.addingTimeInterval(1)
    )
  }

  var staleSession: BluetoothPairingActiveSession? = activeSession
  #expect(throws: BluetoothPairingError.pairingSessionExpired) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(
      response,
      session: &staleSession,
      sessionLifetime: 1,
      now: sessionStartedAt.addingTimeInterval(2)
    )
  }

  var replaySession: BluetoothPairingActiveSession? = activeSession
  _ = try BluetoothPairingStateMachine.acceptPairingResponse(
    response,
    session: &replaySession,
    sessionLifetime: 120,
    now: sessionStartedAt.addingTimeInterval(1)
  )
  #expect(throws: BluetoothPairingError.pairingSessionExpired) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(
      response,
      session: &replaySession,
      sessionLifetime: 120,
      now: sessionStartedAt.addingTimeInterval(2)
    )
  }

  var alteredResponse = response
  alteredResponse.encryptedPayload[alteredResponse.encryptedPayload.startIndex] ^= 0x01
  var tamperSession: BluetoothPairingActiveSession? = activeSession
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(
      alteredResponse,
      session: &tamperSession,
      sessionLifetime: 120,
      now: sessionStartedAt.addingTimeInterval(1)
    )
  }

  var mismatchedDeviceResponse = response
  mismatchedDeviceResponse.deviceId = "spoofedDevice"
  var mismatchSession: BluetoothPairingActiveSession? = activeSession
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(
      mismatchedDeviceResponse,
      session: &mismatchSession,
      sessionLifetime: 120,
      now: sessionStartedAt.addingTimeInterval(1)
    )
  }
}

@Test func bundleManifestStrictSecurityPolicyRequiresSignatureEncryptionAndDigest() throws {
  let privateKey = P256.Signing.PrivateKey()
  let payload = Data("bundle".utf8)
  let manifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "macbook_alex",
    branch: GitRefPolicy.deviceBranch(deviceId: "macbook_alex"),
    baseCommit: nil,
    headCommit: "head",
    byteLength: payload.count,
    chunkCount: 1,
    sha256: BundleChunk.sha256Hex(payload),
    chunkSha256s: [BundleChunk.sha256Hex(payload)],
    nonce: Data("nonce-1234567".utf8)
  ).signed(with: privateKey)

  try manifest.validateSecurity(publicKey: privateKey.publicKey)
  #expect(throws: SyncProtocolError.invalidSignature) {
    try manifest.validateSecurity(publicKey: P256.Signing.PrivateKey().publicKey)
  }

  // Every chunk has its signed digest (S32b): none, or one per chunk that is not a SHA-256, fails.
  for digests in [[], ["not-a-digest"]] {
    var missing = manifest
    missing.chunkSha256s = digests
    #expect(missing.securityPolicyFailures() == ["chunk digests do not match the chunk count"])
  }
}

@Test func bluetoothBundleCryptorRoundTripsBundleBytesAndRejectsWrongKeys() throws {
  let plaintext = Data("git bundle bytes".utf8)
  let key = SymmetricKey(size: .bits256)
  let wrongKey = SymmetricKey(size: .bits256)

  let encrypted = try BluetoothBundleCryptor.seal(plaintext, using: key)

  #expect(encrypted.algorithm == "ChaChaPoly")
  #expect(encrypted.nonce.count == BluetoothSyncSecurityPolicy.minimumNonceBytes)
  #expect(try BluetoothBundleCryptor.open(encrypted, using: key) == plaintext)
  #expect(throws: Error.self) {
    _ = try BluetoothBundleCryptor.open(encrypted, using: wrongKey)
  }
}

@Test func bluetoothBundleAckRequiresPeerSignatureAndRejectsTampering() throws {
  let privateKey = P256.Signing.PrivateKey()
  let ack = try BluetoothBundleAck(
    bundleId: "bundle_1",
    chunkIndex: 2,
    manifestDigest: "digest_1",
    fromDeviceId: "ipad_alex",
    toDeviceId: "iphone_alex"
  ).signed(with: privateKey)

  try ack.validateSignature(publicKey: privateKey.publicKey)

  var tampered = ack
  tampered.chunkIndex = 3
  #expect(throws: SyncProtocolError.invalidSignature) {
    try tampered.validateSignature(publicKey: privateKey.publicKey)
  }
}

/// S32b: a bundle request and a done marker count only when the paired sender signed them for
/// this device, with a nonce it has not used; a done marker ends only the manifest it names.
@Test func signedBundleRequestsAndDoneMarkersRequireThePeersSignatureAndAFreshNonce() throws {
  let peerKey = P256.Signing.PrivateKey()
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: peerKey.publicKey.rawRepresentation)
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: folder) }
  let nonces = SyncNonceStore(fileURL: folder.appendingPathComponent("nonces.json"))
  let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "head_1", commits: ["head_1"])

  let request = try SyncBundleRequest.signed(plan, from: peer.id, to: "iphone_alex", with: peerKey)
  #expect(try request.verifiedBody(from: peer, to: "iphone_alex", nonceStore: nonces) == plan)
  #expect(throws: SyncProtocolError.replayedNonce) {
    _ = try request.verifiedBody(from: peer, to: "iphone_alex", nonceStore: nonces)
  }

  var tampered = try SyncBundleRequest.signed(plan, from: peer.id, to: "iphone_alex", with: peerKey)
  tampered.body.headCommit = "forged-head"
  let unsigned = SyncBundleRequest(body: plan, fromDeviceId: peer.id, toDeviceId: "iphone_alex")
  let otherKey = try SyncBundleRequest.signed(plan, from: peer.id, to: "iphone_alex", with: P256.Signing.PrivateKey())
  let otherRecipient = try SyncBundleRequest.signed(plan, from: peer.id, to: "macbook_alex", with: peerKey)
  for refused in [tampered, otherKey, otherRecipient] {
    #expect(throws: SyncProtocolError.invalidSignature) {
      _ = try refused.verifiedBody(from: peer, to: "iphone_alex", nonceStore: nonces)
    }
  }
  #expect(throws: SyncProtocolError.unsignedManifest) {
    _ = try unsigned.verifiedBody(from: peer, to: "iphone_alex", nonceStore: nonces)
  }

  let manifest = BundleManifest(
    bundleId: "bundle_1", repoId: "vault_abc", fromDeviceId: peer.id, branch: "main", baseCommit: nil,
    headCommit: "head_1", byteLength: 1, chunkCount: 1, sha256: "", nonce: Data("nonce-1234567".utf8)
  )
  var other = manifest
  other.headCommit = "head_2"
  let done = try SyncBundleDone.signed(SyncBundleDoneBody(manifest: manifest), from: peer.id, to: "iphone_alex", with: peerKey)
  let body = try done.verifiedBody(from: peer, to: "iphone_alex", nonceStore: nonces)
  #expect(body.ends(manifest))
  #expect(!body.ends(other))
}

/// 32f: a refusal is read only when the asked device signed it, with a fresh nonce, for exactly
/// the request it answers; anything else is an invalid envelope, never the peer's reason.
@Test func aBundleRefusalAnswersOnlyTheRequestItNamesUnderThePeersSignature() throws {
  let peerKey = P256.Signing.PrivateKey(), localKey = P256.Signing.PrivateKey()
  let peer = PairedDevice(id: "ipad_alex", name: "iPad", publicKey: peerKey.publicKey.rawRepresentation)
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: folder) }
  let nonces = SyncNonceStore(fileURL: folder.appendingPathComponent("nonces.json"))
  let plan = SyncBundlePlan(branch: "main", baseCommit: "old", headCommit: "head_1", commits: ["head_1"])
  let request = try SyncBundleRequest.signed(plan, from: "iphone_alex", to: peer.id, with: localKey)
  let other = try SyncBundleRequest.signed(plan, from: "iphone_alex", to: peer.id, with: localKey)
  let reason = SyncBundleRequestRefusal(reason: .unknownBase, message: "its history no longer holds old.")

  let refusal = try SyncBundleRequests.refusal(reason, answering: request, from: peer.id, with: peerKey)
  let refused = try SyncBundleRequests.refused(refusal, answering: request, from: peer, to: "iphone_alex", nonceStore: nonces)
  #expect(refused == SyncBundleRefused(reason: .unknownBase, message: "its history no longer holds old.", deviceName: "iPad"))
  #expect(refused.errorDescription == "iPad did not send its changes: its history no longer holds old.")
  #expect(throws: SyncProtocolError.replayedNonce) {
    _ = try SyncBundleRequests.refused(refusal, answering: request, from: peer, to: "iphone_alex", nonceStore: nonces)
  }
  let forOther = try SyncBundleRequests.refusal(reason, answering: other, from: peer.id, with: peerKey)
  #expect(throws: SyncProtocolError.invalidEnvelope) {
    _ = try SyncBundleRequests.refused(forOther, answering: request, from: peer, to: "iphone_alex", nonceStore: nonces)
  }
  let stranger = try SyncBundleRequests.refusal(reason, answering: request, from: peer.id, with: P256.Signing.PrivateKey())
  #expect(throws: SyncProtocolError.invalidSignature) {
    _ = try SyncBundleRequests.refused(stranger, answering: request, from: peer, to: "iphone_alex", nonceStore: nonces)
  }
}

@Test func syncResultRequiresPeerSignatureAndRejectsTampering() throws {
  let privateKey = P256.Signing.PrivateKey()
  let result = try SyncResult(
    status: .error,
    message: "remote failed creating pack"
  ).signed(with: privateKey, fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex")

  try result.validateSignature(publicKey: privateKey.publicKey)

  var tampered = result
  tampered.message = "success"
  #expect(throws: SyncProtocolError.invalidSignature) {
    try tampered.validateSignature(publicKey: privateKey.publicKey)
  }
}

@Test func bluetoothUnpairNoticeRequiresPeerSignatureAndRejectsTampering() throws {
  let key = P256.Signing.PrivateKey()
  let notice = try BluetoothUnpairNotice(
    fromDeviceId: "ipad_alex",
    toDeviceId: "iphone_alex",
    reason: "revoked"
  ).signed(with: key)

  try notice.validateSignature(publicKey: key.publicKey)

  var tampered = notice
  tampered.reason = "different"
  #expect(throws: SyncProtocolError.invalidSignature) {
    try tampered.validateSignature(publicKey: key.publicKey)
  }

  let expired = try BluetoothUnpairNotice(
    fromDeviceId: "ipad_alex",
    toDeviceId: "iphone_alex",
    reason: "revoked"
  ).signed(with: key)
  let expiresAt = try #require(expired.expiresAt)
  #expect(throws: SyncProtocolError.insecureManifest("unpair notice is expired")) {
    try expired.validateSignature(publicKey: key.publicKey, now: expiresAt.addingTimeInterval(1))
  }
}

@Test func syncResultBundleContextBindsSignedResultToExactManifest() throws {
  let privateKey = P256.Signing.PrivateKey()
  let manifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "base_1",
    headCommit: "head_1",
    byteLength: 10,
    chunkCount: 1,
    sha256: "hash_1",
    nonce: Data("nonce-1234567".utf8)
  ).signed(with: privateKey)
  let otherManifest = try BundleManifest(
    bundleId: "bundle_1",
    repoId: "vault_abc",
    fromDeviceId: "ipad_alex",
    branch: "main",
    baseCommit: "base_1",
    headCommit: "head_2",
    byteLength: 10,
    chunkCount: 1,
    sha256: "hash_1",
    nonce: Data("nonce-1234567".utf8)
  ).signed(with: privateKey)
  let result = try SyncResult(status: .error, message: "remote failed creating pack")
    .withBundleContext(manifest: manifest)
    .signed(with: privateKey, fromDeviceId: "ipad_alex", toDeviceId: "iphone_alex")

  try result.validateSignature(publicKey: privateKey.publicKey)
  try result.validateBundleContext(manifest: manifest)
  #expect(throws: SyncProtocolError.invalidSignature) {
    try result.validateBundleContext(manifest: otherManifest)
  }
}

@Test func gitRefPolicyKeepsSQLiteDerivedStateOutOfSync() {
  #expect(GitRefPolicy.deviceBranch(deviceId: "Alex iPad") == "main")
  #expect(!GitRefPolicy.isSyncablePath(".poutine/bootstrap.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/index.sqlite"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/index.sqlite-wal"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/logs/2026-05-25.log"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/usage/usage-2026-05.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/cache/model-warmup.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/diagnostics/sync.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/tmp/reindex.tmp"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/sync/pairing-trust.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/sync/conflicts/ipad_note.json"))
  #expect(!GitRefPolicy.isSyncablePath(".poutine/incoming-bundles/incoming.bundle"))
  #expect(!GitRefPolicy.isSyncablePath("logs/2026-05-25.log"))
  #expect(!GitRefPolicy.isSyncablePath("usage/usage-2026-05.json"))
  #expect(!GitRefPolicy.isSyncablePath("cache/search.json"))
  #expect(!GitRefPolicy.isSyncablePath("diagnostics/export.json"))
  #expect(!GitRefPolicy.isSyncablePath("warmup/model.json"))
  #expect(!GitRefPolicy.isSyncablePath("sync-temp/incoming.bundle"))
  #expect(!GitRefPolicy.isSyncablePath("settings/app-settings.json"))
  #expect(!GitRefPolicy.isSyncablePath("settings/session-state.json"))
  #expect(GitRefPolicy.isSyncablePath("settings/settings.yaml"))
  // Shared list only (RULE-1): a sqlite file outside an excluded vault-root directory syncs.
  #expect(GitRefPolicy.isSyncablePath("search/index.sqlite-wal"))
  #expect(GitRefPolicy.isSyncablePath("notes/note_1.md"))
}

@Test func gitRefPolicySanitizesUnsafeRemoteRefComponents() {
  #expect(GitRefPolicy.remoteTrackingBranch(deviceId: "Alex iPad") == "refs/remotes/Alex_iPad/main")
  #expect(GitRefPolicy.remoteTrackingBranch(deviceId: "../bad.lock") == "refs/remotes/unknown_device/main")
  #expect(GitRefPolicy.remoteTrackingBranch(deviceId: "device..name") == "refs/remotes/device_name/main")
  #expect(GitRefPolicy.remoteTrackingBranch(deviceId: "@{bad}") == "refs/remotes/unknown_device/main")
  #expect(GitRefPolicy.remoteTrackingBranch(deviceId: "___") == "refs/remotes/unknown_device/main")
}

@Test func conflictInboxKeepRemoteAppliesRemoteValueAndClearsEntry() async throws {
  let fixture = try await makeConflictInboxFixture(prefix: "poutine-conflict-apply")
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.inbox.resolve(id: "ipad:tasks/shared.toml", decision: .keepRemote)

  #expect(try String(contentsOf: fixture.objectURL, encoding: .utf8) == "title = \"remote\"\n")
  #expect(try await fixture.inbox.list().isEmpty)
  #expect(!FileManager.default.fileExists(atPath: fixture.copyURL.path))
}

@Test func conflictInboxKeepRemoteDeletesObjectWhenRemoteDeletedIt() async throws {
  let fixture = try await makeConflictInboxFixture(
    prefix: "poutine-conflict-delete",
    copyPath: ".poutine/sync/conflicts/ipad_tasks_shared_deleted.toml.json",
    remoteValue: nil
  )
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.inbox.resolve(id: "ipad:tasks/shared.toml", decision: .keepRemote)

  #expect(!FileManager.default.fileExists(atPath: fixture.objectURL.path))
  #expect(try await fixture.inbox.list().isEmpty)
  #expect(!FileManager.default.fileExists(atPath: fixture.copyURL.path))
}

/// A git call in a vault folder that is already gone (a background sync after its test's
/// cleanup) reports a failure instead of aborting the test process.
@Test func runGitInAMissingFolderFailsWithoutAborting() {
  let gone = FileManager.default.temporaryDirectory.appendingPathComponent("gone-\(UUID().uuidString)")
  let result = runGit(["rev-parse", "HEAD"], cwd: gone)
  #expect(result.status != 0)
  #expect(result.out.isEmpty)
}

/// Y3: the side with no value is marked for a deleted object and for a removed field alike;
/// an empty value ("") is a value.
@Test(arguments: [
  ("", nil, "theirs", "local"),
  ("", "mine", nil, "remote"),
  ("due", "\"2026-06-20\"", nil, "remote"),
  ("due", nil, "\"2026-06-20\"", "local"),
  ("due", "", "theirs", nil),
  ("", "mine", "theirs", nil),
] as [(String, String?, String?, String?)])
func conflictFieldChangeMarksTheSideWithNoValue(field: String, local: String?, remote: String?, deleted: String?) {
  let change = ConflictFieldChange(field: field, localValue: local, remoteValue: remote, localUpdatedAt: nil, remoteUpdatedAt: nil)
  #expect(change.deleted == deleted)
}

@Test func conflictInboxMergeDecisionWritesManualConflictSidecarAndKeepsEntry() async throws {
  let fixture = try await makeConflictInboxFixture(prefix: "poutine-conflict-merge")
  defer { try? FileManager.default.removeItem(at: fixture.root) }

  try await fixture.inbox.resolve(id: "ipad:tasks/shared.toml", decision: .merge)

  #expect(try String(contentsOf: fixture.objectURL, encoding: .utf8) == "title = \"local\"\n")
  let entries = try await fixture.inbox.list()
  #expect(entries.count == 1)
  let manualPath = try #require(entries.first?.manualMergePath)
  let merged = try String(contentsOf: fixture.root.appendingPathComponent(manualPath), encoding: .utf8)
  #expect(merged.contains("<<<<<<< local"))
  #expect(merged.contains("title = \"local\""))
  #expect(merged.contains("======="))
  #expect(merged.contains("title = \"remote\""))
  #expect(merged.contains(">>>>>>> remote from iPad"))
  #expect(FileManager.default.fileExists(atPath: fixture.copyURL.path))
}

@Test func conflictInboxApplyManualMergeWritesEditedSidecarAndClearsEntry() async throws {
  let fixture = try await makeConflictInboxFixture(prefix: "poutine-conflict-apply-manual")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try await fixture.inbox.resolve(id: "ipad:tasks/shared.toml", decision: .merge)
  let entry = try #require(try await fixture.inbox.list().first)
  let manualPath = try #require(entry.manualMergePath)
  let manualURL = fixture.root.appendingPathComponent(manualPath)
  try Data("title = \"edited merge\"\n".utf8).write(to: manualURL)

  try await fixture.inbox.resolve(id: "ipad:tasks/shared.toml", decision: .applyManualMerge)

  #expect(try String(contentsOf: fixture.objectURL, encoding: .utf8) == "title = \"edited merge\"\n")
  #expect(try await fixture.inbox.list().isEmpty)
  #expect(!FileManager.default.fileExists(atPath: fixture.copyURL.path))
  #expect(!FileManager.default.fileExists(atPath: manualURL.path))
}

@Test func conflictInboxRediscoveryPreservesPromotedManualMergeState() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-conflict-rediscovery-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let objectURL = root.appendingPathComponent("tasks/shared.toml")
  try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("title = \"local\"\n".utf8).write(to: objectURL)
  let firstCopyPath = ".poutine/sync/conflicts/ipad_tasks_shared.toml.json"
  let firstCopyURL = root.appendingPathComponent(firstCopyPath)
  try FileManager.default.createDirectory(at: firstCopyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  let conflict = ConflictRecord(
    id: "tasks/shared.toml",
    path: "tasks/shared.toml",
    objectType: "tasks",
    localValue: "title = \"local\"\n",
    remoteValue: "title = \"remote\"\n"
  )
  try JSONEncoder().encode(conflict).write(to: firstCopyURL)
  let inbox = ConflictInboxManager(repoPath: root)
  try await inbox.add(ConflictInboxEntry(
    id: "ipad:tasks/shared.toml",
    objectPath: "tasks/shared.toml",
    objectType: "tasks",
    device: "iPad",
    conflictCopyPath: firstCopyPath
  ))
  try await inbox.resolve(id: "ipad:tasks/shared.toml", decision: .merge)
  let promoted = try #require(try await inbox.list().first)
  let manualPath = try #require(promoted.manualMergePath)

  let secondCopyPath = ".poutine/sync/conflicts/ipad_tasks_shared_v2.toml.json"
  try await inbox.add(ConflictInboxEntry(
    id: "ipad:tasks/shared.toml",
    objectPath: "tasks/shared.toml",
    objectType: "tasks",
    device: "iPad",
    pendingFields: ["title"],
    conflictCopyPath: secondCopyPath
  ))

  let rediscovered = try #require(try await inbox.list().first)
  #expect(rediscovered.lifecycle == .promoted)
  #expect(rediscovered.manualMergePath == manualPath)
  #expect(rediscovered.conflictCopyPath == secondCopyPath)
  #expect(rediscovered.pendingFields == ["title"])
}

@Test func syncLockFirstAcquireReportsAcquired() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-lock-first-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let lock = SyncLockManager(repoPath: root)

  let result = try await lock.acquire(deviceId: "iphone_alex")
  await lock.release()

  if case .acquired = result {} else {
    Issue.record("First sync lock acquisition should report acquired, got \(result)")
  }
}

/// No-compat (SY1): a copy that is not a record with sides (a raw file, or a whole-file record
/// without sides) is never applied; it asks for a re-sync.
@Test(arguments: [Data("# Remote note\n".utf8), Data(#"{"id":"notes/note_1.md","path":"notes/note_1.md","objectType":"notes","localValue":"a","remoteValue":"b"}"#.utf8)])
func conflictInboxRefusesACopyWithoutSides(copy: Data) async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-conflict-promote-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let copyPath = ".poutine/sync/conflicts/note_remote.json"
  let copyURL = root.appendingPathComponent(copyPath)
  try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try copy.write(to: copyURL)

  let inbox = ConflictInboxManager(repoPath: root)
  try await inbox.add(ConflictInboxEntry(
    id: "ipad:notes/note_1.md",
    objectPath: "notes/note_1.md",
    objectType: "notes",
    device: "iPad",
    conflictCopyPath: copyPath
  ))

  // S4: the list says so up front, before a keep is tried.
  let listed = try #require(try await inbox.list().first)
  #expect(await inbox.needsResync(listed))
  await #expect(throws: ConflictInboxError.staleConflict(path: "notes/note_1.md", reason: "re-sync to rebuild this conflict")) {
    try await inbox.promote(id: "ipad:notes/note_1.md")
  }
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("notes/note_1.md").path))
}

/// S27: "Keep remote" (and promote) on a sync entry with no conflict copy, or whose copy file is
/// gone, refuses: it writes nothing and the entry stays, so the user's pick of the other device's
/// version is never silently dropped while this device's file is kept.
@Test(arguments: [nil, ".poutine/sync/conflicts/gone.json"])
func keepRemoteRefusesAnEntryWithoutItsConflictCopy(copyPath: String?) async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-keep-remote-nocopy-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let objectURL = root.appendingPathComponent("notes/note_1.md")
  try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data("# Local\n".utf8).write(to: objectURL)
  let inbox = ConflictInboxManager(repoPath: root)
  let id = "ipad:notes/note_1.md"
  try await inbox.add(ConflictInboxEntry(id: id, objectPath: "notes/note_1.md", objectType: "notes", device: "iPad", conflictCopyPath: copyPath))

  let stale = ConflictInboxError.staleConflict(path: "notes/note_1.md", reason: "re-sync to rebuild this conflict")
  await #expect(throws: stale) { try await inbox.resolve(id: id, decision: .keepRemote) }
  await #expect(throws: stale) { try await inbox.promote(id: id) }

  #expect(try await inbox.list().map(\.id) == [id])
  #expect(try await inbox.list().first?.lifecycle == .temporary)
  #expect(try Data(contentsOf: objectURL) == Data("# Local\n".utf8))
}

/// S4: the conflict list flags a sync entry neither side can be kept for (no record, no sides,
/// a binary remote whose bytes are gone), and no other entry.
@Test func theConflictListFlagsOnlyEntriesThatNeedAResync() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-needs-resync-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let png = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0xFF])
  let records: [(id: String, record: ConflictRecord?, kind: ConflictInboxEntryKind?, flagged: Bool)] = [
    ("whole", ConflictRecord.wholeFile(id: "whole", path: "notes/whole.md", objectType: "notes", base: nil, local: Data("a\n".utf8), remote: Data("b\n".utf8)), nil, false),
    ("field", ConflictRecord(id: "field", path: "notes/field.md", objectType: "notes", field: "title", localValue: "a", remoteValue: "b"), nil, false),
    ("sideless", ConflictRecord(id: "sideless", path: "notes/sideless.md", objectType: "notes", localValue: "a", remoteValue: "b"), nil, true),
    ("binary", ConflictRecord.wholeFile(id: "binary", path: "attachment/a.png", objectType: "attachment", base: nil, local: png, remote: png + Data([1])), nil, true),
    ("nocopy", nil, nil, true),
    ("localsave", nil, .localSave, false),
  ]
  let inbox = ConflictInboxManager(repoPath: root)
  for item in records {
    var copyPath: String?
    if var record = item.record {
      // The binary remote's bytes are never written beside the record: they are gone.
      record.remoteSide?.bytes = nil
      copyPath = ".poutine/sync/conflicts/\(item.id).json"
      let url = root.appendingPathComponent(copyPath ?? "")
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try JSONEncoder().encode(record).write(to: url)
    }
    var entry = ConflictInboxEntry(id: "ipad:\(item.id)", objectPath: item.record?.path ?? "notes/\(item.id).md", objectType: "notes", device: "iPad", conflictCopyPath: copyPath)
    entry.entryKind = item.kind
    try await inbox.add(entry)
  }

  var flagged: [String] = []
  for entry in try await inbox.list() where await inbox.needsResync(entry) { flagged.append(entry.id) }

  #expect(flagged == records.filter(\.flagged).map { "ipad:\($0.id)" })
}

/// SD5, D4: the renderer's dropped-fields entry, written as `recordDroppedFieldsConflict` writes
/// it, decodes (a kind the enum lacks fails the whole inbox), and Restore (keep remote) writes
/// the kept text back while Discard (keep local) keeps the file as saved.
@Test(arguments: [(ConflictResolutionDecision.keepRemote, true), (.keepLocal, false)])
func aDroppedFieldsEntryDecodesAndRestoreWritesTheFieldsBack(decision: ConflictResolutionDecision, restores: Bool) async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-dropped-fields-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let written = "id = \"task_a\"\n"
  let kept = "id = \"task_a\"\npronouns = \"they\"\n"
  let objectURL = root.appendingPathComponent("task/task_a.toml")
  try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(written.utf8).write(to: objectURL)
  func side(_ text: String) -> String {
    #"{"blobOid":"\#(runGitHashObject(Data(text.utf8)))","size":\#(text.utf8.count),"binary":false,"deleted":false}"#
  }
  func json(_ text: String) throws -> String { String(decoding: try JSONEncoder().encode(text), as: UTF8.self) }
  let copyPath = ".poutine/sync/conflicts/dropped-fields_task_task_a.toml.json"
  let record = #"{"id":"dropped-fields:task/task_a.toml","path":"task/task_a.toml","objectType":"task","localValue":\#(try json(written)),"remoteValue":\#(try json(kept)),"localSide":\#(side(written)),"remoteSide":\#(side(kept))}"#
  let entry = #"[{"id":"dropped-fields:task/task_a.toml","objectPath":"task/task_a.toml","objectType":"task","device":"Fields Poutine doesn't use were removed","autoMergedFields":[],"pendingFields":[],"conflictCopyPath":"\#(copyPath)","lifecycle":"temporary","detectedAt":"2026-10-31T10:00:00.000Z","entryKind":"dropped-fields"}]"#
  let copyURL = root.appendingPathComponent(copyPath)
  try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(record.utf8).write(to: copyURL)
  try Data(entry.utf8).write(to: root.appendingPathComponent(".poutine/sync/conflict-inbox.json"))

  let inbox = ConflictInboxManager(repoPath: root)
  let listed = try await inbox.list()
  #expect(listed.map(\.entryKind) == [.droppedFields])
  #expect(await !inbox.needsResync(try #require(listed.first)))
  try await inbox.resolve(id: "dropped-fields:task/task_a.toml", decision: decision)
  #expect(try String(decoding: Data(contentsOf: objectURL), as: UTF8.self) == (restores ? kept : written))
  #expect(try await inbox.list().isEmpty)
}

/// SY1: a binary side keeps its blob OID and raw bytes (never a nil text read as deleted), two
/// binary conflicts on one path never share a resolution key, and the copy writes the remote
/// bytes beside the record.
@Test func aBinaryConflictSideKeepsItsBlobAndBytes() throws {
  let png = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01, 0xFF])
  let (side, text) = ConflictSide.reading(png)
  #expect(text == nil && side.binary && !side.deleted && side.size == 7 && side.bytes == png)
  #expect(side.blobOid == runGitHashObject(png))
  #expect(side.holds(png) && !side.holds(nil) && ConflictSide.deletion.holds(nil))
  let first = ConflictRecord.wholeFile(id: "a.png", path: "a.png", objectType: "file", base: nil, local: png, remote: png + Data([1]))
  let second = ConflictRecord.wholeFile(id: "a.png", path: "a.png", objectType: "file", base: nil, local: png, remote: png + Data([2]))
  #expect(first.localValue == nil && first.localSide?.deleted == false)
  #expect(first.resolutionKey != nil && first.resolutionKey != second.resolutionKey)
  let files = try ConflictCopyFiles.files(for: first, copyPath: ".poutine/sync/conflicts/dev_a.png.json")
  #expect(files.map(\.path) == [".poutine/sync/conflicts/dev_a.png.json", ".poutine/sync/conflicts/dev_a.png.remote.png"])
  #expect(files.last?.data == png + Data([1]))
  let decoded = try JSONDecoder().decode(ConflictRecord.self, from: files[0].data)
  #expect(decoded.remoteSide == first.remoteSide && decoded.remoteSide?.bytes == nil)
}

/// S27: a binary record read back from its stored copy (no bytes in memory) and recorded again,
/// as `SyncCoordinator.recordConflicts` does when a fast-forward is blocked, rewrites only the
/// record: the `<copy>.remote.<ext>` bytes stay, the same id survives the settle, and keeping
/// the remote still writes those bytes.
@Test func recordingAStoredBinaryRecordAgainKeepsItsRemoteBytes() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-binary-rerecord-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let local = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x0A])
  let remote = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x0B])
  let copyPath = ".poutine/sync/conflicts/ipad_attachment_a.png.json"
  let id = "ipad:attachment/a.png"
  func record(_ record: ConflictRecord) async throws {
    for file in try ConflictCopyFiles.files(for: record, copyPath: copyPath) {
      let url = root.appendingPathComponent(file.path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try VaultFileAccess.replace(file.data, at: url)
    }
    let inbox = ConflictInboxManager(repoPath: root)
    try await inbox.add(ConflictInboxEntry(id: id, objectPath: "attachment/a.png", objectType: "attachment", device: "iPad", conflictCopyPath: copyPath))
    try await inbox.settle(syncConflictsFrom: "ipad", keeping: [id])
  }
  let objectURL = root.appendingPathComponent("attachment/a.png")
  try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try local.write(to: objectURL)
  try await record(ConflictRecord.wholeFile(id: "attachment/a.png", path: "attachment/a.png", objectType: "attachment", base: nil, local: local, remote: remote))
  let bytesURL = root.appendingPathComponent(ConflictCopyFiles.remoteBytesPath(copyPath: copyPath, objectPath: "attachment/a.png"))
  #expect(try Data(contentsOf: bytesURL) == remote)

  let stored = try JSONDecoder().decode(ConflictRecord.self, from: Data(contentsOf: root.appendingPathComponent(copyPath)))
  #expect(stored.remoteSide?.bytes == nil)
  #expect(try ConflictCopyFiles.files(for: stored, copyPath: copyPath).map(\.path) == [copyPath])
  try await record(stored)

  #expect(try Data(contentsOf: bytesURL) == remote, "the re-record never removes or empties the remote bytes")
  let inbox = ConflictInboxManager(repoPath: root)
  #expect(try await inbox.list().map(\.id) == [id])
  try await inbox.resolve(id: id, decision: .keepRemote)
  #expect(try Data(contentsOf: objectURL) == remote)
}

private func runGitHashObject(_ data: Data) -> String {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("blob-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: url) }
  try? data.write(to: url)
  return runGit(["hash-object", url.path], cwd: FileManager.default.temporaryDirectory).out.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// SD2: the renderer's typed entry kind (`entryKind`) is read from the inbox file, and a sync
/// that records the same id again keeps it with the promotion and detection time.
@Test func conflictInboxKeepsTheRenderersEntryKind() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-conflict-kind-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root.appendingPathComponent(".poutine/sync"), withIntermediateDirectories: true)
  let written = #"[{"id":"object-copy:task/task_a 2.toml","objectPath":"task/task_a.toml","objectType":"task","device":"","autoMergedFields":[],"pendingFields":[],"conflictCopyPath":"task/task_a 2.toml","lifecycle":"temporary","detectedAt":"2026-06-20T19:00:00.000Z","entryKind":"object-copy"}]"#
  try Data(written.utf8).write(to: root.appendingPathComponent(".poutine/sync/conflict-inbox.json"))
  let inbox = ConflictInboxManager(repoPath: root)
  #expect(try await inbox.list().first?.entryKind == .objectCopy)

  try await inbox.add(ConflictInboxEntry(id: "object-copy:task/task_a 2.toml", objectPath: "task/task_a.toml", objectType: "task", device: ""))
  let entry = try #require(try await inbox.list().first)
  #expect(entry.entryKind == .objectCopy)
  #expect(entry.conflictCopyPath == "task/task_a 2.toml")
}

/// S27: a field this build does not know survives every inbox rewrite, a restore's flagging
/// (like the Mac's JSON spread) and a sync recording the same id again.
@Test func conflictInboxRewritesKeepFieldsThisBuildDoesNotKnow() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-conflict-unknown-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root.appendingPathComponent(".poutine/sync"), withIntermediateDirectories: true)
  let written = #"[{"id":"ipad:notes/n.md","objectPath":"notes/n.md","objectType":"notes","device":"iPad","autoMergedFields":[],"pendingFields":["title"],"lifecycle":"temporary","detectedAt":"2026-06-20T19:00:00.000Z","futureNote":"kept","futureRank":9007199254740993,"futureShape":{"a":[1.5,true,null,"x"]}}]"#
  let inboxURL = root.appendingPathComponent(".poutine/sync/conflict-inbox.json")
  try Data(written.utf8).write(to: inboxURL)
  let inbox = ConflictInboxManager(repoPath: root)
  let expected: [String: PreservedJSONValue] = [
    "futureNote": .string("kept"),
    "futureRank": .integer(9_007_199_254_740_993),
    "futureShape": .object(["a": .array([.number(1.5), .bool(true), .null, .string("x")])]),
  ]

  try await inbox.markAllBeforeRestore()
  let flagged = try #require(try await inbox.list().first)
  #expect(flagged.beforeRestore == true && flagged.unknownFields == expected)
  let raw = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: inboxURL)) as? [[String: Any]])
  #expect(raw.first?["futureNote"] as? String == "kept")

  try await inbox.add(ConflictInboxEntry(id: "ipad:notes/n.md", objectPath: "notes/n.md", objectType: "notes", device: "iPad", pendingFields: ["body"]))
  #expect(try await inbox.list().first?.unknownFields == expected)
}

/// SD2: the renderer records a copy of an object's file (`task_a 2.toml`) with the copy itself
/// as the entry's conflict copy. Keep local keeps the object's file and removes the copy; keep
/// remote writes the copy's text over the object's file and removes the copy.
@Test(arguments: [ConflictResolutionDecision.keepLocal, .keepRemote])
func conflictInboxResolvesAnObjectCopyFile(decision: ConflictResolutionDecision) async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-conflict-copy-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root.appendingPathComponent("task"), withIntermediateDirectories: true)
  try Data("name = \"Mine\"\n".utf8).write(to: root.appendingPathComponent("task/task_a.toml"))
  try Data("name = \"Theirs\"\n".utf8).write(to: root.appendingPathComponent("task/task_a 2.toml"))
  let inbox = ConflictInboxManager(repoPath: root)
  try await inbox.add(ConflictInboxEntry(
    id: "object-copy:task/task_a 2.toml",
    objectPath: "task/task_a.toml",
    objectType: "task",
    device: "",
    conflictCopyPath: "task/task_a 2.toml",
    entryKind: .objectCopy
  ))

  try await inbox.resolve(id: "object-copy:task/task_a 2.toml", decision: decision)

  let kept = try String(contentsOf: root.appendingPathComponent("task/task_a.toml"), encoding: .utf8)
  #expect(kept == (decision == .keepLocal ? "name = \"Mine\"\n" : "name = \"Theirs\"\n"))
  #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("task/task_a 2.toml").path))
  #expect(try await inbox.list().isEmpty)
}

@Test func syncTransferSummaryReportsRecordCounts() {
  #expect(SyncTransferSummary().completionMessage == "Sync complete: no changes.")
  #expect(SyncTransferSummary(committedRecordCount: 1).completionMessage == "Sync complete: committed 1 record.")
  let summary = SyncTransferSummary(committedRecordCount: 2, sentRecordCount: 3, receivedRecordCount: 5)
  #expect(summary.completionMessage == "Sync complete: committed 2, sent 3, received 5 records.")
  // Commit counts no longer drive the message — records do.
  #expect(SyncTransferSummary(sentCommitCount: 9, receivedCommitCount: 9).completionMessage == "Sync complete: no changes.")
}

private struct ConflictInboxFixture {
  let root: URL
  let objectURL: URL
  let copyURL: URL
  let inbox: ConflictInboxManager
}

private func makeConflictInboxFixture(
  prefix: String,
  objectText: String = "title = \"local\"\n",
  copyPath: String = ".poutine/sync/conflicts/ipad_tasks_shared.toml.json",
  field: String? = nil,
  localValue: String? = "title = \"local\"\n",
  remoteValue: String? = "title = \"remote\"\n"
) async throws -> ConflictInboxFixture {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)", isDirectory: true)
  let objectURL = root.appendingPathComponent("tasks/shared.toml")
  try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data(objectText.utf8).write(to: objectURL)

  let copyURL = root.appendingPathComponent(copyPath)
  try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
  let id = field.map { "tasks/shared.toml#\($0)" } ?? "tasks/shared.toml"
  let conflict = field == nil
    ? ConflictRecord.wholeFile(id: id, path: "tasks/shared.toml", objectType: "tasks", base: nil, local: localValue.map { Data($0.utf8) }, remote: remoteValue.map { Data($0.utf8) })
    : ConflictRecord(id: id, path: "tasks/shared.toml", objectType: "tasks", field: field, localValue: localValue, remoteValue: remoteValue)
  try JSONEncoder().encode(conflict).write(to: copyURL)

  let inbox = ConflictInboxManager(repoPath: root)
  try await inbox.add(ConflictInboxEntry(
    id: field.map { "ipad:tasks/shared.toml#\($0)" } ?? "ipad:tasks/shared.toml",
    objectPath: "tasks/shared.toml",
    objectType: "tasks",
    device: "iPad",
    conflictCopyPath: copyPath
  ))
  return ConflictInboxFixture(root: root, objectURL: objectURL, copyURL: copyURL, inbox: inbox)
}
