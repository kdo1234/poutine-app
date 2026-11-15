import Foundation

/// The Keychain item name of a per-vault secret (the people directory's token, the Remote Sync
/// token): `<prefix>.<vaultKey>`, only for a vault key the item name may carry (letters,
/// digits, `_`, `-`; at most 80). nil for any other key, which the caller refuses.
enum VaultKeychainKey {
  static func key(_ prefix: String, vaultKey: String) -> String? {
    guard !vaultKey.isEmpty, vaultKey.count <= 80,
          vaultKey.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
    return "\(prefix).\(vaultKey)"
  }
}
