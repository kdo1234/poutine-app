import Foundation
import PoutineSyncCore
import Synchronization

/// The active paired devices as `LanSyncEngine.recognise` reads them for each Bonjour browse
/// result. Reading them is a trust-store (Keychain) read, and browse churn (every peer's
/// instance rotates each tag epoch, one instance per mounted vault) asks for them once per
/// result: one read serves every result for `ttl` seconds. A trust-store save through the
/// engine (`LanCacheInvalidatingTrustStore`) clears it at once, so a new pairing or a revoke
/// is never matched against the old list; `ttl` bounds how long a change another process
/// made goes unseen.
final class LanPairedPeersCache: Sendable {
  static let defaultTtlSeconds: TimeInterval = 2
  private let read: @Sendable () -> [PairedDevice]
  private let ttl: TimeInterval
  private let now: @Sendable () -> Date
  private let cached = Mutex<(peers: [PairedDevice], at: Date)?>(nil)

  init(ttl: TimeInterval = defaultTtlSeconds, now: @escaping @Sendable () -> Date = { Date() },
       read: @escaping @Sendable () -> [PairedDevice]) {
    self.ttl = ttl
    self.now = now
    self.read = read
  }

  func peers() -> [PairedDevice] {
    let read = self.read
    let now = self.now
    let ttl = self.ttl
    return cached.withLock { cached in
      if let cached, now().timeIntervalSince(cached.at) < ttl { return cached.peers }
      let peers = read()
      cached = (peers, now())
      return peers
    }
  }

  func invalidate() {
    cached.withLock { $0 = nil }
  }
}

/// A trust store whose every save clears `LanPairedPeersCache` (after the save, so a read
/// racing it cannot cache the old list for long: the next read after the save re-reads).
struct LanCacheInvalidatingTrustStore: TrustedDeviceStore {
  let base: TrustedDeviceStore
  let cache: LanPairedPeersCache

  func loadTrustStore() async throws -> PairingTrustStore {
    try await base.loadTrustStore()
  }

  func saveTrustStore(_ store: PairingTrustStore) async throws {
    defer { cache.invalidate() }
    try await base.saveTrustStore(store)
  }

  func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    defer { cache.invalidate() }
    return try await base.updateTrustStore(change)
  }
}
