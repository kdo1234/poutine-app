import Crypto
import Foundation
import PoutineLogging

public struct BluetoothPairingIdentity: Codable, Equatable, Sendable {
  public var deviceId: String
  public var deviceName: String
  public var pairingSessionId: String?
  public var pairingCode: String?
  public var nonce: String?
  public var publicKey: Data?
  public var syncKeyAgreementPublicKey: Data?
  public var keyAgreementPublicKey: Data?

  /// `pairingCode` is the initiator's secret `PairingCode` — held only on the device
  /// showing it, never encoded or advertised.
  public init(
    deviceId: String,
    deviceName: String,
    pairingSessionId: String? = nil,
    pairingCode: String? = nil,
    nonce: String? = nil,
    publicKey: Data? = nil,
    syncKeyAgreementPublicKey: Data? = nil,
    keyAgreementPublicKey: Data? = nil
  ) {
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.pairingSessionId = pairingSessionId
    self.pairingCode = pairingCode
    self.nonce = nonce
    self.publicKey = publicKey
    self.syncKeyAgreementPublicKey = syncKeyAgreementPublicKey
    self.keyAgreementPublicKey = keyAgreementPublicKey
  }

  enum CodingKeys: String, CodingKey {
    case deviceId
    case deviceName
    case pairingSessionId
    case nonce
    case publicKey
    case syncKeyAgreementPublicKey
    case keyAgreementPublicKey
  }
}

public extension BluetoothPairingIdentity {
  /// The complete public pairing identity a peer must advertise to be treated as
  /// pairable: all five fields present, or nil. Single source of the "pairable"
  /// invariant shared by iOS discovery forwarding and the Mac sync helper, so the
  /// two platforms can't disagree on which advertisements count as pairable.
  struct PublicPairingFields: Sendable, Equatable {
    public let publicKey: Data
    public let syncKeyAgreementPublicKey: Data
    public let keyAgreementPublicKey: Data
    public let pairingSessionId: String
    public let nonce: String
  }

  var publicPairingFields: PublicPairingFields? {
    guard let publicKey,
          let syncKeyAgreementPublicKey,
          let keyAgreementPublicKey,
          let pairingSessionId,
          let nonce else { return nil }
    return PublicPairingFields(
      publicKey: publicKey,
      syncKeyAgreementPublicKey: syncKeyAgreementPublicKey,
      keyAgreementPublicKey: keyAgreementPublicKey,
      pairingSessionId: pairingSessionId,
      nonce: nonce
    )
  }
}

public struct BluetoothPairingResponse: Codable, Equatable, Sendable {
  public var deviceId: String
  public var deviceName: String
  public var pairingSessionId: String
  public var keyAgreementPublicKey: Data
  public var encryptedPayload: Data

  public init(
    deviceId: String,
    deviceName: String,
    pairingSessionId: String,
    keyAgreementPublicKey: Data,
    encryptedPayload: Data
  ) {
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.pairingSessionId = pairingSessionId
    self.keyAgreementPublicKey = keyAgreementPublicKey
    self.encryptedPayload = encryptedPayload
  }
}

public struct BluetoothPairingResponsePayload: Codable, Equatable, Sendable {
  public var publicKey: Data
  public var syncKeyAgreementPublicKey: Data
  /// The responder's secret Bonjour tag key (`LanDiscoveryTag.ownKeyData`): sealed here so
  /// only the device that showed the code learns it.
  public var tagKey: Data

  public init(publicKey: Data, syncKeyAgreementPublicKey: Data, tagKey: Data) {
    self.publicKey = publicKey
    self.syncKeyAgreementPublicKey = syncKeyAgreementPublicKey
    self.tagKey = tagKey
  }
}

public struct BluetoothPairingAcceptance: SignedPairingMessage, Codable, Equatable, Sendable {
  public static let protocolName = "poutine.bluetooth.pairing.acceptance.v3"
  public static let invalidSignatureError = BluetoothPairingError.invalidPairingAcceptance

