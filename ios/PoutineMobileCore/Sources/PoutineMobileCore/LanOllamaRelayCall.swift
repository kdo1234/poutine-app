import Foundation
import Synchronization
@preconcurrency import PoutineSyncCore

/// One `ollamaReply` event the iOS plugin sends the web view for a relayed Ollama call.
public struct LanOllamaRelayStreamEvent: Equatable, Sendable {
  public let status: Int?
  public let index: Int?
  /// The body piece, standard base64 (the web view decodes it back to bytes).
  public let base64: String?

  public static func status(_ status: Int) -> LanOllamaRelayStreamEvent {
    LanOllamaRelayStreamEvent(status: status, index: nil, base64: nil)
  }

  public static func piece(index: Int, base64: String) -> LanOllamaRelayStreamEvent {
    LanOllamaRelayStreamEvent(status: nil, index: index, base64: base64)
  }

  /// The plugin's `notifyListeners` payload. Absent keys stay absent: the web view treats a
  /// missing `status` as "not the status event" and a missing `data` as "not a body piece".
  public func listenerData(requestId: String) -> [String: Any] {
    var data: [String: Any] = ["requestId": requestId]
    if let status { data["status"] = status }
    if let index { data["index"] = index }
    if let base64 { data["data"] = base64 }
    return data
  }
}

/// What `ollamaRequest` resolves with once the reply body has ended.
public struct LanOllamaRelayStreamResult: Equatable, Sendable {
  public let status: Int
  public let pieces: Int

  public init(status: Int, pieces: Int) {
    self.status = status
    self.pieces = pieces
  }
}

/// The iOS plugin's half of one relayed Ollama call: event shape and the reject reason.
/// Ending `drive`'s task ends `reply.body`. The transport treats that consumer cancel as
/// "stop", and the serving Mac cancels its local request.
public enum LanOllamaRelayCall {
  public static func drive(
    _ reply: LanOllamaReply,
    emit: @escaping @Sendable (LanOllamaRelayStreamEvent) -> Void
  ) async throws -> LanOllamaRelayStreamResult {
    emit(LanOllamaRelayStreamEvent.status(reply.status))
    var pieces = 0
    for try await piece in reply.body {
      emit(LanOllamaRelayStreamEvent.piece(index: pieces, base64: piece.base64EncodedString()))
      pieces += 1
    }
    // A cancel that arrives after the last piece still rejects, instead of resolving.
    try Task.checkCancellation()
    return LanOllamaRelayStreamResult(status: reply.status, pieces: pieces)
  }

  /// A cancelled call rejects with "cancelled". Anything else uses the shared sync text.
  /// Keyed off the task, not the error: a `CancellationError` on a live task is not a cancel.
  public static func failureReason(for error: Error) -> String {
    Task.isCancelled ? "cancelled" : SyncErrorDescription.describe(error)
  }
}

/// The plugin's in-flight relay calls, keyed by the web view's request id.
public final class LanOllamaRelayCalls: Sendable {
  private let tasks = Mutex<[String: InFlight]>([:])

  public init() {}

  /// Register `operation` under `requestId` before it runs. A second start for the same id
  /// cancels the earlier call, so a reused id cannot keep the Mac generating.
  public func start(_ requestId: String, _ operation: @escaping @Sendable () async -> Void) {
    let previous = tasks.withLock { tasks in
      let flight = InFlight()
      let task = Task { [weak self] in
        // Suspend once so this task is in `tasks` before `operation` (and before it can finish).
        await Task.yield()
        await operation()
        self?.complete(requestId, flight)
      }
      flight.store(task)
      return tasks.updateValue(flight, forKey: requestId)
    }
    previous?.task?.cancel()
  }

  /// Stop the call named `requestId`. Unknown or already finished does nothing.
  @discardableResult
  public func cancel(_ requestId: String) -> Bool {
    let flight = tasks.withLock { $0.removeValue(forKey: requestId) }
    guard let task = flight?.task else { return false }
    task.cancel()
    return true
  }

  // periphery:ignore - read only by tests
  func isInFlight(_ requestId: String) -> Bool {
    tasks.withLock { $0[requestId] != nil }
  }

  private func complete(_ requestId: String, _ flight: InFlight) {
    tasks.withLock { tasks in
      // A replacement call now owns this id; dropping it here would make its cancel a no-op.
      if tasks[requestId] === flight {
        tasks.removeValue(forKey: requestId)
      }
    }
  }

  private final class InFlight: Sendable {
    private let stored = Mutex<Task<Void, Never>?>(nil)

    var task: Task<Void, Never>? { stored.withLock { $0 } }

    func store(_ task: Task<Void, Never>) {
      stored.withLock { $0 = task }
    }
  }
}
