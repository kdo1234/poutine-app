import Foundation

/// How the LAN transport's waits end: a dial, a send and the next frame (`LanPeerConnection`),
/// the pre-authentication deadline (`LanTcpSyncTransport`), and the connection manager's dial
/// backoff (`LanConnectionManager`). `.wall`, the default and the only one production uses, times
/// each wait out after its seconds. `.eventsOnly` is for tests that do not measure time: a wait
/// ends only on an event (a frame, a send completing, a failure, a close, a dial's first
/// `.waiting`, a reconnect) and no deadline passes, so a loaded machine cannot fail them with a
/// 30 s timeout. A
/// wait still pending after `traceAfterSeconds` of wall time is traced (what it waits for and how
/// long), which names a stall without ending the wait; a wait that never ends is the Swift test
/// watchdog's to name (scripts/run-swift-tests.mjs).
public struct LanWaitClock: Sendable {
  public let timesOut: Bool
  let traceAfterSeconds: TimeInterval?
  let trace: (@Sendable (String) -> Void)?
  /// The pre-authentication deadline's clock: the wall, or frozen at its creation.
  public let now: @Sendable () -> Date

  public static let wall = LanWaitClock(timesOut: true, traceAfterSeconds: nil, trace: nil, now: { Date() })

  /// Waits end only on events; one still pending after `traceAfterSeconds` goes to `trace` (the
  /// test log by default), and again each `traceAfterSeconds` after that.
  public static func eventsOnly(
    traceAfterSeconds: TimeInterval = 30,
    trace: @escaping @Sendable (String) -> Void = { FileHandle.standardError.write(Data("LAN wait stall: \($0)\n".utf8)) }
  ) -> LanWaitClock {
    let frozen = Date()
    return LanWaitClock(timesOut: false, traceAfterSeconds: traceAfterSeconds, trace: trace, now: { frozen })
  }

  /// Run `timeout` on `queue` after `seconds`, unless the wait ended first (`pending` false).
  /// Under `.eventsOnly` the timeout never runs; the wait is traced while `pending` holds.
  public func after(_ seconds: TimeInterval, on queue: DispatchQueue, waitingFor label: String,
             pending: @escaping @Sendable () -> Bool, timeout: @escaping @Sendable () -> Void) {
    if timesOut {
      queue.asyncAfter(deadline: .now() + seconds, execute: timeout)
      return
    }
    guard let traceAfterSeconds, let trace else { return }
    let started = Date()
    @Sendable func check() {
      guard pending() else { return }
      trace("\(label): still waiting after \(Int(Date().timeIntervalSince(started))) s (its timeout is \(Int(seconds)) s)")
      queue.asyncAfter(deadline: .now() + traceAfterSeconds, execute: check)
    }
    queue.asyncAfter(deadline: .now() + traceAfterSeconds, execute: check)
  }
}
