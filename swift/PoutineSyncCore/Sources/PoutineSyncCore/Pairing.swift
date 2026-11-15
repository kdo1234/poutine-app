import Crypto
import Foundation

public struct PairedDeviceKey: Codable, Equatable, Sendable {
  public var deviceId: String
  public var deviceName: String
  public var publicKey: Data
  public var keyAgreementPublicKey: Data
  public var keyId: String
  public var keySequence: Int
  public var pairedAt: Date
  public var rotatedAt: Date?
  public var revokedAt: Date?
  /// L2: the peer's latest authenticated wake info (APNs token / Ethernet MACs).
  public var wake: DeviceWakeInfo?
  /// The peer's platform and when it was last seen, from its authenticated heads
  /// (`PairingTrustStore.recordSeen`); nil until its first sync after pairing.
  public var platform: DevicePlatform?
  public var lastSeenAt: Date?
  /// The peer's IANA time zone from its signed heads. Nil until a sync sends one
  /// that `TimeZone` accepts; an unknown id is not stored.
  public var timeZone: String?
  /// The peer's secret Bonjour tag key (`LanDiscoveryTag`), handed over sealed during
  /// pairing. Empty only for this device's own entry.
  public var tagKey: Data

  public init(
    deviceId: String,
    deviceName: String = "",
    publicKey: Data,
    keyAgreementPublicKey: Data,
    tagKey: Data = Data(),
    keyId: String = "",
    keySequence: Int = 1,
    pairedAt: Date = Date(),
    rotatedAt: Date? = nil,
    revokedAt: Date? = nil,
    wake: DeviceWakeInfo? = nil,
    platform: DevicePlatform? = nil,
    lastSeenAt: Date? = nil,
    timeZone: String? = nil
  ) {
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.publicKey = publicKey
    self.keyAgreementPublicKey = keyAgreementPublicKey
    self.tagKey = tagKey
    self.keyId = keyId
    self.keySequence = keySequence
    self.pairedAt = pairedAt
    self.rotatedAt = rotatedAt
    self.revokedAt = revokedAt
    self.wake = wake
    self.platform = platform
    self.lastSeenAt = lastSeenAt
    self.timeZone = timeZone
  }

  public var isRevoked: Bool {
    revokedAt != nil
  }

  /// User-facing name, falling back to the given device id when none is stored.
  public func displayName(forDeviceId deviceId: String) -> String {
    deviceName.isEmpty ? deviceId : deviceName
  }

  enum CodingKeys: String, CodingKey {
    case deviceId
    case deviceName
    case publicKey
    case keyAgreementPublicKey
    case tagKey
    case keyId
    case keySequence
    case pairedAt
    case rotatedAt
    case revokedAt
    case wake
    case platform
    case lastSeenAt
    case timeZone
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    deviceId = try container.decode(String.self, forKey: .deviceId)
    deviceName = try container.decode(String.self, forKey: .deviceName)
    publicKey = try container.decode(Data.self, forKey: .publicKey)
    keyAgreementPublicKey = try container.decode(Data.self, forKey: .keyAgreementPublicKey)
    tagKey = try container.decode(Data.self, forKey: .tagKey)
    keyId = try container.decode(String.self, forKey: .keyId)
    keySequence = try container.decode(Int.self, forKey: .keySequence)
    pairedAt = try container.decode(Date.self, forKey: .pairedAt)
    rotatedAt = try container.decodeIfPresent(Date.self, forKey: .rotatedAt)
    revokedAt = try container.decodeIfPresent(Date.self, forKey: .revokedAt)
    wake = SurfacedSyncFailure.optional("sync.pairing.init_3325", { try container.decodeIfPresent(DeviceWakeInfo.self, forKey: .wake) }) ?? nil
    platform = try container.decodeIfPresent(DevicePlatform.self, forKey: .platform)
    lastSeenAt = try container.decodeIfPresent(Date.self, forKey: .lastSeenAt)
    if let raw = try container.decodeIfPresent(String.self, forKey: .timeZone) {
      timeZone = TimeZone(identifier: raw)?.identifier
    } else {
      timeZone = nil
    }
  }
}

