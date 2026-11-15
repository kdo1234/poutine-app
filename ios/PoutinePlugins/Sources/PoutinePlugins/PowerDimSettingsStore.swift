import Foundation
import PoutineMobileCore
import PoutineSyncCore
import PoutineCapture

enum PowerDimSettingsError: Error {
  /// `settings/app-settings.json` is there, but it cannot be read or it is not an object.
  case unreadable
}

struct IPadPowerDimSettings: Equatable, Sendable {
  var enabled: Bool
  var pauseWhileDrawingOrRecording: Bool

  static let defaults = IPadPowerDimSettings(
    enabled: SettingDefault.IpadPowerDim.enabled,
    pauseWhileDrawingOrRecording: SettingDefault.IpadPowerDim.pauseWhileDrawingOrRecording
  )

  var payload: [String: Any] {
    [
      "enabled": enabled,
      "pauseWhileDrawingOrRecording": pauseWhileDrawingOrRecording,
    ]
  }
}

enum PowerDimSettingsStoreNotification {
  static let changed = Notification.Name("PoutinePowerDimSettingsChanged")
  static let changeRequested = Notification.Name("PoutinePowerDimSettingsChangeRequested")
}

// isolation: FileManager is not Sendable; every read of the settings file holds `queue`.
final class PowerDimSettingsStore: @unchecked Sendable {
  static let shared = PowerDimSettingsStore()

  private static let logger = PoutineNativeLogger(category: "power-dim")
  private let queue = DispatchQueue(label: "app.poutine.power-dim-settings")
  private let runtimeStore: MobileRuntimeStore
  private let fileManager: FileManager
  private let relativePath = SettingFile.appSettingsRelativePath
  private let settingsKey = SettingKey.ipadPowerDim

  init(
    runtimeStore: MobileRuntimeStore = .shared,
    fileManager: FileManager = .default
  ) {
    self.runtimeStore = runtimeStore
    self.fileManager = fileManager
  }

  func readSettings() -> IPadPowerDimSettings {
    queue.sync {
      guard let root = SurfacedMobileFailure.optional("plugin.power_dim_settings_store.call_51", { try readAppSettingsObject() })else { return .defaults }
      return settings(from: root)
    }
  }

  /// A native surface (the paper editor's bar item, a UI test) asks the web view's settings writer to
  /// change the setting: this store only reads `settings/app-settings.json`, the one mobile settings
  /// writer is the web view's (APP-5).
  func requestChange(enabled: Bool?, pauseWhileDrawingOrRecording: Bool?) {
    var patch: [String: Any] = [:]
    if let enabled { patch["enabled"] = enabled }
    if let pauseWhileDrawingOrRecording { patch["pauseWhileDrawingOrRecording"] = pauseWhileDrawingOrRecording }
    NotificationCenter.default.post(
      name: PowerDimSettingsStoreNotification.changeRequested,
      object: self,
      userInfo: ["patch": patch]
    )
  }

  /// The web view's writer saved the file: read it again and tell the listeners.
  func settingsWritten() -> IPadPowerDimSettings {
    let next = readSettings()
    Self.logger.info("native.power_dim.settings_changed", .safe([
      "enabled": .bool(next.enabled),
      "pauseWhileDrawingOrRecording": .bool(next.pauseWhileDrawingOrRecording),
    ]))
    NotificationCenter.default.post(
      name: PowerDimSettingsStoreNotification.changed,
      object: self,
      userInfo: ["settings": next.payload]
    )
    return next
  }

  #if DEBUG
    func rawAppSettingsJSONForUITesting() -> String {
      queue.sync {
        let url = appSettingsURL()
        guard let data = SurfacedMobileFailure.optional("plugin.power_dim_settings_store.read_89", absentIfMissing: true, { try Data(contentsOf: url) }),
              let text = String(data: data, encoding: .utf8) else {
          return ""
        }
        return text
      }
    }
  #endif

  private func settings(from root: [String: Any]) -> IPadPowerDimSettings {
    guard let raw = root[settingsKey] as? [String: Any] else {
      return .defaults
    }
    return IPadPowerDimSettings(
      enabled: raw["enabled"] as? Bool ?? IPadPowerDimSettings.defaults.enabled,
      pauseWhileDrawingOrRecording: raw["pauseWhileDrawingOrRecording"] as? Bool
        ?? IPadPowerDimSettings.defaults.pauseWhileDrawingOrRecording
    )
  }

  /// Missing file: an empty object, so a first save may write defaults. A file that exists
  /// but cannot be read or is not a JSON object throws, and the caller reads the defaults (READ-2).
  private func readAppSettingsObject() throws -> [String: Any] {
    let url = appSettingsURL()
    guard fileManager.fileExists(atPath: url.path) else { return [:] }
    let data = try Data(contentsOf: url)
    guard let parsed = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      Self.logger.warn("native.power_dim.settings_parse_failed")
      throw PowerDimSettingsError.unreadable
    }
    return parsed
  }

  private func appSettingsURL() -> URL {
    runtimeStore.currentVaultRoot.appendingPathComponent(relativePath, isDirectory: false)
  }
}
