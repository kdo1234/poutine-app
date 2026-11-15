import PoutineKeychainApple

/// The ONE place the iOS app names its real Keychain: the device key store, the trust store and
/// `KeychainStore` all keep their items here (src/tests/keychain-test-isolation-guard.test.ts).
enum DeviceKeychain {
  static let items = KeychainItemStore.shared
}
