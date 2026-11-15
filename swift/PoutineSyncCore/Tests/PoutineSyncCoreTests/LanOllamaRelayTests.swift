import Foundation
import Network
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// Decision 8: a paired iPhone/iPad uses the Mac's Ollama only through the LAN sync link —
/// sealed frames under the pair's keys, a signed fresh request, and only while the Mac
/// shares it. Ollama itself stays on 127.0.0.1; nothing listens for it in plaintext.

private struct RelayHeads: SyncHeadProvider {
  let deviceId: String
  func readLocalRefs() async throws -> SyncHeadSummary { SyncHeadSummary(repoId: "vault", deviceId: deviceId, heads: ["main": "head"]) }
}

/// Answers every forwarded request with `reply` and records what it was asked.
private final class RecordingForwarder: LanOllamaForwarding, Sendable {
  private let seen = Mutex<[(method: String, path: String, body: Data)]>([])
  let reply: (status: Int, body: Data)
  init(reply: (status: Int, body: Data) = (200, Data(#"{"models":[]}"#.utf8))) { self.reply = reply }
  var calls: [(method: String, path: String, body: Data)] { seen.withLock { $0 } }
  func forward(method: String, path: String, body: Data) async throws -> LanOllamaReply {
    seen.withLock { $0.append((method, path, body)) }
    return LanOllamaReply(status: reply.status, data: reply.body)
  }
}

/// Streams `first`, then holds the reply open until `release()` (sending `rest`) or until the
/// requester cancels, which it records: what a long Mac generation looks like.
private final class HeldForwarder: LanOllamaForwarding, Sendable {
  private struct State: Sendable {
    var continuation: AsyncThrowingStream<Data, Error>.Continuation?
    var terminated = false
  }
  private let state = Mutex(State())
  let first: Data
  let rest: Data
  let failAfterFirst: Bool
  init(first: Data, rest: Data = Data(), failAfterFirst: Bool = false) {
    self.first = first
    self.rest = rest
    self.failAfterFirst = failAfterFirst
  }
  var cancelled: Bool { state.withLock { $0.terminated } }
  func release() {
    let held = state.withLock { $0.continuation }
    held?.yield(rest)
    held?.finish()
  }
  func forward(method: String, path: String, body: Data) async throws -> LanOllamaReply {
    let (stream, continuation) = AsyncThrowingStream<Data, Error>.makeStream()
    continuation.onTermination = { [weak self] termination in
      guard case .cancelled = termination else { return }
      self?.state.withLock { $0.terminated = true }
    }
    continuation.yield(first)
    if failAfterFirst { continuation.finish(throwing: URLError(.networkConnectionLost)) }
    state.withLock { $0.continuation = continuation }
    return LanOllamaReply(status: 200, body: stream)
  }
}

private final class SharedFlags: Sendable {
  private let values = Mutex<[Bool]>([])
  func record(_ value: Bool) { values.withLock { $0.append(value) } }
  var all: [Bool] { values.withLock { $0 } }
}

/// A transport for `local` that trusts exactly `peers` (sealed unless `sealed` is false). Its
/// waits end on events (`LanWaitClock.eventsOnly`), so a loaded machine cannot time a request out.
private func relayTransport(_ local: LanTestIdentity, trusts peers: [LanTestIdentity], tmp: URL, sealed: Bool = true) -> LanTcpSyncTransport {
  let trusted = Dictionary(uniqueKeysWithValues: peers.map { ($0.id, $0.paired) })
  return LanTcpSyncTransport(
    configuration: .init(waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("\(local.id)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: local.id,
    headProvider: RelayHeads(deviceId: local.id),
    pairedPeerProvider: { trusted[$0] },
    writeLock: NoopRepoWriteLock(),
    sessionSecurity: sealed ? local.sessionSecurity(trusting: peers) : nil,
    signingPrivateKeyProvider: { local.signing },
    keyAgreementPrivateKeyProvider: { local.agreement }
  )
}

@Suite(.serialized) struct LanOllamaRelaySuite {
  let mac = LanTestIdentity(id: "mac")
  let phone = LanTestIdentity(id: "phone")

  private func withMac(_ forwarder: LanOllamaForwarding?, trusting peers: [LanTestIdentity],
                       _ body: (LanTcpSyncTransport, UInt16, URL) async throws -> Void) async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ollama-relay-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let server = relayTransport(mac, trusts: peers, tmp: tmp)
    server.setOllamaForwarder(forwarder)
    let port = try await server.startListener()
    defer { server.stop() }
    try await body(server, port, tmp)
  }

  /// A paired device reaches the shared Ollama: listing and a multi-chunk chat request and
  /// reply arrive intact on the Mac's loopback forwarder.
  @Test func pairedDeviceReachesTheSharedOllama() async throws {
    let big = Data(repeating: 0x61, count: 700 * 1024)
    let forwarder = RecordingForwarder(reply: (200, big))
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let prompt = Data(repeating: 0x62, count: 600 * 1024)
      let reply = try await client.ollamaRequest(method: "POST", path: "/api/chat", body: prompt, to: mac.paired)
      #expect(reply.status == 200)
      #expect(try await reply.collected() == big)
      let tags = try await client.ollamaRequest(method: "get", path: "/api/tags", body: Data(), to: mac.paired)
      #expect(tags.status == 200)
      #expect(forwarder.calls.map(\.path) == ["/api/chat", "/api/tags"])
      #expect(forwarder.calls.first?.body == prompt)
      #expect(forwarder.calls.last?.method == "GET")
    }
  }

  /// An unpaired device cannot open a session (the Mac has no frame key for it), so its
  /// request never reaches Ollama.
  @Test func unpairedDeviceIsRejected() async throws {
    let stranger = LanTestIdentity(id: "stranger")
    let forwarder = RecordingForwarder()
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(stranger, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      await #expect(throws: (any Error).self) {
        _ = try await client.ollamaRequest(method: "GET", path: "/api/tags", body: Data(), to: mac.paired)
      }
      #expect(forwarder.calls.isEmpty)
    }
  }

  /// While sharing is off every request is refused, and with sharing on a route outside
  /// the allow-list (model download) is refused too; neither reaches Ollama.
  @Test(arguments: [false, true])
  func sharingOffAndUnlistedRoutesAreRefused(sharing: Bool) async throws {
    let forwarder = RecordingForwarder()
    try await withMac(sharing ? forwarder : nil, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let path = sharing ? "/api/pull" : "/api/tags"
      let reply = try await client.ollamaRequest(method: sharing ? "POST" : "GET", path: path, body: Data("{}".utf8), to: mac.paired)
      #expect(reply.status == LanOllamaRelayPolicy.refusedStatus)
      #expect(String(decoding: try await reply.collected(), as: UTF8.self).contains("error"))
      #expect(forwarder.calls.isEmpty)
    }
  }

  /// No plaintext path: a transport without session encryption never sends a request.
  @Test func requestsNeedAnEncryptedSession() async throws {
    let forwarder = RecordingForwarder()
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp, sealed: false)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      await #expect(throws: LanOllamaRelayError.unencryptedSession) {
        _ = try await client.ollamaRequest(method: "GET", path: "/api/tags", body: Data(), to: mac.paired)
      }
      #expect(forwarder.calls.isEmpty)
    }
  }

  /// A long generation streams: the first line reaches the requester while the Mac is still
  /// generating, the rest when it finishes.
  @Test func replyStreamsAsTheMacGenerates() async throws {
    let forwarder = HeldForwarder(first: Data("{\"done\":false}\n".utf8), rest: Data("{\"done\":true}\n".utf8))
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let reply = try await client.ollamaRequest(method: "POST", path: "/api/chat", body: Data("{}".utf8), to: mac.paired)
      var pieces = reply.body.makeAsyncIterator()
      #expect(reply.status == 200)
      #expect(try await pieces.next() == forwarder.first)
      forwarder.release()
      #expect(try await pieces.next() == forwarder.rest)
      #expect(try await pieces.next() == nil)
    }
  }

  /// Stopping the read on the phone (the chat was stopped) cancels the Mac's local request.
  @Test func cancellingTheReplyStopsTheMacsRequest() async throws {
    let forwarder = HeldForwarder(first: Data("{\"done\":false}\n".utf8))
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let firstPiece = AsyncStream<Data>.makeStream()
      let reading = Task {
        let reply = try await client.ollamaRequest(method: "POST", path: "/api/chat", body: Data("{}".utf8), to: mac.paired)
        for try await piece in reply.body { firstPiece.continuation.yield(piece) }
      }
      var seen = firstPiece.stream.makeAsyncIterator()
      #expect(await seen.next() == forwarder.first)
      #expect(!forwarder.cancelled)
      reading.cancel()
      #expect(await waitUntil(5) { forwarder.cancelled })
    }
  }

  /// A local stream that breaks after the status went out ends with an Ollama-style error
  /// line, which the requester's stream reader reports instead of a finished reply.
  @Test func aBrokenLocalStreamEndsWithAnErrorLine() async throws {
    let forwarder = HeldForwarder(first: Data("{\"done\":false}\n".utf8), failAfterFirst: true)
    try await withMac(forwarder, trusting: [phone]) { _, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let reply = try await client.ollamaRequest(method: "POST", path: "/api/chat", body: Data("{}".utf8), to: mac.paired)
      let text = String(decoding: try await reply.collected(), as: UTF8.self)
      #expect(text.hasPrefix("{\"done\":false}\n{\"error\":"))
      #expect(text.hasSuffix("}\n"))
    }
  }

  /// Sharing moved from the cleartext TXT record into the signed heads: the phone learns
  /// it from each heads exchange.
  @Test func signedHeadsSayWhetherThePeerShares() async throws {
    try await withMac(RecordingForwarder(), trusting: [phone]) { server, port, tmp in
      let client = relayTransport(phone, trusts: [mac], tmp: tmp)
      let flags = SharedFlags()
      client.onPeerOllama = { deviceId, shared in if deviceId == "mac" { flags.record(shared) } }
      client.setEndpoint(host: "127.0.0.1", port: port, for: mac.id)
      defer { client.stop() }
      let local = SyncHeadSummary(repoId: "vault", deviceId: phone.id, heads: [:])
      let first = try await client.exchangeHeads(local, with: mac.paired)
      #expect(first.sharesOllama)
      server.setOllamaForwarder(nil)
      let second = try await client.exchangeHeads(local, with: mac.paired)
      #expect(!second.sharesOllama)
      #expect(flags.all == [true, false])
    }
  }
}

