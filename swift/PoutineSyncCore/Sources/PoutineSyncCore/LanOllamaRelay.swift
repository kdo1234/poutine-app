import Foundation

/// Secured LAN Ollama (decision 8): a paired iPhone/iPad uses the Mac's local Ollama
/// through the LAN sync link, never through an open Ollama port.
///
/// - Ollama stays bound to 127.0.0.1 on the Mac. Nothing binds 0.0.0.0 or a LAN
///   interface for it; the only listener is the sync transport's, whose every non-pairing
///   frame is sealed under the per-pair keys (`LanFrameSecurity`), so an unpaired device
///   cannot open a session at all.
/// - The serving side takes the requester from the frame cipher (the per-pair key it sealed
///   under), checks it is paired, and records the request's fresh nonce (the transport's
///   nonce store), so a recorded request cannot be replayed on a new connection.
/// - The serving device answers only while its owner turned sharing on
///   (`LanTcpSyncTransport.ollamaForwarder`), and only the routes in
///   `LanOllamaRelayPolicy.allowedRoutes` (inference and listing, never pull/delete/create).
public enum LanOllamaRelayPolicy {
  /// `METHOD /path` pairs a paired device may call: listing, inference, embeddings and
  /// model load/unload (`/api/generate` with `keep_alive`). Model downloads, deletion,
  /// creation and blob uploads are refused.
  public static let allowedRoutes: Set<String> = [
    "GET /api/version",
    "GET /api/tags",
    "GET /api/ps",
    "POST /api/show",
    "POST /api/chat",
    "POST /api/generate",
    "POST /api/embed",
  ]
  public static let maxRequestBodyBytes = 8 * 1024 * 1024
  public static let maxResponseBodyBytes = 32 * 1024 * 1024
  /// How long a requester waits for the reply header (a long generation answers late).
  public static let responseTimeoutSeconds: TimeInterval = 300
  /// Status codes the relay itself answers with (the body is an Ollama-style `{"error"}`).
  public static let refusedStatus = 403
  public static let tooLargeStatus = 413
  public static let unreachableStatus = 502

  public static func allows(method: String, path: String) -> Bool {
    allowedRoutes.contains("\(method.uppercased()) \(path)")
  }

  /// An Ollama-shaped error body, so the requester's existing error handling reads it.
  public static func errorBody(_ message: String) -> Data {
    (SurfacedSyncFailure.optional("sync.lan_ollama_relay.error_body_2216", { try JSONEncoder().encode(["error": message]) })) ?? Data()
  }

  /// The serving side's answer to one authenticated request: refused while sharing is off
  /// (`forwarder` nil) or for a route outside `allowedRoutes`, else whatever the local
  /// Ollama returns, as it produces it (502 when it is not running).
  public static func reply(
    to request: LanOllamaRequest, body: Data, forwarder: LanOllamaForwarding?
  ) async -> LanOllamaReply {
    guard let forwarder else {
      return LanOllamaReply(status: refusedStatus, data: errorBody("Ollama sharing is off on this device."))
    }
    guard allows(method: request.method, path: request.path) else {
      return LanOllamaReply(status: refusedStatus, data: errorBody("\(request.method) \(request.path) is not available to paired devices."))
    }
    do {
      return try await forwarder.forward(method: request.method, path: request.path, body: body)
    } catch {
      return LanOllamaReply(status: unreachableStatus, data: errorBody("Ollama is not running on this device."))
    }
  }

  /// The NDJSON line a reply that outgrew `maxResponseBodyBytes` ends with: the requester's
  /// Ollama stream reader reports it as an error instead of a finished reply.
  public static let tooLargeLine = errorBody("The Ollama reply is larger than the LAN relay carries.") + Data("\n".utf8)

  /// `data` cut into `chunkSize` body frames for `requestId` from `firstIndex`, the last one
  /// `final` when `final` (one empty frame for an empty body).
  public static func chunks(of data: Data, requestId: String, chunkSize: Int, firstIndex: Int = 0, final: Bool = true) -> [LanOllamaBodyChunk] {
    let slices = SyncChunking.slices(of: data, chunkSize: chunkSize)
    return slices.enumerated().map { index, payload in
      LanOllamaBodyChunk(requestId: requestId, index: firstIndex + index, payload: payload, final: final && index == slices.count - 1)
    }
  }
}

/// A relayed reply: the status, then the body piece by piece as the local Ollama produces it
/// (a streamed `/api/chat` arrives line by line). Ending the body's iteration early (the
/// consuming task cancelled) cancels the request behind it.
public struct LanOllamaReply: Sendable {
  public let status: Int
  public let body: AsyncThrowingStream<Data, Error>

  public init(status: Int, body: AsyncThrowingStream<Data, Error>) {
    self.status = status
    self.body = body
  }

