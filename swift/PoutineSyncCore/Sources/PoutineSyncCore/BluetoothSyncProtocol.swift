import Crypto
import Foundation
import PoutineLogging

public enum BluetoothSyncMessageKind: String, Codable, CaseIterable, Sendable {
  case hello = "HELLO"
  case authChallenge = "AUTH_CHALLENGE"
  case authResponse = "AUTH_RESPONSE"
  case heads = "HEADS"
  case bundleManifest = "BUNDLE_MANIFEST"
  case bundleRequest = "BUNDLE_REQUEST"
  case bundleChunk = "BUNDLE_CHUNK"
  case bundleAck = "BUNDLE_ACK"
  case bundleDone = "BUNDLE_DONE"
  case bundleRefusal = "BUNDLE_REFUSAL"
  case syncResult = "SYNC_RESULT"
  case syncEnded = "SYNC_ENDED"
  case unpairNotice = "UNPAIR_NOTICE"
}

/// Every signed message's dates are whole seconds: the wire's JSON `.iso8601` codec drops the
/// fraction, so a signer that kept it would sign a date the verifier never sees.
func bluetoothSyncSecondPrecisionDate(_ date: Date) -> Date {
  Date(timeIntervalSince1970: floor(date.timeIntervalSince1970))
}

private func bluetoothSyncMessageExpiryDate(createdAt: Date) -> Date {
  bluetoothSyncSecondPrecisionDate(createdAt.addingTimeInterval(BluetoothSyncSecurityPolicy.messageLifetimeSeconds))
}

/// Whole-second ISO 8601 UTC. Sync signatures use this, not the millisecond vault clock.
func bluetoothSyncISO8601String(_ date: Date) -> String {
  UtcTimestamp.wholeSecondString(from: bluetoothSyncSecondPrecisionDate(date))
}

func bluetoothCanonicalSigningPayload<T: Encodable>(_ payload: T) -> Data {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  return (SurfacedSyncFailure.optional("sync.bluetooth_sync_protocol.bluetooth_canonical_signing_payload_1445", { try encoder.encode(payload) })) ?? Data()
}

private enum BluetoothSignedEnvelopeCodingKeys: String, CodingKey {
  case createdAt
  case expiresAt
  case nonce
  case signature
  case senderKeyId
  case recipientKeyId
}

private struct BluetoothSignedEnvelopeFields {
  var createdAt: Date
  var expiresAt: Date?
  var nonce: Data
  var signature: Data
  var senderKeyId: String?
  var recipientKeyId: String?
}

private func decodeBluetoothSignedEnvelopeFields(from decoder: Decoder) throws -> BluetoothSignedEnvelopeFields {
  let container = try decoder.container(keyedBy: BluetoothSignedEnvelopeCodingKeys.self)
  return BluetoothSignedEnvelopeFields(
    createdAt: try container.decode(Date.self, forKey: .createdAt),
    expiresAt: try container.decodeIfPresent(Date.self, forKey: .expiresAt),
    nonce: try container.decode(Data.self, forKey: .nonce),
    signature: try container.decode(Data.self, forKey: .signature),
    senderKeyId: try container.decodeIfPresent(String.self, forKey: .senderKeyId),
    recipientKeyId: try container.decodeIfPresent(String.self, forKey: .recipientKeyId)
  )
}

private func validateBluetoothSignedEnvelope(
  nonce: Data,
  signature signatureData: Data,
  expiresAt: Date?,
  expirationMessage: String,
  senderKeyId: String?,
  expectedSenderKeyId: String,
  recipientKeyId: String?,
  expectedRecipientKeyId: String,
  publicKey: P256.Signing.PublicKey,
  signingPayload: Data,
  now: Date
) throws {
  guard nonce.count >= BluetoothSyncSecurityPolicy.minimumNonceBytes, !signatureData.isEmpty else {
    throw SyncProtocolError.unsignedManifest
  }
  if let expiresAt, expiresAt <= now {
    throw SyncProtocolError.insecureManifest(expirationMessage)
  }
  guard senderKeyId == nil || senderKeyId == expectedSenderKeyId else {
    throw SyncProtocolError.invalidSignature
  }
  guard recipientKeyId == nil || recipientKeyId == expectedRecipientKeyId else {
    throw SyncProtocolError.invalidSignature
  }
  guard let signature = SurfacedSyncFailure.optional("sync.bluetooth_sync_protocol.validate_bluetooth_signed_envelope_3424", { try P256.Signing.ECDSASignature(derRepresentation: signatureData) }),
        publicKey.isValidSignature(signature, for: signingPayload) else {
    throw SyncProtocolError.invalidSignature
  }
}

private func fillBluetoothSignedEnvelope<Message>(
  _ message: inout Message,
  fromDeviceId: String,
  toDeviceId: String,
  signingPayload: (Message) -> Data,
  privateKey: P256.Signing.PrivateKey
) throws where Message: BluetoothSignedEnvelopeMutable {
  message.createdAt = bluetoothSyncSecondPrecisionDate(Date())
  message.expiresAt = bluetoothSyncMessageExpiryDate(createdAt: message.createdAt)
  message.nonce = SignedChallenge.challenge()
  message.senderKeyId = fromDeviceId
  message.recipientKeyId = toDeviceId
  message.signature = try privateKey.signature(for: signingPayload(message)).derRepresentation
}

private protocol BluetoothSignedEnvelopeMutable {
  var createdAt: Date { get set }
  var expiresAt: Date? { get set }
  var nonce: Data { get set }
  var signature: Data { get set }
  var senderKeyId: String? { get set }
  var recipientKeyId: String? { get set }
}

