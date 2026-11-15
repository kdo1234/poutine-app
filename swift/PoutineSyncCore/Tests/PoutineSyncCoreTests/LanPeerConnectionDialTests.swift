import Foundation
import Network
import Synchronization
import Testing
@testable import PoutineLanApple

/// A dial that goes `.waiting(EADDRINUSE)` restarts itself once its local port frees, on either
/// wait clock (FLAKE-Y3). Under load a loopback dial got EADDRINUSE on a local port whose 4-tuple
/// was still in TIME_WAIT; NWConnection never left `.waiting` by itself, so `.wall` sat out the
/// 10 s dial and `.eventsOnly` failed the dial at once.
private final class DialRecord: Sendable {
  private let lines = Mutex<[String]>([])
  func add(_ line: String) { lines.withLock { $0.append(line) } }
  var all: [String] { lines.withLock { $0 } }
}

private func readyListener(_ parameters: NWParameters, on queue: DispatchQueue,
                           accept: @escaping @Sendable (NWConnection) -> Void) async throws -> NWListener {
  let listener = try NWListener(using: parameters)
  listener.newConnectionHandler = accept
  try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
    let once = DialRecord()
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready: if once.all.isEmpty { once.add("ready"); continuation.resume() }
      case .failed(let error): if once.all.isEmpty { once.add("failed"); continuation.resume(throwing: error) }
      default: break
      }
    }
    listener.start(queue: queue)
  }
  return listener
}

private func loopbackParameters(port: NWEndpoint.Port = .any) -> NWParameters {
  let parameters = NWParameters.tcp
  parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
  return parameters
}

@Test(arguments: ["wall", "eventsOnly"])
func aDialWhoseLocalPortIsInUseConnectsOnceThePortFrees(clock: String) async throws {
  let queue = DispatchQueue(label: "lan-dial-eaddrinuse")
  let peer = try await readyListener(loopbackParameters(), on: queue) { $0.start(queue: queue) }
  // The blocker holds the dial's local port, so the dial goes `.waiting(POSIX 48 EADDRINUSE)`.
  let blocker = try await readyListener(loopbackParameters(), on: queue) { $0.cancel() }
  defer { peer.cancel() }
  let nw = NWConnection(host: "127.0.0.1", port: try #require(peer.port), using: loopbackParameters(port: try #require(blocker.port)))
  let connection = LanPeerConnection(connection: nw, maxFrameBytes: 4096, queue: queue)
  connection.waitClock = clock == "wall" ? .wall : .eventsOnly()
  let record = DialRecord()
  connection.onDiagnostic = { line in
    record.add(line)
    // The port frees after the dial first waits on it (diagnostics run on `queue`).
    if line.contains("dial waiting — posix 48") { blocker.cancel() }
  }
  try await connection.start(connectTimeout: 10)
  connection.close()
  #expect(record.all.contains { $0.contains("dial waiting — posix 48") }, "the dial never hit EADDRINUSE: \(record.all)")
  #expect(record.all.contains { $0.contains("dial ready") })
}

@Test func onlyABusyLocalAddressRestartsADialAndItsBackoffEndsAtOneSecond() {
  #expect(LanPeerConnection.localAddressRestartDelay(after: .posix(.ECONNREFUSED), restarts: 0) == nil)
  #expect(LanPeerConnection.localAddressRestartDelay(after: .posix(.ENETUNREACH), restarts: 0) == nil)
  for code in [POSIXErrorCode.EADDRINUSE, .EADDRNOTAVAIL] {
    let delays = (0..<8).map { LanPeerConnection.localAddressRestartDelay(after: .posix(code), restarts: $0) }
    #expect(delays == [0, 0.05, 0.1, 0.2, 0.4, 0.8, 1, 1])
  }
}