  public var protocolName: String
  public var pairingSessionId: String
  public var acceptingDeviceId: String
  public var acceptingDeviceName: String
  public var acceptingPublicKey: Data
  public var acceptingSyncKeyAgreementPublicKey: Data
  public var acceptedDeviceId: String
  public var acceptedDeviceName: String
  public var acceptedPublicKey: Data
  public var acceptedSyncKeyAgreementPublicKey: Data
  /// The accepting device's secret Bonjour tag key, sealed under the pairing keys
  /// (`BluetoothPairingKeys.sealTagKey`): the acceptance itself travels in cleartext.
  public var sealedTagKey: Data
  /// The pairing locator (`pt`) the scanner dialed and the digest of the sealed `PairingOffer` it
  /// was shown: signed, so an offer swapped on the way fails the signature check.
  public var locator: String
  public var offerDigest: String
  public var acceptedAt: Date
  public var nonce: Data
  public var signature: Data?
  /// v2: HMAC-SHA256 over `signingPayload` under the pairing confirmation key. Only a
  /// device that knows the pairing code AND holds the advertised pairing key-agreement
  /// private key can produce it, so the responder knows the acceptance (and the keys it
  /// pins) came from the device that showed the code, not a man in the middle.
  public var keyConfirmation: Data?

  public init(
    pairingSessionId: String,
    acceptingDeviceId: String,
    acceptingDeviceName: String,
    acceptingPublicKey: Data,
    acceptingSyncKeyAgreementPublicKey: Data,
    acceptedDeviceId: String,
    acceptedDeviceName: String,
    acceptedPublicKey: Data,
    acceptedSyncKeyAgreementPublicKey: Data,
    sealedTagKey: Data,
    locator: String,
    offerDigest: String,
    acceptedAt: Date = Date(),
    nonce: Data = Data(UUID().uuidString.utf8),
    signature: Data? = nil,
    keyConfirmation: Data? = nil
  ) {
    self.protocolName = Self.protocolName
    self.keyConfirmation = keyConfirmation
    self.pairingSessionId = pairingSessionId
    self.acceptingDeviceId = acceptingDeviceId
    self.acceptingDeviceName = acceptingDeviceName
    self.acceptingPublicKey = acceptingPublicKey
    self.acceptingSyncKeyAgreementPublicKey = acceptingSyncKeyAgreementPublicKey
    self.acceptedDeviceId = acceptedDeviceId
    self.acceptedDeviceName = acceptedDeviceName
    self.acceptedPublicKey = acceptedPublicKey
    self.acceptedSyncKeyAgreementPublicKey = acceptedSyncKeyAgreementPublicKey
    self.sealedTagKey = sealedTagKey
    self.locator = locator
    self.offerDigest = offerDigest
    self.acceptedAt = UtcTimestamp.millisecondDate(acceptedAt)
    self.nonce = nonce
    self.signature = signature
  }

  public var signingPayload: Data {
    [
      Self.protocolName,
      pairingSessionId,
      acceptingDeviceId,
      acceptingDeviceName,
      acceptingPublicKey.base64EncodedString(),
      acceptingSyncKeyAgreementPublicKey.base64EncodedString(),
      acceptedDeviceId,
      acceptedDeviceName,
      acceptedPublicKey.base64EncodedString(),
      acceptedSyncKeyAgreementPublicKey.base64EncodedString(),
      sealedTagKey.base64EncodedString(),
      locator,
      offerDigest,
      UtcTimestamp.string(from: acceptedAt),
      nonce.base64EncodedString(),
    ].joined(separator: "\n").data(using: .utf8) ?? Data()
  }

  /// A copy carrying the key confirmation for `confirmationKey` (initiator side).
  public func confirmed(with confirmationKey: SymmetricKey) -> BluetoothPairingAcceptance {
    var copy = self
    copy.keyConfirmation = Data(HMAC<SHA256>.authenticationCode(for: signingPayload, using: confirmationKey))
    return copy
  }

