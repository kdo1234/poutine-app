import Crypto
import Foundation

/// LAN pairing (QR pairing).
///
/// The device that starts pairing (the "initiator" / advertiser) shows a QR code
/// carrying a `PairingInvitation`; the other device scans it, or the user types the
/// same `PairingCode` shown under the QR. The pairing key is
/// `HKDF(ECDH, salt: code)` where the code carries 130 random bits, so a man in the
/// middle who records a sealed response can't brute-force the code offline. A scanned
/// invitation also pins a SHA-256 fingerprint of the initiator's public keys, checked
/// before anything sealed is sent.

/// Why a typed pairing code or a scanned QR payload was refused, worded for the user.
/// W1: a code that can't be read fails the pairing, so its class is `pairing`.
public enum PairingCodeError: Error, Equatable, LocalizedError, Sendable, SyncErrorClassifying {
  public var syncErrorClass: SyncErrorClass { .pairing }

  case invalidCharacter(Character)
  case wrongLength(Int)
  /// The check characters don't match: a typo.
  case checksumMismatch
  /// Not a Poutine pairing payload (of this version), or one missing a required field.
  case malformedInvitation

  public var errorDescription: String? {
    switch self {
    case .invalidCharacter(let character):
      return "A pairing code can't contain “\(character)”. Check the code and try again."
    case .wrongLength:
      return "A pairing code has \(PairingCode.length) characters (\(PairingCode.length / PairingCode.groupSize) groups of \(PairingCode.groupSize)). Check the code and try again."
    case .checksumMismatch:
      return "That pairing code has a typo. Check it and try again."
    case .malformedInvitation:
      return "That isn't a Poutine pairing QR code."
    }
  }
}

/// The pairing code: 26 random Crockford base32 characters (130 bits) plus 4 check
/// characters, shown as six groups of five. The same normalized string is the QR's
/// secret and the HKDF salt.
public enum PairingCode {
  /// Crockford base32: digits and letters without I, L, O and U.
  public static let alphabet: [Character] = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
  public static let secretLength = 26
  public static let checkLength = 4
  public static let length = secretLength + checkLength
  public static let groupSize = 5

  /// A fresh code from the platform CSPRNG. Each character is an unbiased draw.
  public static func generate() -> String {
    var generator = SystemRandomNumberGenerator()
    let secret = String((0 ..< secretLength).map { _ in
      alphabet[Int(generator.next(upperBound: UInt32(alphabet.count)))]
    })
    return secret + checkCharacters(for: secret)
  }

  /// The canonical form of a typed or scanned code: upper case, spaces and hyphens
  /// removed, the look-alikes O→0 and I/L→1 folded, and the check characters verified.
  public static func normalized(_ raw: String) throws -> String {
    var folded = ""
    for character in raw.uppercased() {
      switch character {
      case " ", "-", "\t", "\n", "\u{00A0}": continue
      case "O": folded.append("0")
      case "I", "L": folded.append("1")
      default:
        guard alphabet.contains(character) else { throw PairingCodeError.invalidCharacter(character) }
        folded.append(character)
      }
    }
    guard folded.count == length else { throw PairingCodeError.wrongLength(folded.count) }
    let secret = String(folded.prefix(secretLength))
    guard String(folded.suffix(checkLength)) == checkCharacters(for: secret) else {
      throw PairingCodeError.checksumMismatch
    }
    return folded
  }

  public static func isValid(_ raw: String) -> Bool {
    (try? normalized(raw)) != nil // best-effort: a pairing code that does not normalize is rejected
  }

  /// "ABCDE FGHJK …": six groups of five for display and typing.
  public static func grouped(_ code: String) -> String {
    let characters = Array((try? normalized(code)) ?? code) // best-effort: a pairing code that does not normalize is rejected
    return stride(from: 0, to: characters.count, by: groupSize)
      .map { String(characters[$0 ..< min($0 + groupSize, characters.count)]) }
      .joined(separator: " ")
  }

  /// 20 bits of SHA-256 over the secret part, as 4 base32 characters: catches typos
  /// locally instead of spending one of the session's failed attempts.
  static func checkCharacters(for secret: String) -> String {
    let digest = Array(SHA256.hash(data: Data("poutine.pairing-code.check.v2\n\(secret)".utf8)))
    let bits = (UInt32(digest[0]) << 16) | (UInt32(digest[1]) << 8) | UInt32(digest[2])
    return String((0 ..< checkLength).map { index in alphabet[Int((bits >> UInt32(19 - 5 * index)) & 0x1F)] })
  }
}

/// SHA-256 over the initiator's signing, sync key-agreement and ephemeral pairing
/// key-agreement public keys, base64url without padding. The scanner compares it with
/// the keys the initiator advertises over Bonjour before it seals anything.
public enum PairingFingerprint {
  public static func compute(signingPublicKey: Data, syncKeyAgreementPublicKey: Data, pairingKeyAgreementPublicKey: Data) -> String {
    let transcript = [
      "poutine.pairing.fingerprint.v2",
      signingPublicKey.base64EncodedString(),
      syncKeyAgreementPublicKey.base64EncodedString(),
      pairingKeyAgreementPublicKey.base64EncodedString(),
    ].joined(separator: "\n")
    return base64URL(Data(SHA256.hash(data: Data(transcript.utf8))))
  }

