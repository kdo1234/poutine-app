import Darwin
import Foundation
import PoutineGitCore
import PoutineSyncCore
import PoutineFileProtection

/// Cross-process advisory lock over a vault's `.git`, shared with Electron's git CLI
/// (`electron/repoWriteLock.ts`) and the soak's writer. One protocol for all of them:
/// `shared/contracts/repo-write-lock/protocol.json` (SYNC-3), whose cases
/// `MacRepoWriteLockTests` run, as the Electron tests do.
///
/// BLOCK-until-free: it waits as long as the holder is alive (however long it holds), so two
/// writers can never both reach git's `index.lock`. The holder touches its owner file every
/// `heartbeatSeconds` while it holds the lock (a LAN sync holds it for the whole exchange),
/// and a waiter reclaims the lock only when that heartbeat is older than
/// `staleHeartbeatSeconds` AND the owner process is gone (its pid is dead, or now runs a
/// process that started at another time) — never on a timer, so a long but live sync is never
/// broken. Reclaim is claim → re-check → atomic rename to a tombstone → re-check, so two
/// waiters can't both break it, and release deletes the lock only while it still names us.
///
/// Holding it proves no Poutine writer is live, so right after acquiring it the lock files a
/// writer killed mid-write left in `.git` (`refs/heads/main.lock`, `HEAD.lock`,
/// `packed-refs.lock`, `index.lock`, the sync's ref locks) are removed
/// (`GitIndexLockRecovery.removeAbandonedWriterLocks`) — on the first write after startup and
/// before every write — instead of failing every later commit or fast-forward.
struct MacRepoWriteLock: Sendable, RepoWriteLocking {
  struct Owner: Equatable, Sendable {
    var pid: Int32
    var token: String
    var start: Int?
  }

  let lockDir: URL
  let repoPath: URL
  static let lockPath = RepoWriteLockRule.lockPath
  static let ownerFile = RepoWriteLockRule.ownerFile
  static let claimSuffix = RepoWriteLockRule.claimSuffix
  static let tombstoneSuffix = RepoWriteLockRule.tombstoneSuffix
  static let heartbeatSeconds: TimeInterval = RepoWriteLockRule.heartbeatSeconds
  static let staleHeartbeatSeconds: TimeInterval = RepoWriteLockRule.staleHeartbeatSeconds
  /// A lock with no (readable) owner file is a writer killed between `mkdir` and writing its
  /// owner — the two are microseconds apart — once it is older than this.
  static let ownerlessStaleSeconds: TimeInterval = RepoWriteLockRule.ownerlessStaleSeconds
  static let claimStaleSeconds: TimeInterval = RepoWriteLockRule.claimStaleSeconds
  static let startToleranceSeconds = RepoWriteLockRule.startToleranceSeconds
  private static let pollNanos: UInt64 = 50_000_000 // 50ms

  /// The heartbeat interval and the ownerless-lock age this lock uses. Production always uses
  /// `.contract` (the shared protocol's values); unit tests pass shorter ones so a test of the
  /// heartbeat or of an ownerless lock's wait runs in a second, not the contract's 2 s or 5 s.
  struct Timings: Sendable {
    var heartbeatSeconds: TimeInterval
    var ownerlessStaleSeconds: TimeInterval
    /// Called each time a waiter finds the lock held or its folder absent, before it sleeps a
    /// poll: a test's proof that a waiter looked and did not take the lock. Production passes none.
    var onWaiterPoll: (@Sendable () -> Void)?
    /// Called once a waiter holds the reclaim claim, before it re-checks the lock: a test's moment
    /// to change the lock the way its owner would. Production passes none.
    var onReclaimClaimed: (@Sendable () -> Void)?
    static let contract = Timings(heartbeatSeconds: MacRepoWriteLock.heartbeatSeconds, ownerlessStaleSeconds: MacRepoWriteLock.ownerlessStaleSeconds)
  }

  let timings: Timings

  init(repoPath: String, timings: Timings = .contract) {
    self.repoPath = URL(fileURLWithPath: repoPath)
    self.timings = timings
    lockDir = URL(fileURLWithPath: repoPath).appendingPathComponent(Self.lockPath, isDirectory: true)
  }