public struct SyncHeadSummary: Codable, Equatable, Sendable {
  public var repoId: String
  /// Durable vault identity (`vaultId` from `settings/settings.yaml`); nil (sent as
  /// an explicit null) when this device has none. The receiver refuses a missing id
  /// (`SyncProtocolError.missingVaultId`) and two different ids
  /// (`SyncProtocolError.vaultMismatch`).
  /// Signed (PROD-2: no compatibility with unsigned older messages).
  public var vaultId: String?
  public var deviceId: String
  /// The sender's current human-readable device name. Part of the signed payload,
  /// so a peer can authenticate a name change (the receiver only trusts a renamed
  /// peer when the signature verifies against the peer's stored key).
  public var deviceName: String
  public var heads: [String: String]
  public var lastSyncAt: Date?
  public var createdAt: Date
  public var expiresAt: Date?
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?
  /// L2: how the sender can be woken (APNs token / Ethernet MACs); nil (sent as an
  /// explicit null) when it has none. Signed with the rest of the heads — read it
  /// via `authenticatedWake(publicKey:)`.
  public var wake: DeviceWakeInfo?
  /// Whether the sender shares its local Ollama with paired devices over the encrypted
  /// LAN relay (`LanOllamaRequest`). Signed, so only a paired peer's own heads can turn
  /// it on; it moved here from the cleartext Bonjour TXT record (PV5). Read on `.heads`
  /// exchanges only: the connection manager's `headsChanged` pushes leave it false.
  public var sharesOllama: Bool
  /// The sender's current Bonjour tag key sealed for the recipient
  /// (`LanDiscoveryTag.sealForPeer`), so a peer learns a key the sender rotated when it
  /// revoked another device; nil (sent as an explicit null) on pushes that carry none.
  /// Signed with the rest of the heads. Set on `.heads` exchanges only.
  public var sealedTagKey: Data?
  /// The sender's platform (`DevicePlatform`), so its peers know which paired devices are
  /// Macs (RD-5). Signed with the rest of the heads.
  public var platform: DevicePlatform
  /// The sender's IANA time zone (`TimeZone.current.identifier`). Signed with the heads,
  /// so a peer labels this device's routines in the zone it runs them in.
  public var timeZone: String
  /// The sender's LAN sync wire version (`pv`, `VaultFormatContract.lanProtocolVersion`). Signed, so
  /// a peer on another version is refused on this exchange even when it was dialed by address
  /// (`set_peer_endpoint`) and the unsigned Bonjour record was never read.
  public var protocolVersion: String

  enum CodingKeys: String, CodingKey {
    case repoId
    case vaultId
    case deviceId
    case deviceName
    case heads
    case lastSyncAt
    case createdAt
    case expiresAt
    case nonce
    case signature
    case senderKeyId
    case recipientKeyId
    case wake
    case sharesOllama
    case sealedTagKey
    case platform
    case timeZone
    case protocolVersion
  }

  public init(
    repoId: String,
    deviceId: String,
    deviceName: String = "",
    heads: [String: String],
    lastSyncAt: Date? = nil,
    createdAt: Date = Date(),
    expiresAt: Date? = nil,
    nonce: Data = Data(),
    signature: Data = Data(),
    senderKeyId: String? = nil,
    recipientKeyId: String? = nil,
    vaultId: String? = nil,
    sharesOllama: Bool = false,
    platform: DevicePlatform = .current,
    timeZone: String = TimeZone.current.identifier,
    protocolVersion: String = VaultFormatContract.lanProtocolVersion
  ) {
    self.repoId = repoId
    self.protocolVersion = protocolVersion
    self.platform = platform
    self.timeZone = timeZone
    self.vaultId = vaultId
    self.sharesOllama = sharesOllama
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.heads = heads
    self.lastSyncAt = lastSyncAt
    self.createdAt = bluetoothSyncSecondPrecisionDate(createdAt)
    self.expiresAt = expiresAt.map(bluetoothSyncSecondPrecisionDate)
    self.nonce = nonce
    self.signature = signature
    self.senderKeyId = senderKeyId
    self.recipientKeyId = recipientKeyId
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    repoId = try container.decode(String.self, forKey: .repoId)
    // Required keys (PROD-2): every signed field is present; `vaultId` and `wake` may be null.
    vaultId = try container.decode(String?.self, forKey: .vaultId)
    deviceId = try container.decode(String.self, forKey: .deviceId)
    deviceName = try container.decode(String.self, forKey: .deviceName)
    heads = try container.decode([String: String].self, forKey: .heads)
    lastSyncAt = try container.decodeIfPresent(Date.self, forKey: .lastSyncAt)
    wake = try container.decode(DeviceWakeInfo?.self, forKey: .wake)
    sharesOllama = try container.decode(Bool.self, forKey: .sharesOllama)
    sealedTagKey = try container.decode(Data?.self, forKey: .sealedTagKey)
    platform = try container.decode(DevicePlatform.self, forKey: .platform)
    timeZone = try container.decode(String.self, forKey: .timeZone)
    protocolVersion = try container.decode(String.self, forKey: .protocolVersion)
    let signedFields = try decodeBluetoothSignedEnvelopeFields(from: decoder)
    createdAt = signedFields.createdAt
    expiresAt = signedFields.expiresAt
    nonce = signedFields.nonce
    signature = signedFields.signature
    senderKeyId = signedFields.senderKeyId
    recipientKeyId = signedFields.recipientKeyId
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(repoId, forKey: .repoId)
    try container.encode(vaultId, forKey: .vaultId)
    try container.encode(deviceId, forKey: .deviceId)
    try container.encode(deviceName, forKey: .deviceName)
    try container.encode(heads, forKey: .heads)
    try container.encodeIfPresent(lastSyncAt, forKey: .lastSyncAt)
    try container.encode(createdAt, forKey: .createdAt)
    try container.encodeIfPresent(expiresAt, forKey: .expiresAt)
    try container.encode(nonce, forKey: .nonce)
    try container.encode(signature, forKey: .signature)
    try container.encodeIfPresent(senderKeyId, forKey: .senderKeyId)
    try container.encodeIfPresent(recipientKeyId, forKey: .recipientKeyId)
    try container.encode(wake, forKey: .wake)
    try container.encode(sharesOllama, forKey: .sharesOllama)
    try container.encode(sealedTagKey, forKey: .sealedTagKey)
    try container.encode(platform, forKey: .platform)
    try container.encode(timeZone, forKey: .timeZone)
    try container.encode(protocolVersion, forKey: .protocolVersion)
  }

