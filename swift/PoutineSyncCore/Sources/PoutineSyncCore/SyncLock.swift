import Foundation
#if os(Windows)
import WinSDK
#endif

public struct SyncLockRecord: Codable, Sendable, Equatable {
  public var acquiredAt: Date
  /// When the holder last proved it was alive. The file's modification time is the live
  /// heartbeat (the holder touches it); a read reports the later of the two.
  public var heartbeatAt: Date
  public var deviceId: String
  public var processId: Int32
  /// The holder process's start time (unix seconds), so a pid the system reused for another
  /// process is not taken for the holder. nil when the platform can't tell.
  public var processStart: Int?
  /// Fresh per acquisition: only the manager that wrote it may release the lock.
  public var token: String

  public init(deviceId: String, token: String = UUID().uuidString) {
    acquiredAt = Date()
    heartbeatAt = Date()
    self.deviceId = deviceId
    processId = ProcessInfo.processInfo.processIdentifier
    processStart = Self.ownProcessStart
    self.token = token
  }

  /// The kernel's start time of `pid` in unix seconds, or nil when it can't be read (no such
  /// process, or a sandbox that hides other processes).
  public static func processStartSeconds(_ pid: Int32) -> Int? {
    #if canImport(Darwin)
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0, size > 0, info.kp_proc.p_pid == pid else { return nil }
    return Int(info.kp_proc.p_un.__p_starttime.tv_sec)
    #elseif os(Windows)
    return windowsProcessStartSeconds(pid)
    #else
    return nil
    #endif
  }

  static let ownProcessStart = processStartSeconds(ProcessInfo.processInfo.processIdentifier)
}

/// Put a lock we renamed aside back on `lockPath`. When that path already has a lock, this
/// one is dropped. When the put-back itself fails and the path is empty, the tombstone stays:
/// it is the only copy of the holder's lock (SYNC-3).
func restoreDisplacedLock(tombstone: String, lockPath: String) {
  #if os(Windows)
  // CreateHardLinkW is link(2): the new name is the lock path, the existing file is the tombstone.
  switch windowsHardLink(existing: tombstone, newLink: lockPath) {
  case .created, .exists:
    unlink(tombstone)
    return
  case .failed:
    break
  }
  if VaultPathContainment.renameReplacing(from: tombstone, to: lockPath) { return }
  // A failed put-back keeps the tombstone unless the lock path already has a file (EEXIST).
  if windowsPathExists(lockPath) { unlink(tombstone) }
  #else
  if link(tombstone, lockPath) == 0 || errno == EEXIST {
    unlink(tombstone)
    return
  }
  if VaultPathContainment.renameReplacing(from: tombstone, to: lockPath) { return }
  if errno == EEXIST { unlink(tombstone) }
  #endif
}