  /// The fingerprint of an advertised identity, or nil when a key is missing.
  public static func compute(identity: BluetoothPairingIdentity) -> String? {
    guard let signing = identity.publicKey,
          let sync = identity.syncKeyAgreementPublicKey,
          let agreement = identity.keyAgreementPublicKey else { return nil }
    return compute(signingPublicKey: signing, syncKeyAgreementPublicKey: sync, pairingKeyAgreementPublicKey: agreement)
  }

  static func base64URL(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// What the initiator's QR code carries:
/// `poutine-pair:v2?c=<code>&sid=<session>&n=<nonce>&d=<device id>&dn=<name>&fp=<fingerprint>`.
/// No host or port: the scanner still needs the initiator's public keys, which it gets
/// from the Bonjour advertisement (and checks against `fingerprint`), so discovery is
/// required either way.
public struct PairingInvitation: Equatable, Sendable {
  public static let scheme = "poutine-pair"
  public static let versionTag = "v2"

  /// Normalized `PairingCode` (the secret).
  public var code: String
  public var pairingSessionId: String
  public var nonce: String
  public var deviceId: String
  public var deviceName: String
  public var fingerprint: String

  public init(code: String, pairingSessionId: String, nonce: String, deviceId: String, deviceName: String, fingerprint: String) {
    self.code = code
    self.pairingSessionId = pairingSessionId
    self.nonce = nonce
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.fingerprint = fingerprint
  }

  /// The invitation for an advertised session (initiator side), or nil when the
  /// identity lacks its code, session, nonce or keys.
  public init?(identity: BluetoothPairingIdentity) {
    guard let code = identity.pairingCode.flatMap({ try? PairingCode.normalized($0) }), // best-effort: a pairing code that does not normalize is rejected
          let sessionId = identity.pairingSessionId,
          let nonce = identity.nonce,
          let fingerprint = PairingFingerprint.compute(identity: identity) else { return nil }
    self.init(code: code, pairingSessionId: sessionId, nonce: nonce, deviceId: identity.deviceId, deviceName: identity.deviceName, fingerprint: fingerprint)
  }

  public var groupedCode: String { PairingCode.grouped(code) }

  public var uri: String {
    var components = URLComponents()
    components.scheme = Self.scheme
    components.path = Self.versionTag
    components.queryItems = [
      URLQueryItem(name: "c", value: code),
      URLQueryItem(name: "sid", value: pairingSessionId),
      URLQueryItem(name: "n", value: nonce),
      URLQueryItem(name: "d", value: deviceId),
      URLQueryItem(name: "dn", value: deviceName),
      URLQueryItem(name: "fp", value: fingerprint),
    ]
    // URLComponents leaves "+" (and "/") alone in a query; encode "+" so a base64 nonce
    // can't be read back as a space by a form-style decoder.
    components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    return components.string ?? ""
  }

  /// Parse a scanned payload (only `poutine-pair:v2`).
  public static func parse(_ raw: String) throws -> PairingInvitation {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let components = URLComponents(string: trimmed),
          components.scheme?.lowercased() == scheme else {
      throw PairingCodeError.malformedInvitation
    }
    guard components.path.lowercased() == versionTag else { throw PairingCodeError.malformedInvitation }
    var fields: [String: String] = [:]
    for item in components.queryItems ?? [] where fields[item.name] == nil {
      fields[item.name] = item.value
    }
    func required(_ key: String) throws -> String {
      guard let value = fields[key], !value.isEmpty else { throw PairingCodeError.malformedInvitation }
      return value
    }
    return PairingInvitation(
      code: try PairingCode.normalized(try required("c")),
      pairingSessionId: try required("sid"),
      nonce: try required("n"),
      deviceId: try required("d"),
      deviceName: fields["dn"] ?? "",
      fingerprint: try required("fp")
    )
  }
}

/// What the responder entered: a scanned invitation, or a typed code.
public enum PairingCredential: Equatable, Sendable {
  case invitation(PairingInvitation)
  case typedCode(String)

  /// A `poutine-pair:` payload is an invitation; anything else must be a typed code.
  public static func parse(_ raw: String) throws -> PairingCredential {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.lowercased().hasPrefix("\(PairingInvitation.scheme):") {
      return .invitation(try PairingInvitation.parse(trimmed))
    }
    return .typedCode(try PairingCode.normalized(trimmed))
  }

  /// The normalized pairing code either way.
  public var code: String {
    switch self {
    case .invitation(let invitation): return invitation.code
    case .typedCode(let code): return code
    }
  }

  /// The pinned fingerprint (scanned QR only; a typed code carries just the secret).
  public var expectedFingerprint: String? {
    if case .invitation(let invitation) = self { return invitation.fingerprint }
    return nil
  }

  public var invitation: PairingInvitation? {
    if case .invitation(let invitation) = self { return invitation }
    return nil
  }
}

/// QR module matrix for a pairing payload. The Apple renderer (`CoreImagePairingQr` in
/// `PoutinePairingQRApple`) is injected at the platform edge (the Mac helper's command handler,
/// the iOS LAN sync plugin); a Windows build injects its own. Rows are "1" (dark) / "0" (light),
/// top row first, without a quiet zone. Nil where the renderer cannot encode the payload.
public protocol PairingQrRendering: Sendable {
  func modules(for payload: String) -> [String]?
}
