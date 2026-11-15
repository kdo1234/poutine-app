import Foundation
import Security
import Synchronization

/// The SecItem calls one generic-password item store makes, keyed by account. Production is
/// `SecurityKeychainBackend`; tests pass an in-memory backend and never touch a real Keychain.
public protocol KeychainBackend: Sendable {
  func copy(account: String) -> (status: OSStatus, data: Data?)
  func update(account: String, data: Data) -> OSStatus
  func add(account: String, data: Data) -> OSStatus
  func delete(account: String) -> OSStatus
}

/// Query and attribute dictionaries every Keychain item uses. `…ThisDeviceOnly` and
/// `kSecAttrSynchronizable = false` (T10): an item is not synced to iCloud Keychain and does
/// not move to a new device. The backend is the only caller.
func keychainItemQuery(account: String) -> [CFString: Any] {
  [
    kSecClass: kSecClassGenericPassword,
    kSecAttrAccount: account,
    kSecAttrSynchronizable: false,
  ]
}

func keychainItemAttributes(data: Data) -> [CFString: Any] {
  [
    kSecValueData: data,
    kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    kSecAttrSynchronizable: false,
  ]
}

/// The Security framework: `(kSecClassGenericPassword, kSecAttrAccount)` items, no service
/// attribute (callers own the account namespace), stored `…ThisDeviceOnly` and not synchronizable.
public struct SecurityKeychainBackend: KeychainBackend {
  public init() {}

  private func identity(_ account: String) -> [CFString: Any] {
    keychainItemQuery(account: account)
  }

  public func copy(account: String) -> (status: OSStatus, data: Data?) {
    var query = identity(account)
    query[kSecReturnData] = true
    query[kSecMatchLimit] = kSecMatchLimitOne
    var result: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    return (status, result as? Data)
  }

  public func update(account: String, data: Data) -> OSStatus {
    SecItemUpdate(identity(account) as CFDictionary, keychainItemAttributes(data: data) as CFDictionary)
  }

  public func add(account: String, data: Data) -> OSStatus {
    var item = identity(account)
    for (key, value) in keychainItemAttributes(data: data) {
      item[key] = value
    }
    return SecItemAdd(item as CFDictionary, nil)
  }

  public func delete(account: String) -> OSStatus {
    SecItemDelete(identity(account) as CFDictionary)
  }
}

/// Generic-password item store shared by the LAN sync stores (pairing trust + device identity),
/// so the SecItem plumbing lives in one place.
///
/// It keeps an in-memory cache of item data keyed by account. The device's signing/agreement
/// private keys are read on EVERY signed sync message (and the pairing trust blob on every
/// pairing/sync event), so without it each was a `SecItemCopyMatching` syscall. The owning process
/// is the sole writer of these `…ThisDeviceOnly` accounts, so `save`/`delete` keep the cache
/// coherent. Reads were never authenticated (no access-control flags), so this is a throughput
/// win, not an auth one.
public final class KeychainItemStore: Sendable {
  public enum KeychainError: Error, Equatable, Sendable, LocalizedError {
    case unexpectedStatus(OSStatus)

    public var errorDescription: String? {
      switch self {
      case .unexpectedStatus(let status): return "Keychain call failed: \(status)"
      }
    }
  }

  /// The app's real Keychain. Apps name it once (iOS: `DeviceKeychain.items`) and hand it to the
  /// shared stores; nothing else reaches it (src/tests/keychain-test-isolation-guard.test.ts).
  public static let shared = KeychainItemStore(backend: SecurityKeychainBackend())

  private let backend: KeychainBackend
  private let cache = Mutex<[String: Data]>([:])

  public init(backend: KeychainBackend) {
    self.backend = backend
  }

  /// Returns `nil` when the item is absent (not an error).
  public func load(account: String) throws -> Data? {
    let backend = self.backend
    return try cache.withLock { cache in try Self.loadLocked(account: account, cache: &cache, backend: backend) }
  }

  public func save(account: String, data: Data) throws {
    let backend = self.backend
    try cache.withLock { cache in try Self.saveLocked(account: account, data: data, cache: &cache, backend: backend) }
  }

  public func delete(account: String) {
    let backend = self.backend
    cache.withLock { cache in Self.deleteLocked(account: account, cache: &cache, backend: backend) }
  }

  /// One lock for a load-or-create that must not interleave with another save of the same items.
  /// `body` must call the `*Locked` helpers, not `load`/`save`/`delete` (the lock is not recursive).
  func withLock<T: Sendable>(_ body: @Sendable (inout [String: Data]) throws -> T) rethrows -> T {
    try cache.withLock { cache in try body(&cache) }
  }

  func loadLocked(account: String, cache: inout [String: Data]) throws -> Data? {
    try Self.loadLocked(account: account, cache: &cache, backend: backend)
  }

  /// PV12: update the item in place, and add it only when there is none. A failed write leaves
  /// the stored item (and the cache, which mirrors it) as it was: never delete-then-add, where a
  /// failed add lost the key.
  func saveLocked(account: String, data: Data, cache: inout [String: Data]) throws {
    try Self.saveLocked(account: account, data: data, cache: &cache, backend: backend)
  }

  func deleteLocked(account: String, cache: inout [String: Data]) {
    Self.deleteLocked(account: account, cache: &cache, backend: backend)
  }

  private static func loadLocked(account: String, cache: inout [String: Data], backend: KeychainBackend) throws -> Data? {
    if let cached = cache[account] { return cached }
    let (status, data) = backend.copy(account: account)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw KeychainError.unexpectedStatus(status) }
    guard let data else { return nil }
    cache[account] = data
    return data
  }

  private static func saveLocked(account: String, data: Data, cache: inout [String: Data], backend: KeychainBackend) throws {
    var status = backend.update(account: account, data: data)
    if status == errSecItemNotFound { status = backend.add(account: account, data: data) }
    guard status == errSecSuccess else { throw KeychainError.unexpectedStatus(status) }
    cache[account] = data
  }

  private static func deleteLocked(account: String, cache: inout [String: Data], backend: KeychainBackend) {
    _ = backend.delete(account: account)
    cache.removeValue(forKey: account)
  }
}
