import Foundation
import Synchronization
import Testing

@testable import PoutineSyncCore

private let heads = SyncEnvelope.heads(SyncHeadSummary(repoId: "vault_lan", deviceId: "mac_alex", heads: ["main": "deadbeef"]))

@Test func aClosedChannelStillDeliversBufferedFramesBeforeItsFailure() async throws {
  let channel = SyncFrameChannel()
  channel.deliver(heads)
  channel.close(SyncProtocolError.timedOut)
  let first = try await channel.next(timeout: 5)
  #expect(first == heads, "the frame buffered before the close is delivered first")
  do {
    _ = try await channel.next(timeout: 5)
    Issue.record("a closed, drained channel must throw")
  } catch {
    #expect(error as? SyncProtocolError == .timedOut, "the close error is thrown once the inbox is empty: \(error)")
  }
  #expect(channel.storedFailure as? SyncProtocolError == .timedOut)
}

@Test func theFirstCloseErrorIsTheStoredFailure() async throws {
  let channel = SyncFrameChannel()
  #expect(channel.storedFailure == nil)
  channel.close()
  channel.close(SyncProtocolError.timedOut)
  do {
    _ = try await channel.next(timeout: 5)
    Issue.record("a closed channel must throw")
  } catch {
    #expect(error as? SyncProtocolError == .notConnected, "the first close wins: \(error)")
  }
}

@Test func aParkedWaitIsNamedByItsLabelAndTheClockSetter() {
  let labels = Mutex<[String]>([])
  let traced = DispatchSemaphore(value: 0)
  let finished = DispatchSemaphore(value: 0)
  let outcome = Mutex<SyncEnvelope?>(nil)
  let channel = SyncFrameChannel()
  channel.waitClock = .eventsOnly(traceAfterSeconds: 0.05, trace: { line in
    labels.withLock { $0.append(line) }
    traced.signal()
  })
  Task {
    let received = try? await channel.next(timeout: 0.2, waitingFor: { "next frame from peer-x" })
    outcome.withLock { $0 = received }
    finished.signal()
  }
  #expect(traced.wait(timeout: .now() + 10) == .success)
  channel.deliver(heads)
  #expect(finished.wait(timeout: .now() + 10) == .success)
  #expect(outcome.withLock { $0 } == heads)
  #expect(labels.withLock { $0.first?.contains("next frame from peer-x") } == true, "the trace names the caller's label: \(labels.withLock { $0 })")
}
