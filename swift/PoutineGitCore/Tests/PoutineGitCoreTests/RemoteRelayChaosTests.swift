import Foundation
import PoutineChaosTestSupport
import Synchronization
import PoutineSyncCore
import XCTest
@testable import PoutineGitCore

/// Chaos on the remote relay path (docs/testing-strategy.md "Chaos and
/// fault-injection tests"): two devices sync through a real smart-HTTP relay
/// (LoopbackGitHttpServer: `git http-backend` behind HTTP Basic auth) with a
/// ChaosTcpProxy in front of it that drops, delays, reorders, truncates, corrupts
/// and partitions the connections. Each device edits its own files every round;
/// once the faults clear both converge to exactly the last version of every file —
/// nothing lost, duplicated or corrupted, fsck clean on both and on the relay.
///
/// A black-holed relay connection blocks libgit2 until the socket dies (no server
/// read timeout is set — RemoteRelayHttpFailureTests.testStalledRemoteTimesOut, a
/// deferred known issue), so a round that has not finished after 20 s is unblocked
/// by cutting its connections, as a dropped network would.
///
/// Seeds: fixed ones in `swift test`; POUTINE_CHAOS_DEEP=1 adds POUTINE_CHAOS_SEEDS
/// (default 20) fresh ones; POUTINE_CHAOS_SEED=<n> replays one.
final class RemoteRelayChaosTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let vaultId = "vault_relaychaos1"
  private let token = "relay-chaos-token"
  private let driver = BundledLibGit2RepositoryDriver()

  private struct Random {
    private var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
      state &+= 0x9E37_79B9_7F4A_7C15
      var z = state
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return z ^ (z >> 31)
    }

    mutating func int(_ range: ClosedRange<Int>) -> Int { range.lowerBound + Int(next() % UInt64(range.count)) }
    mutating func chance(_ probability: Double) -> Bool { Double(next() >> 11) / Double(1 << 53) < probability }
    mutating func pick<T>(_ values: [T]) -> T { values[int(0 ... values.count - 1)] }
  }

  private static var deep: Bool { ProcessInfo.processInfo.environment["POUTINE_CHAOS_DEEP"] == "1" }

  private static func seeds(_ fixed: [UInt64]) -> [UInt64] {
    let env = ProcessInfo.processInfo.environment
    if let replay = env["POUTINE_CHAOS_SEED"].flatMap(UInt64.init) { return [replay] }
    guard deep else { return fixed }
    return fixed + (0 ..< (env["POUTINE_CHAOS_SEEDS"].flatMap(Int.init) ?? 20)).map { _ in UInt64.random(in: 1 ... UInt64(UInt32.max)) }
  }

  private func makeDevice(_ id: String, under tmp: URL) async throws -> URL {
    let root = tmp.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\nname: Relay Chaos\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  private func git(_ args: [String], in dir: URL) -> String {
    runTestProcess(["git"] + args, in: dir).out
  }

  private func contents(_ root: URL, _ path: String) -> String? {
    try? String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
  }

  /// One sync round, unblocked (connections cut) if it has not finished in `seconds`.
  private func syncRound(_ service: RemoteRelaySyncService, url: String, proxy: ChaosTcpProxy, seconds: Double) async -> RemoteRelaySyncSummary? {
    let credentials = RemoteGitCredentials(token: token)
    let box = ResultBox<RemoteRelaySyncSummary>()
    let task = Task.detached { box.set(await service.sync(remoteUrl: url, credentials: credentials)) }
    let deadline = Date().addingTimeInterval(seconds)
    while box.value == nil, Date() < deadline { try? await Task.sleep(nanoseconds: 50_000_000) }
    if box.value == nil { proxy.heal() }
    _ = await task.value
    return box.value
  }

  private static let faultProfiles: [(String, ChaosTcpProxy.Faults)] = [
    ("clean", .none),
    ("slow", ChaosTcpProxy.Faults(delayMs: 5 ... 80)),
    ("flaky", ChaosTcpProxy.Faults(delayMs: 0 ... 10, dropChance: 0.05, truncateChance: 0.05)),
    ("corrupting", ChaosTcpProxy.Faults(corruptChance: 0.05)),
    ("reordering", ChaosTcpProxy.Faults(reorderChance: 0.15)),
    ("partitioned", ChaosTcpProxy.Faults(partitioned: true)),
  ]

  /// The signal 11: a flipped request byte made the keep-alive relay server
  /// read one request as two and answer both, and libgit2 crashed on the second response's
  /// headers (LoopbackGitHttpServer). The chaos server answers once and closes the connection.
  func testTheChaosRelayServerAnswersAGarbledRequestOnce() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-once-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let serveDir = tmp.appendingPathComponent("serve")
    try RemoteGitRelayTransport.createLocalBareRepository(at: serveDir.appendingPathComponent("relay.git"))
    let server = try LoopbackGitHttpServer(root: serveDir, token: token, oneRequestPerConnection: true)
    defer { server.stop() }
    let auth = Data("x:\(token)".utf8).base64EncodedString()
    var request = Data("POST /relay.git/git-receive-pack HTTP/1.1\r\nUser-Agent: git/2.0 (libgit2)\r\nHost: 127.0.0.1\r\n".utf8)
    request += Data("Authorization: Basic \(auth)\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n0000\r\n0\r\n\r\n".utf8)
    let flipped = try XCTUnwrap(request.firstIndex(of: UInt8(ascii: "U")))
    request[flipped] ^= 0xFF // what ChaosTcpProxy's corruption does
    let reply = try XCTUnwrap(Self.exchange(request, port: server.port))
    let text = String(decoding: reply, as: UTF8.self)
    XCTAssertEqual(text.components(separatedBy: "HTTP/1.").count - 1, 1, "one response, then the close: \(text.prefix(600))")
  }

  /// Sends `request` on a fresh loopback connection and reads until the server closes it
  /// (nil when it stays open for 10 s).
  private static func exchange(_ request: Data, port: Int) -> Data? {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    defer { close(fd) }
    var on: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    var timeout = timeval(tv_sec: 10, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = UInt16(port).bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    let connected = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    guard connected == 0 else { return nil }
    _ = request.withUnsafeBytes { send(fd, $0.baseAddress, $0.count, 0) }
    var reply = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = recv(fd, &buffer, buffer.count, 0)
      if count == 0 { return reply }
      if count < 0 { return errno == ECONNRESET ? reply : nil }
      reply.append(contentsOf: buffer[0 ..< count])
    }
  }

  /// Minimized from the campaign (it killed the test process with signal 13): a
  /// relay connection that dies while libgit2 is still pushing raised SIGPIPE and
  /// killed the whole process — the Mac helper, or the iOS app. It must fail the
  /// round ("Broken pipe") and the next clean round must push everything.
  func testARelayConnectionCutMidPushFailsTheRoundInsteadOfKillingTheProcess() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-sigpipe-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let serveDir = tmp.appendingPathComponent("serve")
    try RemoteGitRelayTransport.createLocalBareRepository(at: serveDir.appendingPathComponent("relay.git"))
    let server = try LoopbackGitHttpServer(root: serveDir, token: token, oneRequestPerConnection: true)
    defer { server.stop() }
    let serverPort = try XCTUnwrap(URL(string: server.url("relay.git"))?.port)
    let a = try await makeDevice("a", under: tmp)
    let big = (0 ..< 200_000).map { "line \($0) \(UUID().uuidString)" }.joined(separator: "\n") + "\n"
    try big.write(to: a.appendingPathComponent("big.md"), atomically: true, encoding: .utf8)
    let service = RemoteRelaySyncService(repoPath: a, repoId: "relay-sigpipe", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    for seed in UInt64(0) ..< 4 {
      let proxy = try ChaosTcpProxy(targetPort: serverPort, seed: seed)
      proxy.set(ChaosTcpProxy.Faults(truncateChance: 0.2))
      let summary = await service.sync(remoteUrl: "http://127.0.0.1:\(proxy.port)/relay.git", credentials: RemoteGitCredentials(token: token))
      proxy.stop()
      XCTAssertEqual(summary.status, .error, "a cut connection fails the round: \(summary.message)")
    }
    let clean = await service.sync(remoteUrl: server.url("relay.git"), credentials: RemoteGitCredentials(token: token))
    XCTAssertNotEqual(clean.status, .error, clean.message)
    XCTAssertFalse(git(["--git-dir", serveDir.appendingPathComponent("relay.git").path, "log", "--all", "--format=%H"], in: tmp).isEmpty, "the clean round pushed")
  }

  func testRelaySyncConvergesThroughADroppingDelayingReorderingTruncatingPartitionedNetwork() async throws {
    for seed in Self.seeds([1, 2]) {
      var random = Random(seed: seed)
      let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-chaos-\(UUID().uuidString)")
      defer { try? FileManager.default.removeItem(at: tmp) }
      let serveDir = tmp.appendingPathComponent("serve")
      try RemoteGitRelayTransport.createLocalBareRepository(at: serveDir.appendingPathComponent("relay.git"))
      let server = try LoopbackGitHttpServer(root: serveDir, token: token, oneRequestPerConnection: true)
      defer { server.stop() }
      let serverPort = try XCTUnwrap(URL(string: server.url("relay.git"))?.port)
      let proxy = try ChaosTcpProxy(targetPort: serverPort, seed: seed)
      defer { proxy.stop() }
      let url = "http://127.0.0.1:\(proxy.port)/relay.git"
      let a = try await makeDevice("a", under: tmp)
      let b = try await makeDevice("b", under: tmp)
      let serviceA = RemoteRelaySyncService(repoPath: a, repoId: "relay-chaos", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
      let serviceB = RemoteRelaySyncService(repoPath: b, repoId: "relay-chaos", deviceId: "b", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
      func service(_ side: String) -> RemoteRelaySyncService { side == "a" ? serviceA : serviceB }
      var expected: [String: String] = [:]
      var log: [String] = []
      for round in 0 ..< random.int(Self.deep ? 5 ... 10 : 3 ... 4) {
        for (side, root) in [("a", a), ("b", b)] where random.chance(0.8) {
          let path = "\(side)-\(random.int(0 ... 3)).md"
          let text = random.chance(0.1)
            ? (0 ..< 20000).map { "line \($0) \(side) \(round) \(random.next())" }.joined(separator: "\n") + "\n"
            : "\(side) round \(round) \(random.next())\n"
          try text.write(to: root.appendingPathComponent(path), atomically: true, encoding: .utf8)
          expected[path] = text
        }
        let (name, faults) = random.pick(Self.faultProfiles)
        proxy.set(faults)
        let side = random.chance(0.5) ? "a" : "b"
        let summary = await syncRound(service(side), url: url, proxy: proxy, seconds: 20)
        log.append("round \(round): \(side) through \(name) → \(summary.map { "\($0.status)" } ?? "cut after 20 s")")
      }
      proxy.heal()
      let context = "relay.network seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): \(log.joined(separator: "; ")); \(proxy.stats)"
      // Faults cleared: a few clean rounds converge both devices.
      func converged() -> Bool {
        expected.allSatisfy { contents(a, $0.key) == $0.value && contents(b, $0.key) == $0.value }
          && git(["rev-parse", "main^{tree}"], in: a) == git(["rev-parse", "main^{tree}"], in: b)
      }
      for side in ["a", "b", "a", "b", "a", "b"] where !converged() {
        _ = await syncRound(service(side), url: url, proxy: proxy, seconds: 30)
      }
      XCTAssertTrue(converged(), "[chaos] \(context): no convergence after the faults cleared")
      for root in [a, b, serveDir.appendingPathComponent("relay.git")] {
        XCTAssertFalse(git(["fsck", "--no-dangling"], in: root).lowercased().contains("error"), "[chaos] \(context): fsck \(root.lastPathComponent)")
      }
      for root in [a, b] {
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(".git/MERGE_HEAD").path), "[chaos] \(context): MERGE_HEAD")
        XCTAssertEqual(git(["status", "--porcelain", "--untracked-files=no"], in: root), "", "[chaos] \(context): uncommitted in \(root.lastPathComponent)")
        let tracked = Set(git(["ls-files"], in: root).split(separator: "\n").map(String.init)).filter { !$0.hasPrefix("settings/") && $0 != ".gitignore" }
        XCTAssertEqual(tracked, Set(expected.keys), "[chaos] \(context): tracked files in \(root.lastPathComponent)")
      }
    }
  }
}

private final class ResultBox<T: Sendable>: Sendable {
  private let stored = Mutex<T?>(nil)
  var value: T? { stored.withLock { $0 } }
  func set(_ value: T) { stored.withLock { $0 = value } }
}
