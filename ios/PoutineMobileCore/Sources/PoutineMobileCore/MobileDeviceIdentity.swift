import Foundation
import os

/// Where the id is also kept so it outlives the app: the Keychain, whose items survive a delete
/// and reinstall while UserDefaults is wiped (IN12). Tests pass an in-memory one.
public protocol DurableDeviceIdStore: Sendable {
  func load() -> String?
  func save(_ id: String)
}

/// This device's one id (what peers pair against, what commits and the web layer's device info
/// carry): the stored id; else the id the durable store kept across a reinstall (restored, so the
/// Keychain keys a peer paired against stay this device's: no re-pair); else the identifier for
/// vendor, stored; else, while that is not
/// available yet (before the first unlock), an id stable for this process that is NOT stored,
/// so a later launch stores the real one instead of locking in a random id no peer knows. Every
/// reader goes through it (it used to be read three ways, one of which stored a random id).
public final class MobileDeviceIdentity: Sendable {
  public static let defaultsKey = "poutineDeviceId"

  private struct State {
    let defaults: UserDefaults
    var transient: String?
  }

  private let state: OSAllocatedUnfairLock<State>
  private let vendorId: @Sendable () -> String?
  private let durable: DurableDeviceIdStore?

  public init(defaults: UserDefaults, vendorId: @escaping @Sendable () -> String?, durable: DurableDeviceIdStore? = nil) {
    state = OSAllocatedUnfairLock(uncheckedState: State(defaults: defaults, transient: nil))
    self.durable = durable
    self.vendorId = vendorId
  }

  public func current() -> String {
    state.withLockUnchecked { s in
      if let stored = s.defaults.string(forKey: Self.defaultsKey), !stored.isEmpty {
        // Restored from a backup: UserDefaults came, the ThisDeviceOnly Keychain item didn't. Re-save so a later reinstall keeps it.
        if durable?.load()?.isEmpty ?? true { durable?.save(stored) }
        return stored
      }
      if let kept = durable?.load(), !kept.isEmpty {
        s.defaults.set(kept, forKey: Self.defaultsKey)
        return kept
      }
      if let vendor = vendorId(), !vendor.isEmpty {
        s.defaults.set(vendor, forKey: Self.defaultsKey)
        durable?.save(vendor)
        return vendor
      }
      if let transient = s.transient { return transient }
      let fallback = UUID().uuidString
      s.transient = fallback
      return fallback
    }
  }
}
