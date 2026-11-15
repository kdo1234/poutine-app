import CryptoKit
import Foundation
import PoutineSyncCore
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

// FORK-CHOICE-3: the real service (MacLanSyncService over a real repository, no fake) with a forked
// question in the vault, driven through the command handler the helper's stdio loop calls. The
// fake services of the other helper tests never touch the repository, so they say nothing here.
// A stuck command fails its deadline rather than stalling the run (`answered`).

private let peer = "peer_b"
private let owned = "fork/parked.txt"
private let ownedBytes = "only in the parked head\n"
private let rolledBack = "fork/after-rollback.txt"
private let pendingRef = "refs/poutine/pending-remotes/\(peer)/main"
private let incomingRef = "refs/poutine/unrelated-history/\(peer)"

/// The work's answer, or nil when it is still running after `seconds` (`withDeadline`, which never waits on a
/// hung command the way leaving a task group would).
private func answered<T: Sendable>(within seconds: Double = 20, _ work: @escaping @Sendable () async -> T) async -> T? {
  await withDeadline(seconds: seconds, work)
}

/// Electron main's side of the stdio channel: grants each write section's hold and acks each draft flush.
private final class MainStandIn: Sendable {
  private let service = Mutex<MacLanSyncService?>(nil)
  func attach(_ service: MacLanSyncService) { self.service.withLock { $0 = service } }
  var emit: @Sendable (SyncHelperEvent) -> Void {
    { event in
      guard let id = event.commandId else { return }
      if event.kind == .queueHoldRequest { MacQueueHoldGrants.shared.grant(id) }
      if event.kind == .flushDraftsRequest, let service = self.service.withLock({ $0 }) {
        Task.detached { await service.completeDraftFlush(requestId: id) }
      }
    }
  }
}

/// A vault as a sync leaves it with a forked question: the parked head P under the peer's pending
/// ref with its clean output in the working tree (held by pending-merge-files.json), the peer's
/// forked head H under the question's ref, and the question.
private struct ForkedVault {
  let tmp: URL
  let repo: URL
  let main: String
  let parked: String
  let forked: String

  init(declined: Bool) throws {
    tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-fork-\(UUID().uuidString)")
    repo = tmp.appendingPathComponent("vault")
    try FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
    let repo = repo
    let git = { (args: [String], env: [String: String]) throws -> String in try ForkedVault.git(args, in: repo, env: env) }
    _ = try git(["init", "-q", "-b", "main"], [:])
    try "base\n".write(to: repo.appendingPathComponent("base.txt"), atomically: true, encoding: .utf8)
    _ = try git(["add", "."], [:])
    _ = try git(["commit", "-qm", "base"], [:])
    let base = try git(["rev-parse", "main"], [:])
    let commitAdding = { (path: String, contents: String) throws -> String in
      let index = ["GIT_INDEX_FILE": repo.appendingPathComponent(".git/fork-test.index").path]
      _ = try git(["read-tree", base], index)
      let file = repo.appendingPathComponent(".git/fork-test.blob")
      try contents.write(to: file, atomically: true, encoding: .utf8)
      let blob = try git(["hash-object", "-w", file.path], [:])
      _ = try git(["update-index", "--add", "--cacheinfo", "100644,\(blob),\(path)"], index)
      let tree = try git(["write-tree"], index)
      return try git(["commit-tree", tree, "-p", base, "-m", path], [:])
    }
    main = base
    parked = try commitAdding(owned, ownedBytes)
    forked = try commitAdding(rolledBack, "after the rollback\n")
    _ = try git(["update-ref", pendingRef, parked], [:])
    _ = try git(["update-ref", incomingRef, forked], [:])
    try FileManager.default.createDirectory(at: repo.appendingPathComponent("fork"), withIntermediateDirectories: true)
    try ownedBytes.write(to: repo.appendingPathComponent(owned), atomically: true, encoding: .utf8)
    let sync = repo.appendingPathComponent(".poutine/sync")
    try FileManager.default.createDirectory(at: sync, withIntermediateDirectories: true)
    try Self.writeJSON([owned: Self.digest(ownedBytes)], to: sync.appendingPathComponent("pending-merge-files.json"))
    let side = { (file: String) -> [String: Any] in ["commits": 1, "fileCount": 1, "files": [file]] }
    let question: [String: Any] = [
      "id": peer, "device": peer, "deviceName": "Travel iPad", "localHead": parked, "incomingHead": forked, "incomingRoots": [String](),
      "cause": "forked", "askedAt": "2026-11-01T00:00:00Z", "declined": declined, "localSide": side(owned), "incomingSide": side(rolledBack),
    ]
    try Self.writeJSON(["questions": [question]], to: sync.appendingPathComponent("unrelated-histories.json"))
  }

