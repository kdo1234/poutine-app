import Foundation
import Synchronization

public extension CanonicalSyncEvent {
  /// The errorCode of the `security_warning` a device sends once when it cleared a trust store it
  /// could not verify or decode (`KeychainPairingTrustStore`). The Mac helper and iOS share it.
  static let trustStoreClearedErrorCode = "trust_store_cleared"

  /// The notice iOS sends for a cleared trust store, in the canonical shape the Mac helper's
  /// `SyncHelperEvent.trustStoreCleared` has: the Sync panel status, the LAN status line and the
  /// notice owner show its message.
  static let trustStoreCleared = CanonicalSyncEvent(
    kind: "security_warning",
    message: "This device's LAN pairings could not be read and were cleared. Pair your devices again.",
    errorCode: trustStoreClearedErrorCode)
}

/// Carries "this device cleared a trust store it could not read" from the store to the windows
/// that show it. A clear with no listener yet (the trust store is read at launch, before a sync
/// bridge loaded) is held and handed to the first listener, so it is shown once and never lost.
public final class TrustStoreClearedRelay: Sendable {
  public typealias Listener = @Sendable () -> Void
  public struct Token: Hashable, Sendable { fileprivate let id: Int }

  private struct State {
    var pending = false
    var nextId = 0
    var listeners: [Int: Listener] = [:]
  }

  private let state = Mutex(State())

  public init() {}

  /// A store was cleared: tell every listener, or hold it for the first one.
  public func report() {
    let listeners = state.withLock { state -> [Listener] in
      if state.listeners.isEmpty { state.pending = true }
      return Array(state.listeners.values)
    }
    listeners.forEach { $0() }
  }

  /// Adds a listener; a held report goes to it at once.
  public func listen(_ listener: @escaping Listener) -> Token {
    let (token, held) = state.withLock { state -> (Token, Bool) in
      let token = Token(id: state.nextId)
      state.nextId += 1
      state.listeners[token.id] = listener
      defer { state.pending = false }
      return (token, state.pending)
    }
    if held { listener() }
    return token
  }

  public func remove(_ token: Token) {
    state.withLock { _ = $0.listeners.removeValue(forKey: token.id) }
  }
}