  /// A reply whose whole body is already known (a refusal, a test double).
  public init(status: Int, data: Data) {
    self.init(status: status, body: AsyncThrowingStream { continuation in
      continuation.yield(data)
      continuation.finish()
    })
  }

  /// The whole body, read to its end.
  public func collected() async throws -> Data {
    var data = Data()
    for try await piece in body { data.append(piece) }
    return data
  }
}

/// Forwards one relayed request to this device's own Ollama. The only implementation the
/// app ships (`LanOllamaLoopbackForwarder`) dials 127.0.0.1. The reply's body streams; when
/// its consumer stops early (the requester cancelled) the local request is cancelled too.
public protocol LanOllamaForwarding: Sendable {
  func forward(method: String, path: String, body: Data) async throws -> LanOllamaReply
}

public enum LanOllamaRelayError: Error, Equatable, LocalizedError {
  case unencryptedSession
  case bodyTooLarge
  case malformedBody

  public var errorDescription: String? {
    switch self {
    case .unencryptedSession: "LAN Ollama needs an encrypted session with a paired device."
    case .bodyTooLarge: "The LAN Ollama request or reply is too large."
    case .malformedBody: "A LAN Ollama body frame arrived out of order."
    }
  }
}

/// Checks one body's chunks as they arrive: this request's, in order from index 0, at most
/// `limit` bytes in all, nothing after the `final` one.
public struct LanOllamaBodySequencer: Sendable {
  public let requestId: String
  public let limit: Int
  private(set) public var receivedBytes = 0
  private(set) public var finished = false
  private var nextIndex = 0

  public init(requestId: String, limit: Int) {
    self.requestId = requestId
    self.limit = limit
  }

  /// The chunk's payload once it passed the checks.
  public mutating func accept(_ chunk: LanOllamaBodyChunk) throws -> Data {
    guard !finished, chunk.requestId == requestId, chunk.index == nextIndex else { throw LanOllamaRelayError.malformedBody }
    guard receivedBytes + chunk.payload.count <= limit else { throw LanOllamaRelayError.bodyTooLarge }
    receivedBytes += chunk.payload.count
    nextIndex += 1
    finished = chunk.final
    return chunk.payload
  }
}

/// Collects one request body's chunks in order: exactly `expectedLength` bytes, ending with
/// the `final` chunk.
public struct LanOllamaBodyAssembler: Sendable {
  public let expectedLength: Int
  private var sequencer: LanOllamaBodySequencer
  private var data = Data()

  public init(requestId: String, expectedLength: Int, limit: Int) throws {
    guard expectedLength >= 0, expectedLength <= limit else { throw LanOllamaRelayError.bodyTooLarge }
    self.expectedLength = expectedLength
    sequencer = LanOllamaBodySequencer(requestId: requestId, limit: expectedLength)
  }

  /// Adds the next chunk; returns the whole body once its final chunk arrived.
  public mutating func append(_ chunk: LanOllamaBodyChunk) throws -> Data? {
    data.append(try sequencer.accept(chunk))
    guard sequencer.finished else { return nil }
    guard data.count == expectedLength else { throw LanOllamaRelayError.malformedBody }
    return data
  }
}

/// A paired device's request to this device's local Ollama: the header. The body follows in
/// `LanOllamaBodyChunk` frames. It travels only in sealed frames, whose per-pair keys already
/// authenticate the sender (the serving side takes the requester from the frame cipher, never
/// from the request); `nonce` is fresh per request and recorded by the serving side, so a
/// recorded request replayed on a new connection is refused.
public struct LanOllamaRequest: Codable, Equatable, Sendable {
  public var requestId: String
  public var method: String
  public var path: String
  public var bodyLength: Int
  public var nonce: Data

  public init(requestId: String = UUID().uuidString, method: String, path: String, bodyLength: Int,
              nonce: Data = SignedChallenge.challenge()) {
    self.requestId = requestId
    self.method = method.uppercased()
    self.path = path
    self.bodyLength = bodyLength
    self.nonce = nonce
  }
}

/// The serving device's reply header; the body follows in body frames up to the `final`
/// one. Carried only on the sealed connection the requester opened, so the frame keys
/// authenticate it.
public struct LanOllamaResponse: Codable, Equatable, Sendable {
  public var requestId: String
  public var status: Int
  public init(requestId: String, status: Int) {
    self.requestId = requestId
    self.status = status
  }
}

/// One slice of a relayed request or reply body, in order from index 0; `final` marks the
/// last (a streamed reply's length is not known up front).
public struct LanOllamaBodyChunk: Codable, Equatable, Sendable {
  public var requestId: String
  public var index: Int
  public var payload: Data
  public var final: Bool
  public init(requestId: String, index: Int, payload: Data, final: Bool) {
    self.requestId = requestId
    self.index = index
    self.payload = payload
    self.final = final
  }
}
