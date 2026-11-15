import Foundation

/// IN12: UserDefaults is wiped when the app is deleted, the Keychain is not. A launch whose
/// install marker is missing while Keychain items exist is a reinstall: the device identity is
/// kept (`MobileDeviceIdentity`'s durable store, so no re-pair) and the leftover keys are listed
/// for the user to Keep (the default) or Remove. The marker is written only when that is settled.
public struct MobileInstallMarker {
  public static let defaultsKey = "poutineInstallMarker"

  public enum Launch: Equatable, Sendable {
    case firstInstall
    case continuing
    /// A reinstall with these Keychain accounts left over (asks Keep/Remove until `resolve`).
    case reinstalled(leftoverAccounts: [String])
  }

  private let defaults: UserDefaults
  private let existingAccounts: @Sendable () -> [String]
  private let removeAccount: @Sendable (String) -> Void

  public init(defaults: UserDefaults, existingAccounts: @escaping @Sendable () -> [String], removeAccount: @escaping @Sendable (String) -> Void) {
    self.defaults = defaults
    self.existingAccounts = existingAccounts
    self.removeAccount = removeAccount
  }

  /// A first install (no marker, nothing in the Keychain) writes the marker at once; a reinstall
  /// leaves it unwritten, so the question is asked again until `resolve`.
  public func evaluate() -> Launch {
    if defaults.string(forKey: Self.defaultsKey) != nil { return .continuing }
    let leftover = existingAccounts()
    if leftover.isEmpty {
      defaults.set(UUID().uuidString, forKey: Self.defaultsKey)
      return .firstInstall
    }
    return .reinstalled(leftoverAccounts: leftover)
  }

  /// The user's answer: keep everything (the default), or remove the listed accounts.
  public func resolve(removing accounts: [String] = []) {
    for account in accounts { removeAccount(account) }
    defaults.set(UUID().uuidString, forKey: Self.defaultsKey)
  }
}
