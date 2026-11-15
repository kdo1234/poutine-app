import Foundation
import UIKit
import PoutineMobileCore
import PoutineSyncCore

enum PowerDimState: String {
  case active
  case dimmed
}

enum PowerDimAvailabilityReason: String {
  case notIPad = "not-ipad"
  case externalDisplay = "external-display"
  case multiScene = "multi-scene"
  case stageManager = "stage-manager"
  case macShell = "mac-shell"
}

struct PowerDimAvailability: Equatable {
  var available: Bool
  var reason: PowerDimAvailabilityReason?

  var payload: [String: Any] {
    var result: [String: Any] = ["available": available]
    if let reason {
      result["reason"] = reason.rawValue
    }
    return result
  }
}

struct PowerDimPolicy: Equatable {
  var dimAfter: TimeInterval
  var dimBrightness: Double

  static func current(lowPowerMode: Bool = PowerStateReader.lowPowerMode) -> PowerDimPolicy {
    PowerDimPolicy(
      dimAfter: 30,
      dimBrightness: lowPowerMode ? 0.03 : 0.05
    )
  }
}

enum PowerDimControllerNotification {
  static let stateChanged = Notification.Name("PoutinePowerDimStateChanged")
}

struct PowerDimSuppressionLease {
  var token: String
  var reason: String
  var owner: String
  var timeoutTimer: Timer?
}

@MainActor
final class PowerDimController {
  static let shared = PowerDimController()

  private static let logger = PoutineNativeLogger(category: "power-dim")
  private let settingsStore: PowerDimSettingsStore
  private var state: PowerDimState = .active
  private var idleTimer: Timer?
  private var suppressions: [String: PowerDimSuppressionLease] = [:]
  private var originalBrightness: CGFloat?
  private var brightnessManaged = false
  private var appAuthoredBrightnessWrite = false
  private var observers: [NSObjectProtocol] = []
  #if DEBUG
    private var testEnabledOverride: Bool?
    private var testPauseWhileDrawingOrRecordingOverride: Bool?
    private var testDimAfterOverride: TimeInterval?
  #endif

  init(settingsStore: PowerDimSettingsStore = .shared) {
    self.settingsStore = settingsStore
    installObservers()
    scheduleIdle(reason: "init")
  }