@Test(arguments: [
  ("GET", "/api/tags", true), ("get", "/api/ps", true), ("POST", "/api/chat", true), ("POST", "/api/embed", true),
  ("POST", "/api/generate", true), ("POST", "/api/pull", false), ("DELETE", "/api/delete", false),
  ("POST", "/api/create", false), ("POST", "/api/blobs/sha256:00", false), ("GET", "/api/chat", false),
])
func lanOllamaRelayAllowsOnlyListingAndInference(method: String, path: String, allowed: Bool) {
  #expect(LanOllamaRelayPolicy.allows(method: method, path: path) == allowed)
}

@Test func lanOllamaBodyChunksReassembleInOrderOnly() throws {
  let body = Data((0 ..< 1000).map { UInt8($0 % 251) })
  let chunks = LanOllamaRelayPolicy.chunks(of: body, requestId: "r", chunkSize: 300)
  #expect(chunks.count == 4)
  var assembler = try LanOllamaBodyAssembler(requestId: "r", expectedLength: body.count, limit: 4096)
  var result: Data?
  for chunk in chunks { result = try assembler.append(chunk) }
  #expect(result == body)
  var outOfOrder = try LanOllamaBodyAssembler(requestId: "r", expectedLength: body.count, limit: 4096)
  #expect(throws: LanOllamaRelayError.malformedBody) { _ = try outOfOrder.append(chunks[1]) }
  #expect(throws: LanOllamaRelayError.bodyTooLarge) { _ = try LanOllamaBodyAssembler(requestId: "r", expectedLength: 5000, limit: 4096) }
  var empty = try LanOllamaBodyAssembler(requestId: "e", expectedLength: 0, limit: 10)
  #expect(try empty.append(LanOllamaRelayPolicy.chunks(of: Data(), requestId: "e", chunkSize: 300)[0]) == Data())
}

