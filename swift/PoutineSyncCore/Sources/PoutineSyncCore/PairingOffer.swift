import Crypto
import Foundation

/// What a pairing-mode Bonjour record shows and how the device behind it is found
/// (docs/mobile-ios-architecture.md, "Pairing advertisement: no keys, no identity").
///
/// The record carries one `locator` (`pt`) made from the pairing code, which is 130 bits and
/// single-use: only a device that holds the code can compute it, and it differs for every
/// session, so an observer can neither link two sessions nor tell which device shows one. The
/// advertiser's identity (device id, name, session, nonce, public keys) travels in a
/// `PairingOffer` sealed under the code on the connection the scanner dials.
public enum PairingLocator {
  static let salt = Data("poutine.pairing.locator.v1".utf8)
  static let tokenBytes = 12

  /// `pt`: base64url(HMAC-SHA256(HKDF(code, salt), "pt")[0..<12]). Nil for a code that does not normalize.
  public static func token(code: String) -> String? {
    guard let normalized = SurfacedSyncFailure.optional("sync.pairing_offer.locator_normalize", { try PairingCode.normalized(code) }) else { return nil }
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(normalized.utf8)), salt: salt, info: Data("locator".utf8), outputByteCount: 32)
    let mac = Data(HMAC<SHA256>.authenticationCode(for: Data("pt".utf8), using: key))
    return PairingFingerprint.base64URL(mac.prefix(tokenBytes))
  }

  /// The key an endpoint found for `token` is stored under; it never collides with a device id.
  public static func endpointKey(token: String) -> String { "pairing-locator:\(token)" }
}

/// The advertiser's pairing identity, sealed under the code (ChaChaPoly, key HKDF(code, info
/// `offer`), the locator as associated data). The seal is deterministic (nonce derived from the
/// same key): the key opens exactly one plaintext per session, and both sides can digest it.
public enum PairingOffer {
  static let salt = Data("poutine.pairing.offer.v1".utf8)

  public static func seal(_ identity: BluetoothPairingIdentity, code: String) throws -> Data {
    let (key, nonce, locator) = try material(code: code)
    var plain = identity
    plain.pairingCode = nil
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return try ChaChaPoly.seal(try encoder.encode(plain), using: key, nonce: nonce, authenticating: locator).combined
  }

  /// The identity a sealed offer carries; a wrong code, a changed locator or a tampered offer throws.
  public static func open(_ sealed: Data, code: String) throws -> BluetoothPairingIdentity {
    let (key, _, locator) = try material(code: code)
    do {
      let box = try ChaChaPoly.SealedBox(combined: sealed)
      return try JSONDecoder().decode(BluetoothPairingIdentity.self, from: try ChaChaPoly.open(box, using: key, authenticating: locator))
    } catch { throw BluetoothPairingError.invalidPairingEnvelope }
  }

  /// SHA-256 of the sealed offer, base64url: the acceptance signs it.
  public static func digest(_ sealed: Data) -> String {
    PairingFingerprint.base64URL(Data(SHA256.hash(data: sealed)))
  }

  private static func material(code: String) throws -> (SymmetricKey, ChaChaPoly.Nonce, Data) {
    guard let normalized = SurfacedSyncFailure.optional("sync.pairing_offer.material_normalize", { try PairingCode.normalized(code) }), let token = PairingLocator.token(code: normalized) else {
      throw BluetoothPairingError.invalidPairingEnvelope
    }
    let input = SymmetricKey(data: Data(normalized.utf8))
    let key = HKDF<SHA256>.deriveKey(inputKeyMaterial: input, salt: salt, info: Data("offer".utf8), outputByteCount: 32)
    let nonceBytes = HKDF<SHA256>.deriveKey(inputKeyMaterial: input, salt: salt, info: Data("offer-nonce".utf8), outputByteCount: 12)
    let nonce = try ChaChaPoly.Nonce(data: nonceBytes.withUnsafeBytes { Data($0) })
    return (key, nonce, Data(token.utf8))
  }
}

/// First message of a pairing connection, sent by the scanner: which advertisement it is
/// dialing. The advertiser answers a locator it shows with the sealed `PairingOffer`.
public struct PairingOfferRequest: Codable, Equatable, Sendable {
  public var locator: String
  public init(locator: String) { self.locator = locator }
}

public struct PairingOfferReply: Codable, Equatable, Sendable {
  public var locator: String
  public var sealedOffer: Data
  public init(locator: String, sealedOffer: Data) {
    self.locator = locator
    self.sealedOffer = sealedOffer
  }
}
