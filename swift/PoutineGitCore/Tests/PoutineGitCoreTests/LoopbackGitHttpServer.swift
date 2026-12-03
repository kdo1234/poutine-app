import Foundation
import PoutineSyncTestSupport
import PoutineTestSkip
import XCTest

/// A local smart-HTTP git server for relay tests: Python `http.server`
/// wrapping `git http-backend`, bound to 127.0.0.1 only, with HTTP Basic auth
/// (any username, password = `token`). `stall: true` accepts connections and
/// never answers — a hung remote. Counts rejected (401) requests.
///
/// `oneRequestPerConnection: true` (the chaos tests) answers one request per connection and
/// closes it. Behind a ChaosTcpProxy that flips or reorders request bytes, a keep-alive server
/// can read one request as two (a flipped header line ends the headers early; Python 3.14's
/// http.server then answers the rest as a second request: `401` then `HTTP/1.1 400`). libgit2's
/// http client (httpclient.c:168, `on_header_complete`) dereferences a NULL response when a
/// second response's headers arrive while it reads the first one's body: signal 11, the whole
/// test process. A server never answers a request it was not sent, so the
/// chaos server must not either; the vendored libgit2 stays unpatched (ledger
/// flake-gitcore-signal).
final class LoopbackGitHttpServer {
  let port: Int
  private let scheme: String
  private let process: Process
  private let stateDir: URL

  private static let script = #"""
  import base64, http.server, os, ssl, subprocess, sys, time
  root, token, mode, state, per_connection, scheme = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6]

  def bump(name):
      path = os.path.join(state, name)
      count = int(open(path).read() or 0) if os.path.exists(path) else 0
      open(path, "w").write(str(count + 1))

  class Handler(http.server.BaseHTTPRequestHandler):
      protocol_version = "HTTP/1.1"
      def log_message(self, *args): pass
      def do_GET(self): self.git()
      def do_POST(self): self.git()

      def end_headers(self):
          if per_connection == "one":
              self.send_header("Connection", "close")
          super().end_headers()

      def body(self):
          if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
              data = b""
              while True:
                  size = int(self.rfile.readline().strip() or b"0", 16)
                  if size == 0:
                      self.rfile.readline()
                      return data
                  data += self.rfile.read(size)
                  self.rfile.readline()
          length = int(self.headers.get("Content-Length") or 0)
          return self.rfile.read(length) if length else b""

      def git(self):
          if mode == "stall":
              time.sleep(3600)
              return
          payload = self.body()
          auth = self.headers.get("Authorization", "")
          ok = False
          if auth.startswith("Basic "):
              user, _, password = base64.b64decode(auth[6:]).decode().partition(":")
              ok = password == token
          if not ok:
              bump("rejected")
              self.send_response(401)
              self.send_header("WWW-Authenticate", 'Basic realm="poutine-test"')
              self.send_header("Content-Length", "0")
              self.end_headers()
              return
          path, _, query = self.path.partition("?")
          env = dict(os.environ, GIT_PROJECT_ROOT=root, GIT_HTTP_EXPORT_ALL="1", PATH_INFO=path,
                     QUERY_STRING=query, REQUEST_METHOD=self.command, REMOTE_USER="relay-test",
                     REMOTE_ADDR="127.0.0.1", CONTENT_TYPE=self.headers.get("Content-Type", ""),
                     CONTENT_LENGTH=str(len(payload)))
          out = subprocess.run(["git", "http-backend"], input=payload, env=env, capture_output=True).stdout
          head, _, content = out.partition(b"\r\n\r\n")
          status = 200
          headers = []
          for line in head.split(b"\r\n"):
              key, _, value = line.decode().partition(":")
              if key.lower() == "status":
                  status = int(value.strip().split(" ")[0])
              elif key:
                  headers.append((key, value.strip()))
          self.send_response(status)
          for key, value in headers:
              self.send_header(key, value)
          self.send_header("Content-Length", str(len(content)))
          self.end_headers()
          if mode == "twice" and path.endswith("/git-receive-pack"):
              # A second answer no request asked for, in the same write as the push's answer.
              content += b"HTTP/1.1 400 Bad request syntax\r\nContent-Length: 0\r\n\r\n"
          self.wfile.write(content)

  server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
  if scheme == "https":
      cert, key = os.path.join(state, "cert.pem"), os.path.join(state, "key.pem")
      subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
                      "-days", "1", "-subj", "/CN=127.0.0.1"], check=True, capture_output=True)
      context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
      context.load_cert_chain(cert, key)
      server.socket = context.wrap_socket(server.socket, server_side=True)
  print(server.server_address[1], flush=True)
  server.serve_forever()
  """#

  /// Serves every bare repo under `root` at `http://127.0.0.1:<port>/<name>`.
  /// `answerPushTwice` sends a second answer (`400`) right after each push's answer, as a server
  /// that misread one request as two does (FLAKE-F's probe server). `https` serves TLS under a
  /// self-signed certificate for 127.0.0.1 (a client must accept it in its certificate check).
  init(root: URL, token: String, stall: Bool = false, oneRequestPerConnection: Bool = false, answerPushTwice: Bool = false, https: Bool = false) throws {
    stateDir = root.appendingPathComponent(".http-state-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: stateDir, withIntermediateDirectories: true)
    let scriptURL = stateDir.appendingPathComponent("server.py")
    try Self.script.write(to: scriptURL, atomically: true, encoding: .utf8)
    let process = Process()
    // The Windows Python is `python`; there is no `python3.exe` on every install.
    #if os(Windows)
    let interpreter = "python"
    #else
    let interpreter = "python3"
    #endif
    let server = testProgram(interpreter, [scriptURL.path, root.path, token, stall ? "stall" : answerPushTwice ? "twice" : "serve", stateDir.path, oneRequestPerConnection ? "one" : "many", https ? "https" : "http"])
    process.executableURL = server.url
    process.arguments = server.arguments
    let out = Pipe()
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    try process.run()
    let line = String(decoding: out.fileHandleForReading.availableDataLine(), as: UTF8.self)
    guard let port = Int(line.trimmingCharacters(in: .whitespacesAndNewlines)) else {
      process.terminate()
      throw TestSkip.missing("python3 http.server could not start on loopback")
    }
    self.process = process
    self.port = port
    scheme = https ? "https" : "http"
  }

  func url(_ repoName: String) -> String { "\(scheme)://127.0.0.1:\(port)/\(repoName)" }

  var rejectedRequests: Int {
    Int((try? String(contentsOf: stateDir.appendingPathComponent("rejected"), encoding: .utf8)) ?? "0") ?? 0
  }

  /// Terminate and reap without `waitUntilExit` (which spins a run loop and can
  /// hang from a Swift-concurrency thread).
  func stop() {
    #if os(Windows)
    if process.isRunning { process.terminate() }
    #else
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    #endif
    for _ in 0 ..< 200 where process.isRunning {
      Thread.sleep(forTimeInterval: 0.01)
    }
  }

  deinit { stop() }
}

private extension FileHandle {
  /// Read up to the first newline (the server prints its port, then serves).
  func availableDataLine() -> Data {
    var data = Data()
    while true {
      let byte = readData(ofLength: 1)
      if byte.isEmpty || byte == Data("\n".utf8) { return data }
      data.append(byte)
    }
  }
}