/// A consent-relevant change detected when re-pairing an already-known device.
public enum PairingChangeWarning: String, Sendable, Equatable {
  /// Re-pairing a device whose pinned signing key differs (legitimate re-pair, or
  /// a key-substitution attack — both look identical, so make it visible).
  case keyChanged
  /// Re-pairing a device that was previously revoked (silently restores trust).
  case revokedRepair

  /// User-facing consent message for this change. Shared so every platform warns
  /// with identical wording (the warning is informational; trust is pinned
  /// regardless because a re-pair must work).
  public func message(deviceName: String) -> String {
    switch self {
    case .revokedRepair:
      return "You are re-pairing a device you previously revoked (\(deviceName)). Only continue if you intend this."
    case .keyChanged:
      return "\(deviceName) re-paired with a new key. If you didn't just re-pair it, unpair it."
    }
  }
}

public struct PairingTrustStore: Codable, Equatable, Sendable {
  public var devices: [String: PairedDeviceKey]
  /// Oldest first. A `Set` evicts an arbitrary nonce once the cap is hit, and a
  /// signed challenge carries no expiry, so a still-live nonce could be accepted again.
  public var usedNonces: [Data]
  public var auditLog: [PairingAuditEvent]
  /// Which of this device's Bonjour tag keys it advertises under (`LanDiscoveryTag.ownKey`).
  /// Revoking or forgetting a paired peer bumps it, so that peer stops recognising the tag;
  /// the peers still paired learn the new key in their next signed heads exchange.
  public var tagKeyGeneration: Int
  /// Per active peer, the newest `tagKeyGeneration` that peer is known to hold this device's tag
  /// key for: set by pairing (the key travels sealed in it) and by a heads exchange the peer
  /// answered (`markTagKeyDelivered`). A peer below the current generation has not learned the
  /// rotated key yet, so the advertisement carries a rotation hint for it
  /// (`tagKeyUndeliveredPeers`, `LanDiscoveryTag.rotationHint`).
  public var tagKeyDelivered: [String: Int]

  public init(
    devices: [String: PairedDeviceKey] = [:], usedNonces: [Data] = [], auditLog: [PairingAuditEvent] = [], tagKeyGeneration: Int = 0,
    tagKeyDelivered: [String: Int] = [:]
  ) {
    self.devices = devices
    self.usedNonces = usedNonces
    self.auditLog = auditLog
    self.tagKeyGeneration = tagKeyGeneration
    self.tagKeyDelivered = tagKeyDelivered
  }

  enum CodingKeys: String, CodingKey {
    case devices
    case usedNonces
    case auditLog
    case tagKeyGeneration
    case tagKeyDelivered
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    devices = try container.decode([String: PairedDeviceKey].self, forKey: .devices)
    // Older stores encoded a Set (an unordered array). Loading keeps that array's
    // order; every nonce recorded after this load is appended, and the cap drops
    // from the front.
    usedNonces = try container.decode([Data].self, forKey: .usedNonces)
    auditLog = try container.decode([PairingAuditEvent].self, forKey: .auditLog)
    tagKeyGeneration = try container.decode(Int.self, forKey: .tagKeyGeneration)
    tagKeyDelivered = try container.decode([String: Int].self, forKey: .tagKeyDelivered)
  }

  public func accepts(deviceId: String, publicKey: Data) -> Bool {
    guard let device = devices[deviceId], !device.isRevoked else {
      return false
    }
    return device.publicKey == publicKey
  }

  public func acceptsFreshNonce(_ nonce: Data) -> Bool {
    !nonce.isEmpty && !usedNonces.contains(nonce)
  }

  /// How re-pairing `deviceId` with `newPublicKey` changes existing trust, for
  /// surfacing a security warning to the user. Shared by every platform's
  /// pairing-trust update so the detection is identical. nil for a brand-new or
  /// unchanged device.
  public func pairingChangeWarning(deviceId: String, newPublicKey: Data) -> PairingChangeWarning? {
    guard let existing = devices[deviceId] else { return nil }
    if existing.isRevoked { return .revokedRepair }
    if existing.publicKey != newPublicKey { return .keyChanged }
    return nil
  }

