import CPoutineGitShim
import Clibgit2
import PoutineSyncTestSupport
import XCTest
@testable import PoutineGitCore

/// The answer framer under libgit2's http and https streams (PoutineHttpFraming.h): each read
/// ends at the end of an answer, a final answer needs a request, and every framing llhttp might
/// read differently is refused. The end-to-end case (a relay that answers a push twice) is in
/// RemoteRelayHttpFailureTests; the https one is here.
final class HttpAnswerFramingTests: XCTestCase {
  private final class Framer {
    let pointer: OpaquePointer?

    init() { pointer = poutine_http_framer_new() }
    deinit { poutine_http_framer_free(pointer) }

    func wrote(_ text: String) {
      text.utf8CString.withUnsafeBufferPointer { poutine_http_framer_wrote(pointer, $0.baseAddress, $0.count - 1) }
    }

    /// Feeds `text` in pieces of `piece` bytes, as reads do: each answer end starts a new read.
    /// Returns the byte offsets in `text` where answers ended, and the refusal if one came.
    func read(_ text: String, piece: Int = .max) -> (ends: [Int], refusal: String?) {
      let bytes = Array(text.utf8)
      var ends: [Int] = []
      var offset = 0
      while offset < bytes.count {
        let count = min(piece, bytes.count - offset)
        var taken = 0
        let result = bytes[offset ..< offset + count].withUnsafeBufferPointer {
          poutine_http_framer_read(pointer, $0.baseAddress, count, &taken)
        }
        if result == POUTINE_HTTP_ANSWER_REFUSED { return (ends, String(cString: poutine_http_framer_error(pointer))) }
        offset += taken
        if result == POUTINE_HTTP_ANSWER_END { ends.append(offset) }
      }
      return (ends, nil)
    }

    var awaitsBytes: Bool { poutine_http_framer_awaits_bytes(pointer) != 0 }
  }

  private let get = "GET /relay.git/info/refs HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"
  private let okHead = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"

  func testAReadEndsAtTheEndOfEachFramingWhateverTheReadSizes() {
    let chunked = okHead + "Transfer-Encoding: chunked\r\n\r\n5;name=value\r\nhello\r\n1a\r\n" + String(repeating: "x", count: 26) + "\r\n0\r\nX-Trailer: 1\r\n\r\n"
    let cases: [(name: String, answer: String)] = [
      ("Content-Length", okHead + "Content-Length: 5\r\n\r\nhello"),
      ("chunked, an extension and a trailer", chunked),
      ("chunked, upper-case hex", okHead + "transfer-encoding: Chunked\r\n\r\nA\r\n0123456789\r\n0\r\n\r\n"),
      ("no body: 204", "HTTP/1.1 204 No Content\r\nContent-Length: 9\r\n\r\n"),
      ("no body: 304", "HTTP/1.1 304 Not Modified\r\n\r\n"),
      ("Content-Length 0, bare line feeds", "HTTP/1.1 401 Unauthorized\nWWW-Authenticate: Basic realm=\"x\"\nContent-Length: 0\n\n"),
      ("line breaks before the status line", "\r\n\r\n" + okHead + "Content-Length: 2\r\n\r\nok"),
    ]
    for (name, answer) in cases {
      for piece in [1, 2, 7, Int.max] {
        let framer = Framer()
        framer.wrote(get)
        let result = framer.read(answer + "HTTP/1.1 400 Bad request syntax\r\nContent-Length: 0\r\n\r\n", piece: piece)
        XCTAssertEqual(result.ends.first, answer.utf8.count, "\(name), reads of \(piece)")
        XCTAssertEqual(result.refusal?.contains("no request asked for"), true, "\(name), reads of \(piece): the second answer was not asked for")
      }
    }
  }

  func testAHugeChunkedBodyIsNotHeadAndEndsAtItsLastChunk() {
    // 300k one-byte chunks: 1.5 MB of chunk framing, over the 1 MiB head limit, which only heads and trailers count.
    let body = String(repeating: "1\r\nx\r\n", count: 300_000)
    let answer = okHead + "Transfer-Encoding: chunked\r\n\r\n" + body + "0\r\n\r\n"
    let framer = Framer()
    framer.wrote(get)
    let result = framer.read(answer, piece: 65536)
    XCTAssertNil(result.refusal)
    XCTAssertEqual(result.ends, [answer.utf8.count])
  }

