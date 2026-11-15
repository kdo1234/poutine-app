import Foundation
import PoutineSyncCore

/// The serving side of the LAN Ollama relay (decision 8): forwards a paired device's
/// authenticated request to this device's own Ollama on 127.0.0.1. The host is fixed, so
/// sharing never needs Ollama to listen on 0.0.0.0 or a LAN interface; the relay
/// (`LanTcpSyncTransport.ollamaRequest` / `serveOllamaRequest`) is the only way off this
/// device, and only for paired devices over sealed frames.
public struct LanOllamaLoopbackForwarder: LanOllamaForwarding {
  public static let loopbackHost = "127.0.0.1"
  public let port: UInt16
  /// A long generation answers late; the requester waits as long (`LanOllamaRelayPolicy`).
  private let timeout: TimeInterval

  public init(port: UInt16, timeout: TimeInterval = LanOllamaRelayPolicy.responseTimeoutSeconds) {
    self.port = port
    self.timeout = timeout
  }

  /// The loopback URL for `path` (an allowed `/api/...` route), or nil for anything else.
  public func url(for path: String) -> URL? {
    guard path.hasPrefix("/api/"), !path.contains("?"), !path.contains("#") else { return nil }
    var components = URLComponents()
    components.scheme = "http"
    components.host = Self.loopbackHost
    components.port = Int(port)
    components.path = path
    return components.url
  }

  /// The most bytes one streamed piece carries; a piece otherwise ends at each newline, so a
  /// streamed `/api/chat` reaches the requester line by line.
  public static let maxPieceBytes = 16 * 1024

  /// Streams the local reply: the status once its headers arrive, then the body piece by
  /// piece. Ending the body's iteration early cancels the local request.
  public func forward(method: String, path: String, body: Data) async throws -> LanOllamaReply {
    guard let url = url(for: path) else { throw URLError(.badURL) }
    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = method
    if method.uppercased() != "GET" {
      request.httpBody = body
      request.setValue("application/json", forHTTPHeaderField: "content-type")
    }
    let session = URLSession(configuration: .ephemeral)
    let bytes: URLSession.AsyncBytes
    let response: URLResponse
    do {
      (bytes, response) = try await session.bytes(for: request)
    } catch {
      session.invalidateAndCancel()
      throw error
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? LanOllamaRelayPolicy.unreachableStatus
    return LanOllamaReply(status: status, body: Self.pieces(of: bytes, session: session))
  }

  private static func pieces(of bytes: URLSession.AsyncBytes, session: URLSession) -> AsyncThrowingStream<Data, Error> {
    AsyncThrowingStream { continuation in
      let pump = Task {
        do {
          var piece = Data()
          for try await byte in bytes {
            piece.append(byte)
            if byte == 0x0A || piece.count >= maxPieceBytes {
              continuation.yield(piece)
              piece = Data()
            }
          }
          if !piece.isEmpty { continuation.yield(piece) }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
        session.finishTasksAndInvalidate()
      }
      continuation.onTermination = { termination in
        guard case .cancelled = termination else { return }
        pump.cancel()
        session.invalidateAndCancel()
      }
    }
  }
}