  /// Responder side: the acceptance must carry a confirmation made with the same
  /// pairing keys this device derived.
  public func validateKeyConfirmation(_ confirmationKey: SymmetricKey) throws {
    guard let keyConfirmation,
          HMAC<SHA256>.isValidAuthenticationCode(keyConfirmation, authenticating: signingPayload, using: confirmationKey) else {
      throw BluetoothPairingError.invalidPairingAcceptance
    }
  }
}

/// A pairing message signed by the device that sends it (acceptance, completion, rejection):
/// one owner for signing and verification so the three can't drift (a copy-paste once made a
/// bad rejection signature report itself as a bad ACCEPTANCE).
public protocol SignedPairingMessage {
  static var protocolName: String { get }
  /// What `validateSignature` throws for this message type.
  static var invalidSignatureError: BluetoothPairingError { get }
  var protocolName: String { get }
  var signature: Data? { get set }
  /// The canonical bytes the signature covers.
  var signingPayload: Data { get }
}

public extension SignedPairingMessage {
  func signed(with privateKey: P256.Signing.PrivateKey) throws -> Self {
    var copy = self
    copy.signature = try privateKey.signature(for: signingPayload).derRepresentation
    return copy
  }

  /// Throws `invalidSignatureError` for a wrong protocol, a missing or malformed signature,
  /// or one that doesn't verify under `publicKey`.
  func validateSignature(publicKey: P256.Signing.PublicKey) throws {
    guard protocolName == Self.protocolName,
          let signature,
          let ecdsa = SurfacedSyncFailure.optional("sync.bluetooth_pairing_state_machine.validate_signature_8674", { try P256.Signing.ECDSASignature(derRepresentation: signature) }),
          publicKey.isValidSignature(ecdsa, for: signingPayload) else {
      throw Self.invalidSignatureError
    }
  }
}

public struct BluetoothPairingCompletion: SignedPairingMessage, Codable, Equatable, Sendable {
  public static let protocolName = "poutine.bluetooth.pairing.completion.v1"
  public static let invalidSignatureError = BluetoothPairingError.invalidPairingCompletion

  public var protocolName: String
  public var pairingSessionId: String
  public var acceptingDeviceId: String
  public var acceptedDeviceId: String
  public var acceptanceSignatureDigest: String
  public var completedAt: Date
  public var nonce: Data
  public var signature: Data?

  public init(
    pairingSessionId: String,
    acceptingDeviceId: String,
    acceptedDeviceId: String,
    acceptanceSignatureDigest: String = "",
    completedAt: Date = Date(),
    nonce: Data = Data(UUID().uuidString.utf8),
    signature: Data? = nil
  ) {
    self.protocolName = Self.protocolName
    self.pairingSessionId = pairingSessionId
    self.acceptingDeviceId = acceptingDeviceId
    self.acceptedDeviceId = acceptedDeviceId
    self.acceptanceSignatureDigest = acceptanceSignatureDigest
    self.completedAt = UtcTimestamp.millisecondDate(completedAt)
    self.nonce = nonce
    self.signature = signature
  }

  public var signingPayload: Data {
    [
      Self.protocolName,
      pairingSessionId,
      acceptingDeviceId,
      acceptedDeviceId,
      acceptanceSignatureDigest,
      UtcTimestamp.string(from: completedAt),
      nonce.base64EncodedString(),
    ].joined(separator: "\n").data(using: .utf8) ?? Data()
  }

  public func validateAcceptanceBinding(_ acceptance: BluetoothPairingAcceptance) throws {
    guard !acceptanceSignatureDigest.isEmpty,
          acceptanceSignatureDigest == Self.acceptanceSignatureDigest(for: acceptance) else {
      throw BluetoothPairingError.invalidPairingCompletion
    }
  }

