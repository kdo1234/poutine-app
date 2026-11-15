import Darwin

// NOTE_TRACK has been ENOTSUP since macOS 10.5, and a NOTE_FORK event does not
// carry the child pid. The tracker lists children when a fork note arrives and
// remembers each process's unique id. `p_puniqueid` stays the spawning parent's
// id across setsid and reparenting, so a grandchild is still found after the
// intermediate exits. Flavor 17 is the private-but-stable proc_uniqidentifierinfo.
private let procPidUniqueIdentifierInfo: Int32 = 17

/// Processes descended from `root`, including ones that left the process group.
public final class DescendantTracker {
  public let root: pid_t
  private var queue: Int32 = -1
  private var watched: Set<pid_t> = []
  private var identities: [pid_t: UInt64] = [:]
  private var parentIds: Set<UInt64> = []

  public init(root: pid_t) {
    self.root = root
  }

  deinit {
    if queue >= 0 { close(queue) }
  }

  /// Register `NOTE_FORK | NOTE_EXIT` on the root. `NOTE_TRACK` is not registered.
  public func arm() {
    if let identity = spawnIdentity(root) {
      identities[root] = identity.unique
      parentIds.insert(identity.unique)
    } else {
      identities[root] = 0
    }
    let descriptor = kqueue()
    guard descriptor >= 0 else { return }
    queue = descriptor
    watch(root)
  }

  /// Block until a fork or exit note, or until `timeoutMicroseconds` elapses.
  public func waitAndScan(timeoutMicroseconds: UInt32) {
    guard queue >= 0 else {
      usleep(timeoutMicroseconds)
      scan()
      return
    }
    var timeout = timespec(
      tv_sec: Int(timeoutMicroseconds / 1_000_000),
      tv_nsec: Int(timeoutMicroseconds % 1_000_000) * 1000
    )
    var events = Array(repeating: Darwin.kevent(), count: 32)
    let count = kevent(queue, nil, 0, &events, 32, &timeout)
    if count > 0 { scan() }
  }

  public func scan() {
    for _ in 0 ..< 4 {
      let before = identities.count
      for pid in Array(identities.keys) {
        for child in childPids(pid) {
          remember(child, direct: true)
        }
      }
      if identities.count == before { break }
    }
    for _ in 0 ..< 8 {
      var added = false
      for pid in allPids() where remember(pid, direct: false) {
        added = true
      }
      if !added { break }
    }
  }

  /// SIGSTOP recorded processes and rescan so a last fork cannot exit unreaped.
  public func prepareForKill() -> [pid_t] {
    for _ in 0 ..< 6 {
      let before = identities.count
      for pid in Array(identities.keys) {
        guard pid > 1, pid != Darwin.getpid(), sameProcess(pid) else { continue }
        _ = kill(pid, SIGSTOP)
      }
      scan()
      if identities.count == before { break }
    }
    return identities.keys.filter { $0 != root && $0 > 1 && sameProcess($0) }
  }

  public func knownPids() -> [pid_t] {
    Array(identities.keys)
  }

  /// SIGKILL verifies the unique id, stops the tree, and signals every recorded pid.
  public func signalAll(_ signal: Int32) {
    let pids = signal == SIGKILL ? prepareForKill() : identities.keys.filter { sameProcess($0) }
    _ = kill(-root, signal)
    for pid in pids where pid != root && pid > 1 {
      _ = kill(pid, signal)
    }
  }

  private func watch(_ pid: pid_t) {
    guard queue >= 0, pid > 0, watched.insert(pid).inserted else { return }
    var event = Darwin.kevent()
    event.ident = UInt(pid)
    event.filter = Int16(EVFILT_PROC)
    event.flags = UInt16(EV_ADD | EV_ENABLE)
    event.fflags = UInt32(bitPattern: NOTE_FORK) | UInt32(NOTE_EXIT)
    if kevent(queue, &event, 1, nil, 0, nil) < 0 {
      watched.remove(pid)
    }
  }

  @discardableResult
  private func remember(_ pid: pid_t, direct: Bool) -> Bool {
    if pid <= 1 || pid == root || pid == Darwin.getpid() || identities[pid] != nil { return false }
    guard let identity = spawnIdentity(pid) else {
      if !direct { return false }
      identities[pid] = 0
      watch(pid)
      return true
    }
    if !direct, !parentIds.contains(identity.parent) { return false }
    identities[pid] = identity.unique
    if identity.unique != 0 { parentIds.insert(identity.unique) }
    watch(pid)
    return true
  }

  private func sameProcess(_ pid: pid_t) -> Bool {
    guard let expected = identities[pid], let identity = spawnIdentity(pid) else { return false }
    if expected == 0 { return true }
    return identity.unique == expected
  }
}

private func childPids(_ pid: pid_t) -> [pid_t] {
  guard pid > 0 else { return [] }
  var buffer = [pid_t](repeating: 0, count: 256)
  let count = proc_listchildpids(pid, &buffer, Int32(buffer.count * MemoryLayout<pid_t>.size))
  guard count > 0 else { return [] }
  return buffer.prefix(min(Int(count), buffer.count)).filter { $0 > 0 }
}

private func allPids() -> [pid_t] {
  let available = proc_listallpids(nil, 0)
  guard available > 0 else { return [] }
  let capacity = Int(available) + 64
  var buffer = [pid_t](repeating: 0, count: capacity)
  let count = proc_listallpids(&buffer, Int32(capacity * MemoryLayout<pid_t>.size))
  guard count > 0 else { return [] }
  return buffer.prefix(min(Int(count), capacity)).filter { $0 > 0 }
}

/// Bytes 16 and 24 of `proc_uniqidentifierinfo` are stable across the 56-byte layouts.
private func spawnIdentity(_ pid: pid_t) -> (unique: UInt64, parent: UInt64)? {
  guard pid > 0 else { return nil }
  var buffer = [UInt8](repeating: 0, count: 128)
  let written = buffer.withUnsafeMutableBytes { raw in
    proc_pidinfo(pid, procPidUniqueIdentifierInfo, 1, raw.baseAddress, Int32(raw.count))
  }
  guard written >= 32 else { return nil }
  let unique = buffer.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 16, as: UInt64.self) }
  let parent = buffer.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 24, as: UInt64.self) }
  guard unique != 0 else { return nil }
  return (unique, parent)
}