  /// The active (paired, non-revoked) peer for `deviceId` as a `PairedDevice`
  /// carrying its stored key material, or nil. Centralizes the
  /// guard-revoked + `PairedDevice(trustKey:)` conversion that every platform's
  /// LAN sync paths (paired-peer providers, sync gating, discovery) open-coded.
  public func activePairedDevice(_ deviceId: String) -> PairedDevice? {
    guard let key = devices[deviceId], !key.isRevoked else { return nil }
    return PairedDevice(trustKey: key, deviceId: deviceId)
  }

  /// Every active (paired, non-revoked) peer, sorted by id: the candidates a rotating
  /// Bonjour tag (`LanDiscoveryTag`) is matched against.
  public var activePairedDevices: [PairedDevice] {
    devices.keys.sorted().compactMap(activePairedDevice)
  }

  /// The active peers that have not learned this device's current tag key yet (it rotated since
  /// they last answered a heads exchange), excluding `localDeviceId` (a platform may keep its own
  /// entry): the advertisement carries a rotation hint for each.
  public func tagKeyUndeliveredPeers(excluding localDeviceId: String) -> [PairedDevice] {
    activePairedDevices.filter { $0.id != localDeviceId && (tagKeyDelivered[$0.id] ?? -1) < tagKeyGeneration }
  }

  /// `deviceId` answered a heads exchange that carried this device's tag key of `generation`.
  /// Returns true if that moved its delivered generation forward.
  @discardableResult
  public mutating func markTagKeyDelivered(deviceId: String, generation: Int) -> Bool {
    guard activePairedDevice(deviceId) != nil, (tagKeyDelivered[deviceId] ?? -1) < generation else { return false }
    tagKeyDelivered[deviceId] = generation
    return true
  }

  public mutating func pair(deviceId: String, deviceName: String = "", publicKey: Data, keyAgreementPublicKey: Data, tagKey: Data = Data(), keyId: String = "", at date: Date = Date()) {
    let sequence = max(devices[deviceId]?.keySequence ?? 0, 0) + 1
    var entry = PairedDeviceKey(deviceId: deviceId, deviceName: deviceName, publicKey: publicKey, keyAgreementPublicKey: keyAgreementPublicKey, tagKey: tagKey, keyId: keyId, keySequence: sequence, pairedAt: date, revokedAt: nil)
    // Pairing the same signing key again keeps what the peer's authenticated heads told us
    // (platform, wake info, last seen, time zone); a different key is a new identity and starts empty.
    if let previous = devices[deviceId], previous.publicKey == publicKey {
      entry.platform = previous.platform
      entry.wake = previous.wake
      entry.lastSeenAt = previous.lastSeenAt
      entry.timeZone = previous.timeZone
    }
    devices[deviceId] = entry
    // The pairing handshake hands the peer this device's current tag key.
    tagKeyDelivered[deviceId] = tagKeyGeneration
    // Purge any OTHER active entry pinning the SAME signing key. The P-256 signing public key IS
    // the device identity, so a same-key entry under a different deviceId is a stale identity of
    // the same physical device (it reinstalled and was issued a new deviceId). Left in place it
    // lingers as a duplicate, never-reachable paired peer. Revoked entries are kept so their
    // revoke record survives.
    for otherId in devices.keys where otherId != deviceId
      && devices[otherId]?.publicKey == publicKey
      && devices[otherId]?.isRevoked == false {
      devices.removeValue(forKey: otherId)
      tagKeyDelivered.removeValue(forKey: otherId)
    }
    auditLog.append(PairingAuditEvent(kind: .paired, deviceId: deviceId, keyId: keyId, at: date))
  }