  private struct SigningPayload: Codable {
    var protocolVersion: String
    var repoId: String
    var vaultId: String
    var deviceId: String
    var deviceName: String
    var heads: [String: String]
    var wake: DeviceWakeInfo?
    var sharesOllama: Bool
    var sealedTagKey: String
    var platform: String
    var timeZone: String
    var createdAt: String
    var expiresAt: String
    var nonce: String
    var senderKeyId: String
    var recipientKeyId: String
  }

  public var signingPayload: Data {
    // Unambiguous canonical form: a sorted-keys JSON struct (not newline-joined
    // fields, which let an attacker-influenced free-text field like deviceName
    // contain a newline and shift field boundaries). `heads` is a JSON object so
    // its keys/values are delimited. Matches the SyncResult signing pattern.
    let payload = SigningPayload(
      protocolVersion: protocolVersion, repoId: repoId, vaultId: vaultId ?? "", deviceId: deviceId, deviceName: deviceName, heads: heads, wake: wake, sharesOllama: sharesOllama,
      sealedTagKey: sealedTagKey?.base64EncodedString() ?? "",
      platform: platform.rawValue,
      timeZone: timeZone,
      createdAt: Self.iso8601String(createdAt),
      expiresAt: expiresAt.map { Self.iso8601String($0) } ?? "",
      nonce: nonce.base64EncodedString(),
      senderKeyId: senderKeyId ?? "", recipientKeyId: recipientKeyId ?? ""
    )
    return bluetoothCanonicalSigningPayload(payload)
  }

  public func signed(with privateKey: P256.Signing.PrivateKey, recipientKeyId: String?) throws -> SyncHeadSummary {
    var copy = self
    copy.createdAt = bluetoothSyncSecondPrecisionDate(Date())
    copy.expiresAt = bluetoothSyncMessageExpiryDate(createdAt: copy.createdAt)
    copy.nonce = SignedChallenge.challenge()
    copy.senderKeyId = deviceId
    copy.recipientKeyId = recipientKeyId
    copy.signature = try privateKey.signature(for: copy.signingPayload).derRepresentation
    return copy
  }

  public func validateSignature(publicKey: P256.Signing.PublicKey, now: Date = Date()) throws {
    guard nonce.count >= BluetoothSyncSecurityPolicy.minimumNonceBytes, !signature.isEmpty else {
      throw SyncProtocolError.unsignedManifest
    }
    if let expiresAt, expiresAt <= now {
      throw SyncProtocolError.insecureManifest("signed heads are expired")
    }
    guard let signature = SurfacedSyncFailure.optional("sync.bluetooth_sync_protocol.validate_signature_12977", { try P256.Signing.ECDSASignature(derRepresentation: signature) }),
          publicKey.isValidSignature(signature, for: signingPayload) else {
      throw SyncProtocolError.invalidSignature
    }
  }

  public static func iso8601String(_ date: Date) -> String {
    bluetoothSyncISO8601String(date)
  }
}

public struct BundleManifest: Codable, Equatable, Sendable {
  public var bundleId: String
  public var repoId: String
  public var fromDeviceId: String
  public var branch: String
  public var baseCommit: String?
  public var headCommit: String
  /// Root commits of `headCommit`'s history, under the signature. A receiver that declined this
  /// sender's history refuses the push when every one of them was already declined (32j), and
  /// when this list is empty (S39).
  public var historyRoots: [String]
  public var byteLength: Int
  public var chunkCount: Int
  public var sha256: String
  /// The SHA-256 of each chunk's payload, in chunk order, under the manifest's signature: a
  /// chunk is taken only when it is the one the sender signed (`check(_:)`).
  public var chunkSha256s: [String]
  public var encryptionAlgorithm: String
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?
  public var keySequence: Int
  public var createdAt: Date
  public var expiresAt: Date?

