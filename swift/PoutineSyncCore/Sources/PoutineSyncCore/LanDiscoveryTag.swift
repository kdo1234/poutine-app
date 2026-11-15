import Crypto
import Foundation

/// The rotating opaque Bonjour tag (PV5). A device's `_poutine-sync._tcp` TXT record carries
/// only `pv` and this `tag`, never its device id, name, repo, vault id or Ollama port, so a
/// stranger on café or hotel Wi-Fi learns nothing stable to track.
///
/// `tag = base64url(HMAC(K, "device|epoch")[0..<9] ‖ HMAC(K, "vault|epoch|vaultId")[0..<9])`,
/// with `K` the advertising device's SECRET tag key and `epoch` = 15-minute periods since
/// 1970. `K` is HKDF-SHA256 of the device's sync key-agreement private key and its trust
/// store's `tagKeyGeneration` (`ownKey`). Revoking or forgetting a paired peer bumps the
/// generation (`PairingTrustStore.revoke` / `forget`), so the device advertises under a new
/// key that peer never received: a revoked peer stops recognising the tag from the next
/// advertisement on. `K` reaches a peer only sealed: inside pairing, under the pairing-code
/// keys (`BluetoothPairingResponsePayload.tagKey`, `BluetoothPairingAcceptance.sealedTagKey`),
/// and in every signed heads exchange, under the pair's key-agreement keys
/// (`SyncHeadSummary.sealedTagKey`, `sealForPeer`), which is how the peers still paired learn
/// a rotated key. The peer pins it in its trust store (`PairedDeviceKey.tagKey`). The public
/// keys a pairing-mode TXT shows do not reveal it, so someone who watched a pairing code
/// cannot recognise the device's tag later. A paired peer recognises the device half and
/// whether the vault half names its own vault (an unstamped vault hashes as ""). The tag
/// changes every epoch; a peer accepts the neighbouring epochs too, for clock skew.
///
/// Rotation hints: a peer learns a rotated key only in a heads exchange, and it finds the device to
/// exchange heads with only by its tag. Two devices that both rotated (each revoked a third) before
/// they next met would never recognise each other. So while a still-paired peer has not received
/// the current key (`PairingTrustStore.tagKeyUndeliveredPeers`), the TXT record also carries `rh`:
/// one hint per such peer, the same device and vault halves (8 + 4 bytes) made with a key only that
/// pair derives (HKDF of their key-agreement secret, bound to the direction, `rotationHintKey`). A
/// revoked peer gets no hint; the hints rotate with the epoch like the tag and only say how many
/// peers have yet to sync since the last rotation.
public enum LanDiscoveryTag {
  public static let epochSeconds: TimeInterval = 15 * 60
  static let salt = Data("poutine.lan.tag.v2".utf8)
  static let halfBytes = 9
  public static let keyByteCount = 32
  static let hintDeviceBytes = 8
  static let hintVaultBytes = 4
  /// A TXT entry holds 255 bytes: 14 hints of 12 bytes are 224 base64url characters after `rh=`.
  /// Past 14 undelivered peers, the first 14 the trust store lists get a hint and the rest get
  /// none until one of those syncs (in either direction) and leaves the list. A peer without a hint
  /// still finds this device by its own hint for this device, a remembered endpoint, or a manual sync.
  public static let maxRotationHints = 14

  public static func epoch(at date: Date) -> Int64 {
    Int64((date.timeIntervalSince1970 / epochSeconds).rounded(.down))
  }

  /// The next epoch boundary after `date` (when an advertiser publishes its next tag).
  public static func nextRotation(after date: Date) -> Date {
    Date(timeIntervalSince1970: Double(epoch(at: date) + 1) * epochSeconds)
  }