  public static func acceptanceSignatureDigest(for acceptance: BluetoothPairingAcceptance) -> String {
    var transcript = Data()
    transcript.append(acceptance.signingPayload)
    transcript.append(Data("\n".utf8))
    transcript.append(acceptance.signature ?? Data())
    return SHA256.hash(data: transcript).map { String(format: "%02x", $0) }.joined()
  }
}

public struct BluetoothPairingRejection: SignedPairingMessage, Codable, Equatable, Sendable {
  public static let protocolName = "poutine.bluetooth.pairing.rejection.v1"
  public static let invalidSignatureError = BluetoothPairingError.invalidPairingRejection

  public var protocolName: String
  public var pairingSessionId: String
  public var acceptingDeviceId: String
  public var rejectedDeviceId: String
  public var reason: String
  public var message: String
  public var rejectedAt: Date
  public var nonce: Data
  public var signature: Data?

  public init(
    pairingSessionId: String,
    acceptingDeviceId: String,
    rejectedDeviceId: String,
    reason: String,
    message: String,
    rejectedAt: Date = Date(),
    nonce: Data = Data(UUID().uuidString.utf8),
    signature: Data? = nil
  ) {
    self.protocolName = Self.protocolName
    self.pairingSessionId = pairingSessionId
    self.acceptingDeviceId = acceptingDeviceId
    self.rejectedDeviceId = rejectedDeviceId
    self.reason = reason
    self.message = message
    self.rejectedAt = UtcTimestamp.millisecondDate(rejectedAt)
    self.nonce = nonce
    self.signature = signature
  }

  public var signingPayload: Data {
    [
      Self.protocolName,
      pairingSessionId,
      acceptingDeviceId,
      rejectedDeviceId,
      reason,
      message,
      UtcTimestamp.string(from: rejectedAt),
      nonce.base64EncodedString(),
    ].joined(separator: "\n").data(using: .utf8) ?? Data()
  }

}

/// W1: every case fails a pairing, so its class is `pairing` (shown in the pairing flow).
public enum BluetoothPairingError: Error, Equatable, LocalizedError, Sendable, SyncErrorClassifying {
  public var syncErrorClass: SyncErrorClass { .pairing }

  case peerNotFound(String)
  case missingWritableCharacteristic(String)
  case invalidSession
  case pairingSessionExpired
  case missingKeyAgreement
  case invalidPairingEnvelope
  case selfPairing
  case pairingResponseTimedOut(String)
  case pairingResponseTooLarge
  case invalidPairingAcceptance
  case invalidPairingCompletion
  case invalidPairingRejection
  case pairingRejected(String)
  /// The scanned QR's key fingerprint doesn't match the keys the device advertises:
  /// someone else answered for it. Nothing sealed was sent.
  case fingerprintMismatch

  public var errorDescription: String? {
    switch self {
    case .peerNotFound(let device):
      return device.isEmpty
        ? "Choose the device to pair with, or scan its pairing QR code."
        : "Couldn't find \(device) showing a pairing code on this network. Keep the code showing, make sure both devices are on the same Wi-Fi, and try again."
    case .missingWritableCharacteristic(let deviceId): return "No writable pairing characteristic found for \(deviceId)."
    case .invalidSession: return "The pairing response does not match the advertised session."
    case .pairingSessionExpired: return "The pairing code expired or was already used. Show a new pairing code and try again."
    case .missingKeyAgreement: return "The pairing session is missing key agreement data."
    case .invalidPairingEnvelope: return "The pairing code didn't match. Check the code and try again."
    case .selfPairing: return "This device cannot pair with itself."
    case .pairingResponseTimedOut(let deviceId): return "Pairing response to \(deviceId) timed out."
    case .pairingResponseTooLarge: return "The pairing response is too large for the current Bluetooth write size."
    case .invalidPairingAcceptance: return "The pairing acceptance payload could not be verified."
    case .invalidPairingCompletion: return "The pairing completion payload could not be verified."
    case .invalidPairingRejection: return "The pairing rejection payload could not be verified."
    case .pairingRejected(let message): return message
    case .fingerprintMismatch: return "The device answering for this QR code isn't the one showing it. Pairing stopped before anything was sent. Show a new pairing code and scan it again."
    }
  }
}

