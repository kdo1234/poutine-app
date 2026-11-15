import Darwin
import Foundation
import Synchronization

/// A loopback TCP proxy that injects network faults between two sync peers
/// (chaos tests). Point a peer at `port`; bytes go on to 127.0.0.1:`targetPort`.
/// Every chunk read from either side may, per the current `Faults` and a seeded
/// generator, be delayed, dropped with the connection (a reset), truncated (a
/// prefix, then the connection dies), corrupted (one byte flipped), swapped with
/// the next chunk (reordered), or — while partitioned — swallowed on a connection
/// that stays open (a black hole) with new connections refused. `heal()` clears
/// the faults and cuts every connection, so peers must redial.
/// Test support only: the relay chaos tests (PoutineGitCoreTests) and the LAN
/// helper chaos tests (mac/BluetoothSyncHelper) both depend on this
/// `PoutineChaosTestSupport` library; no app target links it.
public final class ChaosTcpProxy: Sendable {
  public struct Faults: Sendable, CustomStringConvertible {
    public var delayMs: ClosedRange<Int>?
    public var dropChance = 0.0
    public var truncateChance = 0.0
    public var corruptChance = 0.0
    public var reorderChance = 0.0
    public var partitioned = false

    public init(
      delayMs: ClosedRange<Int>? = nil,
      dropChance: Double = 0.0,
      truncateChance: Double = 0.0,
      corruptChance: Double = 0.0,
      reorderChance: Double = 0.0,
      partitioned: Bool = false
    ) {
      self.delayMs = delayMs
      self.dropChance = dropChance
      self.truncateChance = truncateChance
      self.corruptChance = corruptChance
      self.reorderChance = reorderChance
      self.partitioned = partitioned
    }

    public static let none = Faults()
    public var description: String {
      if partitioned { return "partitioned" }
      var parts: [String] = []
      if let delayMs { parts.append("delay \(delayMs.lowerBound)-\(delayMs.upperBound) ms") }
      if dropChance > 0 { parts.append("drop \(dropChance)") }
      if truncateChance > 0 { parts.append("truncate \(truncateChance)") }
      if corruptChance > 0 { parts.append("corrupt \(corruptChance)") }
      if reorderChance > 0 { parts.append("reorder \(reorderChance)") }
      return parts.isEmpty ? "clean" : parts.joined(separator: ", ")
    }
  }

  public struct Stats: Sendable {
    public var connections = 0
    public var refused = 0
    public var bytes = 0
    public var drops = 0
    public var truncations = 0
    public var corruptions = 0
    public var reorders = 0
    public var swallowedChunks = 0
  }

  public let port: Int
  private let targetPort: Int
  private let listener: Int32

  private struct State: Sendable {
    var faults = Faults.none
    var rng: UInt64
    var connections: [ObjectIdentifier: Connection] = [:]
    var stopped = false
    var counters = Stats()

    mutating func roll() -> Double {
      rng &+= 0x9E37_79B9_7F4A_7C15
      var z = rng
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return Double((z ^ (z >> 31)) >> 11) / Double(1 << 53)
    }
  }

  private let state: Mutex<State>

