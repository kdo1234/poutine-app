import Foundation
import os
import UIKit
import PoutineCapture
@preconcurrency import PoutineSyncCore

/// L2 "Syncing while devices sleep" — the iOS app-delegate entry points.
///
/// - The APNs device token is shared with paired Macs over the authenticated pairing
///   channel (inside the signed heads of every LAN sync, `DeviceWakeInfo`), never
///   uploaded anywhere else. A Mac with the owner's push key then wakes this app with
///   a silent background push when it has commits we lack.
/// - A received background push runs the same short LAN catch-up as the background
///   tasks, and calls the system completion handler exactly once, within ~25 s (iOS
///   gives ~30 s and rations pushes whose handler runs long).
public enum PoutineLanWake {
  static let logger = PoutineNativeLogger(category: "lan-wake")
  /// Stay inside iOS's ~30 s background-push window.
  static let silentPushBudgetSeconds: TimeInterval = 25

  /// Called from `application(_:didRegisterForRemoteNotificationsWithDeviceToken:)`.
  public static func didRegisterForRemoteNotifications(deviceToken: Data) {
    let token = deviceToken.map { String(format: "%02x", $0) }.joined()
    let topic = Bundle.main.bundleIdentifier
    let environment = apnsEnvironment()
    LocalWakeInfo.shared.update { info in
      info.apnsToken = token
      info.apnsTopic = topic
      info.apnsEnvironment = environment
    }
    logger.info("lanwake.push_token_registered", .safe(["environment": .string(environment)]))
  }

  public static func didFailToRegisterForRemoteNotifications(_ error: Error) {
    logger.exception("lanwake.push_registration_failed", error)
  }

  /// Called from `application(_:didReceiveRemoteNotification:fetchCompletionHandler:)`.
  public static func handleSilentPush(completion: @escaping @Sendable (UIBackgroundFetchResult) -> Void) {
    logger.info("lanwake.silent_push_received")
    let once = CompletionOnce(completion)
    let work = Task { @MainActor in
      let ok = await PoutineLanSyncRuntime.runBackgroundCatchUp(trigger: "silent-push", discoveryWait: 2, perPeerTimeout: 10)
      logger.info("lanwake.silent_push_sync_finished", .safe(["ok": .bool(ok)]))
      once.call(ok ? .newData : .failed)
    }
    Task {
      try? await Task.sleep(nanoseconds: UInt64(silentPushBudgetSeconds * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
      work.cancel()
      if once.call(.failed) { logger.warn("lanwake.silent_push_budget_exceeded") }
    }
  }

  /// "development" for Xcode/simulator builds, "production" for App Store / TestFlight
  /// (read from the embedded provisioning profile's aps-environment).
  static func apnsEnvironment() -> String {
    guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
          let data = SurfacedMobileFailure.optional("plugin.poutine_lan_wake.read_56", absentIfMissing: true, { try Data(contentsOf: url) })else { return "development" }
    let text = String(decoding: data, as: UTF8.self)
    guard let key = text.range(of: "<key>aps-environment</key>"),
          let open = text.range(of: "<string>", range: key.upperBound..<text.endIndex),
          let close = text.range(of: "</string>", range: open.upperBound..<text.endIndex) else { return "development" }
    return text[open.upperBound..<close.lowerBound] == "production" ? "production" : "development"
  }
}

/// Calls the wrapped completion handler at most once (work finishing vs. the budget).
final class CompletionOnce<Value>: Sendable {
  private let handler: OSAllocatedUnfairLock<((Value) -> Void)?>

  init(_ handler: @escaping (Value) -> Void) {
    self.handler = OSAllocatedUnfairLock(uncheckedState: handler)
  }

  @discardableResult
  func call(_ value: Value) -> Bool {
    let pending = handler.withLockUnchecked { state -> ((Value) -> Void)? in
      defer { state = nil }
      return state
    }
    pending?(value)
    return pending != nil
  }
}
