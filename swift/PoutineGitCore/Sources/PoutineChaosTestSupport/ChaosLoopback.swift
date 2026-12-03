import Foundation

/// Raw loopback sockets for the chaos tests, so the tests themselves name no platform socket calls.
public enum ChaosLoopback {
  /// Sends `request` on a fresh connection to 127.0.0.1:`port` and reads until the server closes it or
  /// cuts it. Nil when it cannot connect, or when the connection stays open and quiet for 10 s.
  public static func exchange(_ request: Data, port: Int) -> Data? {
    guard let socket = ChaosSockets.openStream() else { return nil }
    defer { ChaosSockets.release(socket) }
    ChaosSockets.ignorePipeSignal(socket)
    guard ChaosSockets.connectLoopback(socket, port: port) else { return nil }
    let bytes = [UInt8](request)
    // A server may answer and close before it has read everything: the reply still counts.
    var sent = 0
    while sent < bytes.count {
      let count = bytes.withUnsafeBytes { raw in
        raw.baseAddress.map { ChaosSockets.sendSome(socket, $0 + sent, bytes.count - sent) } ?? 0
      }
      if count <= 0 { break }
      sent += count
    }
    var reply = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      if ChaosSockets.quiet(socket, milliseconds: 10_000) { return nil }
      let count = ChaosSockets.receive(socket, into: &buffer)
      if count <= 0 { return reply }
      reply.append(contentsOf: buffer[0 ..< count])
    }
  }

  /// A socket that stays this value's own until it is dropped: what a test opens after something else
  /// closed its sockets, to see that a second close does not take this one.
  public final class Bystander {
    private let socket: ChaosSocket

    public init?() {
      guard let socket = ChaosSockets.openStream() else { return nil }
      guard ChaosSockets.bindLoopback(socket, port: 0) else {
        ChaosSockets.release(socket)
        return nil
      }
      self.socket = socket
    }

    public var isOpen: Bool { ChaosSockets.boundPort(socket) != 0 }

    deinit { ChaosSockets.release(socket) }
  }
}