  func testInterimAnswersNeedNoRequestAndQueuedRequestsEachGetAnAnswer() {
    let framer = Framer()
    framer.wrote(get)
    let interim = "HTTP/1.1 100 Continue\r\n\r\n"
    let final = okHead + "Content-Length: 3\r\n\r\nabc"
    XCTAssertEqual(framer.read(interim + final).ends, [interim.utf8.count, interim.utf8.count + final.utf8.count])
    XCTAssertFalse(framer.awaitsBytes)

    // A request written while an answer is still being read (libgit2 sends the next one when a
    // body is left unread) is answered after it.
    let queued = Framer()
    queued.wrote(get)
    let long = okHead + "Content-Length: 10\r\n\r\n01234"
    XCTAssertEqual(queued.read(long).ends, [])
    queued.wrote(get)
    let rest = "56789" + okHead + "Content-Length: 0\r\n\r\n"
    XCTAssertEqual(queued.read(rest).ends, [5, rest.utf8.count])
    XCTAssertFalse(queued.awaitsBytes)
  }

  func testOneRequestWrittenInPiecesGetsOneAnswer() {
    let framer = Framer()
    framer.wrote("POST /relay.git/git-receive-pack HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n")
    framer.wrote("4\r\n0000\r\n")
    framer.wrote("0\r\n\r\n")
    let answer = okHead + "Content-Length: 4\r\n\r\n0000"
    let result = framer.read(answer + answer)
    XCTAssertEqual(result.ends, [answer.utf8.count])
    XCTAssertNotNil(result.refusal, "the body's writes are the same request, not three")
  }

  func testAnAnswerBeforeAnyRequestIsRefused() {
    XCTAssertEqual(Framer().read(okHead + "Content-Length: 0\r\n\r\n").refusal?.contains("no request asked for"), true)
  }

  func testEveryFramingLlhttpMightReadDifferentlyIsRefused() {
    let cases: [(answer: String, refusal: String)] = [
      (okHead + "Content-Length: 1\r\nContent-Length: 1\r\n\r\nx", "two Content-Length"),
      (okHead + "Content-Length: 1\r\nTransfer-Encoding: chunked\r\n\r\n", "both Content-Length and Transfer-Encoding"),
      (okHead + "Transfer-Encoding: gzip, chunked\r\n\r\n", "not chunked"),
      (okHead + "Transfer-Encoding: chunked\r\nTransfer-Encoding: chunked\r\n\r\n", "two Transfer-Encoding"),
      (okHead + "Content-Length: 1x\r\n\r\n", "not a number"),
      (okHead + "Content-Length:\r\n\r\n", "empty"),
      (okHead + "Content-Length: 99999999999999999999\r\n\r\n", "too large"),
      (okHead + "X-Folded: a\r\n b\r\n\r\n", "folds"),
      (okHead + "no colon here\r\n\r\n", "no colon"),
      (okHead + "Content-Length: 1\r\r\n\r\nx", "carriage return"),
      ("HTTP/2 200 OK\r\n\r\n", "status line"),
      ("ICY 200 OK\r\n\r\n", "status line"),
      ("HTTP/1.1 101 Switching Protocols\r\n\r\n", "switches protocols"),
      (okHead + "Transfer-Encoding: chunked\r\n\r\nzz\r\n", "not hex"),
      (okHead + "Transfer-Encoding: chunked\r\n\r\n1000000000000000\r\n", "chunk size is too large"),
      (okHead + "Transfer-Encoding: chunked\r\n\r\n1\r\nxy\r\n", "does not end with a line break"),
      (okHead + "Transfer-Encoding: chunked\r\n\r\n1;" + String(repeating: "e", count: 5000) + "\r\n", "chunk-size line is too long"),
    ]
    for (answer, refusal) in cases {
      let framer = Framer()
      framer.wrote(get)
      let result = framer.read(answer)
      XCTAssertEqual(result.refusal?.contains(refusal), true, "\(answer.debugDescription): \(result.refusal ?? "accepted")")
      XCTAssertFalse(framer.awaitsBytes, "a refusal holds")
    }
  }

  func testABodyToTheCloseAGitConnectionAndATunnelPassEverything() {
    let close = Framer()
    close.wrote(get)
    XCTAssertEqual(close.read("HTTP/1.0 200 OK\r\n\r\nall of it, then the close").ends, [])
    XCTAssertTrue(close.awaitsBytes)

    let git = Framer()
    git.wrote("0033git-upload-pack /relay.git\0host=127.0.0.1\0")
    XCTAssertEqual(git.read("00000008NAK\n").refusal, nil)
    XCTAssertTrue(git.awaitsBytes)

    let tunnel = Framer()
    tunnel.wrote("CONNECT relay.example:443 HTTP/1.1\r\n\r\n")
    let established = "HTTP/1.1 200 Connection established\r\n\r\n"
    XCTAssertEqual(tunnel.read(established + "\u{16}\u{03}\u{01}tls bytes").ends, [established.utf8.count])
    tunnel.wrote("\u{16}\u{03}\u{01}client hello")
    XCTAssertEqual(tunnel.read("any bytes at all").refusal, nil)
  }