public struct BluetoothPairingActiveSession: Sendable {
  public var identity: BluetoothPairingIdentity
  public var agreementPrivateKey: P256.KeyAgreement.PrivateKey
  public var startedAt: Date

  public init(
    identity: BluetoothPairingIdentity,
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    startedAt: Date = Date()
  ) {
    self.identity = identity
    self.agreementPrivateKey = agreementPrivateKey
    self.startedAt = startedAt
  }
}

/// The two keys one pairing derives from `HKDF(ECDH(ephemeral keys), salt: pairing code)`:
/// the envelope key seals the responder's long-term keys to the initiator, and the
/// confirmation key lets the initiator prove (in its acceptance) that it derived the same.
public struct BluetoothPairingKeys: Sendable {
  public let envelopeKey: SymmetricKey
  public let confirmationKey: SymmetricKey
  /// Seals the initiator's tag key into its (cleartext) acceptance.
  public let tagKeySealKey: SymmetricKey

  /// Initiator: seal this device's tag key for the acceptance.
  public func sealTagKey(_ tagKey: Data) throws -> Data {
    try ChaChaPoly.seal(tagKey, using: tagKeySealKey).combined
  }

  /// Responder: open the initiator's tag key; a wrong key or a short key is a bad acceptance.
  public func openTagKey(_ sealed: Data) throws -> Data {
    guard let box = SurfacedSyncFailure.optional("sync.bluetooth_pairing_state_machine.open_tag_key_16530", { try ChaChaPoly.SealedBox(combined: sealed) }),
          let tagKey = SurfacedSyncFailure.optional("sync.bluetooth_pairing_state_machine.open_tag_key_16598", { try ChaChaPoly.open(box, using: tagKeySealKey) }),
          LanDiscoveryTag.key(tagKey) != nil else {
      throw BluetoothPairingError.invalidPairingAcceptance
    }
    return tagKey
  }
}

/// Initiator side of an opened response: the responder's long-term keys plus the
/// confirmation key for the acceptance.
public struct BluetoothPairingAcceptedResponse: Sendable {
  public let payload: BluetoothPairingResponsePayload
  public let keys: BluetoothPairingKeys
}

/// Responder side: the response to send plus the key the initiator's acceptance must be
/// confirmed with.
public struct BluetoothPairingOutgoingResponse: Sendable {
  public let response: BluetoothPairingResponse
  public let keys: BluetoothPairingKeys
}

public enum BluetoothPairingEnvelope {
  /// Everything the pairing keys bind besides the code: the session, both ephemeral
  /// agreement keys, the responder's id and name, and the initiator's long-term keys.
  public struct Transcript: Sendable {
    public var pairingSessionId: String
    public var pairingNonce: String
    public var initiatorAgreementPublicKey: Data
    public var initiatorSigningPublicKey: Data
    public var initiatorSyncKeyAgreementPublicKey: Data
    public var responderAgreementPublicKey: Data
    public var responderDeviceId: String
    public var responderDeviceName: String

    public init(pairingSessionId: String, pairingNonce: String, initiatorAgreementPublicKey: Data, initiatorSigningPublicKey: Data, initiatorSyncKeyAgreementPublicKey: Data, responderAgreementPublicKey: Data, responderDeviceId: String, responderDeviceName: String) {
      self.pairingSessionId = pairingSessionId
      self.pairingNonce = pairingNonce
      self.initiatorAgreementPublicKey = initiatorAgreementPublicKey
      self.initiatorSigningPublicKey = initiatorSigningPublicKey
      self.initiatorSyncKeyAgreementPublicKey = initiatorSyncKeyAgreementPublicKey
      self.responderAgreementPublicKey = responderAgreementPublicKey
      self.responderDeviceId = responderDeviceId
      self.responderDeviceName = responderDeviceName
    }

