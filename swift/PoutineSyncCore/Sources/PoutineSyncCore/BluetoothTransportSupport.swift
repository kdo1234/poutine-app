import Crypto
import Foundation
import PoutineLogging
import PoutineFileProtection

public enum SyncProtocolError: Error, Equatable, LocalizedError, Sendable {
  case unavailable
  case notConnected
  case timedOut
  case bundleTimedOut
  case invalidEnvelope
  case invalidChunk(Int)
  case checksumMismatch
  case revokedDevice(String)
  case replayedNonce
  case unsignedManifest
  case repositoryMismatch
  /// Both sides presented a durable vaultId and they differ — the peer's open
  /// vault is a DIFFERENT vault, so syncing would cross-contaminate data.
  /// A missing id is `missingVaultId`, not this case.
  case vaultMismatch
  /// One side presented no vault id. There is no unstamped-peer allowance.
  case missingVaultId
  /// This (new) device just adopted the peer's vault identity (`VaultJoinRule`)
  /// and restamped settings/settings.yaml; the coordinator commits that and
  /// re-sends its heads. Never surfaced when the retry succeeds.
  case vaultAdopted
  /// This device would take the peer's vault id (`VaultJoinRule`), but its own
  /// settings/settings.yaml is there and cannot be read here, so it may already hold an id:
  /// refused rather than rewriting a file it cannot read.
  case vaultSettingsUnreadable
  /// This device would join the named peer's vault (`VaultJoinRule`), but it holds its own
  /// objects and has never synced: refused until the user chooses Join (J4-1).
  case vaultJoinNeedsConsent(String)
  /// The named peer refused for the same reason: its user must choose Join there.
  case peerVaultJoinNeedsConsent(String)
  case insecureManifest(String)
  case invalidSignature
  case remoteSyncFailed(String)
  /// The peer's signed result says it failed for a passing reason (`errorClass` transient:
  /// another sync was running there): the sync runs once more after the peer's sync ends.
  case remoteSyncTransient(String)
  /// This device's sync crossed the peer's own sync with it, and the peer's goes on
  /// (`SyncPeerActivity.Crossing`): nothing failed, this sync stops and the peer syncs back.
  case peerDrivesSync
  /// A pushed bundle's base does not fit what this device now tracks for the pusher, but it
  /// fits the head from before this device's own pull from it moved that ref, within
  /// `OwnPullMoves.maxAge` (the two syncs overlapped). Refused as transient, so the pusher reruns
  /// once that sync ends. Any other base that doesn't fit is `invalidEnvelope`.
  case pushBaseMoved
  /// The peer refused this sync while its own sync ran and its signed `SYNC_ENDED` did not come
  /// within `SyncPeerActivity.maxWaitSeconds` (it quit, or the frame was lost): the sync stops
  /// here and runs again on the next trigger, instead of a rerun that would be refused again.
  case peerSyncEndTimedOut

  /// Callers throw this. The case name stays in this file, with the other protocol errors.
  public static func rejectedReplay() -> SyncProtocolError { .replayedNonce }

  /// The error a peer's signed failed `result` is: `remoteSyncTransient` when it says its
  /// failure is transient, `remoteSyncFailed` otherwise (`fallback` when it gives no message).
  public static func remoteFailure(_ result: SyncResult, fallback: String) -> SyncProtocolError {
    if result.peerDrivesSync == true { return .peerDrivesSync }
    let message = result.message ?? fallback
    return result.errorClass == .transient ? .remoteSyncTransient(message) : .remoteSyncFailed(message)
  }

  /// A failure the peer reported in its signed result (`remoteFailure`).
  public var isPeerResult: Bool {
    switch self {
    case .remoteSyncFailed, .remoteSyncTransient, .peerDrivesSync: true
    default: false
    }
  }

