import CoreImage
import Foundation
import Network
import Testing
@testable import PoutineLanApple
@testable import PoutinePairingQRApple
@testable import PoutineSyncCore

private func advertisedIdentity(code: String = PairingCode.generate(), name: String = "Alex's MacBook Pro") throws -> (session: BluetoothPairingActiveSession, signing: P256.Signing.PrivateKey) {
  let signing = P256.Signing.PrivateKey()
  let identity = BluetoothPairingIdentity(
    deviceId: "mac-6F1C",
    deviceName: name,
    pairingSessionId: UUID().uuidString,
    pairingCode: code,
    nonce: Data((0 ..< 16).map { _ in UInt8.random(in: 0 ... 255) }).base64EncodedString(),
    publicKey: signing.publicKey.rawRepresentation,
    syncKeyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  )
  return (try BluetoothPairingStateMachine.advertiseIdentitySession(identity: identity), signing)
}

/// The responder's secret tag key in these tests.
private let responderTagKey = Data((0..<32).map { UInt8($0) })

private func respond(to identity: BluetoothPairingIdentity, credential: PairingCredential) throws -> BluetoothPairingOutgoingResponse {
  try BluetoothPairingStateMachine.createPairingResponse(
    discoveredIdentity: identity,
    responderDeviceId: "iphone-2B9A",
    responderDeviceName: "Alex's iPhone",
    responderSigningPublicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation,
    responderSyncKeyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation,
    responderTagKey: responderTagKey,
    credential: credential
  )
}

// MARK: - Pairing code

@Test func pairingCodeIsThirtyCrockfordCharactersWithAtLeast128RandomBits() {
  let code = PairingCode.generate()
  #expect(code.count == PairingCode.length)
  #expect(PairingCode.length == 30)
  #expect(PairingCode.secretLength * 5 >= 128)
  #expect(code.allSatisfy { PairingCode.alphabet.contains($0) })
  #expect(Set((0 ..< 20).map { _ in PairingCode.generate() }).count == 20)
  #expect(PairingCode.isValid(code))
  // The entropy is real only if every secret character can be any of the 32 symbols:
  // 200 codes draw 5,200 characters (~160 per symbol), so a narrowed generator shows.
  let drawn = Set((0 ..< 200).flatMap { _ in PairingCode.generate().prefix(PairingCode.secretLength) })
  #expect(drawn == Set(PairingCode.alphabet))
}

@Test func pairingCodeParsingAcceptsSpacesHyphensCaseAndLookAlikes() throws {
  let code = PairingCode.generate()
  let grouped = PairingCode.grouped(code)
  #expect(grouped.split(separator: " ").map(\.count) == [5, 5, 5, 5, 5, 5])
  #expect(try PairingCode.normalized(grouped) == code)
  #expect(try PairingCode.normalized(grouped.lowercased()) == code)
  #expect(try PairingCode.normalized(grouped.replacingOccurrences(of: " ", with: "-")) == code)
  #expect(try PairingCode.normalized("  \(code.lowercased())\n") == code)
  // Crockford look-alikes: O reads as 0, I and L read as 1.
  let withZeroAndOne = "01" + String(code.dropFirst(2).prefix(PairingCode.secretLength - 2))
  let checked = withZeroAndOne + PairingCode.checkCharacters(for: withZeroAndOne)
  #expect(try PairingCode.normalized("O" + "I" + checked.dropFirst(2)) == checked)
  #expect(try PairingCode.normalized("o" + "l" + checked.dropFirst(2)) == checked)
}

@Test func pairingCodeParsingRejectsOutsideTheBase32AlphabetWrongLengthAndTypos() throws {
  let code = PairingCode.generate()
  // U is not in Crockford base32; punctuation never is.
  #expect(throws: PairingCodeError.invalidCharacter("U")) { try PairingCode.normalized("U" + code.dropFirst()) }
  #expect(throws: PairingCodeError.invalidCharacter("!")) { try PairingCode.normalized(code + "!") }
  #expect(throws: PairingCodeError.wrongLength(29)) { try PairingCode.normalized(String(code.dropLast())) }
  #expect(throws: PairingCodeError.wrongLength(0)) { try PairingCode.normalized("   ") }
  #expect(throws: PairingCodeError.wrongLength(6)) { try PairingCredential.parse("123 456") }
  // One wrong character in the secret: the check characters catch it locally.
  let first = try #require(code.first)
  let replacement = try #require(PairingCode.alphabet.first { $0 != first })
  let typo = String(replacement) + code.dropFirst()
  #expect(throws: PairingCodeError.checksumMismatch) { try PairingCode.normalized(typo) }
  #expect(PairingCodeError.checksumMismatch.errorDescription?.contains("typo") == true)
}

