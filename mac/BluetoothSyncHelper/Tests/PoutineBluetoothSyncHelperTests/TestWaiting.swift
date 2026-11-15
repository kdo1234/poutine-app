import Foundation
import Synchronization

/// Polls `condition` every 50 ms until it holds or `timeout` passes; true when it held. The one poll
/// the helper tests share, for what no event announces (a file another process wrote, the mkdir lock
/// coming free). Everything a helper says is a `HelperProcess.waitFor` instead.
@discardableResult
func pollUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline {
    if condition() { return true }
    Thread.sleep(forTimeInterval: 0.05)
  }
  return condition()
}

/// A deadline on work that answers on its own: the work's answer, or nil once `seconds` have passed
/// without one. The watchdog is the only sleep and it ends with the first answer, so a test that
/// uses this waits for the work, never for the clock (the test-fixed-waits counter treats the body of
/// this function as a watchdog, not a wait; docs/testing-strategy.md).
func withDeadline<T: Sendable>(seconds: Double, _ work: @escaping @Sendable () async -> T) async -> T? {
  await withCheckedContinuation { continuation in
    let once = DeadlineOnce(continuation)
    let watchdog = Task.detached {
      try? await ContinuousClock().sleep(for: .seconds(seconds))
      once.resume(nil)
    }
    Task.detached {
      once.resume(await work())
      watchdog.cancel()
    }
  }
}

/// Resumes its continuation for the first answer only.
private final class DeadlineOnce<T: Sendable>: Sendable {
  private let stored: Mutex<CheckedContinuation<T?, Never>?>

  init(_ continuation: CheckedContinuation<T?, Never>) { stored = Mutex(continuation) }

  func resume(_ value: T?) {
    let taken = stored.withLock { stored -> CheckedContinuation<T?, Never>? in
      let taken = stored
      stored = nil
      return taken
    }
    taken?.resume(returning: value)
  }
}
