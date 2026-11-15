import Foundation
import PoutineKeychainApple
import PoutineMobileCore
import PoutineCapture

/// The device's storage for the Hugging Face download source: the endpoint in
/// UserDefaults (device-local, like the backup folder), the origin-bound token in
/// the app's Keychain items (`DeviceKeychain.items`).
struct MobileSourceKeychainStorage: MobileSourceStorage {
  func endpoint() -> String? {
    UserDefaults.standard.string(forKey: MobileHuggingFaceSourceStore.endpointKey)
  }

  func setEndpoint(_ value: String?) {
    if let value { UserDefaults.standard.set(value, forKey: MobileHuggingFaceSourceStore.endpointKey) } else { UserDefaults.standard.removeObject(forKey: MobileHuggingFaceSourceStore.endpointKey) }
  }

  func secret() -> Data? {
    SurfacedMobileFailure.flattened("plugin.mobile_source_keychain_storage.load_18", { try DeviceKeychain.items.load(account: MobileHuggingFaceSourceStore.secretAccount) })
  }

  func setSecret(_ value: Data?) throws {
    if let value { try DeviceKeychain.items.save(account: MobileHuggingFaceSourceStore.secretAccount, data: value) } else { DeviceKeychain.items.delete(account: MobileHuggingFaceSourceStore.secretAccount) }
  }
}

extension MobileHuggingFaceSourceStore {
  /// This device's store (stateless: every call reads UserDefaults and the Keychain).
  static var device: MobileHuggingFaceSourceStore { MobileHuggingFaceSourceStore(storage: MobileSourceKeychainStorage()) }
}
