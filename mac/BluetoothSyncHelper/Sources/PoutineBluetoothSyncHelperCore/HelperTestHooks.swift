import Foundation
import os
import PoutineFileProtection
import PoutineSyncCore

/// Test-only launch environment for the LAN helper (F2 process-level E2E).
/// Electron never sets these; with none set the helper behaves exactly as in
/// production (keychain identity + trust store, Bonjour on).
/// - `POUTINE_HELPER_TEST_TRUST_DIR`: keep this device's identity keys and the
///   pairing trust store as files in that directory instead of the Keychain,
///   so two helpers can run side by side without touching real Keychain items.
/// - `POUTINE_HELPER_NO_BONJOUR=1`: never publish a Bonjour advertisement;
///   peers are reached through `set_peer_endpoint` (loopback).
/// - `POUTINE_HELPER_TEST_BACKGROUND_SYNC_DELAY_MS=<n>`: each background sync waits a random
///   0 to n ms before it starts, so it overlaps a sync the peer starts (the join test).
public struct HelperTestEnvironment: Sendable {
  public let trustDirectory: URL?
  public let bonjourDisabled: Bool
  /// The longest random wait before each background sync (`LanSyncEngine` `backgroundSyncDelay`).
  public let backgroundSyncMaxDelay: TimeInterval?

  public init(environment: [String: String] = ProcessInfo.processInfo.environment) {
    trustDirectory = environment["POUTINE_HELPER_TEST_TRUST_DIR"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
    bonjourDisabled = environment["POUTINE_HELPER_NO_BONJOUR"] == "1"
    backgroundSyncMaxDelay = environment["POUTINE_HELPER_TEST_BACKGROUND_SYNC_DELAY_MS"].flatMap(Int.init).flatMap { $0 > 0 ? TimeInterval($0) / 1000 : nil }
  }

  /// A random wait of 0 to `backgroundSyncMaxDelay` before each background sync; nil when unset.
  public var backgroundSyncDelay: (@Sendable () -> TimeInterval)? {
    guard let maxDelay = backgroundSyncMaxDelay else { return nil }
    return { TimeInterval.random(in: 0...maxDelay) }
  }
}

/// A trust store the helper can read synchronously (the connection manager's
/// background-sync callbacks cannot await).
public protocol HelperTrustStore: TrustedDeviceStore {
  func activePairedDevicesSync() -> [PairedDevice]
  func trustStoreSync() throws -> PairingTrustStore
}

extension KeychainTrustedDeviceStore: HelperTrustStore {}

/// File-backed pairing trust store for `POUTINE_HELPER_TEST_TRUST_DIR`.
public final class FileTrustedDeviceStore: HelperTrustStore, Sendable {
  private let url: URL
  private let lock = OSAllocatedUnfairLock()

  public init(directory: URL) {
    url = directory.appendingPathComponent("trust-store.json")
  }

  public func loadTrustStore() async throws -> PairingTrustStore { try load() }
  public func saveTrustStore(_ store: PairingTrustStore) async throws { try save(store) }
  public func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    try lock.withLockUnchecked {
      let before = try loadLocked()
      var store = before
      let result = try change(&store)
      if store != before { try saveLocked(store) }
      return result
    }
  }
  public func activePairedDevicesSync() -> [PairedDevice] {
    do { return try load().activePairedDevices } catch {
      SurfacedSyncFailure.log("helper.trust.active_devices", error)
      return []
    }
  }
  public func trustStoreSync() throws -> PairingTrustStore { try load() }

  private func load() throws -> PairingTrustStore {
    try lock.withLockUnchecked { try loadLocked() }
  }

  private func save(_ store: PairingTrustStore) throws {
    try lock.withLockUnchecked { try saveLocked(store) }
  }

  private func loadLocked() throws -> PairingTrustStore {
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      if VaultMissingFile.matches(error) { return PairingTrustStore() }
      throw error
    }
    return try JSONDecoder().decode(PairingTrustStore.self, from: data)
  }

  private func saveLocked(_ store: PairingTrustStore) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(JSONEncoder().encode(store), at: url)
    try VaultFileProtection.apply(.ownerOnly, to: url)
  }
}

/// File-backed device keys for `POUTINE_HELPER_TEST_TRUST_DIR` (0600 files).
struct FileDeviceKeyStore: Sendable {
  let directory: URL
  /// Serializes first-use creation so concurrent providers never mint two keys.
  private static let creationLock = NSLock()

  func loadOrCreateSigningKey() throws -> P256.Signing.PrivateKey {
    try loadOrCreate("signing.key", decode: P256.Signing.PrivateKey.init(rawRepresentation:)) {
      let key = P256.Signing.PrivateKey()
      return (key, key.rawRepresentation)
    }
  }

  func loadOrCreateAgreementKey() throws -> P256.KeyAgreement.PrivateKey {
    try loadOrCreate("agreement.key", decode: P256.KeyAgreement.PrivateKey.init(rawRepresentation:)) {
      let key = P256.KeyAgreement.PrivateKey()
      return (key, key.rawRepresentation)
    }
  }

  func loadDeviceId() throws -> String? {
    let url = directory.appendingPathComponent("device-id")
    do {
      return String(data: try Data(contentsOf: url), encoding: .utf8)
    } catch CocoaError.fileReadNoSuchFile {
      return nil
    }
  }

  func saveDeviceId(_ id: String) throws {
    let url = directory.appendingPathComponent("device-id")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try VaultFileAccess.replace(Data(id.utf8), at: url)
    try VaultFileProtection.apply(.ownerOnly, to: url)
  }

  private func loadOrCreate<Key>(_ name: String, decode: (Data) throws -> Key, create: () -> (Key, Data)) throws -> Key {
    Self.creationLock.lock()
    defer { Self.creationLock.unlock() }
    let url = directory.appendingPathComponent(name)
    let existing: Data?
    do {
      existing = try Data(contentsOf: url)
    } catch {
      if VaultMissingFile.matches(error) { existing = nil } else { throw error }
    }
    if let existing { return try decode(existing) }
    let (key, data) = create()
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try VaultFileAccess.replace(data, at: url)
    try VaultFileProtection.apply(.ownerOnly, to: url)
    return key
  }
}
