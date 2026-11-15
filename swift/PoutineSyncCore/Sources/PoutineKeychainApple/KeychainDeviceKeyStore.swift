import Foundation
import Crypto

/// Keychain-backed load-or-create for a device's persistent P256 signing and
/// key-agreement private keys, shared by macOS and iOS. Account names are
/// caller-supplied (each platform keeps its own namespace); storage goes through
/// the shared `KeychainItemStore` (`…ThisDeviceOnly`, never synced; tests pass their own).
public struct KeychainDeviceKeyStore: Sendable {
  public let signingAccount: String
  public let agreementAccount: String
  private let items: KeychainItemStore

  public init(signingAccount: String, agreementAccount: String, items: KeychainItemStore = .shared) {
    self.signingAccount = signingAccount
    self.agreementAccount = agreementAccount
    self.items = items
  }

  /// The sync id's lasting copy, kept beside the keys so it outlives the app's data folder.
  public func loadDeviceId(account: String) throws -> String? {
    guard let data = try items.load(account: account) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  public func saveDeviceId(_ id: String, account: String) throws {
    try items.save(account: account, data: Data(id.utf8))
  }

  public func loadOrCreateSigningKey() throws -> P256.Signing.PrivateKey {
    let data = try loadOrCreateRaw(account: signingAccount) {
      P256.Signing.PrivateKey().rawRepresentation
    }
    return try P256.Signing.PrivateKey(rawRepresentation: data)
  }

  public func loadOrCreateAgreementKey() throws -> P256.KeyAgreement.PrivateKey {
    let data = try loadOrCreateRaw(account: agreementAccount) {
      P256.KeyAgreement.PrivateKey().rawRepresentation
    }
    return try P256.KeyAgreement.PrivateKey(rawRepresentation: data)
  }

  /// This device's signing key, which `replaceKeys` (or `loadOrCreateSigningKey`) stored.
  /// Throws `missingSigningKey` when there is none: a signer never creates one on the fly.
  public func loadSigningKey() throws -> P256.Signing.PrivateKey {
    guard let data = try items.load(account: signingAccount) else { throw KeychainDeviceKeyStoreError.missingSigningKey }
    return try P256.Signing.PrivateKey(rawRepresentation: data)
  }

  /// A new signing and key-agreement key pair, both stored under one lock: a load-or-create
  /// racing it reads either the old pair or the new one, never the new signing key beside an
  /// agreement key it created itself in between.
  public func replaceKeys() throws -> (signing: P256.Signing.PrivateKey, agreement: P256.KeyAgreement.PrivateKey) {
    let signing = P256.Signing.PrivateKey()
    let agreement = P256.KeyAgreement.PrivateKey()
    let items = self.items
    let signingAccount = self.signingAccount
    let agreementAccount = self.agreementAccount
    try items.withLock { cache in
      try items.saveLocked(account: signingAccount, data: signing.rawRepresentation, cache: &cache)
      try items.saveLocked(account: agreementAccount, data: agreement.rawRepresentation, cache: &cache)
    }
    return (signing, agreement)
  }

  /// The lock covers the empty read, the save, and the re-read, so two overlapping
  /// creates persist one key and both return that stored key (not a lost create).
  private func loadOrCreateRaw(account: String, make: @Sendable () -> Data) throws -> Data {
    let items = self.items
    return try items.withLock { cache in
      if let existing = try items.loadLocked(account: account, cache: &cache) {
        return existing
      }
      let created = make()
      try items.saveLocked(account: account, data: created, cache: &cache)
      guard let stored = try items.loadLocked(account: account, cache: &cache) else {
        throw KeychainItemStore.KeychainError.unexpectedStatus(errSecItemNotFound)
      }
      return stored
    }
  }
}

public enum KeychainDeviceKeyStoreError: Error, LocalizedError, Equatable {
  case missingSigningKey
  public var errorDescription: String? {
    switch self {
    case .missingSigningKey: return "This device has no signing key yet: generate the device key pair first."
    }
  }
}
