import Foundation
#if os(Windows)
import WinSDK
#endif

/// Wake-on-LAN (L2): an iPhone wakes a sleeping Ethernet Mac with a magic packet.
public enum WakeOnLan {
  /// `aa:bb:cc:dd:ee:ff` for a well-formed unicast, non-zero MAC (`:` or `-`
  /// separated, any case); nil otherwise.
  public static func normalizedMAC(_ raw: String) -> String? {
    guard let bytes = macBytes(raw) else { return nil }
    return bytes.map { String(format: "%02x", $0) }.joined(separator: ":")
  }

  static func macBytes(_ raw: String) -> [UInt8]? {
    let parts = raw.trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0 == ":" || $0 == "-" })
    guard parts.count == 6 else { return nil }
    var bytes: [UInt8] = []
    for part in parts {
      guard part.count == 2, let byte = UInt8(part, radix: 16) else { return nil }
      bytes.append(byte)
    }
    // All-zero, broadcast and multicast (group bit set) addresses can't be a NIC.
    guard bytes.contains(where: { $0 != 0 }), bytes[0] & 0x01 == 0 else { return nil }
    return bytes
  }
}

extension WakeOnLan {
  /// The Wake-on-LAN magic packet: 6 × 0xFF, then the target MAC 16 times (102 bytes).
  public static func magicPacket(mac: String) -> Data? {
    guard let bytes = macBytes(mac) else { return nil }
    var packet = Data(repeating: 0xFF, count: 6)
    for _ in 0..<16 { packet.append(contentsOf: bytes) }
    return packet
  }
}

public enum WakeOnLanError: Error, LocalizedError, Equatable {
  case socket(Int32)
  case badHost(String)
  case send(Int32)

  public var errorDescription: String? {
    switch self {
    case .socket(let code): "Couldn't open a UDP socket (\(String(cString: strerror(code))))."
    case .badHost(let host): "Not an IPv4 address: \(host)."
    case .send(let code): "Couldn't send the wake packet (\(String(cString: strerror(code))))."
    }
  }
}

/// Sends a magic packet as one UDP datagram per port. Production sends to the LAN
/// broadcast address (ports 9 and 7, the usual Wake-on-LAN ports); tests send to a
/// loopback socket. On iOS, broadcasting needs the multicast networking entitlement.
public struct WakeOnLanUDPSender: Sendable {
  public let host: String
  public let ports: [UInt16]

  public init(host: String = "255.255.255.255", ports: [UInt16] = [9, 7]) {
    self.host = host
    self.ports = ports
  }

  public func send(_ packet: Data) throws {
    #if os(Windows)
    guard winsockReady == 0 else { throw WakeOnLanError.socket(winsockReady) }
    let fd = socket(AF_INET, SOCK_DGRAM, Int32(IPPROTO_UDP.rawValue))
    guard fd != INVALID_SOCKET else { throw WakeOnLanError.socket(WSAGetLastError()) }
    defer { _ = closesocket(fd) }
    var enable: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &enable, Int32(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    address.sin_family = ADDRESS_FAMILY(AF_INET)
    guard host.withCString({ inet_pton(AF_INET, $0, &address.sin_addr) }) == 1 else {
      throw WakeOnLanError.badHost(host)
    }
    for port in ports {
      address.sin_port = port.bigEndian
      let sent = packet.withUnsafeBytes { buffer in
        withUnsafePointer(to: &address) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            sendto(fd, buffer.baseAddress, Int32(buffer.count), 0, $0, Int32(MemoryLayout<sockaddr_in>.size))
          }
        }
      }
      guard sent == Int32(packet.count) else { throw WakeOnLanError.send(WSAGetLastError()) }
    }
    #else
    #if os(Linux)
    // Glibc: the socket type is an enum, the protocol is Int, and sockaddr_in has no sin_len.
    let fd = socket(AF_INET, Int32(SOCK_DGRAM.rawValue), Int32(IPPROTO_UDP))
    #else
    let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
    #endif
    guard fd >= 0 else { throw WakeOnLanError.socket(errno) }
    defer { close(fd) }
    var enable: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &enable, socklen_t(MemoryLayout<Int32>.size))
    var address = sockaddr_in()
    #if !os(Linux)
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    #endif
    address.sin_family = sa_family_t(AF_INET)
    guard inet_pton(AF_INET, host, &address.sin_addr) == 1 else { throw WakeOnLanError.badHost(host) }
    for port in ports {
      address.sin_port = port.bigEndian
      let sent = packet.withUnsafeBytes { buffer in
        withUnsafePointer(to: &address) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            sendto(fd, buffer.baseAddress, buffer.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
          }
        }
      }
      guard sent == packet.count else { throw WakeOnLanError.send(errno) }
    }
    #endif
  }
}

public enum WakeOnLanOutcome: Equatable, Sendable {
  /// The peer became reachable this many seconds after the first packet.
  case reachable(after: TimeInterval)
  case timedOut
  case noEthernetAddress
  case sendFailed(String)
}

/// "The Mac isn't reachable": send magic packets to each of its Ethernet MACs, then
/// keep re-querying discovery for ~20 s (re-sending every 5 s) until the peer answers.
public struct WakeOnLanWaker {
  let send: (Data) throws -> Void
  let isReachable: () -> Bool
  let rediscover: () -> Void
  let now: () -> TimeInterval
  let sleep: (TimeInterval) async -> Void
  let timeout: TimeInterval
  let resendInterval: TimeInterval
  let pollInterval: TimeInterval

  public init(
    send: @escaping (Data) throws -> Void,
    isReachable: @escaping () -> Bool,
    rediscover: @escaping () -> Void,
    now: @escaping () -> TimeInterval = { Date().timeIntervalSinceReferenceDate },
    sleep: @escaping (TimeInterval) async -> Void = { try? await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }, // best-effort: a cancelled wait ends the pause
    timeout: TimeInterval = 20,
    resendInterval: TimeInterval = 5,
    pollInterval: TimeInterval = 0.5
  ) {
    self.send = send
    self.isReachable = isReachable
    self.rediscover = rediscover
    self.now = now
    self.sleep = sleep
    self.timeout = timeout
    self.resendInterval = resendInterval
    self.pollInterval = pollInterval
  }

  public func wake(macs: [String]) async -> WakeOnLanOutcome {
    let packets = macs.compactMap(WakeOnLan.magicPacket(mac:))
    guard !packets.isEmpty else { return .noEthernetAddress }
    let start = now()
    var lastSend: TimeInterval?
    var lastRediscover: TimeInterval = 0
    while !Task.isCancelled {
      let elapsed = now() - start
      if isReachable() { return .reachable(after: elapsed) }
      if elapsed >= timeout { return .timedOut }
      if lastSend.map({ elapsed - $0 >= resendInterval }) ?? true {
        var failure: Error?
        var delivered = false
        for packet in packets {
          do { try send(packet); delivered = true } catch { failure = error }
        }
        if !delivered, let failure, lastSend == nil {
          return .sendFailed((failure as? LocalizedError)?.errorDescription ?? failure.localizedDescription)
        }
        lastSend = elapsed
        lastRediscover = elapsed
        rediscover()
      } else if elapsed - lastRediscover >= 2 {
        lastRediscover = elapsed
        rediscover()
      }
      await sleep(pollInterval)
    }
    return .timedOut
  }
}

#if os(Windows)
private let winsockReady: Int32 = {
  var data = WSADATA()
  return WSAStartup(WORD(0x0202), &data)
}()
#endif
