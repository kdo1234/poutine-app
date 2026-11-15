import Foundation

/// Runs stdio commands for the helper's read loop without ever making the loop wait.
///
/// Commands still run one at a time, in arrival order (a `pair` must follow its
/// `set_peer_endpoint`), but on a child task of `run()`, so the loop keeps reading
/// stdin. `flush_drafts_done` jumps the queue: it is the ack a running sync — which
/// holds the repo write lock — is waiting for. Queued behind a command that itself
/// waits for that lock (a conflict resolve), the ack was never read; every sync then
/// held the lock for the whole 5 s flush timeout, reruns re-took it at once, and the
/// helper stopped answering while the desktop app waited forever to commit a save
/// (multi-device soak, HelperProcessE2ETests
/// testALockNeedingCommandAndTheAppStillGetTheLockWhileAutoSyncKeepsFailing).
///
/// Every command, every out-of-order ack and every long-running round a command starts
/// (`startRound`: a pairing handshake, a sync, a Remote Sync round) is a child of the one task
/// group `run()` owns: `finish()` ends the intake and `run()` returns once all of them have.
public final class HelperCommandPump: Sendable {
  public typealias Work = @Sendable () async -> Void

  private enum Job: Sendable {
    case ordered(Work)
    case beside(Work)
  }

  private let jobs: AsyncStream<Job>
  private let intake: AsyncStream<Job>.Continuation

  public init() {
    (jobs, intake) = AsyncStream<Job>.makeStream()
  }

  /// Commands that must never wait behind others (they only complete a waiter). A queue-hold
  /// grant is what a running sync section waits for, exactly like a draft-flush ack.
  public static func runsOutOfOrder(_ command: SyncHelperCommandName) -> Bool {
    command == .flushDraftsDone || command == .queueHoldGranted
  }

  public func submit(_ command: SyncHelperCommandName, _ work: @escaping Work) {
    intake.yield(Self.runsOutOfOrder(command) ? .beside(work) : .ordered(work))
  }

  /// Work a command starts that runs beside the commands after it (it must not hold them up).
  public func startRound(_ work: @escaping Work) {
    intake.yield(.beside(work))
  }

  /// No more commands (stdin closed): `run()` returns once everything submitted has run. A
  /// round a command starts after this does not start (the app that would read it is gone).
  public func finish() {
    intake.finish()
  }

  /// Runs every submitted command and started round until `finish()`, or until the caller is
  /// cancelled.
  public func run() async {
    await withDiscardingTaskGroup { group in
      let (ordered, queue) = AsyncStream<Work>.makeStream()
      group.addTask {
        for await work in ordered { await work() }
      }
      for await job in jobs {
        switch job {
        case .ordered(let work): queue.yield(work)
        case .beside(let work): group.addTask { await work() }
        }
      }
      queue.finish()
    }
  }
}
