import Foundation

// Transport-neutral aliases for the sync wire protocol.
//
// The envelope/manifest/chunk/crypto types are currently prefixed `Bluetooth*`
// for historical reasons, but their *content* is transport-independent — the
// same envelopes flow over Bluetooth LE and over the LAN/TCP transport. These
// aliases let LAN code refer to the shared protocol by a neutral name without
// renaming the existing Bluetooth call sites (a riskier, churnier change that
// can happen as a later cleanup). No behavior change.

public typealias SyncEnvelope = BluetoothSyncEnvelope
public typealias SyncEnvelopeCodec = BluetoothEnvelopeCodec
public typealias SyncBundleCryptor = BluetoothBundleCryptor
public typealias SyncTransportConfiguration = BluetoothSyncConfiguration
public typealias SyncBundleAck = BluetoothBundleAck
public typealias SyncUnpairNotice = BluetoothUnpairNotice
public typealias SyncSecurityPolicy = BluetoothSyncSecurityPolicy
public typealias SyncMessageKind = BluetoothSyncMessageKind
public typealias EncryptedSyncBundlePayload = EncryptedBundlePayload

public typealias SyncPairedPeerProvider = @Sendable (String) async throws -> PairedDevice?
public typealias SyncPassiveLocalChangePreflight = @Sendable () async throws -> Void
public typealias SyncPassiveBundleHandler = @Sendable (URL, BundleManifest, PairedDevice) async throws -> SyncResult
public typealias SyncUnpairNoticeHandler = @Sendable (BluetoothUnpairNotice, PairedDevice) async throws -> Void
