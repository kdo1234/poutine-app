import Foundation
import Synchronization
import os

/// One per-process event stream that every live subscriber receives.
///
/// On iOS every UIWindowScene (iPad window) has its own Capacitor bridge, web view and
/// plugin instances, while the state behind some plugins (the LAN engines, the conflict
/// inbox) exists once per process. The per-process owner publishes here and each plugin
/// instance subscribes on `load()` and unsubscribes when it goes away, so an event reaches
/// EVERY live bridge, not just the one whose call caused it (or the last one to load).
/// Subscribers are called in subscription order, outside the lock, on the publishing thread.
public final class NativeEventFanout<Event: Sendable>: Sendable {
  public typealias Subscription = UUID

  private struct State: Sendable {
    var handlers: [Subscription: @Sendable (Event) -> Void] = [:]
    var order: [Subscription] = []
  }

  private let state = Mutex(State())

  public init() {}

  @discardableResult
  public func subscribe(_ handler: @escaping @Sendable (Event) -> Void) -> Subscription {
    let id = Subscription()
    state.withLock { s in
      s.handlers[id] = handler
      s.order.append(id)
    }
    return id
  }

  public func unsubscribe(_ id: Subscription) {
    state.withLock { s in
      s.handlers[id] = nil
      s.order.removeAll { $0 == id }
    }
  }

  public var subscriberCount: Int {
    state.withLock { $0.order.count }
  }

  public func publish(_ event: Event) {
    let snapshot = state.withLock { s in
      s.order.compactMap { s.handlers[$0] }
    }
    for handler in snapshot { handler(event) }
  }
}

/// Runs a body at most once per instance — once per process for a `static let`.
///
/// `BGTaskScheduler.register(forTaskWithIdentifier:)` must run exactly once per identifier,
/// before the app finishes launching (a second registration raises), so it can't live in a
/// plugin's `load()`, which runs once per bridge (per scene).
public final class OncePerProcess: Sendable {
  private let ran = Mutex(false)

  public init() {}

  public var hasRun: Bool { ran.withLock { $0 } }

  /// Runs `body` the first time only; true when it ran.
  @discardableResult
  public func run(_ body: () -> Void) -> Bool {
    let first = ran.withLock { ran -> Bool in
      let first = !ran
      ran = true
      return first
    }
    if first { body() }
    return first
  }
}

/// Keeps the tokens of block-based `NotificationCenter` observers a per-process owner installs
/// at launch (they live as long as the process; keeping them makes that explicit).
public final class ProcessObserverTokens: Sendable {
  private let tokens = OSAllocatedUnfairLock(uncheckedState: [NSObjectProtocol]())

  public init() {}

  public func keep(_ token: NSObjectProtocol) {
    tokens.withLockUnchecked { $0.append(token) }
  }
}
