import Foundation
import PoutineSyncCore
import PoutineLanApple
import PoutineKeychainApple

/// Owns this Mac's persistent LAN sync device identity — the P256 signing and
/// key-agreement PRIVATE keys — in the macOS keychain. Mirrors the iOS model
/// (`PoutineSecurityPlugin` keychain), so the Mac helper can drive
/// `LanTcpSyncTransport` (which signs heads and ECDH-encrypts bundles with these
/// keys) exactly like iOS. Keys are generated on first use and never leave the
/// device. No migration from the old renderer-owned identity — re-pair instead.
public struct MacDeviceIdentityStore: Sendable {
  // Shared load-or-create (keychain) logic lives in PoutineSyncCore; this is the
  // Mac-namespaced instance plus the publicIdentity() convenience.
  private enum Backing: Sendable {
    case keychain(KeychainDeviceKeyStore)
    /// `POUTINE_HELPER_TEST_TRUST_DIR` (process-level tests only).
    case file(FileDeviceKeyStore)
  }

  private let keys: Backing

  /// The real macOS Keychain. Named, with no default anywhere, so a test cannot reach it by accident.
  public static func keychain(namespace: String = "com.poutine.lan-sync") -> MacDeviceIdentityStore {
    MacDeviceIdentityStore(keychainNamespace: namespace)
  }

  private init(keychainNamespace namespace: String) {
    self.keys = .keychain(KeychainDeviceKeyStore(
      signingAccount: "\(namespace).devicePrivateKey",
      agreementAccount: "\(namespace).deviceAgreementPrivateKey"
    ))
  }

  /// Test-only: keys as 0600 files in `directory` (never the Keychain).
  public init(testDirectory directory: URL) {
    self.keys = .file(FileDeviceKeyStore(directory: directory))
  }

  public func loadOrCreateSigningKey() throws -> P256.Signing.PrivateKey {
    switch keys {
    case .keychain(let store): try store.loadOrCreateSigningKey()
    case .file(let store): try store.loadOrCreateSigningKey()
    }
  }

  public func loadOrCreateAgreementKey() throws -> P256.KeyAgreement.PrivateKey {
    switch keys {
    case .keychain(let store): try store.loadOrCreateAgreementKey()
    case .file(let store): try store.loadOrCreateAgreementKey()
    }
  }

  /// The sync id's lasting copy: it outlives the app's data folder (lens-risk 1.2). Test init: a file, never the Keychain.
  public func loadDeviceId() throws -> String? {
    switch keys {
    case .keychain(let store):
      return try store.loadDeviceId(account: Self.deviceIdAccount)
    case .file(let store):
      return try store.loadDeviceId()
    }
  }

  public func saveDeviceId(_ id: String) throws {
    switch keys {
    case .keychain(let store): try store.saveDeviceId(id, account: Self.deviceIdAccount)
    case .file(let store): try store.saveDeviceId(id)
    }
  }

  static let deviceIdAccount = "com.poutine.lan-sync.deviceId"

  /// Public identity exposed to the renderer (over the helper command channel) so
  /// the LAN Sync panel can display/use it without ever seeing the private keys.
  public struct PublicIdentity: Sendable {
    public let signingPublicKey: Data
    public let keyAgreementPublicKey: Data
  }

  public func publicIdentity() throws -> PublicIdentity {
    PublicIdentity(
      signingPublicKey: try loadOrCreateSigningKey().publicKey.rawRepresentation,
      keyAgreementPublicKey: try loadOrCreateAgreementKey().publicKey.rawRepresentation
    )
  }
}