  /// https streams are guarded too: SecureTransport over the guard's own socket, the guard
  /// reading the plain answers above it. A loopback https server lists the relay's branch.
  func testHttpsAnswersCrossTheGuardOverSecureTransport() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framing-https-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let source = root.appendingPathComponent("source")
    try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
    try git(["init", "-q", "-b", "main", source.path])
    try git(["-C", source.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "first"])
    try git(["clone", "-q", "--bare", source.path, root.appendingPathComponent("serve/relay.git").path])
    let server = try LoopbackGitHttpServer(root: root.appendingPathComponent("serve"), token: "relay-test-token", https: true)
    defer { server.stop() }

    LibGit2Runtime.initialize()
    var remote: OpaquePointer?
    XCTAssertEqual(git_remote_create_detached(&remote, server.url("relay.git")), 0)
    defer { git_remote_free(remote) }
    var callbacks = git_remote_callbacks()
    git_remote_init_callbacks(&callbacks, UInt32(GIT_REMOTE_CALLBACKS_VERSION))
    callbacks.certificate_check = { _, _, _, _ in 0 } // the test server's self-signed certificate
    callbacks.credentials = { out, _, _, _, _ in git_credential_userpass_plaintext_new(out, "relay-test", "relay-test-token") }
    let connected = git_remote_connect(remote, GIT_DIRECTION_FETCH, &callbacks, nil, nil)
    XCTAssertEqual(connected, 0, String(cString: git_error_last().pointee.message))
    var heads: UnsafeMutablePointer<UnsafePointer<git_remote_head>?>?
    var count = 0
    XCTAssertEqual(git_remote_ls(&heads, &count, remote), 0)
    let names = (0 ..< count).compactMap { heads?[$0].map { String(cString: $0.pointee.name) } }
    XCTAssertTrue(names.contains("refs/heads/main"), "\(names)")
  }

  /// The guard does not weaken verification: the same self-signed server is refused when nothing accepts
  /// its certificate, and a callback sees it as not valid.
  func testHttpsRefusesAnUntrustedCertificateAndTheCallbackSeesItInvalid() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framing-https-neg-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root.appendingPathComponent("serve/relay.git"), withIntermediateDirectories: true)
    try git(["init", "-q", "--bare", root.appendingPathComponent("serve/relay.git").path])
    let server = try LoopbackGitHttpServer(root: root.appendingPathComponent("serve"), token: "relay-test-token", https: true)
    defer { server.stop() }
    LibGit2Runtime.initialize()

    var remote: OpaquePointer?
    XCTAssertEqual(git_remote_create_detached(&remote, server.url("relay.git")), 0)
    defer { git_remote_free(remote) }
    var callbacks = git_remote_callbacks()
    git_remote_init_callbacks(&callbacks, UInt32(GIT_REMOTE_CALLBACKS_VERSION))
    callbacks.credentials = { out, _, _, _, _ in git_credential_userpass_plaintext_new(out, "relay-test", "relay-test-token") }
    XCTAssertEqual(git_remote_connect(remote, GIT_DIRECTION_FETCH, &callbacks, nil, nil), GIT_ECERTIFICATE.rawValue, "no certificate_check: refused")

    let seenValid = UnsafeMutablePointer<Int32>.allocate(capacity: 1)
    seenValid.initialize(to: -1)
    defer { seenValid.deallocate() }
    callbacks.certificate_check = { _, valid, _, payload in
      payload?.assumingMemoryBound(to: Int32.self).pointee = valid
      return -1
    }
    callbacks.payload = UnsafeMutableRawPointer(seenValid)
    XCTAssertNotEqual(git_remote_connect(remote, GIT_DIRECTION_FETCH, &callbacks, nil, nil), 0)
    XCTAssertEqual(seenValid.pointee, 0, "the callback is told the certificate is not valid")
  }

  /// The guard re-declares libgit2's internal `git_stransport_stream_wrap`; a vendor update that changes
  /// its signature must change the copy (and a removed symbol fails the link).
  func testTheStransportDeclarationMatchesTheVendoredHeader() throws {
    let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let header = try String(contentsOf: package.appendingPathComponent("Sources/Clibgit2/src/libgit2/streams/stransport.h"), encoding: .utf8)
    let shim = try String(contentsOf: package.appendingPathComponent("Sources/CPoutineGitShim/PoutineHttpFraming.c"), encoding: .utf8)
    let declaration = "extern int git_stransport_stream_wrap(git_stream **out, git_stream *in, const char *host);"
    XCTAssertTrue(header.contains(declaration), "libgit2 changed git_stransport_stream_wrap")
    XCTAssertTrue(shim.contains(declaration), "the guard's copy is out of date")
  }

  private func git(_ arguments: [String]) throws {
    let process = Process()
    let processProgram = testProgram("git", arguments)
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    XCTAssertEqual(process.terminationStatus, 0, "git \(arguments.joined(separator: " "))")
  }
}
