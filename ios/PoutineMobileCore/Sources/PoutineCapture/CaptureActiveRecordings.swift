import Foundation
import Synchronization

/// The recordings this process is still writing into the outbox: the app's own recorder and
/// a Watch voice capture being ingested (`WatchCaptureOutboxSink`). One per process (APP-5),
/// so launch recovery never "recovers" — and processes — a recording another part of the
/// same process is still streaming (the Watch can hand one over while the app launches).
public final class CaptureActiveRecordings: Sendable {
  public static let shared = CaptureActiveRecordings()

  private let counts = Mutex<[String: Int]>([:])

  public init() {}

  public var ids: Set<String> {
    counts.withLock { Set($0.keys) }
  }

  public func begin(_ id: String) {
    counts.withLock { counts in counts[id, default: 0] += 1 }
  }

  public func end(_ id: String) {
    counts.withLock { counts in
      guard let count = counts[id] else { return }
      counts[id] = count > 1 ? count - 1 : nil
    }
  }

  /// `body` with `id` marked active for its whole run.
  public func whileActive<T>(_ id: String, _ body: () throws -> T) rethrows -> T {
    begin(id)
    defer { end(id) }
    return try body()
  }

  /// Launch recovery: the outbox's interrupted recordings, except the ones still being written.
  @discardableResult
  public func recoverInterrupted(in outbox: CaptureOutbox, alsoActive: Set<String> = []) -> [CaptureItem] {
    outbox.recoverInterruptedRecordings(activeIds: ids.union(alsoActive))
  }
}