  public init(targetPort: Int, seed: UInt64) throws {
    self.targetPort = targetPort
    let rng = seed &+ 0x9E37_79B9_7F4A_7C15
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw POSIXError(.EIO) }
    var reuse: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
    var address = Self.loopback(port: 0)
    let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    guard bound == 0, listen(fd, 16) == 0 else { close(fd); throw POSIXError(.EADDRINUSE) }
    var actual = sockaddr_in()
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &actual) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
    listener = fd
    port = Int(UInt16(bigEndian: actual.sin_port))
    state = Mutex(State(rng: rng))
    Thread.detachNewThread { [self] in acceptLoop() }
  }

  deinit { stop() }

  public var stats: Stats { state.withLock { $0.counters } }

  public func set(_ next: Faults) {
    state.withLock { $0.faults = next }
  }

  /// Clear every fault and cut every open connection (they may be black-holed).
  public func heal() {
    let open = state.withLock { state -> [Connection] in
      state.faults = .none
      return Array(state.connections.values)
    }
    for connection in open { connection.cut() }
  }

  public func stop() {
    let open: [Connection] = state.withLock { state in
      guard !state.stopped else { return [] }
      state.stopped = true
      return Array(state.connections.values)
    }
    shutdown(listener, SHUT_RDWR)
    close(listener)
    for connection in open { connection.cut() }
  }

  /// One proxied connection. Sockets are only shut down while a pump may still use
  /// them, and closed once both pumps have finished (never a reused fd number).
  private final class Connection: Sendable {
    let client: Int32
    let upstream: Int32
    private let finishedPumps = Mutex(0)

    init(client: Int32, upstream: Int32) {
      self.client = client
      self.upstream = upstream
    }

    func cut() {
      shutdown(client, SHUT_RDWR)
      shutdown(upstream, SHUT_RDWR)
    }

    /// A pump is done; true when it was the last one (the caller forgets the connection).
    func pumpFinished() -> Bool {
      cut()
      let last = finishedPumps.withLock { count -> Bool in
        count += 1
        return count == 2
      }
      if last {
        close(client)
        close(upstream)
      }
      return last
    }
  }

  // MARK: - Internals

  private static func loopback(port: Int) -> sockaddr_in {
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = in_port_t(UInt16(port).bigEndian)
    address.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
    return address
  }

  /// splitmix64 under the lock: the seed decides which chunks get which fault.
  private func acceptLoop() {
    while true {
      let client = accept(listener, nil, nil)
      if client < 0 {
        if state.withLock({ $0.stopped }) { return }
        continue
      }
      var noSigPipe: Int32 = 1
      setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
      let refuse = state.withLock { state -> Bool in
        if state.stopped || state.faults.partitioned {
          state.counters.refused += 1
          return true
        }
        return false
      }
      if refuse { close(client); continue }
      let upstream = socket(AF_INET, SOCK_STREAM, 0)
      setsockopt(upstream, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
      var target = Self.loopback(port: targetPort)
      let connected = withUnsafePointer(to: &target) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(upstream, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
      if connected != 0 { close(client); close(upstream); continue }
      let connection = Connection(client: client, upstream: upstream)
      state.withLock { state in
        state.counters.connections += 1
        state.connections[ObjectIdentifier(connection)] = connection
      }
      Thread.detachNewThread { [self] in pump(connection, from: client, to: upstream) }
      Thread.detachNewThread { [self] in pump(connection, from: upstream, to: client) }
    }
  }

  private enum Action {
    case forward(Data)
    case hold(Data)
    case swallow
    case cut(prefix: Data?)
  }

  private func decide(_ chunk: Data) -> (Action, delayMs: Int) {
    state.withLock { state in
      let current = state.faults
      if current.partitioned {
        state.counters.swallowedChunks += 1
        return (.swallow, 0)
      }
      let delay = current.delayMs.map { $0.lowerBound + Int(state.roll() * Double($0.count)) } ?? 0
      if state.roll() < current.dropChance {
        state.counters.drops += 1
        return (.cut(prefix: nil), delay)
      }
      if state.roll() < current.truncateChance, chunk.count > 1 {
        state.counters.truncations += 1
        return (.cut(prefix: chunk.prefix(1 + Int(state.roll() * Double(chunk.count - 1)))), delay)
      }
      var data = chunk
      if state.roll() < current.corruptChance {
        state.counters.corruptions += 1
        let index = data.startIndex + Int(state.roll() * Double(data.count))
        data[index] ^= 0xFF
      }
      if state.roll() < current.reorderChance {
        state.counters.reorders += 1
        return (.hold(data), delay)
      }
      state.counters.bytes += data.count
      return (.forward(data), delay)
    }
  }

  private func finish(_ connection: Connection) {
    if connection.pumpFinished() {
      state.withLock { _ = $0.connections.removeValue(forKey: ObjectIdentifier(connection)) }
    }
  }

  private func send(_ data: Data, to fd: Int32) -> Bool {
    data.withUnsafeBytes { raw -> Bool in
      guard var pointer = raw.baseAddress else { return true }
      var left = raw.count
      while left > 0 {
        let sent = Darwin.send(fd, pointer, left, 0)
        if sent <= 0 { return false }
        pointer = pointer.advanced(by: sent)
        left -= sent
      }
      return true
    }
  }

  private func pump(_ connection: Connection, from source: Int32, to destination: Int32) {
    defer { finish(connection) }
    var buffer = [UInt8](repeating: 0, count: 16384)
    var held: Data?
    while true {
      // A held (reordered) chunk goes out after the next one, or after 50 ms of quiet.
      if held != nil {
        var poller = pollfd(fd: source, events: Int16(POLLIN), revents: 0)
        if poll(&poller, 1, 50) == 0, let late = held {
          held = nil
          guard send(late, to: destination) else { return }
          continue
        }
      }
      let count = recv(source, &buffer, buffer.count, 0)
      if count <= 0 {
        if let late = held { _ = send(late, to: destination) }
        return
      }
      let (action, delayMs) = decide(Data(buffer[0 ..< count]))
      if delayMs > 0 { usleep(useconds_t(delayMs * 1000)) }
      switch action {
      case .swallow:
        continue
      case .cut(let prefix):
        if let prefix { _ = send(prefix, to: destination) }
        return
      case .hold(let data):
        if let earlier = held, !send(earlier, to: destination) { return }
        held = data
      case .forward(let data):
        guard send(data, to: destination) else { return }
        if let late = held {
          held = nil
          guard send(late, to: destination) else { return }
        }
      }
    }
  }
}
