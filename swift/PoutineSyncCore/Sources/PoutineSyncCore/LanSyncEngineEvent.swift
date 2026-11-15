import Foundation
import PoutinePermissionWords

/// Serializes git writes against the other writers on a platform (SYNC-3), and the ref reads a
/// sync serves a peer from (`SyncBundleRequests.servedHeads`, LAN-PULL-LOCK). On macOS the Mac
/// helper and Electron both write `.git`, so it's a real cross-process lock
/// (`MacRepoWriteLock`). On iOS the app's own writers interleave, so it's the vault write
/// queue's exclusive job over `InProcessRepoWriteLock` (`VaultWriteQueueRepoLock`).
public protocol RepoWriteLocking: Sendable {
  func withLock<T>(_ body: () async throws -> T) async rethrows -> T
}

/// No-op lock for single-writer platforms (iOS) and tests.
public struct NoopRepoWriteLock: RepoWriteLocking {
  public init() {}
  public func withLock<T>(_ body: () async throws -> T) async rethrows -> T { try await body() }
}

/// The vault id this device took from a peer through `VaultJoinRule` (`VaultIdentity.stamp`), with
/// the one the vault had before (nil: it had none). The `joined` event carries both
/// (`vaultIdAdoption`), so each
/// platform's app-settings owner moves the device-local settings kept per vault id (the current
/// user, sync status, remote sync, ...) to the adopted id at that moment, wherever the folder
/// is opened from later.
public struct VaultIdAdoption: Sendable, Equatable, Codable {
  public let previousVaultId: String?
  public let vaultId: String

  public init(previousVaultId: String?, vaultId: String) {
    self.previousVaultId = previousVaultId
    self.vaultId = vaultId
  }
}

/// What a first sync did about joining a peer's vault (`LanSyncEngineEvent.vaultJoin`). The raw
/// value is the event's `errorCode` on both platforms (kind `vault_join`).
public enum VaultJoinOutcome: String, Sendable {
  case needsConsent = "needs_consent"
  case joined

  public func message(deviceName: String) -> String {
    switch self {
    case .needsConsent:
      "This device has its own notes and has never synced with \(deviceName). Join merges the two vaults into one; Keep separate leaves both as they are."
    case .joined:
      "Joined \(deviceName)'s vault."
    }
  }
}

/// What a `LanSyncEngineEvent.progress` line is about. `pairing`: this device's pairing (the
/// pairing handshake, its connection, or advertising with a pairing code), which is about the
/// device and not a vault, so the Mac helper leaves it untagged and every window gets it.
/// `sync`: everything else (sync phases, the transport, discovery).
public enum SyncProgressSource: String, Codable, Sendable {
  case sync
  case pairing
}

/// One event stream both platform adapters translate to their IPC (the Mac helper's
/// stdio `SyncHelperEvent`, the iOS plugin's Capacitor `notifyListeners`). These are
/// the BROADCAST/unsolicited events; command *results* (active sync, pairing, identity,
/// conflict ops) are RETURNED from the engine methods so the adapter can reply by id.
public enum LanSyncEngineEvent: Sendable {
  /// Transport/coordinator progress or a diagnostic line. `status` set ⇒ a sync phase.
  /// `source` says whether it is pairing progress, typed, so no reader matches its text.
  case progress(status: SyncStatus?, message: String?, deviceId: String?, deviceName: String?, source: SyncProgressSource = .sync)
  case transportStarted(message: String?)
  case peerConnected(deviceId: String?, inbound: Bool, message: String?)
  case peerDisconnected(deviceId: String?, message: String?)
  /// `errorClass`: the failure's class (W1), sent as the event's `errorClass`.
  case transportError(message: String?, deviceId: String?, errorClass: SyncErrorClass)
  /// Advertising this device for pairing failed (the Bonjour listener or this device's sync
  /// keys): sent as a `sync_transport_error` with class pairing and `advertiseFailure`, which
  /// ends the pairing session it was opening.
  case advertiseFailed(message: String)
  /// A peer advertisement was resolved: a paired peer's rotating tag (`LanDiscoveryTag`,
  /// named from the trust store) or a device showing a pairing code. `name` is sanitized.
  case deviceFound(deviceId: String, name: String, protocolVersion: String)
  /// A paired peer's signed heads said whether it shares its local Ollama over the
  /// encrypted LAN relay (`LanOllamaRequest`).
  case peerOllama(deviceId: String, shared: Bool)
  case deviceLost(deviceId: String)
  /// An already-paired peer is reachable (surfaced alongside `deviceFound`).
  case syncPeerFound(deviceId: String, name: String)
  case paired(device: PairedDevice, sessionId: String)
  case pairingExpired(sessionId: String?)
  case securityWarning(warning: PairingChangeWarning, device: PairedDevice, sessionId: String)
  case peerRenamed(deviceId: String, name: String)
  case headsChanged(deviceId: String)
  /// L2: a paired peer's authenticated wake info changed (already persisted in the
  /// trust store): its APNs token (a Mac pushes to it) or Ethernet MACs (Wake-on-LAN).
  case peerWakeInfo(deviceId: String, info: DeviceWakeInfo)
  /// L2: the paired peers that still lack this device's latest commit changed, or a new
  /// local head leaves some behind (hosts that drive background sync only). Sorted
  /// device ids; empty = all caught up.
  case pendingPeersChanged(deviceIds: [String])
  case unpairNotice(device: PairedDevice, message: String)
  /// A passive (peer-dialed) or manager-driven background sync finished. The renderer
  /// reindexes `changedPaths` (empty ⇒ skip, nil ⇒ full reload).
  case syncCompleted(result: SyncResult, device: PairedDevice?, changedPaths: [SyncChangedPath]?, passive: Bool)
  /// J4-1: a first sync with `device` would join its vault. `needsConsent`: this device holds
  /// its own objects, so nothing was merged and the user chooses Join or Keep separate;
  /// `joined`: this device (with no objects of its own, or after Join) took the peer's vault id,
  /// named with the id it had before in `adoption` (nil on `needsConsent`).
  case vaultJoin(device: PairedDevice, outcome: VaultJoinOutcome, adoption: VaultIdAdoption?)
  case selfDiscovered
  /// Z13: Local Network is off for this app, so no device can be found or reached. Both
  /// adapters send it as a transport error with `errorCode` `localNetworkDeniedCode`, which
  /// the renderer shows as the permission's notice with Open Settings.
  case localNetworkDenied
}

/// The permission code of `LanSyncEngineEvent.localNetworkDenied` (src/domain/permissions.ts).
public let localNetworkDeniedCode = PermissionWords.Kind.localNetwork.code
/// Its message, in the words of src/domain/permissions.ts (both read shared/permission-words.json).
public let localNetworkDeniedMessage = PermissionWords.deniedMessage(.localNetwork)

/// The shared LAN-sync orchestration engine. Owns the `LanTcpSyncTransport`, the
/// always-on `LanConnectionManager`, and the `LanServiceBrowser`, plus all the wiring
/// that used to be copy-pasted into the Mac helper and the iOS plugin: transport/
/// manager/browser startup, the discovery callbacks (endpoint on BOTH maps, name
/// sanitization, paired-peer surfacing), the active `sync()` flow (refresh-endpoint →
/// write-lock → reporting changed paths → managedSync), manager-driven background
/// sync, passive bundle apply, conflict resolution under the lock, and pairing-trust
/// serialization. Platform differences are injected; broadcasts go out via `onEvent`.
