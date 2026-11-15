import Darwin
import Foundation
import Network
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// Listener parameters for an in-process LAN test peer: the production TCP options, bound to
/// 127.0.0.1 only.
///
/// The production listener binds every interface (a dual-stack `*:port` socket), and BSD lets
/// another process bind the more specific `127.0.0.1:port` beside it with SO_REUSEADDR — then
/// every dial to `127.0.0.1:port` reaches that process instead. A parallel run of this package
/// did exactly that: `RemoteRelayPushRejectionTests` started
/// `git daemon --reuseaddr --listen=127.0.0.1 --port=<random 20000..<60000>`, which took the
/// port of a listener here when the numbers met; the daemon accepts and never answers a sync
/// frame, so the sync waited out `requestTimeoutSeconds` twice and failed "Timed out reaching
/// the sync peer". The daemon no longer asks for SO_REUSEADDR; any other loopback server that
/// does (one of another package's tests, a dev tool) still could. A listener bound to 127.0.0.1
/// itself makes that bind fail (EADDRINUSE).
func loopbackListenerParameters() -> NWParameters {
  let parameters = LanTcpSyncTransport.keepaliveTcpParameters()
  parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
  return parameters
}

/// Listens on 127.0.0.1:`port` with SO_REUSEADDR, as `git daemon --reuseaddr --listen=127.0.0.1`
/// would. Returns the socket (close it), or nil and the errno when the port can't be had.
func listenOnLoopbackReusingAddress(port: UInt16) -> (socket: Int32?, errno: Int32) {
  let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
  guard fd >= 0 else { return (nil, Darwin.errno) }
  var on: Int32 = 1
  _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, socklen_t(MemoryLayout<Int32>.size))
  var address = sockaddr_in()
  address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
  address.sin_family = sa_family_t(AF_INET)
  address.sin_port = port.bigEndian
  address.sin_addr.s_addr = inet_addr("127.0.0.1")
  let bound = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
  }
  guard bound == 0, Darwin.listen(fd, 1) == 0 else {
    let error = Darwin.errno
    Darwin.close(fd)
    return (nil, error)
  }
  return (fd, 0)
}