  /// Pin a freshly-proven pairing (the transport has already verified the
  /// pairing-code envelope) and report a consent-relevant change so the caller can warn the
  /// user. The warning is computed BEFORE the key is pinned; the key is pinned
  /// regardless (a re-pair must succeed). Shared by every platform's
  /// `pairingTrustUpdater` so detection + pinning order can't drift.
  @discardableResult
  public mutating func applyProvenPairing(_ peer: PairedDevice, keyId: String) -> PairingChangeWarning? {
    let warning = pairingChangeWarning(deviceId: peer.id, newPublicKey: peer.publicKey)
    pair(
      deviceId: peer.id,
      deviceName: peer.name,
      publicKey: peer.publicKey,
      keyAgreementPublicKey: peer.keyAgreementPublicKey ?? Data(),
      tagKey: peer.tagKey ?? Data(),
      keyId: keyId
    )
    return warning
  }

  /// Update a paired device's human-readable name. The caller must only invoke
  /// this after authenticating the new name (e.g. a signed heads summary), since
  /// the name is otherwise advertised in the clear and spoofable. No-op if the
  /// device is unknown/revoked or the name is unchanged. Returns true if changed.
  @discardableResult
  public mutating func rename(deviceId: String, to deviceName: String) -> Bool {
    guard var device = devices[deviceId], !device.isRevoked, device.deviceName != deviceName else { return false }
    device.deviceName = deviceName
    devices[deviceId] = device
    return true
  }

  /// Re-pin a paired device's signing key. The rotation must be signed by the device's
  /// CURRENTLY pinned key over `PairingKeyRotation.signingPayload` (bound to its current
  /// key sequence, so a signature can't be replayed after another rotation): no caller —
  /// the WebView, the renderer or a network peer — can re-pin a peer to a key of its
  /// choosing. The new key must be a well-formed P256 signing key.
  public mutating func rotateKey(deviceId: String, publicKey: Data, keyId: String = "", oldKeySignature: Data, at date: Date = Date()) throws {
    guard var device = devices[deviceId], !device.isRevoked else {
      throw SyncProtocolError.revokedDevice(deviceId)
    }
    guard (SurfacedSyncFailure.optional("sync.pairing.rotate_key_13240", { try P256.Signing.PublicKey(rawRepresentation: publicKey) })) != nil,
          PairingKeyRotation.isValid(signature: oldKeySignature, deviceId: deviceId, newPublicKey: publicKey,
                                     keySequence: device.keySequence, oldPublicKey: device.publicKey) else {
      throw SyncProtocolError.invalidSignature
    }
    device.publicKey = publicKey
    device.keyId = keyId
    device.keySequence += 1
    device.rotatedAt = date
    devices[deviceId] = device
    auditLog.append(PairingAuditEvent(kind: .keyRotated, deviceId: deviceId, keyId: keyId, at: date))
  }

  /// Revokes `deviceId` and, when it was still trusted, rotates this device's tag key.
  public mutating func revoke(deviceId: String, at date: Date = Date()) {
    guard var device = devices[deviceId] else { return }
    if !device.isRevoked { tagKeyGeneration += 1 }
    tagKeyDelivered.removeValue(forKey: deviceId)
    device.revokedAt = date
    devices[deviceId] = device
    auditLog.append(PairingAuditEvent(kind: .revoked, deviceId: deviceId, keyId: device.keyId, at: date))
  }

  /// Fully remove a device's trust entry — unlike `revoke`, which keeps a revoked
  /// tombstone. Used by the user-facing "Forget" action for a device that no
  /// longer needs to be remembered at all (e.g. clearing a stale/revoked entry).
  /// Returns true if an entry was removed.
  /// Forgetting a still-trusted device rotates this device's tag key, as `revoke` does.
  @discardableResult
  public mutating func forget(deviceId: String) -> Bool {
    guard let removed = devices.removeValue(forKey: deviceId) else { return false }
    tagKeyDelivered.removeValue(forKey: deviceId)
    if !removed.isRevoked { tagKeyGeneration += 1 }
    return true
  }

  /// Re-pin an active peer's Bonjour tag key from its authenticated heads (the key it
  /// sealed for this device after it rotated). Returns true if the pinned key changed.
  @discardableResult
  public mutating func updateTagKey(deviceId: String, to tagKey: Data) -> Bool {
    guard var device = devices[deviceId], !device.isRevoked, LanDiscoveryTag.key(tagKey) != nil, device.tagKey != tagKey else { return false }
    device.tagKey = tagKey
    devices[deviceId] = device
    return true
  }

