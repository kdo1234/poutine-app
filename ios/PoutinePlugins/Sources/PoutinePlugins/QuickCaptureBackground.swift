import BackgroundTasks
import Foundation
import os
import Synchronization
import PoutineCapture
@preconcurrency import PoutineMobileCore
import UIKit

/// UIKit's keep-alive for quick-capture passes (`CaptureBackgroundWork`): a
/// `beginBackgroundTask` window around every pass, and a `BGProcessingTask` that finishes the
/// outbox later when a pass was cut short or left captures behind — so a capture from the
/// Watch, a share or an intent that does not open the app reaches the vault, the commit and
/// the index without a foreground.
final class UIKitCaptureKeepAlive: CaptureKeepAlive, Sendable {
  static let shared = UIKitCaptureKeepAlive()
  /// Info.plist `BGTaskSchedulerPermittedIdentifiers`.
  static let processingTaskIdentifier = "app.poutine.capture.process"

  private static let registration = OncePerProcess()
  private static let logger = PoutineNativeLogger(category: "quick-capture")

  private let open = Mutex<Set<Int>>([])

  func begin(name: String, expired: @escaping @Sendable () -> Void) -> Int {
    let box = TokenBox()
    let token = onMain { () -> Int in
      let identifier = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
        expired()
        self?.end(box.value)
      }
      return identifier.rawValue
    }
    box.value = token
    if token != UIBackgroundTaskIdentifier.invalid.rawValue { open.withLock { _ = $0.insert(token) } }
    return token
  }

  /// Ends the window once (on completion, or when the OS expired it first).
  func end(_ token: Int) {
    guard open.withLock({ $0.remove(token) != nil }) else { return }
    onMain { UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: token)) }
  }

  func scheduleFallback() {
    let request = BGProcessingTaskRequest(identifier: Self.processingTaskIdentifier)
    request.requiresNetworkConnectivity = false
    request.requiresExternalPower = false
    do {
      try BGTaskScheduler.shared.submit(request)
    } catch {
      Self.logger.exception("native.capture.background.schedule_failed", error)
    }
  }

  /// Once per process, before launch finishes (iOS requires it), from `PoutineProcessOwners`.
  /// Completes each task exactly once and re-arms the next run while captures are left
  /// (`CaptureBackgroundTaskRun`), like the LAN sync's BG handler.
  static func registerAtLaunch(process: @escaping @Sendable () async -> Bool) {
    registration.run {
      _ = BGTaskScheduler.shared.register(forTaskWithIdentifier: processingTaskIdentifier, using: nil) { task in
        _ = CaptureBackgroundTaskRun.handle(BackgroundTaskHandle(task), rearm: { UIKitCaptureKeepAlive.shared.scheduleFallback() }, process: process)
      }
    }
  }

  private func onMain<T: Sendable>(_ body: @MainActor () -> T) -> T {
    if Thread.isMainThread { return MainActor.assumeIsolated(body) }
    return DispatchQueue.main.sync { MainActor.assumeIsolated(body) }
  }
}

/// A `BGTask` as `CaptureBackgroundTaskRun` drives it.
private final class BackgroundTaskHandle: CaptureBackgroundTaskHandle, Sendable {
  private let task: OSAllocatedUnfairLock<BGTask>

  init(_ task: BGTask) { self.task = OSAllocatedUnfairLock(uncheckedState: task) }

  var expirationHandler: (@Sendable () -> Void)? {
    get { nil }
    set { task.withLockUnchecked { $0.expirationHandler = newValue } }
  }

  func setTaskCompleted(success: Bool) { task.withLockUnchecked { $0.setTaskCompleted(success: success) } }
}

private final class TokenBox: Sendable {
  private let stored = Mutex(UIBackgroundTaskIdentifier.invalid.rawValue)
  var value: Int {
    get { stored.withLock { $0 } }
    set { stored.withLock { $0 = newValue } }
  }
}
