import Foundation
import Testing

/// Polls `condition` every 10 ms for up to 10 s and records a failed expectation when it never
/// holds. The one wait this target's tests share: what they check finishes on another task or
/// queue (the Bluetooth transport's state queue, a write queue job), so a fixed short sleep
/// failed under the commit gate's parallel load.
func waitUntil(_ condition: @Sendable () async -> Bool) async throws {
  for _ in 0 ..< 1_000 {
    if await condition() { return }
    try await Task.sleep(nanoseconds: 10_000_000)
  }
  #expect(await condition())
}