// MARK: - QR payload

@Test func pairingInvitationRoundTripsThroughItsQrPayload() throws {
  let (session, _) = try advertisedIdentity(name: "Alex's Mac & iPad + 🍁 = ?")
  let invitation = try #require(PairingInvitation(identity: session.identity))
  let uri = invitation.uri
  #expect(uri.hasPrefix("poutine-pair:v2?"))
  // The secret, session, nonce, device and fingerprint are all in the payload…
  #expect(try PairingInvitation.parse(uri) == invitation)
  #expect(try PairingCredential.parse(uri) == .invitation(invitation))
  #expect(try PairingCredential.parse("  \(uri)\n").code == session.identity.pairingCode)
  // …and the fingerprint is the SHA-256 of the advertised keys (32 bytes, base64url).
  #expect(invitation.fingerprint == PairingFingerprint.compute(identity: session.identity))
  #expect(invitation.fingerprint.count == 43)
  #expect(!invitation.fingerprint.contains("="))
  // The typed form is the same secret.
  #expect(try PairingCredential.parse(invitation.groupedCode) == .typedCode(invitation.code))
}

@Test func pairingInvitationRejectsOtherVersionsAndMalformedPayloads() throws {
  let (session, _) = try advertisedIdentity()
  let uri = try #require(PairingInvitation(identity: session.identity)).uri
  #expect(throws: PairingCodeError.malformedInvitation) {
    try PairingCredential.parse(uri.replacingOccurrences(of: "poutine-pair:v2", with: "poutine-pair:v3"))
  }
  #expect(throws: PairingCodeError.malformedInvitation) { try PairingInvitation.parse("https://example.com/?c=1") }
  #expect(throws: PairingCodeError.malformedInvitation) {
    try PairingInvitation.parse(uri.replacingOccurrences(of: "&fp=", with: "&xx="))
  }
  // A tampered secret in the QR fails its check characters.
  let invitation = try PairingInvitation.parse(uri)
  let tampered = uri.replacingOccurrences(of: "c=\(invitation.code)", with: "c=\(String(invitation.code.reversed()))")
  #expect(throws: PairingCodeError.self) { try PairingInvitation.parse(tampered) }
}