  public init(
    bundleId: String,
    repoId: String,
    fromDeviceId: String,
    branch: String,
    baseCommit: String?,
    headCommit: String,
    historyRoots: [String] = [],
    byteLength: Int,
    chunkCount: Int,
    sha256: String,
    chunkSha256s: [String] = [],
    encryptionAlgorithm: String = "ChaChaPoly",
    nonce: Data = Data(),
    signature: Data = Data(),
    senderKeyId: String? = nil,
    recipientKeyId: String? = nil,
    keySequence: Int = 1,
    createdAt: Date = Date(),
    expiresAt: Date? = nil
  ) {
    self.bundleId = bundleId
    self.repoId = repoId
    self.fromDeviceId = fromDeviceId
    self.branch = branch
    self.baseCommit = baseCommit
    self.headCommit = headCommit
    self.historyRoots = historyRoots
    self.byteLength = byteLength
    self.chunkCount = chunkCount
    self.sha256 = sha256
    self.chunkSha256s = chunkSha256s
    self.encryptionAlgorithm = encryptionAlgorithm
    self.nonce = nonce
    self.signature = signature
    self.senderKeyId = senderKeyId
    self.recipientKeyId = recipientKeyId
    self.keySequence = keySequence
    self.createdAt = createdAt
    self.expiresAt = expiresAt
  }

  public var hasRequiredSecurityMetadata: Bool {
    !encryptionAlgorithm.isEmpty && !nonce.isEmpty && !signature.isEmpty
  }

  public func securityPolicyFailures(now: Date = Date()) -> [String] {
    var failures: [String] = []
    if !BluetoothSyncSecurityPolicy.allowedEncryptionAlgorithms.contains(encryptionAlgorithm) {
      failures.append("unsupported encryption algorithm")
    }
    if nonce.count < BluetoothSyncSecurityPolicy.minimumNonceBytes {
      failures.append("nonce is too short")
    }
    if signature.isEmpty {
      failures.append("missing signature")
    }
    if !Self.isSha256Hex(sha256) {
      failures.append("invalid SHA-256 digest")
    }
    if chunkSha256s.count != chunkCount || !chunkSha256s.allSatisfy(Self.isSha256Hex) {
      failures.append("chunk digests do not match the chunk count")
    }
    if byteLength < 0 {
      failures.append("negative byte length")
    }
    if chunkCount < 0 {
      failures.append("negative chunk count")
    }
    if keySequence < 1 {
      failures.append("invalid key sequence")
    }
    if let expiresAt, expiresAt <= now {
      failures.append("manifest is expired")
    }
    return failures
  }

  public func validateSecurity(publicKey: P256.Signing.PublicKey, now: Date = Date()) throws {
    guard hasRequiredSecurityMetadata else { throw SyncProtocolError.unsignedManifest }
    let failures = securityPolicyFailures(now: now)
    guard failures.isEmpty else {
      throw SyncProtocolError.insecureManifest(failures.joined(separator: ", "))
    }
    guard hasValidSignature(publicKey: publicKey) else {
      throw SyncProtocolError.invalidSignature
    }
  }

  private static func isSha256Hex(_ digest: String) -> Bool {
    digest.count == 64 && digest.allSatisfy(\.isHexDigit)
  }

  /// A chunk of this bundle is the one the sender signed: its index is in range, its payload
  /// matches its own checksum and the digest this manifest signed for that index. Anything else
  /// is not this bundle's chunk (a forged one that names the bundle id included).
  public func check(_ chunk: BundleChunk) throws {
    guard chunk.bundleId == bundleId,
          chunk.chunkIndex >= 0, chunk.chunkIndex < chunkCount, chunk.chunkIndex < chunkSha256s.count,
          chunk.totalChunks == chunkCount,
          chunk.checksumIsValid,
          chunk.checksum == chunkSha256s[chunk.chunkIndex] else {
      throw SyncProtocolError.invalidChunk(chunk.chunkIndex)
    }
  }

  private struct SigningPayload: Codable {
    var bundleId: String
    var repoId: String
    var fromDeviceId: String
    var branch: String
    var baseCommit: String
    var headCommit: String
    var historyRoots: [String]
    var byteLength: Int
    var chunkCount: Int
    var sha256: String
    var chunkSha256s: [String]
    var encryptionAlgorithm: String
    var nonce: String
    var senderKeyId: String
    var recipientKeyId: String
    var keySequence: Int
    var createdAt: String
    var expiresAt: String
  }

  public var signingPayload: Data {
    // Canonical sorted-keys JSON (see SyncHeadSummary.signingPayload).
    let payload = SigningPayload(
      bundleId: bundleId, repoId: repoId, fromDeviceId: fromDeviceId, branch: branch,
      baseCommit: baseCommit ?? "", headCommit: headCommit, historyRoots: historyRoots, byteLength: byteLength,
      chunkCount: chunkCount, sha256: sha256, chunkSha256s: chunkSha256s, encryptionAlgorithm: encryptionAlgorithm,
      nonce: nonce.base64EncodedString(), senderKeyId: senderKeyId ?? "",
      recipientKeyId: recipientKeyId ?? "", keySequence: keySequence,
      createdAt: Self.iso8601String(createdAt),
      expiresAt: expiresAt.map { Self.iso8601String($0) } ?? ""
    )
    return bluetoothCanonicalSigningPayload(payload)
  }

  public var ackDigest: String {
    SHA256.hash(data: signingPayload).map { String(format: "%02x", $0) }.joined()
  }

  private static func iso8601String(_ date: Date) -> String {
    bluetoothSyncISO8601String(date)
  }

  public func signed(with privateKey: P256.Signing.PrivateKey) throws -> BundleManifest {
    var copy = self
    copy.createdAt = bluetoothSyncSecondPrecisionDate(createdAt)
    if let expiresAt {
      copy.expiresAt = bluetoothSyncSecondPrecisionDate(expiresAt)
    }
    copy.signature = try privateKey.signature(for: copy.signingPayload).derRepresentation
    return copy
  }

