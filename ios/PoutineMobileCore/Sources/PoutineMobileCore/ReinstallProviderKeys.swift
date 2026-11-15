import Foundation

public enum ReinstallProviderKeysError: Error, Equatable, Sendable {
  /// `removing` named something other than `apiKey_<provider>`. The device id and the
  /// Hugging Face token account are not provider keys and are never removed here.
  case unknownAccount
  /// This install already answered Keep or Remove.
  case notPending
}

/// IN12: the install marker is missing and provider-key accounts are still in the
/// Keychain. Lists those accounts (`apiKey_<provider>` only) and settles them through
/// `MobileInstallMarker.resolve`. Keep passes an empty list. The Hugging Face token
/// account is not a provider key and is left as it is.
public struct ReinstallProviderKeys {
  public struct Answer: Equatable, Sendable {
    public var prompt: Bool
    public var accounts: [String]

    public init(prompt: Bool, accounts: [String]) {
      self.prompt = prompt
      self.accounts = accounts
    }
  }

  private let defaults: UserDefaults
  private let store: ProviderSecretStore

  public init(defaults: UserDefaults, bytes: any ProviderSecretBytes) {
    self.defaults = defaults
    self.store = ProviderSecretStore(bytes: bytes)
  }

  /// A first install (no marker, no provider keys) writes the marker. A reinstall
  /// returns the leftover accounts and leaves the marker unset, so the question is
  /// asked again until `resolve`. A Keychain read error is thrown before `evaluate`,
  /// which would otherwise treat "couldn't read" as a first install and write the marker.
  public func list() throws -> Answer {
    if defaults.string(forKey: MobileInstallMarker.defaultsKey) != nil {
      return answer(marker(existing: []).evaluate())
    }
    let leftover = try providerAccounts()
    return answer(marker(existing: leftover).evaluate())
  }

  /// Keep (`removing` empty) or remove the named provider-key accounts, then write the marker.
  public func resolve(removing accounts: [String]) throws {
    if defaults.string(forKey: MobileInstallMarker.defaultsKey) != nil {
      throw ReinstallProviderKeysError.notPending
    }
    guard accounts.allSatisfy(Self.isProviderAccount) else { throw ReinstallProviderKeysError.unknownAccount }
    marker(existing: []).resolve(removing: accounts)
  }

  static func isProviderAccount(_ account: String) -> Bool {
    providerId(account) != nil
  }

  private static func providerId(_ account: String) -> ProviderKeyId? {
    ProviderKeyId.allCases.first { ProviderSecretStore.account($0) == account }
  }

  private func providerAccounts() throws -> [String] {
    var accounts: [String] = []
    for id in ProviderKeyId.allCases {
      if try store.presence(id) != .absent {
        accounts.append(ProviderSecretStore.account(id))
      }
    }
    return accounts
  }

  private func marker(existing: [String]) -> MobileInstallMarker {
    let store = self.store
    return MobileInstallMarker(
      defaults: defaults,
      existingAccounts: { existing },
      removeAccount: { account in
        guard let id = Self.providerId(account) else { return }
        store.delete(id: id)
      }
    )
  }

  private func answer(_ launch: MobileInstallMarker.Launch) -> Answer {
    switch launch {
    case .reinstalled(let accounts):
      return Answer(prompt: true, accounts: accounts)
    case .firstInstall, .continuing:
      return Answer(prompt: false, accounts: [])
    }
  }
}
