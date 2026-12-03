/// The few socket calls `ChaosTcpProxy` makes, for BSD sockets and Winsock.

private let loopbackHost = "127.0.0.1"

#if os(Windows)
import Foundation
import WinSDK

typealias ChaosSocket = SOCKET

enum ChaosSockets {
  /// Winsock needs one start per process; the process end releases it.
  private static let started: Bool = {
    var data = WSADATA()
    return WSAStartup(0x0202, &data) == 0
  }()

  static func openStream() -> ChaosSocket? {
    guard started else { return nil }
    let value = socket(AF_INET, SOCK_STREAM, 0)
    return value == INVALID_SOCKET ? nil : value
  }

  /// Windows lets a second socket take a reused address, so a listener does not ask for it.
  static func allowAddressReuse(_: ChaosSocket) {}
  static func ignorePipeSignal(_: ChaosSocket) {}

  static func accepted(on listener: ChaosSocket) -> ChaosSocket? {
    let value = accept(listener, nil, nil)
    return value == INVALID_SOCKET ? nil : value
  }

  static func bindLoopback(_ socket: ChaosSocket, port: Int) -> Bool {
    var address = loopback(port: port)
    return withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(socket, $0, Int32(MemoryLayout<sockaddr_in>.size)) == 0 }
    }
  }

  static func connectLoopback(_ socket: ChaosSocket, port: Int) -> Bool {
    var address = loopback(port: port)
    return withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(socket, $0, Int32(MemoryLayout<sockaddr_in>.size)) == 0 }
    }
  }

  static func listenOn(_ socket: ChaosSocket) -> Bool { listen(socket, 16) == 0 }

  static func boundPort(_ socket: ChaosSocket) -> Int {
    var address = sockaddr_in()
    var length = Int32(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(socket, $0, &length) } }
    return Int(UInt16(bigEndian: address.sin_port))
  }

  /// Sends once; the count sent, or zero or less when the peer is gone.
  static func sendSome(_ socket: ChaosSocket, _ pointer: UnsafeRawPointer, _ count: Int) -> Int {
    Int(send(socket, pointer.assumingMemoryBound(to: CChar.self), Int32(count), 0))
  }

  static func receive(_ socket: ChaosSocket, into buffer: inout [UInt8]) -> Int {
    buffer.withUnsafeMutableBytes { raw in
      Int(recv(socket, raw.baseAddress?.assumingMemoryBound(to: CChar.self), Int32(raw.count), 0))
    }
  }

  /// True when nothing arrived within `milliseconds`.
  static func quiet(_ socket: ChaosSocket, milliseconds: Int32) -> Bool {
    var poller = WSAPOLLFD(fd: socket, events: Int16(POLLRDNORM), revents: 0)
    return WSAPoll(&poller, 1, milliseconds) == 0
  }

  static func cut(_ socket: ChaosSocket) { _ = shutdown(socket, SD_BOTH) }
  static func release(_ socket: ChaosSocket) { _ = closesocket(socket) }
  static func wait(milliseconds: Int) { Sleep(DWORD(milliseconds)) }
  static func lastError() -> (code: Int, text: String) {
    let code = Int(WSAGetLastError())
    return (code, "Winsock error \(code)")
  }

  private static func loopback(port: Int) -> sockaddr_in {
    var address = sockaddr_in()
    address.sin_family = ADDRESS_FAMILY(AF_INET)
    address.sin_port = UInt16(port).bigEndian
    _ = inet_pton(AF_INET, loopbackHost, &address.sin_addr)
    return address
  }
}

#else
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif
import Foundation

typealias ChaosSocket = Int32

enum ChaosSockets {
  #if canImport(Darwin)
  private static let streamSocket = SOCK_STREAM
  private static let sendFlags: Int32 = 0
  #else
  private static let streamSocket = Int32(SOCK_STREAM.rawValue)
  // Linux has no SO_NOSIGPIPE: each send says it itself.
  private static let sendFlags = Int32(MSG_NOSIGNAL)
  #endif

  static func openStream() -> ChaosSocket? {
    let fd = socket(AF_INET, streamSocket, 0)
    return fd >= 0 ? fd : nil
  }

  static func allowAddressReuse(_ fd: ChaosSocket) {
    var reuse: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
  }

  /// A send to a closed peer answers an error, not SIGPIPE.
  static func ignorePipeSignal(_ fd: ChaosSocket) {
    #if canImport(Darwin)
    var one: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    #endif
  }

  static func accepted(on listener: ChaosSocket) -> ChaosSocket? {
    let fd = accept(listener, nil, nil)
    return fd >= 0 ? fd : nil
  }

  static func bindLoopback(_ fd: ChaosSocket, port: Int) -> Bool {
    var address = loopback(port: port)
    return withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
    }
  }

  static func connectLoopback(_ fd: ChaosSocket, port: Int) -> Bool {
    var address = loopback(port: port)
    return withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
    }
  }

  static func listenOn(_ fd: ChaosSocket) -> Bool { listen(fd, 16) == 0 }

  static func boundPort(_ fd: ChaosSocket) -> Int {
    var address = sockaddr_in()
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
    return Int(UInt16(bigEndian: address.sin_port))
  }

  static func sendSome(_ fd: ChaosSocket, _ pointer: UnsafeRawPointer, _ count: Int) -> Int {
    #if canImport(Darwin)
    Darwin.send(fd, pointer, count, sendFlags)
    #else
    Glibc.send(fd, pointer, count, sendFlags)
    #endif
  }

  static func receive(_ fd: ChaosSocket, into buffer: inout [UInt8]) -> Int {
    buffer.withUnsafeMutableBytes { raw in recv(fd, raw.baseAddress, raw.count, 0) }
  }

  static func quiet(_ fd: ChaosSocket, milliseconds: Int32) -> Bool {
    var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
    return poll(&poller, 1, milliseconds) == 0
  }

  static func cut(_ fd: ChaosSocket) { _ = shutdown(fd, Int32(SHUT_RDWR)) }
  static func release(_ fd: ChaosSocket) { _ = close(fd) }
  static func wait(milliseconds: Int) { usleep(useconds_t(milliseconds * 1000)) }
  static func lastError() -> (code: Int, text: String) {
    let code = errno
    return (Int(code), String(cString: strerror(code)))
  }

  private static func loopback(port: Int) -> sockaddr_in {
    var address = sockaddr_in()
    #if canImport(Darwin)
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    #endif
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = in_port_t(UInt16(port).bigEndian)
    address.sin_addr = in_addr(s_addr: inet_addr(loopbackHost))
    return address
  }
}
#endif