@Test func pairingQrCodeEncodesTheInvitationPayload() throws {
  let (session, _) = try advertisedIdentity()
  let uri = try #require(PairingInvitation(identity: session.identity)).uri
  let rows = try #require(CoreImagePairingQr().modules(for: uri))
  // Square, a valid QR size (21 + 4k), finder patterns in three corners only.
  #expect(rows.count >= 21 && (rows.count - 21) % 4 == 0)
  #expect(rows.allSatisfy { $0.count == rows.count })
  #expect(rows[0].hasPrefix("1111111") && rows[0].hasSuffix("1111111"))
  // Bottom-left holds a finder; the bottom-right has none. Data modules may run seven dark in a row at the
  // right end of the last row (about 1 in 128 invitations), so a row suffix proves nothing. A finder is
  // followed by a light separator column, and the whole 7x7 block at the bottom-right is not a finder.
  let last = rows.count - 1
  #expect(rows[last].hasPrefix("1111111") && Array(rows[last])[7] == "0")
  let finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"]
  #expect((last - 6 ... last).map { String(Array(rows[$0]).suffix(7)) } != finder)

  // Decode the matrix (top row first, as the renderer draws it) with CoreImage.
  let quiet = 4, scale = 8
  let size = (rows.count + 2 * quiet) * scale
  var pixels = [UInt8](repeating: 255, count: size * size)
  for (y, row) in rows.enumerated() {
    for (x, module) in row.enumerated() where module == "1" {
      for dy in 0 ..< scale {
        for dx in 0 ..< scale {
          pixels[((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx] = 0
        }
      }
    }
  }
  let provider = try #require(CGDataProvider(data: Data(pixels) as CFData))
  let cgImage = try #require(CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: size, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent))
  let detector = try #require(CIDetector(ofType: CIDetectorTypeQRCode, context: CIContext(options: [.useSoftwareRenderer: true]), options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]))
  let decoded = detector.features(in: CIImage(cgImage: cgImage)).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
  #expect(decoded == [uri])
}

// MARK: - Handshake (state machine)

@Test func pairingWithTheWrongSecretFailsToOpenTheEnvelope() throws {
  let (session, _) = try advertisedIdentity()
  let outgoing = try respond(to: session.identity, credential: .typedCode(PairingCode.generate()))
  var live: BluetoothPairingActiveSession? = session
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(outgoing.response, session: &live, sessionLifetime: 120)
  }
  #expect(live != nil) // a wrong code doesn't consume the session
}

@Test func scannedFingerprintMismatchIsRejectedBeforeAnythingIsSealed() throws {
  let (session, _) = try advertisedIdentity()
  let invitation = try #require(PairingInvitation(identity: session.identity))
  // A man in the middle re-advertises the session with its own pairing agreement key.
  var impostor = session.identity
  impostor.pairingCode = nil
  impostor.keyAgreementPublicKey = P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  #expect(throws: BluetoothPairingError.fingerprintMismatch) { _ = try respond(to: impostor, credential: .invitation(invitation)) }
  // …or with its own long-term keys.
  var impostorSync = session.identity
  impostorSync.syncKeyAgreementPublicKey = P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
  #expect(throws: BluetoothPairingError.fingerprintMismatch) { _ = try respond(to: impostorSync, credential: .invitation(invitation)) }
  // The genuine advertisement passes.
  _ = try respond(to: session.identity, credential: .invitation(invitation))
}

@Test func scannedInvitationForAnotherSessionIsRejected() throws {
  let (session, _) = try advertisedIdentity()
  var invitation = try #require(PairingInvitation(identity: session.identity))
  invitation.pairingSessionId = UUID().uuidString
  #expect(throws: BluetoothPairingError.pairingSessionExpired) { _ = try respond(to: session.identity, credential: .invitation(invitation)) }
}

@Test func expiredAndReusedSessionsAreRejected() throws {
  let start = Date(timeIntervalSince1970: 5_000)
  let signing = P256.Signing.PrivateKey()
  let code = PairingCode.generate()
  let session = try BluetoothPairingStateMachine.advertiseIdentitySession(
    identity: BluetoothPairingIdentity(
      deviceId: "mac", deviceName: "Mac", pairingSessionId: "s", pairingCode: code, nonce: "n",
      publicKey: signing.publicKey.rawRepresentation,
      syncKeyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation
    ),
    now: start
  )
  let outgoing = try respond(to: session.identity, credential: .typedCode(code))

  var expiring: BluetoothPairingActiveSession? = session
  #expect(throws: BluetoothPairingError.pairingSessionExpired) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(outgoing.response, session: &expiring, sessionLifetime: 120, now: start.addingTimeInterval(121))
  }
  #expect(expiring == nil)

  var single: BluetoothPairingActiveSession? = session
  _ = try BluetoothPairingStateMachine.acceptPairingResponse(outgoing.response, session: &single, sessionLifetime: 120, now: start.addingTimeInterval(10))
  #expect(throws: BluetoothPairingError.pairingSessionExpired) {
    _ = try BluetoothPairingStateMachine.acceptPairingResponse(outgoing.response, session: &single, sessionLifetime: 120, now: start.addingTimeInterval(11))
  }
}

/// One pairing up to the initiator's (unconfirmed) acceptance, which carries its sealed tag key.
private func acceptedPairing(acceptedAt: Date = Date()) throws -> (
  outgoing: BluetoothPairingOutgoingResponse, accepted: BluetoothPairingAcceptedResponse,
  initiatorTagKey: Data, acceptance: BluetoothPairingAcceptance
) {
  let (session, signing) = try advertisedIdentity()
  let outgoing = try respond(to: session.identity, credential: .typedCode(try #require(session.identity.pairingCode)))
  var live: BluetoothPairingActiveSession? = session
  let accepted = try BluetoothPairingStateMachine.acceptPairingResponse(outgoing.response, session: &live, sessionLifetime: 120)
  let initiatorTagKey = LanDiscoveryTag.ownKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey(), generation: 0)
  let acceptance = try BluetoothPairingAcceptance(
    pairingSessionId: outgoing.response.pairingSessionId,
    acceptingDeviceId: session.identity.deviceId,
    acceptingDeviceName: session.identity.deviceName,
    acceptingPublicKey: try #require(session.identity.publicKey),
    acceptingSyncKeyAgreementPublicKey: try #require(session.identity.syncKeyAgreementPublicKey),
    acceptedDeviceId: outgoing.response.deviceId,
    acceptedDeviceName: outgoing.response.deviceName,
    acceptedPublicKey: accepted.payload.publicKey,
    acceptedSyncKeyAgreementPublicKey: accepted.payload.syncKeyAgreementPublicKey,
    sealedTagKey: try accepted.keys.sealTagKey(initiatorTagKey),
    locator: "pt",
    offerDigest: "offer-digest",
    acceptedAt: acceptedAt
  ).signed(with: signing)
  return (outgoing, accepted, initiatorTagKey, acceptance)
}

@Test func acceptanceKeyConfirmationOnlyVerifiesWithTheSameDerivedKey() throws {
  let (outgoing, accepted, _, acceptance) = try acceptedPairing()
  // Without the code, a man in the middle can sign an acceptance but not confirm it.
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) { try acceptance.validateKeyConfirmation(outgoing.keys.confirmationKey) }
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) {
    try acceptance.confirmed(with: SymmetricKey(size: .bits256)).validateKeyConfirmation(outgoing.keys.confirmationKey)
  }
  try acceptance.confirmed(with: accepted.keys.confirmationKey).validateKeyConfirmation(outgoing.keys.confirmationKey)
}