/// File-backed mutex for vault sync operations (`.poutine/sync/lock.json`, device-local).
/// Prevents concurrent syncs from the same or different processes (SYNC-3):
///
/// - Acquire creates the file exclusively (`O_CREAT | O_EXCL`), so of any number of managers
///   racing for it exactly one wins; `SyncCoordinator` builds a new manager per sync.
/// - A lock is stale only when its holder is gone: its pid is dead, or now runs a process
///   that started at another time. A live holder is never reclaimed on a timer, however long
///   its heartbeat has lapsed (an iOS app suspended mid-sync). Only when the platform can't
///   tell whether the holder lives does a heartbeat older than `staleThreshold` count. A
///   file that can't be read is a holder between creating and writing it while young, and
///   crash residue once older than `ownerlessStaleThreshold` (SYNC-4).
/// - Reclaim takes an exclusive claim file beside the lock, re-checks the lock under it,
///   renames it to a tombstone and checks the tombstone is the lock it saw stale.
/// - Release removes the lock only while it still carries this manager's token.
public actor SyncLockManager {
  private let lockURL: URL
  private let heartbeatInterval: TimeInterval
  private let staleThreshold: TimeInterval
  private let ownerlessStaleThreshold: TimeInterval
  private let claimStaleThreshold: TimeInterval = 5
  private var heartbeatTask: Task<Void, Never>?
  private var heldToken: String?
  private let encoder: JSONEncoder
  private let decoder: JSONDecoder

  public init(
    repoPath: URL, heartbeatInterval: TimeInterval = 5, staleThreshold: TimeInterval = 30, ownerlessStaleThreshold: TimeInterval = 5
  ) {
    lockURL = repoPath.appendingPathComponent(".poutine/sync/lock.json")
    self.heartbeatInterval = heartbeatInterval
    self.staleThreshold = staleThreshold
    self.ownerlessStaleThreshold = ownerlessStaleThreshold
    encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    decoder = JSONDecoder()
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
  }

  public enum AcquireResult: Sendable {
    case acquired
    /// Held by a live holder; nil while its record can't be read yet (it is being written).
    case alreadyLocked(SyncLockRecord?)
    case staleLockRecovered
  }

  public func acquire(deviceId: String) throws -> AcquireResult {
    try VaultRuntimeFolder.createDirectory(lockURL.deletingLastPathComponent())
    var recoveredStaleLock = false
    // Each pass either creates the lock, reports its live holder, or breaks a stale lock and
    // tries again; a reclaim race lost to another waiter ends as `alreadyLocked`.
    for _ in 0 ..< 4 {
      let record = SyncLockRecord(deviceId: deviceId)
      if try create(record) {
        heldToken = record.token
        startHeartbeat()
        return recoveredStaleLock ? .staleLockRecovered : .acquired
      }
      guard let observed = observe() else { continue } // released meanwhile: try again
      guard observed.stale else { return .alreadyLocked(observed.record) }
      if reclaim(observed) { recoveredStaleLock = true }
    }
    return .alreadyLocked(observe()?.record)
  }

  /// Release the lock if this manager holds it; a lock another sync holds is left alone.
  public func release() {
    heartbeatTask?.cancel()
    heartbeatTask = nil
    guard let token = heldToken else { return }
    heldToken = nil
    guard readRecord(at: lockURL)?.token == token else { return }
    let tombstone = URL(fileURLWithPath: lockURL.path + ".tombstone-" + token)
    guard VaultPathContainment.renameReplacing(from: lockURL.path, to: tombstone.path) else { return }
    if readRecord(at: tombstone)?.token != token {
      // Not ours after all (taken over between the check and the rename): put it back.
      // A failed put-back must not delete the only copy of that holder's lock.
      restoreDisplacedLock(tombstone: tombstone.path, lockPath: lockURL.path)
    } else {
      unlink(tombstone.path)
    }
  }

  /// A lock file is there and its holder is gone (sync health).
  public func isStale() -> Bool {
    observe()?.stale ?? false
  }

  /// A live holder has the lock: a sync is running for this vault (a restore refuses then).
  public func isHeldByLiveOwner() -> Bool {
    guard let observed = observe() else { return false }
    return !observed.stale
  }

  /// A live holder in another process has the lock (SYNC-3). A lock still being written counts:
  /// its holder is not known yet, so it is not taken for this process's own.
  public func isHeldByOtherProcess() -> Bool {
    guard let observed = observe(), !observed.stale else { return false }
    guard let record = observed.record else { return true }
    return record.processId != ProcessInfo.processInfo.processIdentifier
  }

  // MARK: - Protocol

  private struct Observed {
    var data: Data
    var record: SyncLockRecord?
    var stale: Bool
  }

  /// Create the lock file exclusively with `record`. false: it already exists.
  private func create(_ record: SyncLockRecord) throws -> Bool {
    let data = try encoder.encode(record)
    return try VaultPathContainment.createExclusive(path: lockURL.path, data: data, mode: 0o644)
  }

  private func observe() -> Observed? {
    guard let data = SurfacedSyncFailure.optional("sync.sync_lock.observe_7060", absentIfMissing: true, { try Data(contentsOf: lockURL) }),
          let modified = (SurfacedSyncFailure.optional("sync.sync_lock.observe_7118", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: lockURL.path) }))?[.modificationDate] as? Date else {
      return nil
    }
    guard var record = SurfacedSyncFailure.optional("sync.sync_lock.observe_7265", { try decoder.decode(SyncLockRecord.self, from: data) }) else {
      return Observed(data: data, record: nil, stale: Date().timeIntervalSince(modified) > ownerlessStaleThreshold)
    }
    record.heartbeatAt = max(record.heartbeatAt, modified)
    return Observed(data: data, record: record, stale: isStale(record))
  }

  private func readRecord(at url: URL) -> SyncLockRecord? {
    guard let data = SurfacedSyncFailure.optional("sync.sync_lock.read_record_7648", absentIfMissing: true, { try Data(contentsOf: url) }) else { return nil }
    return SurfacedSyncFailure.optional("sync.sync_lock.record_undecodable", { try decoder.decode(SyncLockRecord.self, from: data) })
  }

  private func isStale(_ record: SyncLockRecord) -> Bool {
    switch Self.holderAlive(record) {
    case .some(let alive): return !alive
    // Can't tell (another process in a sandbox that hides it): fall back to the heartbeat.
    case .none: return Date().timeIntervalSince(record.heartbeatAt) > staleThreshold
    }
  }

  /// Whether the holder process still runs; nil when the platform can't tell. The lock file
  /// is device-local (`.poutine` is never synced), so its pid is a process on THIS machine.
  static func holderAlive(_ record: SyncLockRecord) -> Bool? {
    let pid = record.processId
    guard pid > 0 else { return false }
    let ownPid = ProcessInfo.processInfo.processIdentifier
    if pid == ownPid {
      // This process, or an earlier one that had the same pid (a relaunch after a reboot).
      guard let recorded = record.processStart, let own = SyncLockRecord.ownProcessStart else { return true }
      return abs(recorded - own) <= 1
    }
    #if os(Windows)
    // OpenProcess is kill(pid, 0): access denied means alive; a missing process means gone.
    guard windowsProcessIsRunning(pid) else { return false }
    #else
    // kill(pid, 0): 0 ⇒ alive; EPERM ⇒ alive (another user's); ESRCH ⇒ gone.
    if kill(pid, 0) != 0, errno == ESRCH { return false }
    #endif
    guard let recorded = record.processStart, let actual = SyncLockRecord.processStartSeconds(pid) else { return nil }
    return abs(recorded - actual) <= 1
  }

  /// Break a lock observed stale, if it still is. Returns whether the lock path may be free.
  private func reclaim(_ observed: Observed) -> Bool {
    let claimPath = lockURL.path + ".reclaim"
    let claim: Bool
    do { claim = try VaultPathContainment.createExclusive(path: claimPath, mode: 0o644) } catch { return false }
    guard claim else {
      // Another waiter is reclaiming; a claim a dead reclaimer left is cleared after a while.
      if let claimed = (SurfacedSyncFailure.optional("sync.sync_lock.reclaim_9487", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: claimPath) }))?[.modificationDate] as? Date,
         Date().timeIntervalSince(claimed) > claimStaleThreshold {
        unlink(claimPath)
      }
      return false
    }
    defer { unlink(claimPath) }
    guard let again = observe() else { return true }
    guard again.data == observed.data, again.stale else { return false }
    let tombstone = lockURL.path + ".tombstone-" + UUID().uuidString
    guard VaultPathContainment.renameReplacing(from: lockURL.path, to: tombstone) else { return true }
    guard (SurfacedSyncFailure.optional("sync.sync_lock.reclaim_10046", absentIfMissing: true, { try Data(contentsOf: URL(fileURLWithPath: tombstone)) })) == observed.data else {
      // Not the lock seen stale (a holder released and another took it in between): put it
      // back unless a newer one is already there. A failed put-back keeps the tombstone.
      restoreDisplacedLock(tombstone: tombstone, lockPath: lockURL.path)
      return false
    }
    unlink(tombstone)
    return true
  }

  /// Touch the lock file's modification time while held. Touching never creates the file, so
  /// a released or reclaimed lock is never brought back.
  private func startHeartbeat() {
    heartbeatTask?.cancel()
    let path = lockURL.path
    let interval = heartbeatInterval
    // isolation: detached, as the beat lasts from acquire to release, past the call that started it (no task to be a child of).
    heartbeatTask = Task.detached(priority: .utility) {
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
        guard !Task.isCancelled else { break }
        SurfacedSyncFailure.optional("sync.sync_lock.start_heartbeat_11077", { try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: path) })
      }
    }
  }
}

