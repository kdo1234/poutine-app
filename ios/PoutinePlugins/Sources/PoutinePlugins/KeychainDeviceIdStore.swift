import Foundation
import PoutineMobileCore
import PoutineCapture

/// IN12: the device id also lives in the app's Keychain items, which a delete and reinstall keeps
/// (UserDefaults does not), so the id the paired peers know survives the reinstall.
struct KeychainDeviceIdStore: DurableDeviceIdStore {
  static let account = "poutine.deviceId"

  func load() -> String? {
    guard let data = SurfacedMobileFailure.flattened("plugin.keychain_device_id_store.load_10", { try DeviceKeychain.items.load(account: Self.account) }) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func save(_ id: String) {
    _ = SurfacedMobileFailure.optional("plugin.keychain_device_id_store.save_15", { try DeviceKeychain.items.save(account: Self.account, data: Data(id.utf8)) })
  }
}
