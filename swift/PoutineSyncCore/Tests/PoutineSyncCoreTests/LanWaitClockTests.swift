import Foundation
import Synchronization
import Testing
@testable import PoutineLanApple
import PoutineSyncCore
import PoutineSyncTestSupport

/// `LanWaitClock`: the wall clock times a wait out; the events-only clock never does, traces a
/// wait while it is pending and stops tracing once it ends, and freezes the pre-auth deadline.
private final class WaitRecord: Sendable {
  private struct State: Sendable {
    var traces: [String] = []
    var timedOut = false
    var ended = false
  }

  private let state = Mutex(State())

  func trace(_ line: String) { state.withLock { $0.traces.append(line) } }
  func timeOut() { state.withLock { $0.timedOut = true } }
  func end() { state.withLock { $0.ended = true } }
  var pending: Bool { state.withLock { !$0.ended && !$0.timedOut } }
  var snapshot: (traces: [String], timedOut: Bool) { state.withLock { ($0.traces, $0.timedOut) } }
}

// Blocks the calling (non-async) test thread until a marker queued on `queue` runs; an `await`
// resumed from a dispatch timer needs a cooperative-pool thread and hangs when the pool starves.
private func settle(_ queue: DispatchQueue, after seconds: TimeInterval) {
  let marker = DispatchSemaphore(value: 0)
  queue.asyncAfter(deadline: .now() + seconds) { marker.signal() }
  awaitSignal(marker, "the settle marker on the queue")
}

@Test func theWallClockTimesAWaitOut() {
  let queue = DispatchQueue(label: "wait-clock-wall")
  let record = WaitRecord()
  LanWaitClock.wall.after(0.05, on: queue, waitingFor: "next frame", pending: { record.pending }, timeout: { record.timeOut() })
  settle(queue, after: 0.3)
  #expect(record.snapshot.timedOut)
}

// A plain (non-async) test that waits on semaphores signalled by the clock's own events: an
// `await` here needs a cooperative-pool thread to resume, and under load beside other blocking
// tests the pool starves and the test hangs (m115). Blocking a pool thread on a semaphore needs
// only the queue's thread, which libdispatch always provides.
@Test func theEventsOnlyClockNeverTimesOutAndTracesAWaitOnlyWhileItIsPending() {
  let queue = DispatchQueue(label: "wait-clock-events")
  let record = WaitRecord()
  let traced = DispatchSemaphore(value: 0)
  let clock = LanWaitClock.eventsOnly(traceAfterSeconds: 0.05, trace: { record.trace($0); traced.signal() })
  clock.after(0.01, on: queue, waitingFor: "next frame from peer", pending: { record.pending }, timeout: { record.timeOut() })
  awaitSignal(traced, "the first trace of the pending wait")
  awaitSignal(traced, "the second trace of the pending wait")
  let pending = record.snapshot
  #expect(!pending.timedOut, "a wait ends on an event, never on its timeout")
  #expect(pending.traces.count >= 2, "a pending wait is traced again each interval: \(pending.traces)")
  #expect(pending.traces.allSatisfy { $0.hasPrefix("next frame from peer: still waiting after") && $0.hasSuffix("(its timeout is 0 s)") })

  record.end()
  // The next check was due one interval after the last trace; this marker is due later, so it runs
  // after that check has seen the wait ended.
  let marker = DispatchSemaphore(value: 0)
  queue.asyncAfter(deadline: .now() + 0.06) { marker.signal() }
  awaitSignal(marker, "the marker after the ended wait")
  let tracedAtEnd = record.snapshot.traces.count
  let second = DispatchSemaphore(value: 0)
  queue.asyncAfter(deadline: .now() + 0.2) { second.signal() }
  awaitSignal(second, "the last marker after the ended wait")
  #expect(record.snapshot.traces.count == tracedAtEnd, "an ended wait is not traced")
  // One trace may already have been in flight when end() ran; none follows the marker.
}

@Test func theEventsOnlyClockFreezesThePreAuthDeadline() {
  let clock = LanWaitClock.eventsOnly(trace: { _ in })
  let started = clock.now()
  settle(DispatchQueue(label: "wait-clock-now"), after: 0.05)
  #expect(clock.now() == started)
  #expect(LanPreAuthLimiter.frameTimeout(startedAt: started, now: clock.now(), idle: 10) == 10)
}

@Test func aLeasedConnectionsNextFrameWaitEndsOnTheFrameUnderTheEventsOnlyClock() {
  let traced = DispatchSemaphore(value: 0)
  let channel = SyncFrameChannel(waitClock: .eventsOnly(traceAfterSeconds: 0.05, trace: { _ in traced.signal() }))
  let frame = SyncEnvelope.heads(SyncHeadSummary(repoId: "vault_lan", deviceId: "mac_alex", heads: ["main": "deadbeef"]))
  let finished = DispatchSemaphore(value: 0)
  let outcome = Mutex<Result<SyncEnvelope, Error>?>(nil)
  Task {
    let result: Result<SyncEnvelope, Error>
    do { result = .success(try await channel.next(timeout: 0.2)) } catch { result = .failure(error) }
    outcome.withLock { $0 = result }
    finished.signal()
  }
  // The 0.2 s timeout passes while the wait is traced twice; only an event ends it.
  // Bounded, so a wait that timed out (and so is never traced) fails the test instead of hanging it.
  let traces = [traced.wait(timeout: .now() + 10), traced.wait(timeout: .now() + 10)]
  #expect(traces == [.success, .success], "the pending wait is traced while it waits for an event")
  channel.deliver(frame)
  #expect(finished.wait(timeout: .now() + 10) == .success)
  let received = outcome.withLock { $0 }
  #expect((try? received?.get()) == frame, "the delivered frame ends the wait; the timeout never does: \(String(describing: received))")
}
