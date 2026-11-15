import Foundation
import Synchronization

/// Points in a sync where a test can inject a crash-like fault (F2 fault seam).
public enum SyncFaultPoint: Hashable, Sendable, CustomStringConvertible {
  /// The incoming bundle was imported into the peer tracking branch, before
  /// the merge into main.
  case afterImport
  /// main already holds the merge, before the imported branch is finalized
  /// and the sync state persisted.
  case afterMergeBeforeFinalize
  /// The sender stops streaming right after bundle chunk `n` (0-based) — the
  /// receiver is left holding a partial bundle.
  case midBundleChunk(Int)
  /// The receiving side took a bundle chunk (both transports): a refused manifest leaves it
  /// unfired (32h).
  case receivedBundleChunk

  public var description: String {
    switch self {
    case .afterImport: "afterImport"
    case .afterMergeBeforeFinalize: "afterMergeBeforeFinalize"
    case .midBundleChunk(let n): "midBundleChunk(\(n))"
    case .receivedBundleChunk: "receivedBundleChunk"
    }
  }
}

/// Error thrown at an armed fault point. The sync aborts right there, exactly
/// as far as it got; tests then add the residue a real crash would also leave
/// (stale lock, staged bundle) and assert the next sync recovers.
public struct SyncInjectedFault: Error, Equatable, LocalizedError {
  public let point: SyncFaultPoint
  public var errorDescription: String? { "Injected sync fault at \(point)." }
}

/// Test-only fault seam. Production code never creates one: every consumer
/// holds an optional injector that is nil outside tests, so each check is a
/// no-op. Each armed point fires once.
public final class SyncFaultInjector: Sendable {
  private struct State: Sendable {
    var armed: Set<SyncFaultPoint>
    var firedPoints: [SyncFaultPoint] = []
  }

  private let state: Mutex<State>

  public init(_ points: SyncFaultPoint...) {
    state = Mutex(State(armed: Set(points)))
  }

  /// Points that have fired so far, in order.
  public var fired: [SyncFaultPoint] { state.withLock { $0.firedPoints } }

  /// Throws `SyncInjectedFault` if `point` is armed (then disarms it).
  public func check(_ point: SyncFaultPoint) throws {
    let hit = state.withLock { state -> Bool in
      let hit = state.armed.remove(point) != nil
      if hit { state.firedPoints.append(point) }
      return hit
    }
    if hit { throw SyncInjectedFault(point: point) }
  }
}
