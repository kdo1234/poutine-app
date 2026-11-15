import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// The iOS plugin's streamed `ollamaReply` events and `cancelOllamaRequest`. The plugin
/// (`PoutineLanSyncPlugin`) is the Capacitor shell around `LanOllamaRelayCall` and
/// `LanOllamaRelayCalls`; these tests cover that shell's behaviour without the bridge.
@Suite struct LanOllamaRelayCallSuite {
  @Test func driveEmitsStatusThenNumberedBase64Pieces() async throws {
    let reply = LanOllamaReply(status: 200, body: stream(of: ["hi", "yo"]))
    let events = EventLog()
    let outcome = try await LanOllamaRelayCall.drive(reply) { events.append($0) }
    #expect(outcome == LanOllamaRelayStreamResult(status: 200, pieces: 2))
    let sent = events.values
    #expect(sent.count == 3)
    #expect(sent[0] == LanOllamaRelayStreamEvent.status(200))
    #expect(sent[1].index == 0)
    #expect(sent[2].index == 1)
    #expect(Data(base64Encoded: try #require(sent[1].base64)) == Data("hi".utf8))
    #expect(Data(base64Encoded: try #require(sent[2].base64)) == Data("yo".utf8))

    let statusData = sent[0].listenerData(requestId: "req-1")
    #expect(Set(statusData.keys) == Set(["requestId", "status"]))
    #expect(statusData["requestId"] as? String == "req-1")
    #expect(statusData["status"] as? Int == 200)
    let pieceData = sent[1].listenerData(requestId: "req-1")
    #expect(Set(pieceData.keys) == Set(["requestId", "index", "data"]))
    #expect(pieceData["index"] as? Int == 0)
    #expect(pieceData["data"] as? String == sent[1].base64)
  }

  @Test func driveOfAnEmptyBodyResolvesWithZeroPieces() async throws {
    let reply = LanOllamaReply(status: 204, body: stream(of: []))
    let events = EventLog()
    let outcome = try await LanOllamaRelayCall.drive(reply) { events.append($0) }
    #expect(outcome == LanOllamaRelayStreamResult(status: 204, pieces: 0))
    #expect(events.values == [LanOllamaRelayStreamEvent.status(204)])
  }

  @Test func aBodyErrorFailsTheCallAfterThePiecesAlreadySent() async throws {
    let reply = LanOllamaReply(status: 200, body: AsyncThrowingStream { continuation in
      continuation.yield(Data("hi".utf8))
      continuation.finish(throwing: BrokenRelay())
    })
    let events = EventLog()
    await #expect(throws: BrokenRelay.self) {
      try await LanOllamaRelayCall.drive(reply) { events.append($0) }
    }
    #expect(events.values.map(\.status) == [200, nil])
    #expect(events.values.map(\.index) == [nil, 0])
  }

  @Test func failureReasonSaysCancelledOnlyWhenTheTaskIsCancelled() async {
    let task = Task { () -> String in
      do {
        try await Task.sleep(for: .seconds(30))
        return "slept"
      } catch {
        return LanOllamaRelayCall.failureReason(for: error)
      }
    }
    task.cancel()
    #expect(await task.value == "cancelled")
    let broken = BrokenRelay()
    #expect(LanOllamaRelayCall.failureReason(for: broken) == SyncErrorDescription.describe(broken))
    #expect(LanOllamaRelayCall.failureReason(for: broken) != "cancelled")
    #expect(LanOllamaRelayCall.failureReason(for: CancellationError()) != "cancelled")
  }

  @Test func cancellingAnInFlightCallEndsTheReplyBody() async throws {
    let held = HeldReply(status: 200)
    let events = EventLog()
    let calls = LanOllamaRelayCalls()
    let outcome = Outcome()
    calls.start("req") {
      do {
        let result = try await LanOllamaRelayCall.drive(held.reply) { events.append($0) }
        outcome.succeed(result.pieces)
      } catch {
        outcome.fail(LanOllamaRelayCall.failureReason(for: error))
      }
    }
    held.yield("partial")
    try await waitUntil { events.count >= 2 }
    #expect(calls.cancel("req"))
    try await waitUntil { held.termination == .cancelled && outcome.reason == "cancelled" && !calls.isInFlight("req") }
    #expect(outcome.pieces == nil)
    #expect(calls.cancel("req") == false)
    #expect(calls.cancel("missing") == false)
  }

  @Test func cancellingOneCallLeavesAnotherRunning() async throws {
    let keep = HeldReply(status: 200)
    let drop = HeldReply(status: 200)
    let keepEvents = EventLog()
    let dropEvents = EventLog()
    let calls = LanOllamaRelayCalls()
    let kept = Outcome()
    calls.start("keep") {
      do {
        let result = try await LanOllamaRelayCall.drive(keep.reply) { keepEvents.append($0) }
        kept.succeed(result.pieces)
      } catch {
        kept.fail(LanOllamaRelayCall.failureReason(for: error))
      }
    }
    calls.start("drop") {
      do {
        _ = try await LanOllamaRelayCall.drive(drop.reply) { dropEvents.append($0) }
      } catch {
        // The dropped call's reason is the other test's concern; this one checks it stops.
      }
    }
    try await waitUntil { keepEvents.count >= 1 && dropEvents.count >= 1 }
    #expect(calls.cancel("drop"))
    try await waitUntil { drop.termination == .cancelled }
    keep.yield("a")
    keep.finish()
    try await waitUntil { kept.pieces == 1 && keep.termination == .finished }
    #expect(kept.reason == nil)
    #expect(calls.isInFlight("drop") == false)
  }

  @Test func replacingARequestIdCancelsTheEarlierCall() async throws {
    let first = HeldReply(status: 200)
    let second = HeldReply(status: 201)
    let firstEvents = EventLog()
    let calls = LanOllamaRelayCalls()
    let firstOutcome = Outcome()
    let secondOutcome = Outcome()
    calls.start("same") {
      do {
        _ = try await LanOllamaRelayCall.drive(first.reply) { firstEvents.append($0) }
        firstOutcome.succeed(0)
      } catch {
        firstOutcome.fail(LanOllamaRelayCall.failureReason(for: error))
      }
    }
    try await waitUntil { firstEvents.count >= 1 }
    calls.start("same") {
      do {
        let result = try await LanOllamaRelayCall.drive(second.reply) { _ in }
        secondOutcome.succeed(result.pieces)
      } catch {
        secondOutcome.fail(LanOllamaRelayCall.failureReason(for: error))
      }
    }
    try await waitUntil { first.termination == .cancelled && firstOutcome.reason == "cancelled" }
    second.yield("z")
    second.finish()
    try await waitUntil { secondOutcome.pieces == 1 && !calls.isInFlight("same") }
    #expect(second.termination == .finished)
  }
}

