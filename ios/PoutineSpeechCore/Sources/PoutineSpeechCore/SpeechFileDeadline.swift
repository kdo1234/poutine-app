import Foundation
import Synchronization

/// The recognizer produced no result before the deadline. The audio is still on disk, so the
/// caller keeps it and may try again.
public struct SpeechFileTranscriptionTimeout: Error, Equatable, LocalizedError, Sendable {
  public static let message = "Transcription did not finish in time."

  public init() {}

  public var errorDescription: String? { Self.message }
}

/// How long one file transcription may run before it is cut off.
public let speechFileTranscriptionDeadline: Duration = .seconds(600)

/// Runs one callback-style job with a deadline and with cancellation.
///
/// `start` begins the job and calls `finish` once with its outcome; it returns the job's own cancel.
/// The first of a result, the deadline (`SpeechFileTranscriptionTimeout`) and the surrounding task's
/// cancellation (`CancellationError`) settles the call, stops the timer and cancels the job, so
/// nothing keeps running for an answer nobody awaits. Later results are ignored.
public func withSpeechFileDeadline<T: Sendable>(
  _ deadline: Duration = speechFileTranscriptionDeadline,
  sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
  start: (_ finish: @escaping @Sendable (Result<T, Error>) -> Void) -> @Sendable () -> Void
) async throws -> T {
  let gate = SpeechFileGate<T>()
  return try await withTaskCancellationHandler {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<T, Error>) in
      gate.install(continuation)
      gate.setCancel(start { gate.finish($0) })
      gate.setTimer(Task {
        do { try await sleep(deadline) } catch { return }
        gate.finish(.failure(SpeechFileTranscriptionTimeout()))
      })
    }
  } onCancel: {
    gate.finish(.failure(CancellationError()))
  }
}

private final class SpeechFileGate<T: Sendable>: Sendable {
  private struct State {
    var continuation: CheckedContinuation<T, Error>?
    var pending: Result<T, Error>?
    var settled = false
    var cancel: (@Sendable () -> Void)?
    var timer: Task<Void, Never>?
  }

  private let state = Mutex(State())

  func install(_ continuation: CheckedContinuation<T, Error>) {
    let early = state.withLock { state -> Result<T, Error>? in
      if let pending = state.pending { return pending }
      state.continuation = continuation
      return nil
    }
    if let early { continuation.resume(with: early) }
  }

  func setCancel(_ cancel: @escaping @Sendable () -> Void) {
    let now = state.withLock { state -> Bool in
      if state.settled { return true }
      state.cancel = cancel
      return false
    }
    if now { cancel() }
  }

  func setTimer(_ timer: Task<Void, Never>) {
    let now = state.withLock { state -> Bool in
      if state.settled { return true }
      state.timer = timer
      return false
    }
    if now { timer.cancel() }
  }

  func finish(_ result: Result<T, Error>) {
    let taken = state.withLock { state -> (CheckedContinuation<T, Error>?, (@Sendable () -> Void)?, Task<Void, Never>?)? in
      if state.settled { return nil }
      state.settled = true
      let taken = (state.continuation, state.cancel, state.timer)
      state.continuation = nil
      state.cancel = nil
      state.timer = nil
      if taken.0 == nil { state.pending = result }
      return taken
    }
    guard let (continuation, cancel, timer) = taken else { return }
    timer?.cancel()
    cancel?()
    continuation?.resume(with: result)
  }
}