/// A streamed reply's chunks: in order, nothing after the final one, at most `limit` bytes.
@Test func lanOllamaStreamedChunksEndAtTheFinalOneWithinTheLimit() throws {
  let chunks = LanOllamaRelayPolicy.chunks(of: Data(repeating: 1, count: 10), requestId: "r", chunkSize: 4, firstIndex: 2, final: false)
  #expect(chunks.map(\.index) == [2, 3, 4] && chunks.allSatisfy { !$0.final })
  var sequencer = LanOllamaBodySequencer(requestId: "r", limit: 6)
  _ = try sequencer.accept(LanOllamaBodyChunk(requestId: "r", index: 0, payload: Data(count: 4), final: false))
  #expect(throws: LanOllamaRelayError.bodyTooLarge) {
    _ = try sequencer.accept(LanOllamaBodyChunk(requestId: "r", index: 1, payload: Data(count: 3), final: false))
  }
  _ = try sequencer.accept(LanOllamaBodyChunk(requestId: "r", index: 1, payload: Data(count: 2), final: true))
  #expect(sequencer.finished && sequencer.receivedBytes == 6)
  #expect(throws: LanOllamaRelayError.malformedBody) {
    _ = try sequencer.accept(LanOllamaBodyChunk(requestId: "r", index: 2, payload: Data(), final: true))
  }
}

