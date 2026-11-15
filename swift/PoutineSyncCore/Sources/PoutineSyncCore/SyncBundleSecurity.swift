import Crypto
import Foundation

/// Transport-neutral bundle security: ECDH key agreement → HKDF symmetric key →
/// ChaChaPoly seal/open, plus signed manifest construction.
///
/// This mirrors the proven crypto used by the Bluetooth transport
/// (`CoreBluetoothSyncTransport`) but lives in the shared core so the LAN/TCP
/// transport reuses the exact same scheme. The per-transfer key is derived from
/// the two devices' key-agreement keys plus the bundle plan, so a captured
/// bundle cannot be replayed against a different head/branch. The `context`
/// label is bound into HKDF `sharedInfo`; both ends of a single transfer always
/// use the same transport, so LAN and Bluetooth need not share a label.
public enum SyncBundleSecurity {
  public static let lanContext = "poutine.lan.bundle.v1"
  public static let lanSalt = "poutine.lan.bundle"

  /// Derive the per-transfer 256-bit symmetric key via ECDH + HKDF-SHA256.
  public static func symmetricKey(
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKeyData: Data,
    repoId: String,
    fromDeviceId: String,
    toDeviceId: String,
    plan: SyncBundlePlan,
    context: String = lanContext,
    salt: String = lanSalt
  ) throws -> SymmetricKey {
    let peerPublicKey = try P256.KeyAgreement.PublicKey(rawRepresentation: peerAgreementPublicKeyData)
    let secret = try agreementPrivateKey.sharedSecretFromKeyAgreement(with: peerPublicKey)
    let sharedInfo = [
      context,
      repoId,
      fromDeviceId,
      toDeviceId,
      plan.branch,
      plan.baseCommit ?? "",
      plan.headCommit,
    ].joined(separator: "\n")
    return secret.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: Data(salt.utf8),
      sharedInfo: Data(sharedInfo.utf8),
      outputByteCount: 32
    )
  }

  /// Encrypt bundle bytes for `toDeviceId`, returning the ChaChaPoly payload
  /// (nonce + ciphertext+tag).
  public static func encrypt(
    _ plaintext: Data,
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKeyData: Data,
    repoId: String,
    fromDeviceId: String,
    toDeviceId: String,
    plan: SyncBundlePlan,
    context: String = lanContext,
    salt: String = lanSalt
  ) throws -> EncryptedBundlePayload {
    let key = try symmetricKey(
      agreementPrivateKey: agreementPrivateKey,
      peerAgreementPublicKeyData: peerAgreementPublicKeyData,
      repoId: repoId,
      fromDeviceId: fromDeviceId,
      toDeviceId: toDeviceId,
      plan: plan,
      context: context,
      salt: salt
    )
    return try BluetoothBundleCryptor.seal(plaintext, using: key)
  }

  /// Decrypt a received ChaChaPoly ciphertext using the manifest's nonce.
  public static func decrypt(
    ciphertext: Data,
    manifest: BundleManifest,
    agreementPrivateKey: P256.KeyAgreement.PrivateKey,
    peerAgreementPublicKeyData: Data,
    repoId: String,
    localDeviceId: String,
    context: String = lanContext,
    salt: String = lanSalt
  ) throws -> Data {
    let plan = SyncBundlePlan(
      branch: manifest.branch,
      baseCommit: manifest.baseCommit,
      headCommit: manifest.headCommit,
      commits: [manifest.headCommit]
    )
    let key = try symmetricKey(
      agreementPrivateKey: agreementPrivateKey,
      peerAgreementPublicKeyData: peerAgreementPublicKeyData,
      repoId: repoId,
      fromDeviceId: manifest.fromDeviceId,
      toDeviceId: localDeviceId,
      plan: plan,
      context: context,
      salt: salt
    )
    return try BluetoothBundleCryptor.open(
      EncryptedBundlePayload(algorithm: manifest.encryptionAlgorithm, nonce: manifest.nonce, ciphertext: ciphertext),
      using: key
    )
  }

  /// An outbound bundle cut into `chunkSize` chunks under one signed, security-complete
  /// `BundleManifest` that names each chunk's digest. Both transports send exactly these chunks.
  public static func makeSignedTransfer(
    bundleData: Data,
    chunkSize: Int,
    plan: SyncBundlePlan,
    repoId: String,
    fromDeviceId: String,
    toDevice: PairedDevice,
    encryptionNonce: Data,
    signingPrivateKey: P256.Signing.PrivateKey
  ) throws -> SignedBundleTransfer {
    guard !repoId.isEmpty, !fromDeviceId.isEmpty, !toDevice.id.isEmpty else {
      throw SyncProtocolError.invalidEnvelope
    }
    let bundleId = UUID().uuidString
    let payloads = SyncChunking.slices(of: bundleData, chunkSize: chunkSize)
    let chunks = payloads.enumerated().map { index, payload in
      BundleChunk(bundleId: bundleId, chunkIndex: index, totalChunks: payloads.count, payload: payload)
    }
    let manifest = try BundleManifest(
      bundleId: bundleId,
      repoId: repoId,
      fromDeviceId: fromDeviceId,
      branch: plan.branch,
      baseCommit: plan.baseCommit,
      headCommit: plan.headCommit,
      historyRoots: plan.historyRoots.sorted(),
      byteLength: bundleData.count,
      chunkCount: chunks.count,
      sha256: BundleChunk.sha256Hex(bundleData),
      chunkSha256s: chunks.map(\.checksum),
      nonce: encryptionNonce,
      senderKeyId: fromDeviceId,
      recipientKeyId: toDevice.id,
      expiresAt: Date(timeIntervalSinceNow: SyncSecurityPolicy.messageLifetimeSeconds)
    ).signed(with: signingPrivateKey)
    return SignedBundleTransfer(manifest: manifest, chunks: chunks)
  }
}

/// A bundle's signed manifest and the chunks it signed, in chunk order.
public struct SignedBundleTransfer: Sendable {
  public var manifest: BundleManifest
  public var chunks: [BundleChunk]
}
