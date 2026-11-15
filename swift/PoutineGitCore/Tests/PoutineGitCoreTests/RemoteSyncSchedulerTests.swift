import Foundation
import Synchronization
@testable import PoutineGitCore
import PoutineSyncCore
import Testing

/// The Remote Sync schedule both platforms drive (docs/shared-vaults-design.md).
struct RemoteSyncSchedulerTests {
  private func vault(_ tmp: URL, _ name: String) async throws -> URL {
    let root = tmp.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: vault_scheduler01\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try await BundledLibGit2RepositoryDriver().ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return root
  }

  @Test func withoutARemoteNothingRunsAndARequestSaysSo() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("scheduler-none-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let root = try await vault(tmp, "a")
    let rounds = Rounds()
    let scheduler = RemoteSyncScheduler(service: { RemoteRelaySyncService(repoPath: root, repoId: "r", deviceId: "a", writeLock: NoopRepoWriteLock()) }, onBackgroundRound: { rounds.add($0) })
    await scheduler.backgroundRound()
    #expect(rounds.all.isEmpty)
    await #expect(throws: RemoteSyncSchedulerError.notConfigured) { _ = try await scheduler.round(pushOnly: false) }
    #expect(await scheduler.isConfigured == false)
  }

  @Test func aConfiguredRemoteRunsRequestedAndBackgroundRoundsAndAnEmptyAddressClearsIt() async throws {
    TestJSRuntime.install()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("scheduler-set-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let root = try await vault(tmp, "a")
    try "hello\n".write(to: root.appendingPathComponent("hello.md"), atomically: true, encoding: .utf8)
    let rounds = Rounds()
    let service = RemoteRelaySyncService(repoPath: root, repoId: "r", deviceId: "a", writeLock: NoopRepoWriteLock())
    let scheduler = RemoteSyncScheduler(interval: 3600, service: { service }, onBackgroundRound: { rounds.add($0) })
    await scheduler.configure(.init(remoteUrl: relay.path, credentials: nil))
    let requested = try await scheduler.round(pushOnly: false)
    #expect(requested.status == .complete, "\(requested.message)")
    #expect(requested.pushedHead != nil)
    await scheduler.backgroundRound()
    #expect(rounds.all.map(\.status) == [.complete])
    await scheduler.configure(.init(remoteUrl: "  ", credentials: nil))
    #expect(await scheduler.isConfigured == false)
  }
}

private final class Rounds: Sendable {
  private let summaries = Mutex<[RemoteRelaySyncSummary]>([])
  var all: [RemoteRelaySyncSummary] { summaries.withLock { $0 } }
  func add(_ summary: RemoteRelaySyncSummary) { summaries.withLock { $0.append(summary) } }
}