  /// `RepoWriteLocking` conformance — acquisition blocks until the lock is free; the
  /// heartbeat runs until the body returns.
  func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    let token = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    await acquire(token: token)
    let ownerPath = lockDir.appendingPathComponent(Self.ownerFile).path
    let interval = timings.heartbeatSeconds
    // isolation: detached so the holder's cancellation never stops the beat while its body still holds the lock (a stale-looking lock is taken over); cancelled when the body returns.
    let heartbeat = Task.detached(priority: .utility) {
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000)) // best-effort: the heartbeat wait ends when the task is cancelled
        if Task.isCancelled { break }
        do {
          try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: ownerPath)
        } catch {
          SurfacedSyncFailure.log("repo_lock.heartbeat", error)
        }
      }
    }
    defer {
      heartbeat.cancel()
      release(token: token)
    }
    GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: repoPath)
    return try await body()
  }

  // MARK: - Protocol (pure; held to the shared contract's cases)

  /// The owner file's `key=value` lines; nil unless it names a positive pid and a token.
  static func parseOwner(_ text: String) -> Owner? {
    guard let fields = RepoWriteLockRule.parseOwner(text), let pid = Int32(exactly: fields.pid) else { return nil }
    return Owner(pid: pid, token: fields.token, start: fields.start)
  }

  static func formatOwner(_ owner: Owner) -> String {
    RepoWriteLockRule.formatOwner(pid: Int(owner.pid), token: owner.token, start: owner.start)
  }

  static func isStale(
    ownerReadable: Bool, lockAge: TimeInterval, heartbeatAge: TimeInterval?, ownerAlive: Bool,
    ownerlessStale: TimeInterval = ownerlessStaleSeconds
  ) -> Bool {
    RepoWriteLockRule.isStale(ownerReadable: ownerReadable, lockAge: lockAge, heartbeatAge: heartbeatAge, ownerAlive: ownerAlive, ownerlessStale: ownerlessStale)
  }

  /// The kernel's start time of `pid` in unix seconds, or nil when there's no such process.
  static func processStartSeconds(_ pid: Int32) -> Int? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0, size > 0 else { return nil }
    return Int(info.kp_proc.p_un.__p_starttime.tv_sec)
  }

  /// The owner process is running: its pid is alive and (when known) started when the owner
  /// file says — a pid reused by another process is not the owner.
  static func ownerAlive(_ owner: Owner) -> Bool {
    // kill(pid, 0): 0 ⇒ alive; EPERM ⇒ alive (owned by another user); ESRCH ⇒ gone.
    // The start time is read only for a live pid that recorded one (READ-2).
    let alive = kill(owner.pid, 0) == 0 || errno == EPERM
    let actual = alive && owner.start != nil ? processStartSeconds(owner.pid) : nil
    return RepoWriteLockRule.ownerIsAlive(pidAlive: alive, recordedStart: owner.start, actualStart: actual, identifiesPid: true)
  }

  static let ownStart = processStartSeconds(ProcessInfo.processInfo.processIdentifier)

  // MARK: - Acquire, reclaim, release

  private struct Observed {
    var text: String
    var stale: Bool
  }

  private func acquire(token: String) async {
    // Never the vault folder itself (VaultRuntimeFolder): mid-restore-swap it is absent, and
    // recreating it here made the swap fail (SYNC-3).
    _ = SurfacedSyncFailure.optional("repo_lock.ensure_parent", { try VaultRuntimeFolder.createDirectory(lockDir.deletingLastPathComponent()) })
    while true {
      // Atomic: a single mkdir that fails if the directory already exists.
      guard mkdir(lockDir.path, 0o755) == 0 else {
        if errno == ENOENT {
          // The lock's folder is not there (the vault is being swapped in, or is gone): wait
          // for it to come back, never create the vault folder.
          _ = SurfacedSyncFailure.optional("repo_lock.ensure_parent", { try VaultRuntimeFolder.createDirectory(lockDir.deletingLastPathComponent()) })
          timings.onWaiterPoll?()
          try? await Task.sleep(nanoseconds: Self.pollNanos) // best-effort: the wait ends when the task is cancelled
          continue
        }
        if let observed = observe() {
          if observed.stale, reclaim(observed, token: token) { continue }
        } else {
          continue // gone: retry the mkdir at once
        }
        timings.onWaiterPoll?()
        try? await Task.sleep(nanoseconds: Self.pollNanos) // best-effort: the wait ends when the task is cancelled
        continue
      }
      let owner = Owner(pid: ProcessInfo.processInfo.processIdentifier, token: token, start: Self.ownStart)
      do {
        try VaultFileAccess.replace(Data(Self.formatOwner(owner).utf8), at: lockDir.appendingPathComponent(Self.ownerFile), options: [])
        return
      } catch {
        // An ownerless lock reads as stale after `ownerlessStaleSeconds`: never hold one.
        _ = SurfacedSyncFailure.optional("repo_lock.drop_ownerless", absentIfMissing: true, { try FileManager.default.removeItem(at: lockDir) })
        try? await Task.sleep(nanoseconds: Self.pollNanos) // best-effort: the wait ends when the task is cancelled
      }
    }
  }

  private func observe() -> Observed? {
    let manager = FileManager.default
    guard let made = (SurfacedSyncFailure.optional("repo_lock.stat", absentIfMissing: true, { try manager.attributesOfItem(atPath: lockDir.path) }))?[.modificationDate] as? Date else { return nil }
    let ownerPath = lockDir.appendingPathComponent(Self.ownerFile).path
    let text: String
    do {
      text = try String(contentsOfFile: ownerPath, encoding: .utf8)
    } catch {
      if VaultMissingFile.matches(error) { text = "" } else {
        SurfacedSyncFailure.log("repo_lock.read_owner", error)
        text = ""
      }
    }
    let heartbeatAge: TimeInterval?
    do {
      heartbeatAge = (try manager.attributesOfItem(atPath: ownerPath)[.modificationDate] as? Date).map { Date().timeIntervalSince($0) }
    } catch {
      if VaultMissingFile.matches(error) { heartbeatAge = nil } else {
        SurfacedSyncFailure.log("repo_lock.stat_owner", error)
        heartbeatAge = nil
      }
    }
    let owner = Self.parseOwner(text)
    // Consult the process table only once the heartbeat has lapsed.
    let lapsed = (heartbeatAge ?? .infinity) > Self.staleHeartbeatSeconds
    let alive = owner.map { !lapsed || Self.ownerAlive($0) } ?? false
    return Observed(
      text: text,
      stale: Self.isStale(ownerReadable: owner != nil, lockAge: Date().timeIntervalSince(made), heartbeatAge: heartbeatAge, ownerAlive: alive, ownerlessStale: timings.ownerlessStaleSeconds)
    )
  }

  /// Break a lock observed stale, if it still is: claim it exclusively (a sibling file, so the
  /// lock directory's age never changes), re-check the owner under the claim, rename the lock
  /// to a tombstone (atomic), re-check the tombstone, delete it. Returns whether the lock path
  /// may now be free.
  private func reclaim(_ observed: Observed, token: String) -> Bool {
    let claimPath = lockDir.path + Self.claimSuffix
    let claim: Bool
    do { claim = try VaultPathContainment.createExclusive(path: claimPath, mode: 0o644) } catch { return false }
    guard claim else {
      // Another waiter is reclaiming; a claim left by a dead reclaimer is cleared after a while.
      if let claimed = (SurfacedSyncFailure.optional("repo_lock.claim_stat", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: claimPath) }))?[.modificationDate] as? Date,
         Date().timeIntervalSince(claimed) > Self.claimStaleSeconds {
        unlink(claimPath)
      }
      return false
    }
    defer { unlink(claimPath) }
    timings.onReclaimClaimed?()
    guard let again = observe() else { return true }
    guard again.text == observed.text, again.stale else { return false }
    let tombstone = lockDir.path + Self.tombstoneSuffix + token
    guard VaultPathContainment.renameReplacing(from: lockDir.path, to: tombstone) else { return true }
    let tombstoned: String
    do {
      tombstoned = try String(contentsOfFile: tombstone + "/" + Self.ownerFile, encoding: .utf8)
    } catch {
      if VaultMissingFile.matches(error) { tombstoned = "" } else {
        SurfacedSyncFailure.log("repo_lock.read_tombstone", error)
        tombstoned = ""
      }
    }
    guard tombstoned == observed.text else {
      // Not the lock we saw stale (cannot happen under the claim): put it back.
      _ = VaultPathContainment.renameReplacing(from: tombstone, to: lockDir.path)
      return false
    }
    _ = SurfacedSyncFailure.optional("repo_lock.drop_tombstone", absentIfMissing: true, { try FileManager.default.removeItem(atPath: tombstone) })
    return true
  }

  /// Delete the lock only while its owner file still names `token`.
  private func release(token: String) {
    let text: String
    do {
      text = try String(contentsOf: lockDir.appendingPathComponent(Self.ownerFile), encoding: .utf8)
    } catch {
      if VaultMissingFile.matches(error) { text = "" } else {
        SurfacedSyncFailure.log("repo_lock.read_release", error)
        text = ""
      }
    }
    guard Self.parseOwner(text)?.token == token else { return }
    let tombstone = lockDir.path + Self.tombstoneSuffix + token
    guard VaultPathContainment.renameReplacing(from: lockDir.path, to: tombstone) else { return }
    _ = SurfacedSyncFailure.optional("repo_lock.drop_release", absentIfMissing: true, { try FileManager.default.removeItem(atPath: tombstone) })
  }
}