  /// Bound on the persisted replay-nonce log so the keychain-stored trust blob
  /// can't grow without limit across many challenges. The log is oldest-first.
  /// A signed challenge has no expiry, so only the oldest entries are evicted.
  static let maxUsedNonces = 8192
  private mutating func capUsedNonces() {
    let overflow = usedNonces.count - Self.maxUsedNonces
    if overflow > 0 { usedNonces.removeFirst(overflow) }
  }

  public mutating func recordNonce(_ nonce: Data) throws {
    guard acceptsFreshNonce(nonce) else {
      throw SyncProtocolError.rejectedReplay()
    }
    usedNonces.append(nonce)
    capUsedNonces()
  }

  public mutating func validateSignedChallenge(
    deviceId: String,
    nonce: Data,
    signature: Data
  ) throws -> Bool {
    guard let device = devices[deviceId] else { return false }
    guard !device.isRevoked else { throw SyncProtocolError.revokedDevice(deviceId) }
    guard acceptsFreshNonce(nonce) else { throw SyncProtocolError.rejectedReplay() }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)
    let challengeSignature = try P256.Signing.ECDSASignature(derRepresentation: signature)
    guard publicKey.isValidSignature(challengeSignature, for: nonce) else { return false }
    usedNonces.append(nonce)
    capUsedNonces()
    return true
  }
}

public enum PairingAuditEventKind: String, Codable, Equatable, Sendable {
  case paired
  case keyRotated = "key_rotated"
  case revoked
  case unpairNoticeSent = "unpair_notice_sent"
}

public struct PairingAuditEvent: Codable, Equatable, Sendable {
  public var kind: PairingAuditEventKind
  public var deviceId: String
  public var keyId: String
  public var at: Date

  public init(kind: PairingAuditEventKind, deviceId: String, keyId: String = "", at: Date = Date()) {
    self.kind = kind
    self.deviceId = deviceId
    self.keyId = keyId
    self.at = at
  }
}

public enum SignedChallenge {
  public static func challenge() -> Data {
    var generator = SystemRandomNumberGenerator()
    return Data((0 ..< 32).map { _ in UInt8(truncatingIfNeeded: generator.next()) })
  }

  public static func verify(signature: P256.Signing.ECDSASignature, challenge: Data, publicKey: P256.Signing.PublicKey) -> Bool {
    publicKey.isValidSignature(signature, for: challenge)
  }
}

/// A paired device's statement "replace my key #keySequence with newPublicKey", signed by
/// the key being replaced (`PairingTrustStore.rotateKey` verifies it).
public enum PairingKeyRotation {
  public static let protocolName = "poutine.pairing.key-rotation.v1"

  public static func signingPayload(deviceId: String, newPublicKey: Data, keySequence: Int) -> Data {
    Data([protocolName, deviceId, newPublicKey.base64EncodedString(), String(keySequence)].joined(separator: "\n").utf8)
  }

  /// Signed by the device's current (old) private key; DER.
  public static func sign(deviceId: String, newPublicKey: Data, keySequence: Int, with oldPrivateKey: P256.Signing.PrivateKey) throws -> Data {
    try oldPrivateKey.signature(for: signingPayload(deviceId: deviceId, newPublicKey: newPublicKey, keySequence: keySequence)).derRepresentation
  }

  public static func isValid(signature: Data, deviceId: String, newPublicKey: Data, keySequence: Int, oldPublicKey: Data) -> Bool {
    guard let key = SurfacedSyncFailure.optional("sync.pairing.is_valid_18804", { try P256.Signing.PublicKey(rawRepresentation: oldPublicKey) }),
          let ecdsa = SurfacedSyncFailure.optional("sync.pairing.is_valid_18888", { try P256.Signing.ECDSASignature(derRepresentation: signature) }) else { return false }
    return key.isValidSignature(ecdsa, for: signingPayload(deviceId: deviceId, newPublicKey: newPublicKey, keySequence: keySequence))
  }
}