/// The secret tag keys cross only under the pairing keys: the responder's inside the sealed
/// response, the initiator's sealed into its (cleartext, signed) acceptance. Neither is in
/// the clear on the wire, only the two pairing ends can open them, and a swapped sealed key
/// breaks the acceptance's key confirmation.
@Test func pairingExchangesSecretTagKeysUnderThePairingKeys() throws {
  let (outgoing, accepted, initiatorTagKey, unconfirmed) = try acceptedPairing()
  let acceptance = unconfirmed.confirmed(with: accepted.keys.confirmationKey)
  #expect(try JSONEncoder().encode(outgoing.response).range(of: responderTagKey.base64EncodedData()) == nil)
  #expect(accepted.payload.tagKey == responderTagKey)
  #expect(try JSONEncoder().encode(acceptance).range(of: initiatorTagKey.base64EncodedData()) == nil)
  #expect(try outgoing.keys.openTagKey(acceptance.sealedTagKey) == initiatorTagKey)

  // Someone who saw the pairing-mode TXT (public keys, no code) holds other keys: nothing opens.
  let stranger = try acceptedPairing()
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) { try stranger.outgoing.keys.openTagKey(acceptance.sealedTagKey) }
  // A short key is refused, and a swapped sealed key fails the key confirmation.
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) {
    try outgoing.keys.openTagKey(try accepted.keys.sealTagKey(Data(initiatorTagKey.prefix(16))))
  }
  var swapped = acceptance
  swapped.sealedTagKey = try accepted.keys.sealTagKey(LanDiscoveryTag.ownKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey(), generation: 0))
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) { try swapped.validateKeyConfirmation(outgoing.keys.confirmationKey) }
}

/// The acceptance's signing payload gained the sealed tag key, so its protocol name moved to
/// v2: an acceptance under the v1 name is refused even with a valid key.
@Test func acceptanceCarriesTheV3ProtocolName() throws {
  let (_, _, _, acceptance) = try acceptedPairing()
  let key = try P256.Signing.PublicKey(rawRepresentation: acceptance.acceptingPublicKey)
  #expect(BluetoothPairingAcceptance.protocolName == "poutine.bluetooth.pairing.acceptance.v3")
  #expect(acceptance.protocolName == BluetoothPairingAcceptance.protocolName)
  try acceptance.validateSignature(publicKey: key)
  var v1 = acceptance
  v1.protocolName = "poutine.bluetooth.pairing.acceptance.v1"
  #expect(throws: BluetoothPairingError.invalidPairingAcceptance) { try v1.validateSignature(publicKey: key) }
}

@Test func pairingTxtRecordCarriesOnlyTheLocatorNeverTheCodeKeysOrNames() throws {
  let (session, _) = try advertisedIdentity()
  let code = try #require(session.identity.pairingCode)
  let locator = try #require(PairingLocator.token(code: code))
  let txt = LanDiscovery.makeTxtRecord(tag: "tag", pairingLocator: locator)
  #expect(Set(txt.keys) == ["pv", "tag", "pt"])
  #expect(!txt.values.contains { $0.contains(code) })
  let parsed = try #require(LanDiscovery.parseTxt(NWTXTRecord(txt)))
  #expect(parsed.pairingLocator == locator)
}

