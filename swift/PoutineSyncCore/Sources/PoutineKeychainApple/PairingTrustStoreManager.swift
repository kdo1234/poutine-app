import Foundation
import PoutineSyncCore
import Synchronization

/// The single keychain-backed `TrustedDeviceStore` shared by macOS and iOS.
///
/// Replaces the old per-platform wrappers (`KeychainTrustedDeviceStore` on Mac, the
/// `PairingTrustKeychainStore` enum on iOS) — the keychain/HMAC/purge logic now lives
/// in exactly one place. Behavior is preserved exactly:
///   - account namespace is injected, so each platform keeps the accounts it already
///     uses (Mac and iOS have separate keychains, so the names need not match and there
///     is NO migration / re-pair);
///   - the optional `freshInstallMarker` reproduces iOS's purge of keychain items
///     that survive an app delete (UserDefaults is cleared on delete, so an absent
///     marker means a fresh install); Mac passes nil (no purge). The app passes
///     `.userDefaults(key:)`; tests pass `.memory()` and never touch the real defaults.
public struct PairingTrustStoreManager: TrustedDeviceStore, Sendable {
  private let storeAccount: String
  private let hmacKeyAccount: String
  private let freshInstallMarker: FreshInstallMarker?
  private let items: KeychainItemStore
  private let store: KeychainPairingTrustStore

  /// `items` is the real Keychain in the app; tests pass an in-memory backend.
  /// `onUnreadableCleared` is told when a load found a blob it could not verify or decode and
  /// cleared it (`KeychainPairingTrustStore`): the Mac helper shows a re-pair notice.
  public init(storeAccount: String, hmacKeyAccount: String,
              freshInstallMarker: FreshInstallMarker? = nil, items: KeychainItemStore = .shared,
              onUnreadableCleared: @escaping @Sendable (PairingTrustStoreUnreadable) -> Void = { _ in }) {
    self.storeAccount = storeAccount
    self.hmacKeyAccount = hmacKeyAccount
    self.freshInstallMarker = freshInstallMarker
    self.items = items
    self.store = KeychainPairingTrustStore(
      storeAccount: storeAccount, hmacKeyAccount: hmacKeyAccount, items: items,
      onUnreadableCleared: onUnreadableCleared)
  }

  /// Convenience: derive the two accounts from a base (`<base>`, `<base>.hmacKey`).
  public init(accountBase: String, freshInstallMarker: FreshInstallMarker? = nil, items: KeychainItemStore = .shared,
              onUnreadableCleared: @escaping @Sendable (PairingTrustStoreUnreadable) -> Void = { _ in }) {
    self.init(storeAccount: accountBase,
              hmacKeyAccount: "\(accountBase).hmacKey", freshInstallMarker: freshInstallMarker, items: items,
              onUnreadableCleared: onUnreadableCleared)
  }

  // MARK: - Synchronous API (the keychain primitives are synchronous)

  public func load() throws -> PairingTrustStore {
    purgeStaleItemsIfFreshInstall()
    return try store.load()
  }

  public func save(_ store: PairingTrustStore) throws { try self.store.save(store) }

  /// Load, change and save as one step under the store's lock (`KeychainPairingTrustStore.update`).
  public func update<T: Sendable>(_ change: (inout PairingTrustStore) throws -> T) throws -> T {
    purgeStaleItemsIfFreshInstall()
    return try store.update(change)
  }

  public func delete() { store.delete(); items.delete(account: hmacKeyAccount) }

  /// Active (non-revoked) paired device + key material, or nil. Throws on a keychain error so
  /// callers that care can surface it.
  public func activePairedDevice(_ deviceId: String) throws -> PairedDevice? {
    try load().activePairedDevice(deviceId)
  }

  /// Synchronous, never-throwing list of every active paired device (empty on any error)
  /// for the LAN engine's non-awaitable callbacks and discovery tag matching.
  public func activePairedDevicesSync() -> [PairedDevice] {
    (SurfacedSyncFailure.optional("sync.pairing_trust_store_manager.active_paired_devices_sync_3124", { try load() }))?.activePairedDevices ?? []
  }

  // MARK: - TrustedDeviceStore (async)

  public func loadTrustStore() async throws -> PairingTrustStore { try load() }
  public func saveTrustStore(_ store: PairingTrustStore) async throws { try save(store) }
  public func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    try update(change)
  }

  // MARK: - Fresh-install purge (iOS)

  /// iOS keychain items survive app deletion, so delete-and-reinstall leaves a stale
  /// trust store from the old install. UserDefaults IS cleared on
  /// delete, so an absent marker means a fresh install — purge the leftover items so the
  /// app starts clean. No-op when `freshInstallMarker` is nil (Mac). The marker is the
  /// real guard, so this is safe to evaluate on every load.
  private func purgeStaleItemsIfFreshInstall() {
    guard let marker = freshInstallMarker, !marker.isSet() else { return }
    items.delete(account: storeAccount)
    items.delete(account: hmacKeyAccount)
    marker.set()
  }
}

/// The install marker the iOS fresh-install purge reads: set once the app has started on this
/// install. The app keeps it in UserDefaults (cleared when the app is deleted, unlike the
/// Keychain); tests keep it in memory.
public struct FreshInstallMarker: Sendable {
  public let isSet: @Sendable () -> Bool
  public let set: @Sendable () -> Void

  public init(isSet: @escaping @Sendable () -> Bool, set: @escaping @Sendable () -> Void) {
    self.isSet = isSet
    self.set = set
  }

  /// The app's marker: a bool under `key` in the standard UserDefaults.
  public static func userDefaults(key: String) -> FreshInstallMarker {
    FreshInstallMarker(isSet: { UserDefaults.standard.bool(forKey: key) }, set: { UserDefaults.standard.set(true, forKey: key) })
  }

  /// A marker in memory, unset until the purge sets it (tests).
  public static func memory() -> FreshInstallMarker {
    let flag = MarkerFlag()
    return FreshInstallMarker(isSet: { flag.value }, set: { flag.value = true })
  }
}

private final class MarkerFlag: Sendable {
  private let stored = Mutex(false)
  var value: Bool {
    get { stored.withLock { $0 } }
    set { stored.withLock { $0 = newValue } }
  }
}
