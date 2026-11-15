import Capacitor
import Foundation
import PoutineMobileCore
import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutinePowerDim.ErrorCode

public enum PoutinePowerDimRuntime {
  @MainActor
  public static func userDidInteract() {
    PowerDimController.shared.userDidInteract()
  }

  #if DEBUG
    @MainActor
    public static func configureForUITesting(
      enabled: Bool?,
      dimAfter: TimeInterval?,
      pauseWhileDrawingOrRecording: Bool?
    ) {
      PowerDimController.shared.configureForUITesting(
        enabled: enabled,
        dimAfter: dimAfter,
        pauseWhileDrawingOrRecording: pauseWhileDrawingOrRecording
      )
    }

    @MainActor
    public static func acquireSuppressionForUITesting(reason: String, owner: String?) -> String? {
      PowerDimController.shared.acquireSuppression(reason: reason, owner: owner)
    }

    @MainActor
    public static func releaseSuppressionForUITesting(token: String) {
      PowerDimController.shared.releaseSuppression(token: token)
    }

    @MainActor
    public static func stateForUITesting() -> [String: Any] {
      var payload = PowerDimController.shared.currentEvent()
      payload["settings"] = PowerDimSettingsStore.shared.readSettings().payload
      payload["settingsFileJSON"] = PowerDimSettingsStore.shared.rawAppSettingsJSONForUITesting()
      return payload
    }

    public static func requestSettingsChangeForUITesting(enabled: Bool?, pauseWhileDrawingOrRecording: Bool?) {
      PowerDimSettingsStore.shared.requestChange(enabled: enabled, pauseWhileDrawingOrRecording: pauseWhileDrawingOrRecording)
    }
  #endif
}

@objc(PoutinePowerDimPlugin)
public class PoutinePowerDimPlugin: CAPPlugin, CAPBridgedPlugin {
  @objc public let identifier = "PoutinePowerDimPlugin"
  @objc public let jsName = "PoutinePowerDim"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "getState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "userDidInteract", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "acquireSuppression", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "releaseSuppression", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getSettings", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "settingsWritten", returnType: CAPPluginReturnPromise),
  ]

  private static let logger = PoutineNativeLogger(category: "power-dim")
  private let settingsStore = PowerDimSettingsStore.shared
  private var observers: [NSObjectProtocol] = []

  public override func load() {
    super.load()
    let center = NotificationCenter.default
    observers.append(center.addObserver(
      forName: PowerDimControllerNotification.stateChanged,
      object: nil,
      queue: .main
    ) { [weak self] notification in
      self?.notifyListeners("stateChanged", data: Self.notificationPayload(notification))
    })
    observers.append(center.addObserver(
      forName: PowerDimSettingsStoreNotification.changed,
      object: nil,
      queue: .main
    ) { [weak self] notification in
      let settings = notification.userInfo?["settings"] as? [String: Any] ?? IPadPowerDimSettings.defaults.payload
      self?.notifyListeners("settingsChanged", data: settings)
    })
    observers.append(center.addObserver(
      forName: PowerDimSettingsStoreNotification.changeRequested,
      object: nil,
      queue: .main
    ) { [weak self] notification in
      self?.notifyListeners("settingsChangeRequested", data: notification.userInfo?["patch"] as? [String: Any] ?? [:])
    })
    Task { @MainActor in
      _ = PowerDimController.shared
    }
  }

  deinit {
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  @objc func getState(_ call: CAPPluginCall) {
    Task { @MainActor in
      call.resolve(PowerDimController.shared.currentEvent())
    }
  }

  @objc func userDidInteract(_ call: CAPPluginCall) {
    Task { @MainActor in
      PowerDimController.shared.userDidInteract()
      call.resolve(["ok": true])
    }
  }

  @objc func acquireSuppression(_ call: CAPPluginCall) {
    let reason = call.getString("reason") ?? "unknown"
    let owner = call.getString("owner")
    Task { @MainActor in
      let token = PowerDimController.shared.acquireSuppression(reason: reason, owner: owner)
      call.resolve(["token": token ?? ""])
    }
  }

  @objc func releaseSuppression(_ call: CAPPluginCall) {
    guard let token = call.getString("token"), !token.isEmpty else {
      call.reject("token is required", code: ErrorCode.invalidRequest)
      return
    }
    Task { @MainActor in
      PowerDimController.shared.releaseSuppression(token: token)
      call.resolve(["ok": true])
    }
  }

  @objc func getSettings(_ call: CAPPluginCall) {
    call.resolve(settingsStore.readSettings().payload)
  }

  @objc func settingsWritten(_ call: CAPPluginCall) {
    let settings = settingsStore.settingsWritten()
    Task { @MainActor in
      PowerDimController.shared.settingsDidChange()
      call.resolve(settings.payload)
    }
  }

  private static func notificationPayload(_ notification: Notification) -> [String: Any] {
    guard let userInfo = notification.userInfo as? [String: Any] else { return [:] }
    return userInfo
  }

  private func optionalBool(_ call: CAPPluginCall, key: String) -> Bool? {
    guard call.options[key] != nil else { return nil }
    return call.getBool(key)
  }
}