    var sharedInfo: String {
      [
        "poutine.lan.pairing.v2",
        pairingSessionId,
        pairingNonce,
        initiatorAgreementPublicKey.base64EncodedString(),
        initiatorSigningPublicKey.base64EncodedString(),
        initiatorSyncKeyAgreementPublicKey.base64EncodedString(),
        responderAgreementPublicKey.base64EncodedString(),
        responderDeviceId,
        responderDeviceName,
      ].joined(separator: "\n")
    }
  }

  /// Responder: seal its long-term keys and tag key under the envelope key.
  public static func seal(
    transcript: Transcript,
    responderAgreementPrivateKey: P256.KeyAgreement.PrivateKey,
    payload: BluetoothPairingResponsePayload,
    pairingCode: String
  ) throws -> (encryptedPayload: Data, keys: BluetoothPairingKeys) {
    let initiatorPublicKey = try P256.KeyAgreement.PublicKey(rawRepresentation: transcript.initiatorAgreementPublicKey)
    let sharedSecret = try responderAgreementPrivateKey.sharedSecretFromKeyAgreement(with: initiatorPublicKey)
    let keys = try deriveKeys(sharedSecret: sharedSecret, pairingCode: pairingCode, transcript: transcript)
    return (try ChaChaPoly.seal(try JSONEncoder().encode(payload), using: keys.envelopeKey).combined, keys)
  }

  /// Initiator: open the responder's envelope. A wrong code fails here (the derived key
  /// differs, so the AEAD tag doesn't verify).
  public static func open(
    encryptedPayload: Data,
    transcript: Transcript,
    pairingCode: String,
    initiatorAgreementPrivateKey: P256.KeyAgreement.PrivateKey
  ) throws -> (payload: BluetoothPairingResponsePayload, keys: BluetoothPairingKeys) {
    let responderPublicKey = try P256.KeyAgreement.PublicKey(rawRepresentation: transcript.responderAgreementPublicKey)
    let sharedSecret = try initiatorAgreementPrivateKey.sharedSecretFromKeyAgreement(with: responderPublicKey)
    let keys = try deriveKeys(sharedSecret: sharedSecret, pairingCode: pairingCode, transcript: transcript)
    let sealedBox = try ChaChaPoly.SealedBox(combined: encryptedPayload)
    let payloadData = try ChaChaPoly.open(sealedBox, using: keys.envelopeKey)
    return (try JSONDecoder().decode(BluetoothPairingResponsePayload.self, from: payloadData), keys)
  }

  /// HKDF-SHA256 with the 130-bit pairing code as the salt.
  static func deriveKeys(sharedSecret: SharedSecret, pairingCode: String, transcript: Transcript) throws -> BluetoothPairingKeys {
    let code: String
    do { code = try PairingCode.normalized(pairingCode) } catch { throw BluetoothPairingError.invalidPairingEnvelope }
    let salt = Data(code.utf8)
    let info = transcript.sharedInfo
    func key(_ purpose: String) -> SymmetricKey {
      sharedSecret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: Data("\(info)\n\(purpose)".utf8), outputByteCount: 32)
    }
    return BluetoothPairingKeys(envelopeKey: key("envelope"), confirmationKey: key("confirmation"), tagKeySealKey: key("tag"))
  }
}

