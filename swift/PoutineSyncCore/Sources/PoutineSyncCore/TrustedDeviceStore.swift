import Foundation

/// The paired-device trust store both platforms read and write. Discovery and the
/// pairing handshake are async, so the store's primary API is async. A couple of
/// callbacks (the connection manager's dial path) can't await, so adapters also
/// expose a synchronous lookup on their own concrete type.
///
/// The protocol stays in the framework-free core. Keychain, file, and the future
/// Windows store are adapters that conform to it (SYNC-5).
public protocol TrustedDeviceStore: Sendable {
  func loadTrustStore() async throws -> PairingTrustStore
  func saveTrustStore(_ store: PairingTrustStore) async throws
  /// Load, change and save the store as ONE step: no other update or save of this store runs
  /// between this load and this save, so a revoke or a used nonce is never written back over
  /// by a change that loaded before it. Saves only when `change` changed the store; a throwing
  /// `change` saves nothing. Every mutation of a trust store goes through here, never a
  /// `loadTrustStore` followed by a `saveTrustStore`.
  func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T
}

/// In-memory trust store for tests and the Mac helper's pairing-only mode.
public actor InMemoryTrustedDeviceStore: TrustedDeviceStore {
  private var store: PairingTrustStore

  public init(store: PairingTrustStore = PairingTrustStore()) {
    self.store = store
  }

  public func loadTrustStore() async throws -> PairingTrustStore { store }
  public func saveTrustStore(_ store: PairingTrustStore) async throws { self.store = store }
  public func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    var next = store
    let result = try change(&next)
    store = next
    return result
  }
}
