import Foundation
import Testing

/// Polls `condition` every 10 ms until it holds or `timeout` passes; true when it held. The one
/// wait the LAN tests share: what they check finishes on another task or queue (a passive
/// session, a connection manager), so a fixed sleep fails under the commit gate's parallel load.
@discardableResult
public func waitUntil(_ timeout: TimeInterval = 10, _ condition: () async -> Bool) async -> Bool {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline {
    if await condition() { return true }
    try? await Task.sleep(nanoseconds: 10_000_000)
  }
  return await condition()
}

/// Polls `condition` every 10 ms until it holds, for tests on `LanWaitClock.eventsOnly`, where what
/// they wait for follows from an event (a frame, a close, a reconnect). The wait is bounded: after
/// `timeout` (10 s) it records a failure naming `what` and returns, so a condition that never comes
/// true fails the test instead of hanging the run.
public func waitFor(_ what: String = "the awaited condition", timeout: TimeInterval = 10, _ condition: () async -> Bool) async {
  if await waitUntil(timeout, condition) { return }
  Issue.record("timed out after \(Int(timeout)) s waiting for \(what)")
}

/// Blocks the calling (non-async) test thread until `semaphore` is signalled; after 10 s records a
/// failure naming `what` and returns, where a bare `wait()` would hang the run.
public func awaitSignal(_ semaphore: DispatchSemaphore, _ what: String) {
  if semaphore.wait(timeout: .now() + 10) == .timedOut {
    Issue.record("timed out after 10 s waiting for \(what)")
  }
}