@Test func pairingOfferOpensOnlyUnderItsCodeAndCarriesTheIdentity() throws {
  let (session, _) = try advertisedIdentity()
  let code = try #require(session.identity.pairingCode)
  let sealed = try PairingOffer.seal(session.identity, code: code)
  #expect(sealed == (try PairingOffer.seal(session.identity, code: code)))
  let opened = try PairingOffer.open(sealed, code: code.lowercased())
  #expect(opened.deviceId == session.identity.deviceId)
  #expect(opened.pairingCode == nil)
  #expect(PairingFingerprint.compute(identity: opened) == PairingInvitation(identity: session.identity)?.fingerprint)
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) { try PairingOffer.open(sealed, code: PairingCode.generate()) }
  var tampered = sealed
  tampered[tampered.count - 1] ^= 1
  #expect(throws: BluetoothPairingError.invalidPairingEnvelope) { try PairingOffer.open(tampered, code: code) }
}

/// Signs `message`, sends it through the wire codec, and expects the received copy to sign the
/// same bytes and verify.
private func expectVerifiesAfterTheWire<Message: SignedPairingMessage>(
  _ message: Message, wrap: (Message) -> BluetoothSyncEnvelope, unwrap: (BluetoothSyncEnvelope) -> Message?
) throws {
  let signing = P256.Signing.PrivateKey()
  let sent = try message.signed(with: signing)
  let codec = BluetoothEnvelopeCodec()
  let received = try #require(unwrap(try codec.decode(codec.encode(wrap(sent)))))
  #expect(received.signingPayload == sent.signingPayload)
  try received.validateSignature(publicKey: signing.publicKey)
}

/// Pairing messages sign whole-second dates. ISO8601DateFormatter rounds a date in the last
/// 0.5 ms of a second up, while the wire's JSON `.iso8601` truncates it, so a message dated
/// then failed verification after the trip ("pairing completion payload could not be
/// verified", about 1 in 2,000). The date is floored when the message is made and again
/// when it is signed, so a date set later is covered too.
@Test func pairingMessagesDatedInTheLastHalfMillisecondOfASecondVerifyAfterTheWire() throws {
  let late = Date(timeIntervalSince1970: 1_800_000_000.9996)
  let truncated = UtcTimestamp.millisecondDate(late)
  let acceptance = try acceptedPairing(acceptedAt: late).acceptance
  try expectVerifiesAfterTheWire(acceptance, wrap: BluetoothSyncEnvelope.pairingAcceptance) {
    guard case .pairingAcceptance(let message) = $0 else { return nil }
    return message
  }
  let completion = BluetoothPairingCompletion(pairingSessionId: "session", acceptingDeviceId: "mac", acceptedDeviceId: "phone", completedAt: late)
  var completedLater = completion
  completedLater.completedAt = late
  for message in [completion, completedLater] {
    try expectVerifiesAfterTheWire(message, wrap: BluetoothSyncEnvelope.pairingCompletion) {
      guard case .pairingCompletion(let message) = $0 else { return nil }
      return message
    }
  }
  let rejection = BluetoothPairingRejection(
    pairingSessionId: "session", acceptingDeviceId: "mac", rejectedDeviceId: "phone", reason: "declined", message: "Declined", rejectedAt: late
  )
  try expectVerifiesAfterTheWire(rejection, wrap: BluetoothSyncEnvelope.pairingRejection) {
    guard case .pairingRejection(let message) = $0 else { return nil }
    return message
  }
  #expect([acceptance.acceptedAt, completion.completedAt, rejection.rejectedAt] == [truncated, truncated, truncated])
}

@Test func aPairingLocatorIsRecognisedOnlyForACodeThisDeviceHolds() throws {
  let code = PairingCode.generate()
  let locator = try #require(PairingLocator.token(code: code))
  let raw = LanDiscovery.RawAdvertisement(protocolVersion: VaultFormatContract.lanProtocolVersion, tag: nil, pairingLocator: locator)
  let found = try #require(LanDiscovery.recognise(raw, candidates: [], localVaultId: nil, wantedLocators: [locator]))
  #expect(found.pairingLocator == locator)
  #expect(found.deviceId == PairingLocator.endpointKey(token: locator))
  #expect(LanDiscovery.recognise(raw, candidates: [], localVaultId: nil) == nil)
  let other = try #require(PairingLocator.token(code: PairingCode.generate()))
  #expect(LanDiscovery.recognise(raw, candidates: [], localVaultId: nil, wantedLocators: [other]) == nil)
}