public enum BluetoothPairingStateMachine {
  /// Initiator: open a session for `identity` (which carries this device's pairing code,
  /// session id, nonce and long-term public keys) with a fresh ephemeral agreement key.
  public static func advertiseIdentitySession(
    identity: BluetoothPairingIdentity,
    now: Date = Date(),
    agreementPrivateKey: P256.KeyAgreement.PrivateKey = P256.KeyAgreement.PrivateKey()
  ) throws -> BluetoothPairingActiveSession {
    guard identity.pairingSessionId != nil, identity.nonce != nil else { throw BluetoothPairingError.invalidSession }
    guard let code = identity.pairingCode.flatMap({ try? PairingCode.normalized($0) }) else { // best-effort: a pairing code that does not normalize is rejected
      throw BluetoothPairingError.invalidSession
    }
    guard let publicKey = identity.publicKey, let syncKey = identity.syncKeyAgreementPublicKey else {
      throw BluetoothPairingError.missingKeyAgreement
    }
    _ = try P256.Signing.PublicKey(rawRepresentation: publicKey)
    _ = try P256.KeyAgreement.PublicKey(rawRepresentation: syncKey)
    var advertised = identity
    advertised.pairingCode = code
    advertised.keyAgreementPublicKey = agreementPrivateKey.publicKey.rawRepresentation
    return BluetoothPairingActiveSession(identity: advertised, agreementPrivateKey: agreementPrivateKey, startedAt: now)
  }

  /// Responder: build the sealed response to `discoveredIdentity` (the initiator's
  /// sealed `PairingOffer`). Every check runs before anything is sealed: a scanned
  /// invitation must name this very session and match the
  /// advertised keys' fingerprint — so a man in the middle advertising its own keys gets
  /// nothing, even if it learned the code.
  public static func createPairingResponse(
    discoveredIdentity: BluetoothPairingIdentity,
    responderDeviceId: String,
    responderDeviceName: String,
    responderSigningPublicKey: Data,
    responderSyncKeyAgreementPublicKey: Data,
    responderTagKey: Data,
    responderAgreementPrivateKey: P256.KeyAgreement.PrivateKey = P256.KeyAgreement.PrivateKey(),
    credential: PairingCredential
  ) throws -> BluetoothPairingOutgoingResponse {
    guard discoveredIdentity.deviceId != responderDeviceId else {
      throw BluetoothPairingError.selfPairing
    }
    guard let pairingSessionId = discoveredIdentity.pairingSessionId,
          let pairingNonce = discoveredIdentity.nonce,
          let initiatorAgreementPublicKey = discoveredIdentity.keyAgreementPublicKey,
          let initiatorSigningPublicKey = discoveredIdentity.publicKey,
          let initiatorSyncKeyAgreementPublicKey = discoveredIdentity.syncKeyAgreementPublicKey else {
      throw BluetoothPairingError.missingKeyAgreement
    }
    if let invitation = credential.invitation {
      guard invitation.deviceId == discoveredIdentity.deviceId,
            invitation.pairingSessionId == pairingSessionId,
            invitation.nonce == pairingNonce else {
        throw BluetoothPairingError.pairingSessionExpired
      }
      guard PairingFingerprint.compute(identity: discoveredIdentity) == invitation.fingerprint else {
        throw BluetoothPairingError.fingerprintMismatch
      }
    }
    _ = try P256.Signing.PublicKey(rawRepresentation: responderSigningPublicKey)
    _ = try P256.KeyAgreement.PublicKey(rawRepresentation: responderSyncKeyAgreementPublicKey)
    let responderAgreementPublicKey = responderAgreementPrivateKey.publicKey.rawRepresentation
    let transcript = BluetoothPairingEnvelope.Transcript(
      pairingSessionId: pairingSessionId,
      pairingNonce: pairingNonce,
      initiatorAgreementPublicKey: initiatorAgreementPublicKey,
      initiatorSigningPublicKey: initiatorSigningPublicKey,
      initiatorSyncKeyAgreementPublicKey: initiatorSyncKeyAgreementPublicKey,
      responderAgreementPublicKey: responderAgreementPublicKey,
      responderDeviceId: responderDeviceId,
      responderDeviceName: responderDeviceName
    )
    let sealed = try BluetoothPairingEnvelope.seal(
      transcript: transcript,
      responderAgreementPrivateKey: responderAgreementPrivateKey,
      payload: BluetoothPairingResponsePayload(
        publicKey: responderSigningPublicKey,
        syncKeyAgreementPublicKey: responderSyncKeyAgreementPublicKey,
        tagKey: responderTagKey
      ),
      pairingCode: credential.code
    )
    return BluetoothPairingOutgoingResponse(
      response: BluetoothPairingResponse(
        deviceId: responderDeviceId,
        deviceName: responderDeviceName,
        pairingSessionId: pairingSessionId,
        keyAgreementPublicKey: responderAgreementPublicKey,
        encryptedPayload: sealed.encryptedPayload
      ),
      keys: sealed.keys
    )
  }

