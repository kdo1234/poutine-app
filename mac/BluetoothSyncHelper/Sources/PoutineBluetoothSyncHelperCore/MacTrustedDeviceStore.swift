import Foundation
import PoutineSyncCore
import PoutineKeychainApple

/// macOS keychain-backed `TrustedDeviceStore`. Now a thin alias over the shared
/// `PairingTrustStoreManager` in PoutineSyncCore — the keychain/HMAC logic lives in
/// exactly one place, shared with iOS. Kept as a named type so the helper entrypoint
/// reads clearly and the Mac account namespace stays put (no migration).
public struct KeychainTrustedDeviceStore: TrustedDeviceStore {
  private let manager: PairingTrustStoreManager

  /// The helper's store, in the real Keychain. A load that finds an unreadable store clears it
  /// and sends the re-pair notice through `emit` once.
  public init(account: String = "default", emit: @escaping @Sendable (SyncHelperEvent) -> Void) {
    self.manager = PairingTrustStoreManager(
      accountBase: "com.poutine.lan-sync.trusted-devices.\(account)",
      onUnreadableCleared: Self.reportCleared(to: emit))
  }

  /// What a cleared, unreadable store tells the window: the one re-pair notice, whatever the reason
  /// (the manager logs the reason).
  static func reportCleared(to emit: @escaping @Sendable (SyncHelperEvent) -> Void) -> @Sendable (PairingTrustStoreUnreadable) -> Void {
    { _ in emit(.trustStoreCleared) }
  }

  public func loadTrustStore() async throws -> PairingTrustStore { try await manager.loadTrustStore() }
  public func saveTrustStore(_ store: PairingTrustStore) async throws { try await manager.saveTrustStore(store) }
  public func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    try await manager.updateTrustStore(change)
  }

  /// Every active paired device, synchronously, for the engine's callbacks and discovery
  /// (which can't await). Empty on any error.
  public func activePairedDevicesSync() -> [PairedDevice] {
    manager.activePairedDevicesSync()
  }

  /// The trust store, synchronously, for advertising (its tag key generation and the peers
  /// that still need a rotation hint).
  public func trustStoreSync() throws -> PairingTrustStore {
    try manager.load()
  }
}

public extension SyncHelperEvent {
  /// The errorCode of the `security_warning` a cleared, unreadable trust store sends.
  static let trustStoreClearedErrorCode = CanonicalSyncEvent.trustStoreClearedErrorCode

  /// The one notice the helper sends when it cleared a trust store it could not read: the
  /// window's Sync status shows the message.
  static let trustStoreCleared = SyncHelperEvent(
    kind: .securityWarning,
    message: "This Mac's LAN pairings could not be read and were cleared. Pair your devices again.",
    errorCode: trustStoreClearedErrorCode)
}