  static func digest(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  static func writeJSON(_ value: Any, to url: URL) throws {
    try JSONSerialization.data(withJSONObject: value).write(to: url)
  }

  func file(_ relative: String) -> URL { repo.appendingPathComponent(relative) }
  func refs(_ prefix: String) throws -> [String] {
    try Self.git(["for-each-ref", "--format=%(objectname)", prefix], in: repo, env: [:]).split(separator: "\n").map(String.init)
  }
  func removeRef(_ name: String) throws { _ = try Self.git(["update-ref", "-d", name], in: repo, env: [:]) }

  static func git(_ args: [String], in repo: URL, env: [String: String]) throws -> String {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    process.arguments = args
    process.currentDirectoryURL = repo
    let identity = ["GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid", "GIT_CONFIG_NOSYSTEM": "1"]
    process.environment = ProcessInfo.processInfo.environment.merging(identity) { $1 }.merging(env) { $1 }
    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw CocoaError(.fileReadUnknown, userInfo: ["git": args.joined(separator: " ")]) }
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

/// The real service and command handler over the vault, as the helper's main.swift builds them.
private func realHelper(_ vault: ForkedVault) -> SyncHelperCommandHandler {
  let trustDirectory = vault.tmp.appendingPathComponent("trust")
  let trustStore = FileTrustedDeviceStore(directory: trustDirectory)
  let main = MainStandIn()
  let service = MacLanSyncService(
    localDeviceId: "mac_test",
    localRepoId: "vault",
    repoPath: vault.repo.path,
    deviceName: "Test Mac",
    identityStore: MacDeviceIdentityStore(testDirectory: trustDirectory),
    trustStore: trustStore,
    backgroundPeers: { trustStore.activePairedDevicesSync() },
    trustStoreSync: { try trustStore.trustStoreSync() },
    wakeInfo: { nil },
    advertisesBonjour: false,
    emit: main.emit
  )
  main.attach(service)
  return SyncHelperCommandHandler(trustStore: trustStore, service: service, emit: main.emit)
}

private func answer(_ handler: SyncHelperCommandHandler, _ command: SyncHelperCommand) async -> [SyncHelperEvent]? {
  await answered { await handler.handle(command) }
}

/// Open or kept, the question leaves the helper answering every command, the transport's start
/// and the listing first of all (a kept one is what makes the listing read the pending head).
@Test(arguments: [false, true])
func aForkedQuestionInTheVaultLeavesTheRealHelperAnswering(declined: Bool) async throws {
  let vault = try ForkedVault(declined: declined)
  defer { try? FileManager.default.removeItem(at: vault.tmp) }
  let handler = realHelper(vault)

  #expect(await answer(handler, SyncHelperCommand(id: "start", command: .startSyncTransport)) != nil, "start_sync_transport answers")
  let listed = try #require(await answer(handler, SyncHelperCommand(id: "list", command: .listConflicts)), "list_conflicts answers")
  let conflicts = try #require(listed.first { $0.kind == .conflicts }, "\(listed.map(\.kind))")
  #expect(conflicts.unrelatedHistories?.map(\.id) == [peer])
  #expect(conflicts.unrelatedHistories?.first?.declined == declined)
  let paired = try #require(await answer(handler, SyncHelperCommand(id: "paired", command: .listPairedDevices)), "list_paired_devices answers")
  #expect(paired.contains { $0.kind == .pairedDevices })
}

/// Once the conflict stopped holding the parked head, a kept question has nothing left to ask.
@Test func aKeptQuestionWhoseConflictIsGoneIsNotListedByTheRealHelper() async throws {
  let vault = try ForkedVault(declined: true)
  defer { try? FileManager.default.removeItem(at: vault.tmp) }
  try vault.removeRef(pendingRef)
  let listed = try #require(await answer(realHelper(vault), SyncHelperCommand(id: "list", command: .listConflicts)))
  #expect(try #require(listed.first { $0.kind == .conflicts }).unrelatedHistories?.isEmpty == true)
}

/// A helper killed just after recording "Use the peer's" (PendingForkTake) finishes it as its
/// transport starts, in a write section, before any later sync or save.
@Test func aHelperStartFinishesAnInterruptedTake() async throws {
  let vault = try ForkedVault(declined: false)
  defer { try? FileManager.default.removeItem(at: vault.tmp) }
  let record = ".poutine/sync/fork-take-pending.json"
  let take: [String: Any] = [
    "device": peer, "branch": "main", "parkedHead": vault.parked, "mainHead": vault.main,
    "keptRef": "refs/poutine/kept-history/\(peer)-test", "restored": [String: String](), "removed": [owned: ForkedVault.digest(ownedBytes)],
  ]
  try ForkedVault.writeJSON(take, to: vault.file(record))

  #expect(await answer(realHelper(vault), SyncHelperCommand(id: "start", command: .startSyncTransport)) != nil)

  #expect(!FileManager.default.fileExists(atPath: vault.file(record).path), "the answer finished")
  #expect(try vault.refs(pendingRef).isEmpty)
  #expect(try vault.refs(incomingRef).isEmpty)
  #expect(try vault.refs("refs/poutine/kept-history/") == [vault.parked], "the parked commits stay under a ref")
  #expect(!FileManager.default.fileExists(atPath: vault.file(owned).path), "the parked head's output left the working tree")
  #expect(try UnrelatedHistories.list(repoPath: vault.repo).isEmpty)
}
