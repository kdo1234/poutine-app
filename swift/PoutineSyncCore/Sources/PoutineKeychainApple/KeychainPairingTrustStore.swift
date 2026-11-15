import Foundation
import Crypto
import Security
import Synchronization
import PoutineSyncCore

public enum KeychainPairingTrustStoreError: Error, Equatable, Sendable {
  /// A keychain primitive returned an unexpected `OSStatus`.
  case unexpectedStatus(OSStatus)
}

/// Why a present store item could not be read. `load()` clears such an item and reports it once
/// through `onUnreadableCleared`; it never throws it.
public enum PairingTrustStoreUnreadable: String, Error, Equatable, Sendable {
  /// The item is too short to carry a MAC, or its MAC does not verify.
  case integrityCheckFailed = "integrity_check_failed"
  /// The MAC verified but the blob is not a `PairingTrustStore` this build can decode (another
  /// build with a different shape wrote it).
  case undecodable
}

/// Keychain-backed persistence for `PairingTrustStore`, shared by macOS and iOS.
///
/// The store is ONE Keychain item: the HMAC-SHA256 of the JSON blob (32 bytes) followed by the
/// blob, so a save is one write and a crash can never leave a blob under another blob's MAC. The
/// MAC is computed with a device-bound key (`…ThisDeviceOnly`) kept under its own account. The
/// HMAC key lives in the same keychain group as the blob, so this is tamper-EVIDENT, not
/// tamper-proof against an attacker who can also read the group; a Secure-Enclave-signed variant
/// would be strictly stronger.
///
/// An item that fails its MAC or does not decode is never trusted: `load()` deletes it, reports
/// it once through `onUnreadableCleared` (the Mac helper and the iOS app show a re-pair notice),
/// and answers an empty store, so the next save writes a fresh item. Fail-closed: no entry of an
/// unverified or unreadable blob is trusted, and the loss is shown instead of blocking LAN sync
/// forever. There is no reader for an older shape or layout.
///
/// Every load, save, update and delete holds one lock shared by the store's copies, and `update`
/// holds it across its load, change and save, so a revoke and a used nonce are never written back
/// over by a change that loaded before them.
///
/// Item identity is `(kSecClassGenericPassword, kSecAttrAccount)` — no service
/// attribute — so callers fully control the account names they persist under.
public struct KeychainPairingTrustStore: Sendable {
  public let storeAccount: String
  public let hmacKeyAccount: String
  /// The item store the two accounts live in: the real Keychain in the app, an in-memory
  /// backend in tests (which never touch a real Keychain).
  private let items: KeychainItemStore
  /// Told once per cleared item, after it is deleted.
  private let onUnreadableCleared: @Sendable (PairingTrustStoreUnreadable) -> Void
  /// Serializes load, save, update and delete, so a clear never deletes an item a concurrent save
  /// just wrote, two loads of one unreadable item report it once, and no update loses another's.
  private let lock = StoreLock()

  /// Bytes of the HMAC-SHA256 that opens the stored item.
  private static let macLength = SHA256.byteCount

  public init(storeAccount: String, hmacKeyAccount: String, items: KeychainItemStore = .shared,
              onUnreadableCleared: @escaping @Sendable (PairingTrustStoreUnreadable) -> Void = { _ in }) {
    self.storeAccount = storeAccount
    self.hmacKeyAccount = hmacKeyAccount
    self.items = items
    self.onUnreadableCleared = onUnreadableCleared
  }

  public func load() throws -> PairingTrustStore {
    try lock.mutex.withLock { _ in try loadLocked() }
  }

  public func save(_ store: PairingTrustStore) throws {
    try lock.mutex.withLock { _ in try saveLocked(store) }
  }

  /// Loads, changes and saves the store under one hold of the lock: no other load-change-save of
  /// this store runs between this load and this save. Saves only when `change` changed the store;
  /// a throwing `change` saves nothing.
  public func update<T: Sendable>(_ change: (inout PairingTrustStore) throws -> T) throws -> T {
    try lock.mutex.withLock { _ in
      let before = try loadLocked()
      var store = before
      let result = try change(&store)
      if store != before { try saveLocked(store) }
      return result
    }
  }

  public func delete() {
    lock.mutex.withLock { _ in deleteItem(account: storeAccount) }
  }

  private func loadLocked() throws -> PairingTrustStore {
    guard let item = try loadItem(account: storeAccount) else {
      return PairingTrustStore()
    }
    let mac = item.prefix(Self.macLength)
    let data = item.dropFirst(Self.macLength)
    guard item.count > Self.macLength,
          HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: data, using: try macKey()) else {
      return clearUnreadable(.integrityCheckFailed)
    }
    do {
      return try Self.decoder.decode(PairingTrustStore.self, from: Data(data))
    } catch is DecodingError {
      return clearUnreadable(.undecodable)
    }
  }

  private func saveLocked(_ store: PairingTrustStore) throws {
    let data = try Self.encoder.encode(store)
    let mac = HMAC<SHA256>.authenticationCode(for: data, using: try macKey())
    try saveItem(account: storeAccount, data: Data(mac) + data)
  }

  /// Deletes the unreadable item (the HMAC key stays: the next save MACs with it), logs and
  /// reports why, and answers the empty store.
  private func clearUnreadable(_ reason: PairingTrustStoreUnreadable) -> PairingTrustStore {
    deleteItem(account: storeAccount)
    SurfacedSyncFailure.log("sync.keychain_pairing_trust_store.cleared_unreadable", reason)
    onUnreadableCleared(reason)
    return PairingTrustStore()
  }

  // MARK: - Device-bound HMAC key

  private func macKey() throws -> SymmetricKey {
    if let data = try loadItem(account: hmacKeyAccount) {
      return SymmetricKey(data: data)
    }
    let key = SymmetricKey(size: .bits256)
    try saveItem(account: hmacKeyAccount, data: key.withUnsafeBytes { Data($0) })
    return key
  }

  // MARK: - Keychain primitives (delegated to the item store)

  /// Returns `nil` when the item is absent (not an error).
  private func loadItem(account: String) throws -> Data? {
    do {
      return try items.load(account: account)
    } catch let KeychainItemStore.KeychainError.unexpectedStatus(status) {
      throw KeychainPairingTrustStoreError.unexpectedStatus(status)
    }
  }

  private func saveItem(account: String, data: Data) throws {
    do {
      try items.save(account: account, data: data)
    } catch let KeychainItemStore.KeychainError.unexpectedStatus(status) {
      throw KeychainPairingTrustStoreError.unexpectedStatus(status)
    }
  }

  private func deleteItem(account: String) {
    items.delete(account: account)
  }

  private static let encoder: JSONEncoder = {
    let e = JSONEncoder()
    e.dateEncodingStrategy = .iso8601
    return e
  }()

  private static let decoder: JSONDecoder = {
    let d = JSONDecoder()
    d.dateDecodingStrategy = .iso8601
    return d
  }()
}

/// The lock a `KeychainPairingTrustStore` and its copies share.
private final class StoreLock: Sendable {
  let mutex = Mutex(())
}