private struct BrokenRelay: Error {}

private func stream(of texts: [String]) -> AsyncThrowingStream<Data, Error> {
  AsyncThrowingStream { continuation in
    for text in texts { continuation.yield(Data(text.utf8)) }
    continuation.finish()
  }
}

private final class EventLog: Sendable {
  private struct State {
    var stored: [LanOllamaRelayStreamEvent] = []
  }
  private let state = Mutex(State())
  func append(_ event: LanOllamaRelayStreamEvent) {
    state.withLock { s in
    s.stored.append(event)
    }
  }
  var values: [LanOllamaRelayStreamEvent] {
    state.withLock { s in
    return s.stored
    }
  }
  var count: Int {
    state.withLock { s in
    return s.stored.count
    }
  }
}

private final class Outcome: Sendable {
  private struct State {
    var storedPieces: Int?
    var storedReason: String?
  }
  private let state = Mutex(State())
  func succeed(_ pieces: Int) {
    state.withLock { s in
    s.storedPieces = pieces
    }
  }
  func fail(_ reason: String) {
    state.withLock { s in
    s.storedReason = reason
    }
  }
  var pieces: Int? {
    state.withLock { s in
    return s.storedPieces
    }
  }
  var reason: String? {
    state.withLock { s in
    return s.storedReason
    }
  }
}

/// A reply body that stays open until the test yields or the consumer cancels it.
private final class HeldReply: Sendable {
  let reply: LanOllamaReply
  private let continuation: AsyncThrowingStream<Data, Error>.Continuation

  private struct State {
    var stored: Termination?
  }
  private let state = Mutex(State())
  enum Termination: Equatable, Sendable { case finished, cancelled }

  init(status: Int) {
    let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
    self.continuation = continuation
    reply = LanOllamaReply(status: status, body: stream)
    continuation.onTermination = { [weak self] termination in
      let label: Termination = switch termination {
      case .finished: .finished
      case .cancelled: .cancelled
      @unknown default: .finished
      }
      guard let self else { return }
      state.withLock { s in
      s.stored = label
      }
    }
  }

  func yield(_ text: String) { continuation.yield(Data(text.utf8)) }
  func finish() { continuation.finish() }

  var termination: Termination? {
    state.withLock { s in
    return s.stored
    }
  }
}
