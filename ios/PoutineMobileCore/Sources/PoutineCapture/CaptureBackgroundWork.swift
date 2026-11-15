import Foundation
import Synchronization
import os

/// The OS's keep-alive for capture processing (UIKit's `beginBackgroundTask` and a
/// `BGProcessingTask` fallback in the app; injected so the rule is testable off-device).
public protocol CaptureKeepAlive: Sendable {
  /// Starts a keep-alive window; `expired` runs when the OS ends it before `end`.
  func begin(name: String, expired: @escaping @Sendable () -> Void) -> Int
  func end(_ token: Int)
  /// Asks the OS to run the processing again later, even if the app is not opened.
  func scheduleFallback()
}

/// Captures reach the vault, the commit and the index without a foreground: every pass runs
/// inside a keep-alive window (a Watch handoff, a share, a Siri or Shortcuts capture that does
/// not open the app return right after the outbox add, and iOS suspends the app soon after),
/// and a pass the OS cut short — or one that left captures outstanding — schedules the
/// background fallback so the next one finishes them.
public enum CaptureBackgroundWork {
  public static let taskName = "Poutine quick capture"

  @discardableResult
  public static func run(
    keepAlive: any CaptureKeepAlive,
    hasOutstandingWork: @Sendable () -> Bool,
    _ pass: @escaping @Sendable () async -> CaptureProcessingReport
  ) async -> CaptureProcessingReport {
    let expiredFlag = ExpiredFlag()
    let work = Task { await pass() }
    let token = keepAlive.begin(name: taskName) {
      expiredFlag.set()
      work.cancel()
      keepAlive.scheduleFallback()
    }
    let report = await work.value
    keepAlive.end(token)
    // Waiting for unlock or a vault, a failed write or commit, or a cut-short pass: try again
    // in the background rather than only at the next launch.
    if !expiredFlag.value, hasOutstandingWork() { keepAlive.scheduleFallback() }
    return report
  }
}

/// The OS's background processing task as the capture fallback uses it (`BGProcessingTask` in
/// the app; injected so the rule is testable off-device).
public protocol CaptureBackgroundTaskHandle: AnyObject, Sendable {
  var expirationHandler: (@Sendable () -> Void)? { get set }
  func setTaskCompleted(success: Bool)
}

/// The capture fallback's BG processing task: it completes EXACTLY once — when its pass
/// finishes, or when iOS expires it first (failed; the pass is cancelled and stops between
/// captures, never mid-write) — and the next run is re-armed whenever captures are left: the
/// pass did not finish them or the task expired. Completing late (after expiry) or twice is
/// what iOS penalizes with fewer future runs.
public enum CaptureBackgroundTaskRun {
  @discardableResult
  public static func handle(
    _ task: CaptureBackgroundTaskHandle,
    rearm: @escaping @Sendable () -> Void,
    process: @escaping @Sendable () async -> Bool
  ) -> Task<Void, Never> {
    let once = CompleteOnce { success in
      if !success { rearm() }
      task.setTaskCompleted(success: success)
    }
    let work = Task {
      let finished = await process()
      once.complete(finished && !Task.isCancelled)
    }
    task.expirationHandler = {
      work.cancel()
      once.complete(false)
    }
    return work
  }
}

private final class CompleteOnce: Sendable {
  private let body: OSAllocatedUnfairLock<((Bool) -> Void)?>

  init(_ body: @escaping (Bool) -> Void) {
    self.body = OSAllocatedUnfairLock(uncheckedState: body)
  }

  func complete(_ success: Bool) {
    let pending = body.withLockUnchecked { state -> ((Bool) -> Void)? in
      defer { state = nil }
      return state
    }
    pending?(success)
  }
}

private final class ExpiredFlag: Sendable {
  private let stored = Mutex(false)
  var value: Bool { stored.withLock { $0 } }
  func set() { stored.withLock { $0 = true } }
}

extension CaptureOutbox {
  /// Captures not in the vault yet (recordings in progress excluded), or saved but not committed.
  public var hasOutstandingWork: Bool {
    allItems().contains { item in
      (item.isOutstanding && item.state != .recording) || (item.state == .saved && item.saved?.publishedAt == nil)
    }
  }
}
