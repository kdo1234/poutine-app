import Foundation
import Synchronization
import Testing
import PoutineMobileTestSupport
@testable import PoutineMobileCore

@Test func twoStartsAcrossThePermissionAwaitShareOneEngineAndOneClaim() async throws {
  let flight = SingleFlightStart<String>()
  let claims = CountBox()
  let engines = CountBox()
  let release = OnceGate()
  let firstStarted = OnceGate()

  let first = Task {
    try await flight.join { () async throws -> String in
      claims.add()
      firstStarted.open()
      await release.wait()
      engines.add()
      return "capture-1"
    }
  }
  await firstStarted.wait()
  let second = Task {
    try await flight.join { () async throws -> String in
      claims.add()
      engines.add()
      return "capture-2"
    }
  }
  release.open()
  let ids = try await (first.value, second.value)
  #expect(ids.0 == "capture-1")
  #expect(ids.1 == "capture-1")
  #expect(claims.value == 1)
  #expect(engines.value == 1)
}

@Test func resumeWhileStopIsInProgressLeavesTheEngineStopped() {
  var gate = RecordingResumeGate()
  let began = gate.beginResume()
  let stopped = gate.stop()
  let overrun = gate.resumeWasOverrun()
  let beganAgain = gate.beginResume()
  let stoppedAgain = gate.stop()
  #expect(began)
  #expect(stopped)
  #expect(overrun)
  #expect(beganAgain == false)
  #expect(stoppedAgain == false)
}

@Test func expirationEndsTheAssertionBeforeReturningAndStopsTheWork() async {
  let events = EventBox()
  let started = OnceGate()
  let work = ExpiringBackgroundWork {
    events.append("end")
  }
  let running = Task {
    await work.run {
      started.open()
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 1_000_000)
      }
      events.append("stopped")
    }
  }
  await started.wait()
  work.expire()
  #expect(events.values.contains("end"))
  await running.value
  #expect(events.values == ["end", "stopped"])
}

private final class CountBox: Sendable {
  private struct State {
    var count = 0
  }
  private let state = Mutex(State())
  var value: Int { state.withLock { s in s.count } }
  func add() { state.withLock { s in s.count += 1 } }
}

private final class EventBox: Sendable {
  private struct State {
    var stored: [String] = []
  }
  private let state = Mutex(State())
  var values: [String] { state.withLock { s in s.stored } }
  func append(_ value: String) { state.withLock { s in s.stored.append(value) } }
}
