import Foundation
import Synchronization

/// Opens once. `wait` suspends until `open`; a later `wait` returns immediately.
public final class OnceGate: Sendable {

  private struct State {
    var opened = false
    var waiters: [CheckedContinuation<Void, Never>] = []
  }
  private let state = Mutex(State())
  public init() {}

  public func wait() async {
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      let resumeNow = state.withLock { s -> Bool in
        if s.opened { return true }
        s.waiters.append(cont)
        return false
      }
      if resumeNow { cont.resume() }
    }
  }

  public func open() {
    let pending = state.withLock { s -> [CheckedContinuation<Void, Never>] in
      s.opened = true
      let pending = s.waiters
      s.waiters.removeAll()
      return pending
    }
    pending.forEach { $0.resume() }
  }
}