  public func hasValidSignature(publicKey: P256.Signing.PublicKey) -> Bool {
    guard let signature = SurfacedSyncFailure.optional("sync.bluetooth_sync_protocol.has_valid_signature_19982", { try P256.Signing.ECDSASignature(derRepresentation: signature) }) else {
      return false
    }
    return publicKey.isValidSignature(signature, for: signingPayload)
  }
}

public enum BluetoothSyncSecurityPolicy {
  public static let allowedEncryptionAlgorithms: Set<String> = ["ChaChaPoly"]
  public static let minimumNonceBytes = 12
  public static let messageLifetimeSeconds: TimeInterval = 120
}

public struct BluetoothUnpairNotice: Codable, Equatable, Sendable, BluetoothSignedEnvelopeMutable {
  public var fromDeviceId: String
  public var toDeviceId: String
  public var reason: String
  public var createdAt: Date
  public var expiresAt: Date?
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?

  enum CodingKeys: String, CodingKey {
    case fromDeviceId
    case toDeviceId
    case reason
    case createdAt
    case expiresAt
    case nonce
    case signature
    case senderKeyId
    case recipientKeyId
  }

  public init(
    fromDeviceId: String,
    toDeviceId: String,
    reason: String = "revoked",
    createdAt: Date = Date(),
    expiresAt: Date? = nil,
    nonce: Data = Data(),
    signature: Data = Data(),
    senderKeyId: String? = nil,
    recipientKeyId: String? = nil
  ) {
    self.fromDeviceId = fromDeviceId
    self.toDeviceId = toDeviceId
    self.reason = reason
    self.createdAt = bluetoothSyncSecondPrecisionDate(createdAt)
    self.expiresAt = expiresAt.map(bluetoothSyncSecondPrecisionDate)
    self.nonce = nonce
    self.signature = signature
    self.senderKeyId = senderKeyId
    self.recipientKeyId = recipientKeyId
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    fromDeviceId = try container.decode(String.self, forKey: .fromDeviceId)
    toDeviceId = try container.decode(String.self, forKey: .toDeviceId)
    reason = try container.decode(String.self, forKey: .reason)
    let signedFields = try decodeBluetoothSignedEnvelopeFields(from: decoder)
    createdAt = signedFields.createdAt
    expiresAt = signedFields.expiresAt
    nonce = signedFields.nonce
    signature = signedFields.signature
    senderKeyId = signedFields.senderKeyId
    recipientKeyId = signedFields.recipientKeyId
  }

  private struct SigningPayload: Codable {
    var fromDeviceId: String
    var toDeviceId: String
    var reason: String
    var createdAt: String
    var expiresAt: String
    var nonce: String
    var senderKeyId: String
    var recipientKeyId: String
  }

  public var signingPayload: Data {
    // Canonical sorted-keys JSON (see SyncHeadSummary.signingPayload).
    let payload = SigningPayload(
      fromDeviceId: fromDeviceId, toDeviceId: toDeviceId, reason: reason,
      createdAt: SyncHeadSummary.iso8601String(createdAt),
      expiresAt: expiresAt.map { SyncHeadSummary.iso8601String($0) } ?? "",
      nonce: nonce.base64EncodedString(),
      senderKeyId: senderKeyId ?? "", recipientKeyId: recipientKeyId ?? ""
    )
    return bluetoothCanonicalSigningPayload(payload)
  }

  public func signed(with privateKey: P256.Signing.PrivateKey) throws -> BluetoothUnpairNotice {
    var copy = self
    try fillBluetoothSignedEnvelope(
      &copy,
      fromDeviceId: fromDeviceId,
      toDeviceId: toDeviceId,
      signingPayload: \.signingPayload,
      privateKey: privateKey
    )
    return copy
  }

  public func validateSignature(publicKey: P256.Signing.PublicKey, now: Date = Date()) throws {
    guard !fromDeviceId.isEmpty, !toDeviceId.isEmpty else {
      throw SyncProtocolError.invalidSignature
    }
    try validateBluetoothSignedEnvelope(
      nonce: nonce,
      signature: signature,
      expiresAt: expiresAt,
      expirationMessage: "unpair notice is expired",
      senderKeyId: senderKeyId,
      expectedSenderKeyId: fromDeviceId,
      recipientKeyId: recipientKeyId,
      expectedRecipientKeyId: toDeviceId,
      publicKey: publicKey,
      signingPayload: signingPayload,
      now: now
    )
  }
}

public struct BundleChunk: Codable, Equatable, Sendable {
  public var bundleId: String
  public var chunkIndex: Int
  public var totalChunks: Int
  public var byteLength: Int
  public var checksum: String
  public var payload: Data

  public init(bundleId: String, chunkIndex: Int, totalChunks: Int, payload: Data) {
    self.bundleId = bundleId
    self.chunkIndex = chunkIndex
    self.totalChunks = totalChunks
    self.byteLength = payload.count
    self.checksum = Self.sha256Hex(payload)
    self.payload = payload
  }

  public var checksumIsValid: Bool {
    checksum == Self.sha256Hex(payload) && byteLength == payload.count
  }

  public static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// A sync message one paired device signs for one other: the body, both device ids and a fresh
/// nonce under the sender's signing key (SEC-4). Bundle requests and done markers use it, so a
/// nearby device that did not pair can neither be served a bundle nor end a receive. A new
/// request field (e.g. 32f's old-history fetch) is a field of the body, under the same signature.
public struct SignedSyncMessage<Body: Codable & Equatable & Sendable>: Codable, Equatable, Sendable, BluetoothSignedEnvelopeMutable {
  public var body: Body
  public var fromDeviceId: String
  public var toDeviceId: String
  public var createdAt: Date
  public var expiresAt: Date?
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?

