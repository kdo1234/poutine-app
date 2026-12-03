import Foundation
import PoutineSyncCore
import Synchronization
import XCTest
@testable import PoutineGitCore

/// Relay failure modes over real smart-HTTP (sync-test-depth §5.4, findings
/// #13): a loopback `git http-backend` behind HTTP Basic auth stands in for
/// GitHub/Gitea. Correct token → converges; wrong/missing token →
/// `authenticationFailed` after a bounded number of attempts (never a retry
/// loop); a stalled server → the round gives up with a timeout.
final class RemoteRelayHttpFailureTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let vaultId = "vault_httprelay01"
  private let token = "relay-test-token"
  private let driver = BundledLibGit2RepositoryDriver()

  private func makeTmp(_ prefix: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
  }

  private func makeDevice(_ id: String, under tmp: URL) async throws -> URL {
    let root = tmp.appendingPathComponent(id)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\nname: HTTP Relay Test\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  private func makeServedRelay(under tmp: URL, stall: Bool = false, answerPushTwice: Bool = false) throws -> (server: LoopbackGitHttpServer, url: String) {
    let serveDir = tmp.appendingPathComponent("serve")
    try RemoteGitRelayTransport.createLocalBareRepository(at: serveDir.appendingPathComponent("relay.git"))
    let server = try LoopbackGitHttpServer(root: serveDir, token: token, stall: stall, answerPushTwice: answerPushTwice)
    return (server, server.url("relay.git"))
  }

  /// Run `body` with a wall-clock bound; nil ⇒ it did not finish in time. The
  /// body runs unstructured so a blocked libgit2 call cannot hold the caller.
  private func bounded<T: Sendable>(_ seconds: Double, _ body: @escaping @Sendable () async -> T) async -> T? {
    let once = ResumeOnce<T?>()
    return await withCheckedContinuation { continuation in
      once.arm(continuation)
      Task.detached { once.resume(await body()) }
      Task.detached {
        try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        once.resume(nil)
      }
    }
  }

  func testCorrectTokenConvergesTwoDevicesOverHttp() async throws {
    let tmp = makeTmp("relay-http-ok")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (server, url) = try makeServedRelay(under: tmp)
    defer { server.stop() }
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try "from A\n".write(to: a.appendingPathComponent("a.md"), atomically: true, encoding: .utf8)
    try "from B\n".write(to: b.appendingPathComponent("b.md"), atomically: true, encoding: .utf8)
    let credentials = RemoteGitCredentials(token: token)
    let serviceA = RemoteRelaySyncService(repoPath: a, repoId: "http-relay", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    let serviceB = RemoteRelaySyncService(repoPath: b, repoId: "http-relay", deviceId: "b", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    for service in [serviceA, serviceB, serviceA] {
      let summary = await service.sync(remoteUrl: url, credentials: credentials)
      XCTAssertNotEqual(summary.status, .error, summary.message)
    }
    XCTAssertEqual(try? String(contentsOf: b.appendingPathComponent("a.md"), encoding: .utf8), "from A\n")
    XCTAssertEqual(try? String(contentsOf: a.appendingPathComponent("b.md"), encoding: .utf8), "from B\n")
  }

  /// A relay that sends a second answer right after a push's answer (as a server that misread
  /// one request as two does) crashed the whole process: libgit2's http client parsed the second
  /// answer's headers into a NULL response (httpclient.c:168, signal 11). The streams libgit2
  /// opens end each read at the end of an answer (PoutineHttpFraming.h): the extra answer is
  /// never parsed, the push lands and the other device gets it.
  func testARelayThatAnswersAPushTwiceCannotCrashTheClient() async throws {
    let tmp = makeTmp("relay-http-twice")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (server, url) = try makeServedRelay(under: tmp, answerPushTwice: true)
    defer { server.stop() }
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try "from A\n".write(to: a.appendingPathComponent("a.md"), atomically: true, encoding: .utf8)
    let credentials = RemoteGitCredentials(token: token)
    let serviceA = RemoteRelaySyncService(repoPath: a, repoId: "http-relay", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    let serviceB = RemoteRelaySyncService(repoPath: b, repoId: "http-relay", deviceId: "b", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    for service in [serviceA, serviceB] {
      let summary = await service.sync(remoteUrl: url, credentials: credentials)
      XCTAssertNotEqual(summary.status, .error, summary.message)
    }
    XCTAssertEqual(try? String(contentsOf: b.appendingPathComponent("a.md"), encoding: .utf8), "from A\n")
  }

  func testWrongTokenFailsWithAuthenticationFailedWithinBoundedAttempts() async throws {
    let tmp = makeTmp("relay-http-badtoken")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (server, url) = try makeServedRelay(under: tmp)
    defer { server.stop() }
    let a = try await makeDevice("a", under: tmp)
    let transport = RemoteGitRelayTransport()
    let vaultId = vaultId
    let outcome: Result<RemoteVaultStatus, Error>? = await bounded(20) {
      do {
        return .success(try await transport.verifyRemote(repoPath: a, remoteUrl: url, localVaultId: vaultId, credentials: RemoteGitCredentials(token: "wrong-token")))
      } catch {
        return .failure(error)
      }
    }
    guard let outcome else { return XCTFail("a rejected token must fail fast, not retry forever") }
    guard case .failure(let error) = outcome, case .authenticationFailed = error as? RemoteGitRelayError else {
      return XCTFail("expected authenticationFailed, got \(outcome)")
    }
    XCTAssertLessThanOrEqual(server.rejectedRequests, 3, "credentials must not be replayed in a loop")

    // And through the service: an error summary with the auth message.
    let service = RemoteRelaySyncService(repoPath: a, repoId: "http-relay", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    let summary = await service.sync(remoteUrl: url, credentials: RemoteGitCredentials(token: "wrong-token"))
    XCTAssertEqual(summary.status, .error)
    XCTAssertTrue(summary.message.contains("authentication"), summary.message)
  }

  /// A remote that accepts the TCP connection and never answers must not hang a
  /// round forever: LibGit2Runtime sets libgit2's server connect and read timeouts
  /// (30 s and 60 s in production; this test sets them to 1 s).
  func testStalledRemoteTimesOut() async throws {
    let tmp = makeTmp("relay-http-stall")
    defer { try? FileManager.default.removeItem(at: tmp) }
    LibGit2Runtime.setServerTimeouts(connectMs: 1_000, readMs: 1_000)
    defer { LibGit2Runtime.setServerTimeouts(connectMs: LibGit2Runtime.serverConnectTimeoutMs, readMs: LibGit2Runtime.serverReadTimeoutMs) }
    let (server, url) = try makeServedRelay(under: tmp, stall: true)
    let a = try await makeDevice("a", under: tmp)
    let vaultId = vaultId
    let token = token
    // WinHTTP times out each request of the round in turn, so Windows takes a few seconds; without the
    // timeouts the call never returns.
    let finished: Bool? = await bounded(15) {
      _ = try? await RemoteGitRelayTransport().verifyRemote(repoPath: a, remoteUrl: url, localVaultId: vaultId, credentials: RemoteGitCredentials(token: token))
      return true
    }
    // Unblock the stuck libgit2 read before asserting, so nothing leaks.
    server.stop()
    XCTAssertEqual(finished, true, "a stalled remote must time out within the round deadline")
  }

  func testMissingTokenAgainstAuthenticatedRemoteSaysATokenIsRequired() async throws {
    let tmp = makeTmp("relay-http-notoken")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (server, url) = try makeServedRelay(under: tmp)
    defer { server.stop() }
    let a = try await makeDevice("a", under: tmp)
    do {
      _ = try await RemoteGitRelayTransport().verifyRemote(repoPath: a, remoteUrl: url, localVaultId: vaultId, credentials: nil)
      XCTFail("an authenticated remote must refuse an anonymous connect")
    } catch RemoteGitRelayError.authenticationFailed(let message) {
      XCTAssertTrue(message.contains("requires a token"), message)
    }
  }
}

/// Resumes a continuation exactly once (first caller wins).
private final class ResumeOnce<T: Sendable>: Sendable {
  private let gate = Mutex(())
  // isolation: CheckedContinuation is not Sendable; every read and write holds `gate`, and resume runs after it is released.
  nonisolated(unsafe) private var continuation: CheckedContinuation<T, Never>?

  func arm(_ continuation: CheckedContinuation<T, Never>) {
    gate.withLock { _ in self.continuation = continuation }
  }

  func resume(_ value: T) {
    let pending = gate.withLock { _ -> CheckedContinuation<T, Never>? in
      let pending = self.continuation
      self.continuation = nil
      return pending
    }
    pending?.resume(returning: value)
  }
}
