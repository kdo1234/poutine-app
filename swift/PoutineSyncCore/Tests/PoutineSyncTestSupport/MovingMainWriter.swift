import Foundation
import Synchronization
import PoutineSyncCore
import Testing

/// Fires once; every waiter, before or after, goes on from then. A wait is bounded: after 10 s it
/// records a failure naming what it waited for and goes on, where an unbounded wait would hang the run.
public final class Tripwire: Sendable {
  private struct State: Sendable {
    var fired = false
    var nextId = 0
    var waiters: [Int: CheckedContinuation<Void, Never>] = [:]
  }
  private let state = Mutex(State())

  public init() {}

  public func fire() {
    let woken = state.withLock { s -> [CheckedContinuation<Void, Never>] in
      guard !s.fired else { return [] }
      s.fired = true
      defer { s.waiters = [:] }
      return Array(s.waiters.values)
    }
    woken.forEach { $0.resume() }
  }

  public func wait(_ what: String = "the tripwire to fire") async {
    let timedOut = Mutex(false)
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let id: Int? = state.withLock { s in
        if s.fired { return nil }
        s.nextId += 1
        s.waiters[s.nextId] = continuation
        return s.nextId
      }
      guard let id else { continuation.resume(); return }
      DispatchQueue.global().asyncAfter(deadline: .now() + 10) { [self] in
        guard let mine = state.withLock({ $0.waiters.removeValue(forKey: id) }) else { return }
        timedOut.withLock { $0 = true }
        mine.resume()
      }
    }
    if timedOut.withLock({ $0 }) { Issue.record("timed out after 10 s waiting for \(what)") }
  }
}

/// LAN-PULL-LOCK: a writer that moves main under the repo write lock and moves it back before it
/// lets go (a resolution rejected after its commit resets main, a restore's undo). `hold(movedTo:)`
/// returns once the writer is inside. The writer lets go at the first read of main (`main(_:)`) or
/// call into the lock after that: the moment a reader looks at main, or asks to. A reader outside
/// the lock sees the moved head every run; a reader under it waits for the writer and sees main
/// moved back. It is the lock the serving side reads under.
public final class MovingMainWriter: RepoWriteLocking, Sendable {
  public let gate: InProcessRepoWriteLock
  private struct State: Sendable {
    var moved: String?
    var wire: Tripwire?
    var writer: Task<Void, Never>?
  }
  private let state = Mutex(State())

  public init(gatePath: String) {
    gate = InProcessRepoWriteLock(repoPath: gatePath)
  }

  public func hold(movedTo head: String) async {
    let inside = Tripwire(), looked = Tripwire()
    let task = Task.detached { [self] in
      await gate.withLock {
        state.withLock { $0.moved = head; $0.wire = looked }
        inside.fire()
        await looked.wait("the first read of main under the moving writer")
        state.withLock { $0.moved = nil }
      }
    }
    state.withLock { $0.writer = task }
    await inside.wait("the writer to move main and hold the lock")
  }

  /// Returns once the writer let go.
  public func released() async {
    let task = state.withLock { $0.writer }
    await task?.value
  }

  /// Main as a reader sees it now: the moved head while the writer holds it, else `committed`.
  public func main(_ committed: String) -> String {
    let head = state.withLock { $0.moved } ?? committed
    trip()
    return head
  }

  public func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    trip()
    return try await gate.withLock(body)
  }

  private func trip() {
    let wire = state.withLock { $0.wire }
    wire?.fire()
  }
}

/// A serving repository whose main is h1, but for the head a `MovingMainWriter` moves it to; it
/// records each bundle it builds and whether the write lock was held then. The serving side of
/// the LAN and Bluetooth pull-lock tests (LAN-PULL-LOCK, BT-PULL-LOCK).
public final class MovingMainRepository: SyncBundleProvider, Sendable {
  public let repoId: String
  public let deviceId: String
  public let writer: MovingMainWriter
  private let built = Mutex<[(head: String, underLock: Bool)]>([])

  public init(repoId: String, deviceId: String, writer: MovingMainWriter) {
    self.repoId = repoId
    self.deviceId = deviceId
    self.writer = writer
  }

  public var bundles: [(head: String, underLock: Bool)] { built.withLock { $0 } }

  public func readLocalRefs() async throws -> SyncHeadSummary {
    SyncHeadSummary(repoId: repoId, deviceId: deviceId, heads: ["main": writer.main("h1")])
  }

  public func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    let head = writer.main("h1")
    return SyncBundlePlan(branch: branch, baseCommit: nil, headCommit: head, commits: [head])
  }

  public func createBundle(plan: SyncBundlePlan) async throws -> URL {
    let underLock = writer.gate.isHeld
    built.withLock { $0.append((plan.headCommit, underLock)) }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".bundle")
    try Data(plan.headCommit.utf8).write(to: url)
    return url
  }
}
