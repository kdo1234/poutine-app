import Foundation
import PoutineSyncTestSupport
import XCTest
@testable import PoutineGitCore
import PoutineSyncCore
import PoutineTestSkip

/// Server-side ref rejections (branch protection, pre-receive hooks) are
/// reported by libgit2 per ref through `push_update_reference` while
/// `git_remote_push` itself returns 0. The relay must surface them as a failed
/// push instead of reporting "Pushed to remote".
///
/// libgit2's in-process local transport never runs hooks, so the relay is
/// served by `git daemon` (real receive-pack → real pre-receive hook) over
/// git:// on loopback.
final class RemoteRelayPushRejectionTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let vaultId = "vault_rejecttest01"
  private let driver = BundledLibGit2RepositoryDriver()

  private func runGit(_ args: [String]) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = ["git"] + args
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
  }

  /// Start `git daemon` serving `baseDir` with receive-pack enabled. Returns
  /// the process and its port once it answers `ls-remote` for `repoName`.
  ///
  /// The port is picked at random, so it may be taken already, also by this
  /// test's own daemon in another process (the suite run in parallel elsewhere
  /// on the machine): ours then fails to bind and exits, while the other one
  /// answers on that port. `repoName` is unique to this run (a UUID), so only
  /// our daemon can answer for it; nothing else is ever taken for ours.
  ///
  /// No `--reuseaddr`: with SO_REUSEADDR the daemon's 127.0.0.1 bind succeeds beside a listener
  /// on every interface holding that port (a LAN sync test peer in another process) and takes
  /// every 127.0.0.1 dial to it, which then times out "reaching the sync peer". Without it that
  /// bind fails like any taken port.
  private func startDaemon(baseDir: URL, repoName: String) throws -> (Process, Int) {
    for _ in 0..<8 {
      let port = Int.random(in: 20_000..<60_000)
      let daemon = Process()
      daemon.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      daemon.arguments = [
        "git", "daemon", "--listen=127.0.0.1", "--port=\(port)",
        "--base-path=\(baseDir.path)", "--export-all", "--enable=receive-pack", baseDir.path,
      ]
      daemon.standardOutput = FileHandle.nullDevice
      daemon.standardError = FileHandle.nullDevice
      try daemon.run()
      for _ in 0..<50 {
        if !daemon.isRunning { break }
        if try runGit(["ls-remote", "git://127.0.0.1:\(port)/\(repoName)"]) == 0, daemon.isRunning {
          return (daemon, port)
        }
        Thread.sleep(forTimeInterval: 0.1)
      }
      if daemon.isRunning { daemon.terminate() }
    }
    throw TestSkip.missing("git daemon could not be started on loopback")
  }

  func testPreReceiveHookRejectionFailsThePush() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("relay-reject-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let serveDir = tmp.appendingPathComponent("serve")
    // Unique, so no other daemon on the machine serves it (see startDaemon).
    let repoName = "relay-\(UUID().uuidString).git"
    let relay = serveDir.appendingPathComponent(repoName)
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)

    // A pre-receive hook that declines every ref update.
    let hook = relay.appendingPathComponent("hooks/pre-receive")
    try FileManager.default.createDirectory(at: hook.deletingLastPathComponent(), withIntermediateDirectories: true)
    try "#!/bin/sh\necho 'protected: pushes are not allowed' >&2\nexit 1\n".write(to: hook, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: hook.path)

    let root = tmp.appendingPathComponent("a")
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    try "hello\n".write(to: root.appendingPathComponent("hello.md"), atomically: true, encoding: .utf8)

    let (daemon, port) = try startDaemon(baseDir: serveDir, repoName: repoName)
    defer { daemon.terminate(); daemon.waitUntilExit() }
    let remoteUrl = "git://127.0.0.1:\(port)/\(repoName)"

    let service = RemoteRelaySyncService(repoPath: root, repoId: "relay-reject-repo", deviceId: "a", writeLock: NoopRepoWriteLock(), privacyCheck: .trustingLoopbackTestServers)
    let summary = await service.sync(remoteUrl: remoteUrl, credentials: nil)
    XCTAssertEqual(summary.status, .error, "a declined push must not report success: \(summary.message)")
    XCTAssertNil(summary.pushedHead)
    XCTAssertTrue(summary.message.lowercased().contains("rejected"), summary.message)

    // Nothing landed on the relay.
    let relayRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    XCTAssertTrue(relayRefs.isEmpty, "\(relayRefs)")
  }
}
