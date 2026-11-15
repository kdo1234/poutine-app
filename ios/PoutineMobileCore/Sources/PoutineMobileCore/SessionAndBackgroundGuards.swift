import Foundation
import Synchronization

/// One in-flight start. A second caller that arrives during the first call's await
/// (microphone permission, for example) joins that call: one body, one result.
public final class SingleFlightStart<Value: Sendable>: Sendable {
  private final class Flight: Sendable {
    let task = Mutex<Task<Value, Error>?>(nil)
  }

  private let inflight = Mutex<Flight?>(nil)

  public init() {}

  public func join(_ body: @escaping @Sendable () async throws -> Value) async throws -> Value {
    let flight: Flight = inflight.withLock { inflight in
      if let inflight { return inflight }
      let created = Flight()
      inflight = created
      created.task.withLock { $0 = Task { try await body() } }
      return created
    }
    guard let task = flight.task.withLock({ $0 }) else { throw CancellationError() }
    do {
      let value = try await task.value
      finish(flight)
      return value
    } catch {
      finish(flight)
      throw error
    }
  }

  private func finish(_ flight: Flight) {
    inflight.withLock { if $0 === flight { $0 = nil } }
  }
}

/// Whether a resume that overlaps `stop` may touch the engine or the audio session.
public struct RecordingResumeGate: Equatable, Sendable {
  public var finished = false
  private var running = false

  public init() {}

  /// The caller tears the engine down. A second stop does nothing.
  public mutating func stop() -> Bool {
    if finished { return false }
    finished = true
    running = false
    return true
  }

  /// False once stop has won: do not activate the session or start the engine.
  public mutating func beginResume() -> Bool {
    guard !finished else { return false }
    running = true
    return true
  }

  /// Stop landed after `beginResume` returned. The caller stops the engine and deactivates.
  public mutating func resumeWasOverrun() -> Bool {
    guard finished else { return false }
    running = false
    return true
  }
}

/// A background assertion whose expiration handler ends it before returning and cancels the work.
public final class ExpiringBackgroundWork: Sendable {
  private struct State: Sendable {
    var task: Task<Void, Never>?
    var cancelled = false
    var ended = false
  }

  private let state = Mutex(State())
  private let endBody: @Sendable () -> Void

  public init(end: @escaping @Sendable () -> Void) {
    endBody = end
  }

  /// The caller finished. Ends the assertion once. Does not cancel work that `run` owns.
  public func finish() {
    endOnce()
  }

  /// The OS expiration handler. Cancels the work, then ends the assertion, before returning.
  public func expire() {
    let task = state.withLock { s -> Task<Void, Never>? in
      s.cancelled = true
      return s.task
    }
    task?.cancel()
    endOnce()
  }

  public func run(_ body: @escaping @Sendable () async -> Void) async {
    let task = Task { await body() }
    let alreadyCancelled = state.withLock { s -> Bool in
      s.task = task
      return s.cancelled
    }
    if alreadyCancelled { task.cancel() }
    await task.value
    endOnce()
  }

  private func endOnce() {
    let shouldEnd = state.withLock { s -> Bool in
      if s.ended { return false }
      s.ended = true
      return true
    }
    if shouldEnd { endBody() }
  }
}