/// Each request carries its own fresh nonce, which the serving side records (replay guard).
@Test func lanOllamaRequestsCarryAFreshNonce() {
  let first = LanOllamaRequest(method: "post", path: "/api/chat", bodyLength: 2)
  let second = LanOllamaRequest(method: "POST", path: "/api/chat", bodyLength: 2)
  #expect(first.method == "POST")
  #expect(first.nonce.count >= BluetoothSyncSecurityPolicy.minimumNonceBytes)
  #expect(first.nonce != second.nonce && first.requestId != second.requestId)
}

/// The forwarder only ever dials 127.0.0.1, and only `/api/...` paths.
@Test func lanOllamaForwarderOnlyDialsLoopback() {
  let forwarder = LanOllamaLoopbackForwarder(port: 11434)
  #expect(forwarder.url(for: "/api/tags")?.absoluteString == "http://127.0.0.1:11434/api/tags")
  #expect(forwarder.url(for: "//evil.example/api/tags") == nil)
  #expect(forwarder.url(for: "/api/tags?x=1") == nil)
  #expect(forwarder.url(for: "/v1/models") == nil)
}

/// A one-connection HTTP server on 127.0.0.1 that answers with a chunked NDJSON stream: the
/// first line at once, then nothing until the client hangs up (which it records).
private final class HeldHTTPServer: Sendable {
  private let listener: NWListener
  private let queue = DispatchQueue(label: "held-http")
  private let hungUp = Mutex(false)
  let firstLine = "{\"done\":false}\n"
  var clientHungUp: Bool { hungUp.withLock { $0 } }

  init() throws {
    listener = try NWListener(using: .tcp, on: .any)
    listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
  }

  func start() async throws -> UInt16 {
    listener.start(queue: queue)
    for _ in 0 ..< 200 {
      if let port = listener.port?.rawValue, port != 0 { return port }
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    throw URLError(.cannotConnectToHost)
  }

  func stop() { listener.cancel() }

  private func serve(_ connection: NWConnection) {
    connection.start(queue: queue)
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] _, _, _, _ in
      guard let self else { return }
      let chunk = String(firstLine.utf8.count, radix: 16) + "\r\n" + firstLine + "\r\n"
      let head = "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\n\r\n"
      connection.send(content: Data((head + chunk).utf8), completion: .contentProcessed { _ in })
      self.awaitHangUp(connection)
    }
  }

  private func awaitHangUp(_ connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] _, _, isComplete, error in
      guard let self else { return }
      if isComplete || error != nil {
        hungUp.withLock { $0 = true }
        connection.cancel()
      } else {
        awaitHangUp(connection)
      }
    }
  }
}

/// The loopback forwarder streams the local Ollama's reply line by line, and stopping the read
/// hangs up on the local Ollama (the Mac stops generating).
@Test func lanOllamaForwarderStreamsAndCancelsTheLocalRequest() async throws {
  let server = try HeldHTTPServer()
  let port = try await server.start()
  defer { server.stop() }
  let reply = try await LanOllamaLoopbackForwarder(port: port).forward(method: "POST", path: "/api/chat", body: Data("{}".utf8))
  #expect(reply.status == 200)
  let firstPiece = AsyncStream<Data>.makeStream()
  let reading = Task {
    for try await piece in reply.body { firstPiece.continuation.yield(piece) }
  }
  var seen = firstPiece.stream.makeAsyncIterator()
  #expect(await seen.next() == Data(server.firstLine.utf8))
  #expect(!server.clientHungUp)
  reading.cancel()
  #expect(await waitUntil(5) { server.clientHungUp })
}
