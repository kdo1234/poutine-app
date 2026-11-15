import Foundation
import Synchronization
import Testing
@testable import PoutineSpeechCore

private final class Probe: Sendable {
  private let state = Mutex((cancels: 0, finish: (@Sendable (Result<String, Error>) -> Void)?.none))

  var cancels: Int { state.withLock { $0.cancels } }
  func recordCancel() { state.withLock { $0.cancels += 1 } }
  func keep(_ finish: @escaping @Sendable (Result<String, Error>) -> Void) { state.withLock { $0.finish = finish } }
  func finish(_ result: Result<String, Error>) { state.withLock { $0.finish }?(result) }
}

/// A timer that never fires on its own; it ends when the gate cancels it.
private let parkedTimer: @Sendable (Duration) async throws -> Void = { _ in
  var never = AsyncStream<Void> { _ in }.makeAsyncIterator()
  _ = await never.next()
  try Task.checkCancellation()
}
/// A timer that has already run out.
private let expiredTimer: @Sendable (Duration) async throws -> Void = { _ in }

@Suite struct SpeechFileDeadlineTests {
  @Test func returnsTheResultAndCancelsTheJobAfterwards() async throws {
    let probe = Probe()
    let text = try await withSpeechFileDeadline(.seconds(1), sleep: parkedTimer) { (finish: @escaping @Sendable (Result<String, Error>) -> Void) in
      finish(.success("hello"))
      return { probe.recordCancel() }
    }
    #expect(text == "hello")
    #expect(probe.cancels == 1)
  }

  @Test func theDeadlineThrowsATimeoutAndCancelsTheJob() async {
    let probe = Probe()
    await #expect(throws: SpeechFileTranscriptionTimeout.self) {
      try await withSpeechFileDeadline(.seconds(1), sleep: expiredTimer) { (finish: @escaping @Sendable (Result<String, Error>) -> Void) in
        probe.keep(finish)
        return { probe.recordCancel() }
      }
    }
    #expect(probe.cancels == 1)
    probe.finish(.success("late"))
  }

  @Test func cancellingTheTaskCancelsTheJobAndThrowsCancellation() async {
    let probe = Probe()
    let task = Task {
      try await withSpeechFileDeadline(.seconds(1), sleep: parkedTimer) { (finish: @escaping @Sendable (Result<String, Error>) -> Void) in
        probe.keep(finish)
        return { probe.recordCancel() }
      }
    }
    task.cancel()
    await #expect(throws: CancellationError.self) { try await task.value }
    #expect(probe.cancels == 1)
  }

  @Test func aLateResultAfterTheDeadlineIsIgnored() async throws {
    let probe = Probe()
    do {
      _ = try await withSpeechFileDeadline(.seconds(1), sleep: expiredTimer) { (finish: @escaping @Sendable (Result<String, Error>) -> Void) in
        probe.keep(finish)
        return { probe.recordCancel() }
      }
      Issue.record("expected a timeout")
    } catch {
      #expect(error as? SpeechFileTranscriptionTimeout == SpeechFileTranscriptionTimeout())
    }
    probe.finish(.failure(SpeechFileTranscriptionRefusal("late")))
    #expect(probe.cancels == 1)
  }
}