  public var errorDescription: String? {
    switch self {
    case .unavailable:
      "Bluetooth sync is unavailable on this platform."
    case .notConnected:
      "Couldn't reach the sync peer. Make sure Poutine is open on that device and on the same network."
    case .timedOut:
      "Timed out reaching the sync peer. Make sure Poutine is open on that device and on the same network."
    case .bundleTimedOut:
      "Timed out waiting for peer changes."
    case .invalidEnvelope:
      "Received an invalid Bluetooth sync envelope."
    case .invalidChunk(let index):
      "Received an invalid bundle chunk at index \(index)."
    case .checksumMismatch:
      "The received bundle checksum did not match its manifest."
    case .revokedDevice(let deviceId):
      "Device \(deviceId) has been revoked."
    case .replayedNonce:
      "The signed challenge nonce has already been used."
    case .unsignedManifest:
      "The bundle manifest is missing required signature metadata."
    case .repositoryMismatch:
      "The Bluetooth sync peer is using a different Poutine vault."
    case .vaultMismatch:
      "This device's vault does not match the peer's vault. Open the same vault on both devices to sync."
    case .missingVaultId:
      "Both devices need a vault id before they can sync. Open the vault in Poutine on each device, then try again."
    case .vaultAdopted:
      "This device joined the peer's vault; syncing again."
    case .vaultSettingsUnreadable:
      "This device cannot read its vault's settings/settings.yaml, so it will not join the peer's vault. Open the vault in Poutine on the Mac to rewrite the file, then sync again."
    case .vaultJoinNeedsConsent(let peer):
      VaultJoinOutcome.needsConsent.message(deviceName: peer)
    case .peerVaultJoinNeedsConsent(let peer):
      "\(peer) has its own notes and has never synced with this device, so the two vaults were not merged. To merge them, choose Join on \(peer)."
    case .insecureManifest(let reason):
      "The bundle manifest does not meet the Bluetooth sync security policy: \(reason)"
    case .invalidSignature:
      "The bundle manifest signature is invalid for the paired device."
    case .remoteSyncFailed(let message):
      "The remote Bluetooth sync peer failed: \(message)"
    case .remoteSyncTransient(let message):
      "The other device could not sync just then: \(message)"
    case .peerDrivesSync:
      "The other device is already syncing with this one."
    case .peerSyncEndTimedOut:
      "The other device was busy syncing and did not say when it finished. Syncing again later."
    case .pushBaseMoved:
      "This device synced with the other device while it was sending its changes. Syncing again."
    }
  }
}

extension SyncProtocolError: SyncErrorClassifying {
  /// W1: every case not named here is a refused check (an invalid envelope, chunk or checksum,
  /// a revoked device, a replayed challenge, an unsigned, insecure or wrongly signed manifest):
  /// `security`, which is never retried, so a new case fails safe until it is named.
  public var syncErrorClass: SyncErrorClass {
    switch self {
    case .notConnected, .timedOut, .bundleTimedOut, .remoteSyncTransient, .peerDrivesSync, .pushBaseMoved, .peerSyncEndTimedOut:
      .transient
    case .unavailable, .repositoryMismatch, .vaultMismatch, .missingVaultId, .vaultAdopted,
         .vaultSettingsUnreadable, .vaultJoinNeedsConsent, .peerVaultJoinNeedsConsent, .remoteSyncFailed:
      .other
    default:
      .security
    }
  }
}

public struct BluetoothSyncConfiguration: Equatable, Sendable {
  public var serviceUUID: String
  public var envelopeCharacteristicUUID: String
  public var chunkSize: Int
  public var requestTimeoutSeconds: TimeInterval
  public var maxBundleBytes: Int

  public init(
    serviceUUID: String = "49F7E17D-3B14-4B2C-8E91-4B19DAE3F2E4",
    envelopeCharacteristicUUID: String = "81B0B61C-FD39-43F9-82B9-2F9F9E9B60B1",
    chunkSize: Int = 16_384,
    requestTimeoutSeconds: TimeInterval = 30,
    maxBundleBytes: Int = SyncBundleLimits.maxBundleBytes
  ) {
    self.serviceUUID = serviceUUID
    self.envelopeCharacteristicUUID = envelopeCharacteristicUUID
    self.chunkSize = chunkSize
    self.requestTimeoutSeconds = requestTimeoutSeconds
    self.maxBundleBytes = maxBundleBytes
  }
}

public struct EncryptedBundlePayload: Codable, Equatable, Sendable {
  public var algorithm: String
  public var nonce: Data
  public var ciphertext: Data

  public init(algorithm: String = "ChaChaPoly", nonce: Data, ciphertext: Data) {
    self.algorithm = algorithm
    self.nonce = nonce
    self.ciphertext = ciphertext
  }
}

public enum BluetoothBundleCryptor {
  public static func seal(_ plaintext: Data, using key: SymmetricKey) throws -> EncryptedBundlePayload {
    let sealed = try ChaChaPoly.seal(plaintext, using: key)
    return EncryptedBundlePayload(nonce: sealed.nonce.withUnsafeBytes { Data($0) }, ciphertext: sealed.ciphertext + sealed.tag)
  }