  /// Unsigned: only `signed(_:from:to:with:)` makes one a peer accepts.
  public init(body: Body, fromDeviceId: String, toDeviceId: String) {
    self.body = body
    self.fromDeviceId = fromDeviceId
    self.toDeviceId = toDeviceId
    createdAt = bluetoothSyncSecondPrecisionDate(Date())
    expiresAt = nil
    nonce = Data()
    signature = Data()
    senderKeyId = nil
    recipientKeyId = nil
  }

  public static func signed(_ body: Body, from fromDeviceId: String, to toDeviceId: String, with privateKey: P256.Signing.PrivateKey) throws -> Self {
    var message = Self(body: body, fromDeviceId: fromDeviceId, toDeviceId: toDeviceId)
    try fillBluetoothSignedEnvelope(
      &message,
      fromDeviceId: fromDeviceId,
      toDeviceId: toDeviceId,
      signingPayload: \.signingPayload,
      privateKey: privateKey
    )
    return message
  }

  private struct SigningPayload: Encodable {
    var body: Body
    var fromDeviceId: String
    var toDeviceId: String
    var createdAt: String
    var expiresAt: String
    var nonce: String
    var senderKeyId: String
    var recipientKeyId: String
  }

  public var signingPayload: Data {
    // Canonical sorted-keys JSON (see SyncHeadSummary.signingPayload); the body nests sorted too.
    bluetoothCanonicalSigningPayload(SigningPayload(
      body: body, fromDeviceId: fromDeviceId, toDeviceId: toDeviceId,
      createdAt: SyncHeadSummary.iso8601String(createdAt),
      expiresAt: expiresAt.map { SyncHeadSummary.iso8601String($0) } ?? "",
      nonce: nonce.base64EncodedString(),
      senderKeyId: senderKeyId ?? "", recipientKeyId: recipientKeyId ?? ""
    ))
  }

  /// Signed by `publicKey` as `sender`'s message to `recipient`, and not expired. No nonce check:
  /// `verifiedBody` adds it for a message that changes state.
  public func validateSignature(publicKey: P256.Signing.PublicKey, from sender: String, to recipient: String, now: Date = Date()) throws {
    guard !sender.isEmpty, !recipient.isEmpty, fromDeviceId == sender, toDeviceId == recipient else {
      throw SyncProtocolError.invalidSignature
    }
    try validateBluetoothSignedEnvelope(
      nonce: nonce,
      signature: signature,
      expiresAt: expiresAt,
      expirationMessage: "signed sync message is expired",
      senderKeyId: senderKeyId,
      expectedSenderKeyId: sender,
      recipientKeyId: recipientKeyId,
      expectedRecipientKeyId: recipient,
      publicKey: publicKey,
      signingPayload: signingPayload,
      now: now
    )
  }

  /// The body of a message `peer` signed for this device with a nonce it has not used before.
  public func verifiedBody(from peer: PairedDevice, to localDeviceId: String, nonceStore: SyncNonceStore, now: Date = Date()) throws -> Body {
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
    try validateSignature(publicKey: publicKey, from: peer.id, to: localDeviceId, now: now)
    try nonceStore.record(nonce, now: now)
    return body
  }
}

/// A request for the bundle a `SyncBundlePlan` names, signed by the device that asks.
public typealias SyncBundleRequest = SignedSyncMessage<SyncBundlePlan>

/// The end of one bundle: its id and the digest of the manifest it ends (`BundleManifest.ackDigest`).
public struct SyncBundleDoneBody: Codable, Equatable, Sendable {
  public var bundleId: String
  public var manifestDigest: String

  public init(manifest: BundleManifest) {
    bundleId = manifest.bundleId
    manifestDigest = manifest.ackDigest
  }

  /// Ends exactly this manifest's bundle.
  public func ends(_ manifest: BundleManifest) -> Bool {
    bundleId == manifest.bundleId && manifestDigest == manifest.ackDigest
  }
}

/// A done marker, signed by the device that sent the bundle.
public typealias SyncBundleDone = SignedSyncMessage<SyncBundleDoneBody>

/// The body of `SYNC_ENDED` (`SyncPeerActivity`): how many of the recipient's requests the
/// sender refused (`staleHead`, or a transient result) since it last was idle. Informational.
public struct SyncEndedBody: Codable, Equatable, Sendable {
  public var refusals: Int

