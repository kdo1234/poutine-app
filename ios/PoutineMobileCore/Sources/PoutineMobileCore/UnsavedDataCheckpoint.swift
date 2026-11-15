import Foundation

/// The OS keep-alive a checkpoint holds open (UIKit's `beginBackgroundTask` in the app;
/// injected so the rule is testable off-device).
public protocol CheckpointKeepAlive: AnyObject {
  /// Starts a keep-alive window; `expired` runs when the OS ends it first.
  func begin(name: String, expired: @escaping () -> Void) -> Int
  func end(_ token: Int)
}

/// Z5: the one native checkpoint helper. Backgrounding and termination ask the web layer to
/// save its unsaved edits (`poutineFlushUnsavedData`, answered by `poutineUnsavedDataFlushed`,
/// the request/ack Electron uses) inside a background task, so iOS does not suspend the app
/// while the async flush is writing. The task ends exactly once: on the ack, or when iOS
/// expires it.
public enum UnsavedDataCheckpoint {
  public static let taskName = "Poutine save unsaved edits"

  /// `requestFlush` sends the flush request and calls its completion with the web layer's
  /// `ok` (false when the page could not be reached). `done` gets that answer, or false on expiry.
  public static func hold(
    keepAlive: CheckpointKeepAlive,
    requestFlush: (@escaping (Bool) -> Void) -> Void,
    done: ((Bool) -> Void)? = nil
  ) {
    let once = EndOnce()
    var token = 0
    token = keepAlive.begin(name: taskName) {
      once.run { keepAlive.end(token); done?(false) }
    }
    requestFlush { ok in
      once.run { keepAlive.end(token); done?(ok) }
    }
  }
}

/// Runs its body the first time only (an ack after an expiry, or the reverse, is a no-op).
private final class EndOnce {
  private let lock = NSLock()
  private var ran = false

  func run(_ body: () -> Void) {
    lock.lock()
    let first = !ran
    ran = true
    lock.unlock()
    if first { body() }
  }
}