  public static func open(_ payload: EncryptedBundlePayload, using key: SymmetricKey) throws -> Data {
    guard BluetoothSyncSecurityPolicy.allowedEncryptionAlgorithms.contains(payload.algorithm) else {
      throw SyncProtocolError.insecureManifest("unsupported encryption algorithm")
    }
    guard payload.nonce.count == BluetoothSyncSecurityPolicy.minimumNonceBytes else {
      throw SyncProtocolError.insecureManifest("invalid encryption nonce length")
    }
    guard payload.ciphertext.count >= 16 else {
      throw SyncProtocolError.insecureManifest("ciphertext is too short")
    }
    let tagStart = payload.ciphertext.index(payload.ciphertext.endIndex, offsetBy: -16)
    let ciphertext = payload.ciphertext[..<tagStart]
    let tag = payload.ciphertext[tagStart...]
    let nonce = try ChaChaPoly.Nonce(data: payload.nonce)
    let sealed = try ChaChaPoly.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
    return try ChaChaPoly.open(sealed, using: key)
  }
}

public actor ReceivedBundleStore {
  private let directory: URL

  public init(directory: URL) {
    self.directory = directory
  }

  public func write(manifest: BundleManifest, chunks: [BundleChunk], pairedPublicKey: Data) throws -> URL {
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: pairedPublicKey)
    try manifest.validateSecurity(publicKey: publicKey)
    let data = try BundleReassembler.reassemble(manifest: manifest, chunks: chunks)
    try VaultRuntimeFolder.createDirectory(directory)
    let url = directory.appendingPathComponent("\(manifest.bundleId).bundle")
    try VaultFileAccess.replace(data, at: url)
    return url
  }
}

/// Cuts a payload into transport chunks: `chunkSize` bytes each, the last one shorter, and one
/// empty chunk for an empty payload. Bundle chunks and LAN Ollama body frames both use it.
public enum SyncChunking {
  public static func slices(of data: Data, chunkSize: Int) -> [Data] {
    let size = max(1, chunkSize)
    let count = max(1, (data.count + size - 1) / size)
    return (0 ..< count).map { index in
      // Index from startIndex: a Data may be a non-zero-based slice.
      let lower = data.index(data.startIndex, offsetBy: min(data.count, index * size))
      let upper = data.index(data.startIndex, offsetBy: min(data.count, (index + 1) * size))
      return data.subdata(in: lower ..< upper)
    }
  }
}

public enum BundleReassembler {
  public static func reassemble(manifest: BundleManifest, chunks: [BundleChunk]) throws -> Data {
    guard manifest.hasRequiredSecurityMetadata else { throw SyncProtocolError.unsignedManifest }
    guard chunks.count == manifest.chunkCount else { throw SyncProtocolError.invalidEnvelope }
    let sorted = chunks.sorted { $0.chunkIndex < $1.chunkIndex }
    var expectedIndex = 0
    var data = Data()
    for chunk in sorted {
      guard chunk.chunkIndex == expectedIndex else { throw SyncProtocolError.invalidChunk(chunk.chunkIndex) }
      try manifest.check(chunk)
      data.append(chunk.payload)
      expectedIndex += 1
    }
    guard data.count == manifest.byteLength else { throw SyncProtocolError.invalidEnvelope }
    guard BundleChunk.sha256Hex(data) == manifest.sha256 else { throw SyncProtocolError.checksumMismatch }
    return data
  }
}

/// A transport for a platform that has none: every exchange throws `SyncProtocolError.unavailable`.
public protocol AlwaysUnavailableSyncTransport: SyncTransport {}

extension AlwaysUnavailableSyncTransport {
  public func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    throw SyncProtocolError.unavailable
  }

  public func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {
    throw SyncProtocolError.unavailable
  }

  public func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    throw SyncProtocolError.unavailable
  }
}

public struct UnavailableSyncTransport: AlwaysUnavailableSyncTransport {
  public var reason: String

  public init(reason: String = "Bluetooth sync is unavailable on this platform.") {
    self.reason = reason
  }
}

public final class BluetoothEnvelopeCodec: Sendable {
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  public init() {
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
  }

  public func encode(_ envelope: BluetoothSyncEnvelope) throws -> Data {
    try encoder.encode(envelope)
  }

  public func decode(_ data: Data) throws -> BluetoothSyncEnvelope {
    try decoder.decode(BluetoothSyncEnvelope.self, from: data)
  }
}
