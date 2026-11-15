import Foundation
import Synchronization

/// The repo write lock for a platform where one process is the only git writer (iOS, SYNC-3).
/// No other process writes the vault's `.git` there, but the app's own writers still
/// interleave: `LibGit2VaultRepository` is an actor, and actor reentrancy lets a save commit
/// run between the awaits of a sync's import, merge and fast-forward. Every in-process writer
/// of one repository — the sync's whole exchange, the passive apply, conflict resolution and
/// the save commits — takes this lock, so they run strictly one at a time.
///
/// All instances for one repo path share one gate. The lock is reentrant within a task (and
/// the child tasks it starts), so a sync that holds it can commit through the same lock;
/// another task waits, FIFO, until the holder's body returns.
public struct InProcessRepoWriteLock: RepoWriteLocking {
  public let key: String
  /// Where this lock's holds are journaled (`RepoWriterJournal.app` by default; tests inject one).
  public let journal: RepoWriterJournal?

  public init(repoPath: String, journal: RepoWriterJournal? = .app) {
    key = URL(fileURLWithPath: repoPath).standardizedFileURL.resolvingSymlinksInPath().path
    self.journal = journal
  }

  public init(repoPath: URL, journal: RepoWriterJournal? = .app) {
    self.init(repoPath: repoPath.path, journal: journal)
  }

  @TaskLocal static var held: Set<String> = []

  public func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    if Self.held.contains(key) { return try await body() }
    let gate = RepoWriteGateRegistry.gate(for: key)
    await gate.acquire()
    // A hold of a vault in a shared folder is journaled, so a later launch's lock sweep can tell
    // the git locks this hold leaves if the app dies now (RepoWriterJournal, SYNC-4).
    let marker = journaling?.begin(key: key)
    // isolation: detached so the holder's cancellation never stops the beat while its body still holds the lock (a stale-looking lock is taken over); cancelled when the body returns.
    let heartbeat = marker.map { marker in
      Task.detached(priority: .utility) {
        while !Task.isCancelled {
          try? await Task.sleep(nanoseconds: UInt64(RepoWriterJournal.heartbeatSeconds * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
          if !Task.isCancelled { RepoWriterJournal.heartbeat(marker) }
        }
      }
    }
    defer {
      heartbeat?.cancel()
      if let marker { RepoWriterJournal.end(marker) }
      gate.release()
    }
    return try await Self.$held.withValue(Self.held.union([key])) { try await body() }
  }

  /// The journal of this repo's holds: on iOS for a vault outside the app's container (a
  /// folder other devices' gits reach), elsewhere whenever a journal is injected (tests).
  private var journaling: RepoWriterJournal? {
    #if os(iOS)
    AppContainer.contains(URL(fileURLWithPath: key), appHome: URL(fileURLWithPath: NSHomeDirectory())) ? nil : journal
    #else
    journal
    #endif
  }

  /// Whether a writer holds the lock for this repo right now (for tests and diagnostics).
  public var isHeld: Bool {
    RepoWriteGateRegistry.gate(for: key).isBusy
  }
}

/// One FIFO async gate per repo path, alive for the process's lifetime.
enum RepoWriteGateRegistry {
  private static let gates = Mutex<[String: RepoWriteGate]>([:])

  static func gate(for key: String) -> RepoWriteGate {
    gates.withLock { gates in
      if let gate = gates[key] { return gate }
      let gate = RepoWriteGate()
      gates[key] = gate
      return gate
    }
  }
}

/// A FIFO mutex whose holder may suspend: `acquire()` waits (without blocking a thread) until
/// the current holder calls `release()`.
final class RepoWriteGate: Sendable {
  private struct State: Sendable {
    var busy = false
    var waiters: [CheckedContinuation<Void, Never>] = []
  }

  private let state = Mutex(State())

  var isBusy: Bool { state.withLock { $0.busy } }

  func acquire() async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let resumeNow = state.withLock { state -> Bool in
        if state.busy {
          state.waiters.append(continuation)
          return false
        }
        state.busy = true
        return true
      }
      if resumeNow { continuation.resume() }
    }
  }

  func release() {
    let next = state.withLock { state -> CheckedContinuation<Void, Never>? in
      if state.waiters.isEmpty {
        state.busy = false
        return nil
      }
      return state.waiters.removeFirst()
    }
    next?.resume() // ownership passes straight to the next waiter
  }
}