  /// This device's tag key for its trust store's `tagKeyGeneration`: one-way from its sync
  /// key-agreement private key, and a different key for every generation.
  public static func ownKey(agreementPrivateKey: P256.KeyAgreement.PrivateKey, generation: Int) -> SymmetricKey {
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: SymmetricKey(data: agreementPrivateKey.rawRepresentation),
      salt: salt, info: Data("tag|\(generation)".utf8), outputByteCount: keyByteCount
    )
  }

  /// `ownKey` as the bytes pairing and signed heads hand to a peer.
  public static func ownKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey, generation: Int) -> Data {
    ownKey(agreementPrivateKey: agreementPrivateKey, generation: generation).withUnsafeBytes { Data($0) }
  }

  /// `tagKey` sealed for one paired peer (`SyncHeadSummary.sealedTagKey`): ChaChaPoly under
  /// HKDF of the pair's key-agreement secret, bound to the direction, so only that peer opens
  /// it and a peer cannot reflect it back as its own.
  public static func sealForPeer(
    _ tagKey: Data, agreementPrivateKey: P256.KeyAgreement.PrivateKey, peerAgreementPublicKey: Data,
    from senderId: String, to recipientId: String
  ) throws -> Data {
    let key = try peerSealKey(agreementPrivateKey, peerAgreementPublicKey, from: senderId, to: recipientId)
    return try ChaChaPoly.seal(tagKey, using: key).combined
  }

  /// The tag key `senderId` sealed for this device with `sealForPeer`, or nil when it does
  /// not open under the pair's keys or is not a full-length key.
  public static func openFromPeer(
    _ sealed: Data, agreementPrivateKey: P256.KeyAgreement.PrivateKey, peerAgreementPublicKey: Data,
    from senderId: String, to recipientId: String
  ) -> Data? {
    guard let key = SurfacedSyncFailure.optional("sync.lan_discovery_tag.open_from_peer_5254", { try peerSealKey(agreementPrivateKey, peerAgreementPublicKey, from: senderId, to: recipientId) }),
          let box = SurfacedSyncFailure.optional("sync.lan_discovery_tag.open_from_peer_5370", { try ChaChaPoly.SealedBox(combined: sealed) }),
          let opened = SurfacedSyncFailure.optional("sync.lan_discovery_tag.open_from_peer_5438", { try ChaChaPoly.open(box, using: key) }),
          LanDiscoveryTag.key(opened) != nil else { return nil }
    return opened
  }

  private static func peerSealKey(
    _ agreementPrivateKey: P256.KeyAgreement.PrivateKey, _ peerAgreementPublicKey: Data, from senderId: String, to recipientId: String
  ) throws -> SymmetricKey {
    try pairKey(agreementPrivateKey, peerAgreementPublicKey, salt: "poutine.lan.tag-key-seal.v1", from: senderId, to: recipientId)
  }

  private static func pairKey(
    _ agreementPrivateKey: P256.KeyAgreement.PrivateKey, _ peerAgreementPublicKey: Data, salt: String, from senderId: String, to recipientId: String
  ) throws -> SymmetricKey {
    let peer = try P256.KeyAgreement.PublicKey(rawRepresentation: peerAgreementPublicKey)
    let secret = try agreementPrivateKey.sharedSecretFromKeyAgreement(with: peer)
    return secret.hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: Data(salt.utf8),
      sharedInfo: Data("\(senderId)>\(recipientId)".utf8), outputByteCount: 32
    )
  }

  // MARK: - Rotation hints

  /// The key of the rotation hints `senderId` advertises for `recipientId`: only that pair
  /// derives it (either side computes it with its own private key and the other's public key).
  public static func rotationHintKey(
    agreementPrivateKey: P256.KeyAgreement.PrivateKey, peerAgreementPublicKey: Data, from senderId: String, to recipientId: String
  ) throws -> SymmetricKey {
    try pairKey(agreementPrivateKey, peerAgreementPublicKey, salt: "poutine.lan.tag-rotation-hint.v1", from: senderId, to: recipientId)
  }

  /// One peer's hint for this epoch: the tag's device and vault halves, shortened, under `key`.
  public static func rotationHint(key: SymmetricKey, vaultId: String?, at date: Date = Date()) -> Data {
    let epoch = epoch(at: date)
    return devicePart(key: key, epoch: epoch, count: hintDeviceBytes) + vaultPart(key: key, epoch: epoch, vaultId: vaultId, count: hintVaultBytes)
  }

  /// The `rh` TXT value for `hints` (at most `maxRotationHints`, sorted so their order says nothing).
  public static func encodeRotationHints(_ hints: [Data]) -> String? {
    let kept = hints.prefix(maxRotationHints).sorted { $0.lexicographicallyPrecedes($1) }
    guard !kept.isEmpty else { return nil }
    return base64url(kept.reduce(Data(), +))
  }

  /// Whether one of the hints in `encoded` was made with `key` in an epoch around `date`, and
  /// whether it names `localVaultId`. nil when none was.
  public static func matchRotationHint(_ encoded: String, key: SymmetricKey, localVaultId: String?, at date: Date = Date()) -> Match? {
    let size = hintDeviceBytes + hintVaultBytes
    guard let bytes = decode(encoded), !bytes.isEmpty, bytes.count % size == 0, bytes.count / size <= maxRotationHints else { return nil }
    for start in stride(from: 0, to: bytes.count, by: size) {
      let hint = bytes.subdata(in: bytes.startIndex + start ..< bytes.startIndex + start + size)
      if let match = matchHalves(device: hint.prefix(hintDeviceBytes), vault: hint.suffix(hintVaultBytes), key: key, localVaultId: localVaultId, at: date) {
        return match
      }
    }
    return nil
  }

  /// A pinned tag key, or nil unless it is a full-length key.
  public static func key(_ data: Data?) -> SymmetricKey? {
    guard let data, data.count == keyByteCount else { return nil }
    return SymmetricKey(data: data)
  }

  public static func tag(key: SymmetricKey, vaultId: String?, at date: Date = Date()) -> String {
    let epoch = epoch(at: date)
    let combined = devicePart(key: key, epoch: epoch, count: halfBytes) + vaultPart(key: key, epoch: epoch, vaultId: vaultId, count: halfBytes)
    return base64url(combined)
  }

  private static func base64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  public struct Match: Equatable, Sendable {
    /// The vault half names the local vault (or either side is unstamped).
    public var servesVault: Bool
  }

  /// Whether `tag` was made with `key` in an epoch around `date`, and whether it names
  /// `localVaultId`. nil when the tag is another device's (or garbage).
  public static func match(_ tag: String, key: SymmetricKey, localVaultId: String?, at date: Date = Date()) -> Match? {
    guard let bytes = decode(tag), bytes.count == halfBytes * 2 else { return nil }
    return matchHalves(device: bytes.prefix(halfBytes), vault: bytes.suffix(halfBytes), key: key, localVaultId: localVaultId, at: date)
  }

  /// A device half made with `key` in an epoch around `date`, and whether its vault half names
  /// `localVaultId` (the halves' lengths say how much of each HMAC they keep).
  private static func matchHalves(device: Data, vault: Data, key: SymmetricKey, localVaultId: String?, at date: Date) -> Match? {
    let current = epoch(at: date)
    for epoch in [current, current - 1, current + 1] where devicePart(key: key, epoch: epoch, count: device.count) == device {
      let local = localVaultId.flatMap { $0.isEmpty ? nil : $0 }
      let serves = local == nil
        || vault == vaultPart(key: key, epoch: epoch, vaultId: local, count: vault.count)
        || vault == vaultPart(key: key, epoch: epoch, vaultId: nil, count: vault.count)
      return Match(servesVault: serves)
    }
    return nil
  }

  private static func devicePart(key: SymmetricKey, epoch: Int64, count: Int) -> Data {
    Data(Data(HMAC<SHA256>.authenticationCode(for: Data("device|\(epoch)".utf8), using: key)).prefix(count))
  }

  private static func vaultPart(key: SymmetricKey, epoch: Int64, vaultId: String?, count: Int) -> Data {
    let message = Data("vault|\(epoch)|\(vaultId ?? "")".utf8)
    return Data(Data(HMAC<SHA256>.authenticationCode(for: message, using: key)).prefix(count))
  }

  private static func decode(_ tag: String) -> Data? {
    var base64 = tag.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 { base64 += "=" }
    return Data(base64Encoded: base64)
  }
}