  /// Initiator: open a response against the live session. The session is single-use
  /// (cleared on success) and expires after `sessionLifetime`.
  public static func acceptPairingResponse(
    _ response: BluetoothPairingResponse,
    session: inout BluetoothPairingActiveSession?,
    sessionLifetime: TimeInterval,
    now: Date = Date()
  ) throws -> BluetoothPairingAcceptedResponse {
    // No live session (never shown, already consumed, or dismissed) ⇒ the code is no longer
    // active — surface that as "expired" rather than the cryptic session-mismatch message.
    guard let activeSession = session else { throw BluetoothPairingError.pairingSessionExpired }
    guard response.deviceId != activeSession.identity.deviceId else {
      throw BluetoothPairingError.selfPairing
    }
    guard response.pairingSessionId == activeSession.identity.pairingSessionId else {
      throw BluetoothPairingError.invalidSession
    }
    // Past the lifetime (the responder took too long) ⇒ expired, not a mismatch.
    guard now.timeIntervalSince(activeSession.startedAt) <= sessionLifetime else {
      session = nil
      throw BluetoothPairingError.pairingSessionExpired
    }
    guard let initiatorAgreementPublicKey = activeSession.identity.keyAgreementPublicKey,
          let initiatorSigningPublicKey = activeSession.identity.publicKey,
          let initiatorSyncKeyAgreementPublicKey = activeSession.identity.syncKeyAgreementPublicKey,
          let pairingNonce = activeSession.identity.nonce,
          let pairingCode = activeSession.identity.pairingCode else {
      throw BluetoothPairingError.missingKeyAgreement
    }
    do {
      let opened = try BluetoothPairingEnvelope.open(
        encryptedPayload: response.encryptedPayload,
        transcript: BluetoothPairingEnvelope.Transcript(
          pairingSessionId: response.pairingSessionId,
          pairingNonce: pairingNonce,
          initiatorAgreementPublicKey: initiatorAgreementPublicKey,
          initiatorSigningPublicKey: initiatorSigningPublicKey,
          initiatorSyncKeyAgreementPublicKey: initiatorSyncKeyAgreementPublicKey,
          responderAgreementPublicKey: response.keyAgreementPublicKey,
          responderDeviceId: response.deviceId,
          responderDeviceName: response.deviceName
        ),
        pairingCode: pairingCode,
        initiatorAgreementPrivateKey: activeSession.agreementPrivateKey
      )
      _ = try P256.Signing.PublicKey(rawRepresentation: opened.payload.publicKey)
      _ = try P256.KeyAgreement.PublicKey(rawRepresentation: opened.payload.syncKeyAgreementPublicKey)
      guard LanDiscoveryTag.key(opened.payload.tagKey) != nil else { throw BluetoothPairingError.invalidPairingEnvelope }
      session = nil
      return BluetoothPairingAcceptedResponse(payload: opened.payload, keys: opened.keys)
    } catch let error as BluetoothPairingError {
      throw error
    } catch {
      throw BluetoothPairingError.invalidPairingEnvelope
    }
  }
}