  public init(refusals: Int) {
    self.refusals = refusals
  }
}

/// A sender that refused a paired peer's request tells it the sync that caused the refusal has
/// ended, signed by the sender for that peer alone.
public typealias SyncEnded = SignedSyncMessage<SyncEndedBody>

public enum BluetoothSyncEnvelope: Codable, Equatable, Sendable {
  case hello(SyncHeadSummary)
  case authChallenge(Data)
  case authResponse(Data)
  case heads(SyncHeadSummary)
  case bundleManifest(BundleManifest)
  case bundleRequest(SyncBundleRequest)
  case bundleChunk(BundleChunk)
  case bundleAck(BluetoothBundleAck)
  case bundleDone(SyncBundleDone)
  /// A bundle request the asked device will not serve (`SyncBundleRequests`), signed by it.
  case bundleRefusal(SyncBundleRefusal)
  case syncResult(SyncResult)
  case syncEnded(SyncEnded)
  case unpairNotice(BluetoothUnpairNotice)
  // LAN Ollama relay (LanOllamaRelay.swift): a paired device's request to this device's
  // local Ollama, the reply header, the body chunks of either, and the requester's cancel
  // (it stopped reading: the serving side stops the local request). Always sealed frames.
  case ollamaRequest(LanOllamaRequest)
  case ollamaResponse(LanOllamaResponse)
  case ollamaBody(LanOllamaBodyChunk)
  case ollamaCancel(requestId: String)
  // LAN push + keepalive (ignored by the Bluetooth transport's default switch arm).
  case headsChanged(SyncHeadSummary)
  case ping
  case pong
  // LAN pairing handshake (v2, QR / pairing code) (carried over TCP; ignored by the Bluetooth
  // transport, which runs the same handshake over its own GATT channel).
  case pairingOfferRequest(PairingOfferRequest)
  case pairingOffer(PairingOfferReply)
  case pairingResponse(BluetoothPairingResponse)
  case pairingAcceptance(BluetoothPairingAcceptance)
  case pairingCompletion(BluetoothPairingCompletion)
  case pairingRejection(BluetoothPairingRejection)
}

public struct BluetoothBundleAck: Codable, Equatable, Sendable, BluetoothSignedEnvelopeMutable {
  public var bundleId: String
  public var chunkIndex: Int
  public var manifestDigest: String
  public var fromDeviceId: String
  public var toDeviceId: String
  public var createdAt: Date
  public var expiresAt: Date?
  public var nonce: Data
  public var signature: Data
  public var senderKeyId: String?
  public var recipientKeyId: String?

  enum CodingKeys: String, CodingKey {
    case bundleId
    case chunkIndex
    case manifestDigest
    case fromDeviceId
    case toDeviceId
    case createdAt
    case expiresAt
    case nonce
    case signature
    case senderKeyId
    case recipientKeyId
  }

  public init(
    bundleId: String,
    chunkIndex: Int,
    manifestDigest: String,
    fromDeviceId: String,
    toDeviceId: String,
    createdAt: Date = Date(),
    expiresAt: Date? = nil,
    nonce: Data = Data(),
    signature: Data = Data(),
    senderKeyId: String? = nil,
    recipientKeyId: String? = nil
  ) {
    self.bundleId = bundleId
    self.chunkIndex = chunkIndex
    self.manifestDigest = manifestDigest
    self.fromDeviceId = fromDeviceId
    self.toDeviceId = toDeviceId
    self.createdAt = bluetoothSyncSecondPrecisionDate(createdAt)
    self.expiresAt = expiresAt.map(bluetoothSyncSecondPrecisionDate)
    self.nonce = nonce
    self.signature = signature
    self.senderKeyId = senderKeyId
    self.recipientKeyId = recipientKeyId
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    bundleId = try container.decode(String.self, forKey: .bundleId)
    chunkIndex = try container.decode(Int.self, forKey: .chunkIndex)
    manifestDigest = try container.decode(String.self, forKey: .manifestDigest)
    fromDeviceId = try container.decode(String.self, forKey: .fromDeviceId)
    toDeviceId = try container.decode(String.self, forKey: .toDeviceId)
    let signedFields = try decodeBluetoothSignedEnvelopeFields(from: decoder)
    createdAt = signedFields.createdAt
    expiresAt = signedFields.expiresAt
    nonce = signedFields.nonce
    signature = signedFields.signature
    senderKeyId = signedFields.senderKeyId
    recipientKeyId = signedFields.recipientKeyId
  }

  private struct SigningPayload: Codable {
    var bundleId: String
    var chunkIndex: Int
    var manifestDigest: String
    var fromDeviceId: String
    var toDeviceId: String
    var createdAt: String
    var expiresAt: String
    var nonce: String
    var senderKeyId: String
    var recipientKeyId: String
  }

  public var signingPayload: Data {
    // Canonical sorted-keys JSON (see SyncHeadSummary.signingPayload).
    let payload = SigningPayload(
      bundleId: bundleId, chunkIndex: chunkIndex, manifestDigest: manifestDigest,
      fromDeviceId: fromDeviceId, toDeviceId: toDeviceId,
      createdAt: SyncHeadSummary.iso8601String(createdAt),
      expiresAt: expiresAt.map { SyncHeadSummary.iso8601String($0) } ?? "",
      nonce: nonce.base64EncodedString(),
      senderKeyId: senderKeyId ?? "", recipientKeyId: recipientKeyId ?? ""
    )
    return bluetoothCanonicalSigningPayload(payload)
  }

  public func signed(with privateKey: P256.Signing.PrivateKey) throws -> BluetoothBundleAck {
    var copy = self
    try fillBluetoothSignedEnvelope(
      &copy,
      fromDeviceId: fromDeviceId,
      toDeviceId: toDeviceId,
      signingPayload: \.signingPayload,
      privateKey: privateKey
    )
    return copy
  }

  public func validateSignature(publicKey: P256.Signing.PublicKey, now: Date = Date()) throws {
    try validateBluetoothSignedEnvelope(
      nonce: nonce,
      signature: signature,
      expiresAt: expiresAt,
      expirationMessage: "bundle ACK is expired",
      senderKeyId: senderKeyId,
      expectedSenderKeyId: fromDeviceId,
      recipientKeyId: recipientKeyId,
      expectedRecipientKeyId: toDeviceId,
      publicKey: publicKey,
      signingPayload: signingPayload,
      now: now
    )
  }
}

public enum GitRefPolicy {
  public static let mainBranch = "main"
  public static let sqliteIndexExtensions: Set<String> = ["sqlite", "sqlite-shm", "sqlite-wal"]

