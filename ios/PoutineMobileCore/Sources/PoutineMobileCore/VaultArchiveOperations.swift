import Foundation
import Synchronization

/// A vault backup or archive extract.
public enum VaultArchiveKind: String, Sendable {
  case backup
  case extract
}

/// The running backup or extract, as every window sees it.
public struct VaultArchiveOperationState: Sendable, Equatable {
  public let kind: VaultArchiveKind
  /// The window (plugin instance) that started it.
  public let owner: UUID
  /// Its latest progress message.
  public var message: String?

  public init(kind: VaultArchiveKind, owner: UUID, message: String? = nil) {
    self.kind = kind
    self.owner = owner
    self.message = message
  }
}

/// The process's one vault backup or archive-extract operation (APP-5). Each iPad window has
/// its own plugin instance, so a per-instance task could be cancelled, and its progress seen,
/// only in the window that started it; here a start in any window replaces the running
/// operation (cancelling it, as one window's second start always did), a cancel from any
/// window stops it, and its state and progress go to every window (`events`: the running
/// operation after each change, nil once none runs). Restores are not kept here: they cannot
/// be cancelled mid-swap.
public final class VaultArchiveOperations: Sendable {
  public static let shared = VaultArchiveOperations()

  public let events = NativeEventFanout<VaultArchiveOperationState?>()

  private struct Running: Sendable {
    let token: UUID
    let task: Task<Void, Never>
    var state: VaultArchiveOperationState
  }

  private let active = Mutex<Running?>(nil)

  public init() {}

  /// Starts `body` as the process's one archive operation, started by `owner`; the one before
  /// it is cancelled. `body` reports progress through the closure it is given, which goes to
  /// every window while the operation is the running one.
  @discardableResult
  public func start(
    _ kind: VaultArchiveKind,
    owner: UUID,
    _ body: @escaping @Sendable (_ progress: @escaping @Sendable (String) -> Void) async -> Void
  ) -> Task<Void, Never> {
    let token = UUID()
    let state = VaultArchiveOperationState(kind: kind, owner: owner)
    let progress: @Sendable (String) -> Void = { [weak self] message in self?.report(token, message) }
    // The body waits until the operation is registered and announced, so every window hears
    // it start before any progress and its end after both.
    let (announced, announce) = AsyncStream<Void>.makeStream()
    let task = Task { [weak self] in
      for await _ in announced {}
      await body(progress)
      self?.ended(token)
    }
    let previous = active.withLock { active -> Running? in
      defer { active = Running(token: token, task: task, state: state) }
      return active
    }
    previous?.task.cancel()
    // A start in another window right after this one replaced it already: say nothing stale.
    if active.withLock({ $0?.token == token }) { events.publish(state) }
    announce.finish()
    return task
  }

  /// Cancels the running operation, whichever window started it.
  public func cancel() {
    let running = active.withLock { active -> Running? in
      defer { active = nil }
      return active
    }
    guard let running else { return }
    running.task.cancel()
    events.publish(nil)
  }

  public var isRunning: Bool { active.withLock { $0 != nil } }

  public var current: VaultArchiveOperationState? { active.withLock { $0?.state } }

  private func report(_ token: UUID, _ message: String) {
    let state = active.withLock { active -> VaultArchiveOperationState? in
      guard active?.token == token else { return nil }
      active?.state.message = message
      return active?.state
    }
    if let state { events.publish(state) }
  }

  private func ended(_ token: UUID) {
    let ended = active.withLock { active -> Bool in
      guard active?.token == token else { return false }
      active = nil
      return true
    }
    if ended { events.publish(nil) }
  }
}