  isolated deinit {
    idleTimer?.invalidate()
    for lease in suppressions.values {
      lease.timeoutTimer?.invalidate()
    }
    for observer in observers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  func currentEvent() -> [String: Any] {
    eventPayload()
  }

  func userDidInteract() {
    if state != .active {
      restore(reason: "interaction")
    }
    scheduleIdle(reason: "interaction")
  }

  func settingsDidChange() {
    let settings = effectiveSettings()
    Self.logger.info("native.power_dim.settings_applied", .safe([
      "enabled": .bool(settings.enabled),
      "pauseWhileDrawingOrRecording": .bool(settings.pauseWhileDrawingOrRecording),
    ]))
    if !settings.pauseWhileDrawingOrRecording {
      releaseDrawingAndRecordingSuppressions(reason: "pause_preference_disabled")
    }
    if settings.enabled {
      scheduleIdle(reason: "settings")
    } else {
      restore(reason: "settings_disabled")
      idleTimer?.invalidate()
      idleTimer = nil
    }
    notifyStateChanged()
  }

  func acquireSuppression(reason: String, owner: String?) -> String? {
    if isDrawingOrRecordingSuppression(reason), !effectiveSettings().pauseWhileDrawingOrRecording {
      Self.logger.debug("native.power_dim.suppression_ignored", .safe([
        "reason": .string(reason),
        "owner": .string(owner ?? "unknown"),
      ]))
      return nil
    }
    let token = UUID().uuidString
    let lease = PowerDimSuppressionLease(
      token: token,
      reason: reason,
      owner: owner ?? "unknown",
      timeoutTimer: Timer.scheduledTimer(withTimeInterval: 120, repeats: false) { [weak self] _ in
        Task { @MainActor in
          self?.expireSuppression(token: token)
        }
      }
    )
    suppressions[token] = lease
    Self.logger.debug("native.power_dim.suppression_acquired", .safe([
      "reason": .string(reason),
      "owner": .string(owner ?? "unknown"),
    ]))
    notifyStateChanged()
    return token
  }

  func releaseSuppression(token: String) {
    guard let lease = suppressions.removeValue(forKey: token) else {
      Self.logger.warn("native.power_dim.suppression_release_missing", .safe([
        "tokenPresent": .bool(!token.isEmpty),
      ]))
      return
    }
    lease.timeoutTimer?.invalidate()
    Self.logger.debug("native.power_dim.suppression_released", .safe([
      "tokenPresent": .bool(!token.isEmpty),
      "reason": .string(lease.reason),
    ]))
    scheduleIdle(reason: "suppression_released")
    notifyStateChanged()
  }

  #if DEBUG
    func configureForUITesting(enabled: Bool?, dimAfter: TimeInterval?, pauseWhileDrawingOrRecording: Bool?) {
      testEnabledOverride = enabled
      testDimAfterOverride = dimAfter
      testPauseWhileDrawingOrRecordingOverride = pauseWhileDrawingOrRecording
      restore(reason: "ui_test_configured")
      if effectiveSettings().enabled {
        scheduleIdle(reason: "ui_test_configured")
      }
      notifyStateChanged()
    }
  #endif

  private func installObservers() {
    let center = NotificationCenter.default
    observers.append(center.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.userDidInteract()
      }
    })
    observers.append(center.addObserver(
      forName: UIApplication.willResignActiveNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.restore(reason: "app_inactive")
      }
    })
    observers.append(center.addObserver(
      forName: UIScreen.brightnessDidChangeNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.brightnessDidChange()
      }
    })
    observers.append(center.addObserver(
      forName: .NSProcessInfoPowerStateDidChange,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor in
        self?.scheduleIdle(reason: "low_power_changed")
        self?.notifyStateChanged()
      }
    })
  }

  private func scheduleIdle(reason: String) {
    idleTimer?.invalidate()
    let settings = effectiveSettings()
    guard settings.enabled, availability().available else {
      idleTimer = nil
      return
    }
    let policy = effectivePolicy()
    idleTimer = Timer.scheduledTimer(withTimeInterval: policy.dimAfter, repeats: false) { [weak self] _ in
      Task { @MainActor in
        self?.enterDimmed()
      }
    }
    Self.logger.debug("native.power_dim.idle_scheduled", .safe([
      "reason": .string(reason),
      "dimAfterMs": .int(Int(policy.dimAfter * 1000)),
    ]))
  }

  private func enterDimmed() {
    guard effectiveSettings().enabled, availability().available else {
      notifyStateChanged()
      return
    }
    guard suppressions.isEmpty else {
      Self.logger.debug("native.power_dim.dim_suppressed", .safe([
        "suppressionReasons": .stringArray(suppressionReasons()),
      ]))
      scheduleIdle(reason: "suppressed")
      notifyStateChanged()
      return
    }
    guard state == .active else { return }
    let policy = effectivePolicy()
    originalBrightness = UIScreen.main.brightness
    state = .dimmed
    brightnessManaged = true
    setBrightness(policy.dimBrightness)
    UIScreen.main.wantsSoftwareDimming = true
    Self.logger.info("native.power_dim.entered_dimmed", .safe([
      "dimAfterMs": .int(Int(policy.dimAfter * 1000)),
      "dimBrightness": .double(policy.dimBrightness),
    ]))
    notifyStateChanged()
  }

  private func restore(reason: String) {
    idleTimer?.invalidate()
    idleTimer = nil
    let wasActive = state == .active
    UIScreen.main.wantsSoftwareDimming = false
    if brightnessManaged, let originalBrightness {
      setBrightness(Double(originalBrightness))
    }
    originalBrightness = nil
    brightnessManaged = false
    state = .active
    if !wasActive {
      Self.logger.info("native.power_dim.restored", .safe([
        "reason": .string(reason),
      ]))
      notifyStateChanged()
    }
  }

  private func expireSuppression(token: String) {
    guard let lease = suppressions.removeValue(forKey: token) else { return }
    lease.timeoutTimer?.invalidate()
    Self.logger.warn("native.power_dim.suppression_expired", .safe([
      "reason": .string(lease.reason),
      "owner": .string(lease.owner),
    ]))
    scheduleIdle(reason: "suppression_expired")
    notifyStateChanged()
  }

  private func releaseDrawingAndRecordingSuppressions(reason: String) {
    let tokens = suppressions
      .filter { isDrawingOrRecordingSuppression($0.value.reason) }
      .map(\.key)
    guard !tokens.isEmpty else { return }
    for token in tokens {
      guard let lease = suppressions.removeValue(forKey: token) else { continue }
      lease.timeoutTimer?.invalidate()
    }
    Self.logger.info("native.power_dim.suppressions_cleared", .safe([
      "reason": .string(reason),
      "count": .int(tokens.count),
    ]))
  }

  private func isDrawingOrRecordingSuppression(_ reason: String) -> Bool {
    reason == "drawing" || reason == "recording"
  }

  private func brightnessDidChange() {
    if appAuthoredBrightnessWrite {
      appAuthoredBrightnessWrite = false
      return
    }
    guard state == .dimmed else { return }
    brightnessManaged = false
    originalBrightness = nil
    Self.logger.info("native.power_dim.brightness_changed_externally")
    notifyStateChanged()
  }

  private func setBrightness(_ value: Double) {
    appAuthoredBrightnessWrite = true
    UIScreen.main.brightness = CGFloat(min(1, max(0, value)))
    DispatchQueue.main.async { [weak self] in
      self?.appAuthoredBrightnessWrite = false
    }
  }

  private func notifyStateChanged() {
    NotificationCenter.default.post(
      name: PowerDimControllerNotification.stateChanged,
      object: self,
      userInfo: eventPayload()
    )
  }

  private func eventPayload() -> [String: Any] {
    let policy = effectivePolicy()
    return [
      "state": state.rawValue,
      "lowPowerMode": PowerStateReader.lowPowerMode,
      "dimAfterMs": Int(policy.dimAfter * 1000),
      "suppressionReasons": suppressionReasons(),
      "brightnessManaged": brightnessManaged,
      "availability": availability().payload,
    ]
  }

  private func effectiveSettings() -> IPadPowerDimSettings {
    let stored = settingsStore.readSettings()
    #if DEBUG
      return IPadPowerDimSettings(
        enabled: testEnabledOverride ?? stored.enabled,
        pauseWhileDrawingOrRecording: testPauseWhileDrawingOrRecordingOverride ?? stored.pauseWhileDrawingOrRecording
      )
    #else
      return stored
    #endif
  }

  private func effectivePolicy() -> PowerDimPolicy {
    var policy = PowerDimPolicy.current()
    #if DEBUG
      if let testDimAfterOverride {
        policy.dimAfter = testDimAfterOverride
      }
    #endif
    return policy
  }

  private func suppressionReasons() -> [String] {
    Array(Set(suppressions.values.map(\.reason))).sorted()
  }

  private func availability() -> PowerDimAvailability {
    #if targetEnvironment(macCatalyst)
      return PowerDimAvailability(available: false, reason: .macShell)
    #else
      guard UIDevice.current.userInterfaceIdiom == .pad else {
        return PowerDimAvailability(available: false, reason: .notIPad)
      }
      #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--poutine-ui-test-power-dim-force-available") {
          return PowerDimAvailability(available: true, reason: nil)
        }
      #endif
      guard UIScreen.screens.count <= 1 else {
        return PowerDimAvailability(available: false, reason: .externalDisplay)
      }
      let activeScenes = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .filter { $0.activationState == .foregroundActive }
      guard activeScenes.count <= 1 else {
        return PowerDimAvailability(available: false, reason: .multiScene)
      }
      return PowerDimAvailability(available: true, reason: nil)
    #endif
  }
}