  public static func deviceBranch(deviceId _: String) -> String {
    mainBranch
  }

  public static func remoteDeviceBranch(deviceId: String) -> String {
    "refs/remotes/\(sanitizedRefComponent(deviceId))/\(mainBranch)"
  }

  public static func remoteTrackingBranch(deviceId: String, branch: String = mainBranch) -> String {
    "refs/remotes/\(sanitizedRefComponent(deviceId))/\(sanitizedRefComponent(branch))"
  }

  /// Where a received peer branch waits until it is merged (see `pendingRemoteTrackingBranch`).
  public static let pendingRemotesRefPrefix = "refs/poutine/pending-remotes/"

  public static func pendingRemoteTrackingBranch(deviceId: String, branch: String = mainBranch) -> String {
    "\(pendingRemotesRefPrefix)\(sanitizedRefComponent(deviceId))/\(sanitizedRefComponent(branch))"
  }

  public static func sanitizedRefComponent(_ raw: String) -> String {
    if raw.contains("@{") {
      return "unknown_device"
    }
    let allowed = raw.map { character -> Character in
      if character.isLetter || character.isNumber || character == "_" || character == "-" || character == "." {
        character
      } else {
        "_"
      }
    }
    var value = String(allowed)
      .trimmingCharacters(in: CharacterSet(charactersIn: ".-/"))
      .replacingOccurrences(of: "..", with: "_")
    while value.contains("..") {
      value = value.replacingOccurrences(of: "..", with: "_")
    }
    while value.contains("//") {
      value = value.replacingOccurrences(of: "//", with: "_")
    }
    let lowercased = value.lowercased()
    if value.isEmpty
      || !value.contains(where: { $0.isLetter || $0.isNumber })
      || lowercased == "lock"
      || lowercased.hasSuffix(".lock")
      || value.hasSuffix(".")
      || value == "@"
    {
      return "unknown_device"
    }
    return value
  }

  /// The shared exclusion rules (electron/vaultGitExclusions.ts, RULE-1), case-insensitive, a path
  /// split on both `/` and `\` (shared/contracts/filename-glob):
  /// a name with no slash is a directory root at the vault root; a path with a slash is
  /// that exact file; `**/<name>` is that name at any depth; a filename glob
  /// (`*.local-backup`) matches that name at any depth.
  public static func pathMatchesVaultGitExclusion(_ path: String, _ excludedPaths: [String]) -> Bool {
    let components = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).map { $0.lowercased() }.filter { !$0.isEmpty }
    guard !components.isEmpty else { return false }
    let joined = components.joined(separator: "/")
    for excluded in excludedPaths {
      let entry = excluded.lowercased()
      if entry.hasPrefix("**/") {
        let name = String(entry.dropFirst(3))
        if !name.isEmpty, !name.contains("/"), components.contains(name) { return true }
        continue
      }
      if entry.contains("*"), !entry.contains("/") {
        if components.contains(where: { filenameMatchesGlob($0, entry) }) { return true }
        continue
      }
      if entry.contains("/") {
        if joined == entry { return true }
      } else if components[0] == entry {
        return true
      }
    }
    return false
  }

  /// `*` matches any run of characters, including an empty run. The same rule as
  /// `filenameMatchesGlob` in electron/vaultGitExclusions.ts: Unicode lowercase, then
  /// UTF-16 code units (not graphemes, not canonical equivalence). An empty piece
  /// between stars matches at the current index, so `a**b` matches `ab`.
  private static func filenameMatchesGlob(_ name: String, _ pattern: String) -> Bool {
    func starts(_ text: [UInt16], with prefix: [UInt16]) -> Bool {
      prefix.count <= text.count && Array(text.prefix(prefix.count)) == prefix
    }
    func firstIndex(of piece: [UInt16], in text: [UInt16], from start: Int) -> Int? {
      // JS `indexOf("")` is the current index. `range(of: "")` is nil, which dropped `**`.
      if piece.isEmpty { return start <= text.count ? start : nil }
      guard start <= text.count - piece.count else { return nil }
      for index in start...(text.count - piece.count) {
        if Array(text[index..<(index + piece.count)]) == piece { return index }
      }
      return nil
    }
    let target = Array(name.lowercased().utf16)
    let pieces = pattern.lowercased().split(separator: "*", omittingEmptySubsequences: false).map { Array(String($0).utf16) }
    let first = pieces.first ?? []
    guard starts(target, with: first) else { return false }
    if pieces.count == 1 { return target.count == first.count }
    var index = first.count
    if pieces.count > 2 {
      for piece in pieces[1..<pieces.count - 1] {
        guard let found = firstIndex(of: piece, in: target, from: index) else { return false }
        index = found + piece.count
      }
    }
    let last = pieces[pieces.count - 1]
    let suffixStart = target.count - last.count
    return suffixStart >= index && starts(Array(target.dropFirst(suffixStart)), with: last)
  }

  public static func isDerivedIndexPath(_ path: String) -> Bool {
    // RULE-1: shared/vault-git-exclusions.json, the same rules the desktop uses.
    pathMatchesVaultGitExclusion(path, VaultGitExclusions.excludedPaths)
  }

  public static func isSyncablePath(_ path: String) -> Bool {
    !isDerivedIndexPath(path)
  }
}
