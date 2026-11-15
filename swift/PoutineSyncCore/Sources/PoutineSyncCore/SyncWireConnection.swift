import Foundation
import Synchronization

/// The minimal wire interface the active sync path needs: send an envelope and
/// await the next inbound one. `LanPeerConnection` (a raw socket) conforms, and
/// so does `LeasedConnection` (a sync running multiplexed over the connection
/// manager's persistent socket, fed by its single dispatcher read loop). The
/// transport's sync methods are written against this so they work unchanged in
/// both the standalone and the connection-manager-driven modes.
public protocol SyncWireConnection: Sendable {
  func send(_ envelope: SyncEnvelope) async throws
  func next(timeout: TimeInterval) async throws -> SyncEnvelope
}

/// A serialized async FIFO of envelopes. The connection manager's dispatcher
/// pushes sync frames here for the duration of one active sync; the sync drains
/// them via `next`. Mirrors `LanPeerConnection`'s inbox/waiter handling so reads
/// never race. The queue orders a compound update; continuations resume outside `lock`.
public final class SyncFrameChannel: Sendable {
  private struct State {
    var inbox: [SyncEnvelope] = []
    var waiters: [(id: UUID, continuation: CheckedContinuation<SyncEnvelope, Error>)] = []
    var failure: Error?
    var waitClock: LanWaitClock
  }

  /// Orders deliver, close and next. The lock never calls `queue.sync`.
  private let queue = DispatchQueue(label: "app.poutine.lan-sync.frame-channel")
  private let lock = Mutex(())
  // isolation: the failure is an Error existential, which is not Sendable; every read and write holds `lock`.
  nonisolated(unsafe) private var state: State

  public init(waitClock: LanWaitClock = .wall) { state = State(waitClock: waitClock) }

  /// How `next`'s timeout ends (`LanWaitClock`): `.wall` in production, `.eventsOnly` in tests that do not measure time.
  public var waitClock: LanWaitClock {
    get { lock.withLock { _ in state.waitClock } }
    set { lock.withLock { _ in state.waitClock = newValue } }
  }

  /// The error the channel was closed with, if it was.
  public var storedFailure: Error? {
    var found: Error?
    lock.withLock { _ in found = state.failure }
    return found
  }

  public func deliver(_ envelope: SyncEnvelope) {
    queue.async {
      let waiter = self.lock.withLock { _ -> CheckedContinuation<SyncEnvelope, Error>? in
        if !self.state.waiters.isEmpty {
          return self.state.waiters.removeFirst().continuation
        }
        self.state.inbox.append(envelope)
        return nil
      }
      waiter?.resume(returning: envelope)
    }
  }

  public func close(_ error: Error = SyncProtocolError.notConnected) {
    queue.async {
      let waiters = self.lock.withLock { _ -> [CheckedContinuation<SyncEnvelope, Error>] in
        if self.state.failure == nil { self.state.failure = error }
        let waiters = self.state.waiters.map(\.continuation)
        self.state.waiters.removeAll()
        return waiters
      }
      for waiter in waiters { waiter.resume(throwing: error) }
    }
  }

  public func next(timeout: TimeInterval) async throws -> SyncEnvelope {
    try await next(timeout: timeout, waitingFor: { "next frame on a leased connection" })
  }

  /// `waitingFor` names the wait in the stall diagnostic; it is read when the wait parks, outside `lock`.
  public func next(timeout: TimeInterval, waitingFor: @escaping @Sendable () -> String) async throws -> SyncEnvelope {
    let id = UUID()
    return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<SyncEnvelope, Error>) in
      queue.async { [self] in
        // Buffered frames first (see LanPeerConnection.next): a close must not mask them.
        if let queued = self.lock.withLock({ _ -> SyncEnvelope? in
          guard !self.state.inbox.isEmpty else { return nil }
          return self.state.inbox.removeFirst()
        }) {
          continuation.resume(returning: queued)
          return
        }
        if let failure = self.storedFailure {
          continuation.resume(throwing: failure)
          return
        }
        let clock = self.lock.withLock { _ -> LanWaitClock in
          self.state.waiters.append((id: id, continuation: continuation))
          return self.state.waitClock
        }
        clock.after(max(0.2, timeout), on: self.queue, waitingFor: waitingFor(), pending: {
          self.lock.withLock { _ in self.state.waiters.contains { $0.id == id } }
        }) { [weak self] in
          guard let self else { return }
          let waiter = self.lock.withLock { _ -> CheckedContinuation<SyncEnvelope, Error>? in
            guard let index = self.state.waiters.firstIndex(where: { $0.id == id }) else { return nil }
            return self.state.waiters.remove(at: index).continuation
          }
          waiter?.resume(throwing: SyncProtocolError.timedOut)
        }
      }
    }
  }
}