#if os(Windows)
private enum WindowsHardLinkResult {
  case created
  case exists
  case failed
}

private func windowsHardLink(existing: String, newLink: String) -> WindowsHardLinkResult {
  let created = existing.withCString(encodedAs: UTF16.self) { existingPtr in
    newLink.withCString(encodedAs: UTF16.self) { newPtr in
      CreateHardLinkW(newPtr, existingPtr, nil)
    }
  }
  if created { return .created }
  if GetLastError() == DWORD(ERROR_ALREADY_EXISTS) { return .exists }
  return .failed
}

private func windowsPathExists(_ path: String) -> Bool {
  let attributes = path.withCString(encodedAs: UTF16.self) { GetFileAttributesW($0) }
  return attributes != INVALID_FILE_ATTRIBUTES
}

private func windowsProcessHandle(_ pid: Int32) -> UnsafeMutableRawPointer? {
  guard pid > 0 else { return nil }
  return OpenProcess(DWORD(PROCESS_QUERY_LIMITED_INFORMATION), false, DWORD(UInt32(bitPattern: pid)))
}

private func windowsProcessIsRunning(_ pid: Int32) -> Bool {
  guard let handle = windowsProcessHandle(pid) else {
    return GetLastError() == DWORD(ERROR_ACCESS_DENIED)
  }
  defer { _ = CloseHandle(handle) }
  var code: DWORD = 0
  guard GetExitCodeProcess(handle, &code) else { return true }
  return code == DWORD(STILL_ACTIVE)
}

private func windowsProcessStartSeconds(_ pid: Int32) -> Int? {
  guard let handle = windowsProcessHandle(pid) else { return nil }
  defer { _ = CloseHandle(handle) }
  var created = FILETIME()
  var exited = FILETIME()
  var kernel = FILETIME()
  var user = FILETIME()
  guard GetProcessTimes(handle, &created, &exited, &kernel, &user) else { return nil }
  let ticks = (UInt64(created.dwHighDateTime) << 32) | UInt64(created.dwLowDateTime)
  let epoch = UInt64(11_644_473_600) * 10_000_000
  guard ticks > epoch else { return nil }
  return Int((ticks - epoch) / 10_000_000)
}
#endif
