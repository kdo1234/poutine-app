import XCTest
import PoutineSyncTestSupport
@testable import PoutineGitCore
import PoutineSyncCore

/// Remote Sync integration tests (docs/shared-vaults-design.md). A LOCAL BARE repository
/// stands in for GitLab/GitHub: simulated devices (temp repos with stamped vault ids) converge
/// exclusively THROUGH the remote's one shared `main` — fetch, merge, push — via the production
/// `RemoteRelaySyncService`, which routes the fetched `main` through the existing passive-import
/// machinery. No networking; no direct device↔device bundles.
final class RemoteRelayConvergenceTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let vaultId = "vault_relaytest01"
  private let driver = BundledLibGit2RepositoryDriver()

  private struct Device {
    let root: URL
    let id: String
    let service: RemoteRelaySyncService
  }

  private func makeTmp(_ prefix: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
  }

  private func makeDevice(_ id: String, under tmp: URL, vaultId: String? = nil, folder: String? = nil,
                          privacyCheck: RemoteRepositoryPrivacyCheck = RemoteRepositoryPrivacyCheck(),
                          retryPause: (@Sendable (Int) async -> Void)? = nil) async throws -> Device {
    let root = tmp.appendingPathComponent(folder ?? id)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try write(root: root, "settings/settings.yaml", "format: poutine.settings.v1\nvaultId: \(vaultId ?? self.vaultId)\nname: Relay Test Vault\n")
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let service = RemoteRelaySyncService(repoPath: root, repoId: "relay-test-repo", deviceId: id, writeLock: NoopRepoWriteLock(), privacyCheck: privacyCheck, retryPause: retryPause)
    return Device(root: root, id: id, service: service)
  }

  private func write(root: URL, _ path: String, _ contents: String) throws {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try contents.write(to: url, atomically: true, encoding: .utf8)
  }

  private func write(_ device: Device, _ path: String, _ contents: String) throws {
    try write(root: device.root, path, contents)
  }

  private func contents(root: URL, _ path: String) -> String? {
    try? String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
  }

  private func contents(_ device: Device, _ path: String) -> String? {
    try? String(contentsOf: device.root.appendingPathComponent(path), encoding: .utf8)
  }

  private func makeRelay(under tmp: URL) throws -> URL {
    let relay = tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    return relay
  }

  /// Byte-identical main trees: same committed file list, same bytes per file.
  private func assertConverged(_ a: Device, _ b: Device, file: StaticString = #filePath, line: UInt = #line) async throws {
    let filesA = try await driver.listFilesAtHead(repoPath: a.root).sorted()
    let filesB = try await driver.listFilesAtHead(repoPath: b.root).sorted()
    XCTAssertEqual(filesA, filesB, "committed file lists must match", file: file, line: line)
    for path in filesA {
      XCTAssertEqual(contents(a, path), contents(b, path), "\(path) differs between \(a.id) and \(b.id)", file: file, line: line)
    }
  }

  // MARK: - Empty-remote initialization

  func testEmptyRemoteInitializedByFirstPush() async throws {
    let tmp = makeTmp("relay-init")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)

    // Before any push: the remote is classified empty.
    let statusBefore = try await a.service.verifyRemote(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(statusBefore, .empty)

    try write(a, "notes/hello.md", "hello relay\n")
    let summary = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .complete, summary.message)
    XCTAssertNotNil(summary.pushedHead)

    // The first push created the remote's main, and nothing else.
    let relayRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    XCTAssertEqual(relayRefs, [RemoteSyncRefPolicy.mainRef: try XCTUnwrap(summary.pushedHead)])

    let statusAfter = try await a.service.verifyRemote(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(statusAfter, .matched)
  }

  // MARK: - Two-device convergence through the relay only

  func testTwoDevicesConvergeThroughBareRelayOnly() async throws {
    let tmp = makeTmp("relay-converge")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)

    // Push A → fetch on B → merge (B pushes its merged result in the same round).
    try write(a, "notes/from-a.md", "written on A\n")
    let pushA = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(pushA.status, .complete, pushA.message)

    try write(b, "notes/from-b.md", "written on B\n")
    let syncB = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(syncB.status, .complete, syncB.message)
    XCTAssertEqual(syncB.peerOutcomes.map(\.deviceId), ["origin"], "B must merge the remote's main")
    XCTAssertEqual(contents(b, "notes/from-a.md"), "written on A\n")

    // Fetch on A → merge: A converges to B's merged result.
    let syncA = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(syncA.status, .complete, syncA.message)
    XCTAssertEqual(contents(a, "notes/from-b.md"), "written on B\n")

    try await assertConverged(a, b)

    // One shared main: once both have synced, both are idle at once.
    for device in [a, b] {
      let idle = await device.service.sync(remoteUrl: relay.path, credentials: nil)
      XCTAssertEqual(idle.status, .complete, idle.message)
      XCTAssertTrue(idle.peerOutcomes.isEmpty, "an up-to-date main must not be re-applied on \(device.id)")
      XCTAssertNil(idle.pushedHead, "nothing new to push on \(device.id)")
    }
    try await assertConverged(a, b)
    let refs = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    XCTAssertEqual(Array(refs.keys), [RemoteSyncRefPolicy.mainRef], "the remote holds one main, no per-device branches")
  }

  // MARK: - Conflict surfacing + resolution-record propagation through the relay

  func testConflictAndResolutionRecordPropagateThroughRelay() async throws {
    let taskPath = "task/task.toml"
    func taskToml(title: String, updatedAt: String) -> String {
      "title = \"\(title)\"\nupdatedAt = \"\(updatedAt)\"\n"
    }
    let tmp = makeTmp("relay-conflict")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)

    // Seed shared history through the relay.
    try write(a, taskPath, taskToml(title: "base", updatedAt: "2026-01-01T00:00:00Z"))
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let seedB = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(seedB.status, .complete, seedB.message)
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    // Divergent same-field edits — a genuine conflict the merge must surface.
    try write(a, taskPath, taskToml(title: "alpha", updatedAt: "2026-01-05T00:00:00Z"))
    try write(b, taskPath, taskToml(title: "bravo", updatedAt: "2026-01-06T00:00:00Z"))
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    let conflicted = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(conflicted.status, .conflict, conflicted.message)
    let surfaced = try XCTUnwrap(conflicted.peerOutcomes.first?.result.conflicts)
    let titleConflict = try XCTUnwrap(surfaced.first { $0.field == "title" })

    // B resolves (keep A's value) exactly like the production resolution service.
    var store = try ConflictResolutionStore.load(repoPath: b.root)
    let key = ConflictResolutionStore.key(
      objectPath: taskPath, field: "title",
      local: titleConflict.localValue, remote: titleConflict.remoteValue
    )
    store.put(
      ConflictResolutionRecord(objectPath: taskPath, field: "title", resolvedValue: "\"alpha\"",
                               decision: "keepRemote", deviceId: "b", at: "2026-01-08T00:00:00.000Z"),
      forKey: key
    )
    try store.save(repoPath: b.root)

    // B re-syncs: the record resolves the conflict; the merged result + record push to the relay.
    let resolvedB = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(resolvedB.status, .complete, resolvedB.message)
    XCTAssertTrue(contents(b, taskPath)?.contains("title = \"alpha\"") == true)

    // A fetches: the record rides along and A converges to the same winner.
    let resolvedA = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(resolvedA.status, .complete, resolvedA.message)

    try await assertConverged(a, b)
    XCTAssertTrue(contents(a, taskPath)?.contains("title = \"alpha\"") == true)
    XCTAssertNotNil(try ConflictResolutionStore.load(repoPath: a.root).record(forKey: key),
                    "the resolution record must reach A through the relay")
  }

  // MARK: - Wrong-vault refusal

  func testRemoteBoundToDifferentVaultIsRefused() async throws {
    let tmp = makeTmp("relay-wrong-vault")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    // A device from a DIFFERENT vault must be refused on verify and sync.
    let other = try await makeDevice("c", under: tmp, vaultId: "vault_othervault99")
    do {
      _ = try await other.service.verifyRemote(remoteUrl: relay.path, credentials: nil)
      XCTFail("verify against another vault's remote must throw")
    } catch let error as RemoteGitRelayError {
      XCTAssertEqual(error, .wrongVault(remoteVaultId: vaultId, localVaultId: "vault_othervault99"))
    }
    // J4-1: a remote is never joined by a sync (fetches land in a scratch repo, and the remote
    // has no join rule): an unrelated vault, even a never-synced one with its own notes, is
    // refused and nothing merges.
    try write(other, "note/mine.md", "other vault\n")
    let summary = await other.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .error)
    XCTAssertTrue(summary.message.contains("different vault"), summary.message)
    XCTAssertEqual(VaultIdentity.readVaultId(vaultRoot: other.root), "vault_othervault99")
  }

  // MARK: - Y1 / Z9: the vault format reaches the relay

  /// The vault-format marker rides the pushed commit, so a device whose build is behind refuses a relay peer's newer format before its
  /// vault changes, and says which device to update.
  func testRelayPeerWithANewerVaultFormatIsRefused() async throws {
    let tmp = makeTmp("relay-format")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let devices = [try await makeDevice("a", under: tmp), try await makeDevice("b", under: tmp)]
    let (a, b) = (devices[0], devices[1])
    try write(a, "notes/shared.md", "v1\n")
    for device in devices {
      let first = await device.service.sync(remoteUrl: relay.path, credentials: nil)
      XCTAssertEqual(first.status, .complete, first.message)
    }
    XCTAssertEqual(contents(b, "notes/shared.md"), "v1\n")
    // A takes B's merge, so A's push below lands at once.
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    try write(a, PoutineVaultFormatMarker.relativePath, #"{"format":"poutine.vaultFormat.v99"}"#)
    try write(a, "notes/shared.md", "new shape\n")
    // A stands in for the newer build: it only pushes (this build would refuse its own marker).
    let pushNewer = await a.service.sync(remoteUrl: relay.path, credentials: nil, pushOnly: true)
    XCTAssertEqual(pushNewer.status, .complete, pushNewer.message)

    let refused = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(refused.status, .error)
    XCTAssertTrue(refused.message.contains("Update Poutine on"), refused.message)
    XCTAssertTrue(refused.message.contains("poutine.vaultFormat.v99"), refused.message)
    XCTAssertEqual(contents(b, "notes/shared.md"), "v1\n")
    XCTAssertNil(contents(b, PoutineVaultFormatMarker.relativePath))
  }

  func testNonEmptyForeignRemoteIsRefused() async throws {
    let tmp = makeTmp("relay-foreign")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = try await makeDevice("a", under: tmp)

    // A "foreign" remote: non-empty (a plain `main` branch) but with no Poutine vault in it,
    // the shape of an existing unrelated repository.
    let foreign = tmp.appendingPathComponent("foreign.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: foreign)
    let scratchRoot = tmp.appendingPathComponent("scratch")
    try FileManager.default.createDirectory(at: scratchRoot, withIntermediateDirectories: true)
    try write(root: scratchRoot, "README.md", "not a poutine relay\n")
    try await driver.ensureRepository(at: scratchRoot, mainBranch: "main", deviceBranch: "main")
    try await driver.stageAllVaultFiles(repoPath: scratchRoot, excluding: [])
    _ = try await driver.commit(
      repoPath: scratchRoot,
      message: "foreign",
      identity: GitCommitIdentity(name: "Foreign", email: "foreign@example.com"),
      branch: "main"
    )
    let process = Process()
    let processProgram = testProgram("git", ["-C", scratchRoot.path, "push", "--quiet", foreign.path, "main:refs/heads/main"])
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    try process.run()
    process.waitUntilExit()
    XCTAssertEqual(process.terminationStatus, 0, "test setup: CLI push to foreign bare repo failed")

    do {
      _ = try await a.service.verifyRemote(remoteUrl: foreign.path, credentials: nil)
      XCTFail("a non-empty remote without a Poutine vault must be refused")
    } catch let error as RemoteGitRelayError {
      XCTAssertEqual(error, .notAPoutineRelay)
    }
  }

  // MARK: - One shared main: races, read-only access, a backwards main

  /// Three devices edit before any of them syncs, then all sync at once: the pushes race, the
  /// ones refused as behind fetch, merge and push again, and every device ends on one main.
  func testThreeDevicesPushingAtOnceRetryAndConverge() async throws {
    let tmp = makeTmp("relay-race")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let seed = try await makeDevice("a", under: tmp)
    try write(seed, "notes/seed.md", "seed\n")
    _ = await seed.service.sync(remoteUrl: relay.path, credentials: nil)
    let devices = [seed, try await makeDevice("b", under: tmp), try await makeDevice("c", under: tmp)]
    for device in devices.dropFirst() {
      let first = await device.service.sync(remoteUrl: relay.path, credentials: nil)
      XCTAssertEqual(first.status, .complete, first.message)
    }
    for device in devices { try write(device, "notes/\(device.id).md", "from \(device.id)\n") }
    let rounds = await withTaskGroup(of: RemoteRelaySyncSummary.self) { group in
      for device in devices { group.addTask { await device.service.sync(remoteUrl: relay.path, credentials: nil) } }
      return await group.reduce(into: []) { $0.append($1) }
    }
    for round in rounds { XCTAssertEqual(round.status, .complete, round.message) }
    for device in devices { _ = await device.service.sync(remoteUrl: relay.path, credentials: nil) }
    for device in devices {
      for other in devices { XCTAssertEqual(contents(device, "notes/\(other.id).md"), "from \(other.id)\n", "\(device.id) has \(other.id)'s note") }
    }
    try await assertConverged(devices[0], devices[1])
    try await assertConverged(devices[1], devices[2])
  }

  /// The debounced push (`pushOnly`) pushes at once while the remote is where this device last
  /// saw it; when someone else pushed meanwhile, the push is refused as behind and the round
  /// fetches, merges and pushes instead, so neither side's work is lost.
  func testADebouncedPushBehindTheRemoteFetchesMergesAndPushes() async throws {
    let tmp = makeTmp("relay-behind")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try write(a, "notes/seed.md", "seed\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    _ = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    try write(a, "notes/a.md", "from a\n")
    let ahead = await a.service.sync(remoteUrl: relay.path, credentials: nil, pushOnly: true)
    XCTAssertEqual(ahead.status, .complete, ahead.message)
    XCTAssertNotNil(ahead.pushedHead)
    XCTAssertTrue(ahead.peerOutcomes.isEmpty, "the remote had not moved: nothing to merge")

    try write(b, "notes/b.md", "from b\n")
    let behind = await b.service.sync(remoteUrl: relay.path, credentials: nil, pushOnly: true)
    XCTAssertEqual(behind.status, .complete, behind.message)
    XCTAssertEqual(behind.peerOutcomes.map(\.deviceId), ["origin"], "B merged A's push before pushing")
    XCTAssertEqual(contents(b, "notes/a.md"), "from a\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(a, "notes/b.md"), "from b\n")
    try await assertConverged(a, b)
  }

  /// A token the server lets read but not push gets a read-only vault: the round fetches and
  /// merges, never pushes, and the local edit stays local.
  func testAReadOnlyTokenPullsButNeverPushes() async throws {
    let tmp = makeTmp("relay-readonly")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let writer = try await makeDevice("a", under: tmp)
    let reader = try await makeDevice("b", under: tmp, privacyCheck: .answering(push: .denied))
    try write(writer, "notes/shared.md", "from the writer\n")
    _ = await writer.service.sync(remoteUrl: relay.path, credentials: nil)
    let before = try await driver.listRefs(repoPath: relay, prefix: "refs/")

    try write(reader, "notes/mine.md", "the reader's own edit\n")
    let round = await reader.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(round.status, .complete, round.message)
    XCTAssertTrue(round.readOnly)
    XCTAssertNil(round.pushedHead)
    XCTAssertTrue(round.message.contains("read-only"), round.message)
    XCTAssertEqual(contents(reader, "notes/shared.md"), "from the writer\n")
    let after = try await driver.listRefs(repoPath: relay, prefix: "refs/")
    XCTAssertEqual(after, before, "a read-only token never changes the remote")
  }

  /// A remote main that moved backwards (a force push or a restore) is refused, and nothing is
  /// imported over the newer history this device already took from the remote.
  func testARemoteMainThatMovedBackwardsIsRefused() async throws {
    let tmp = makeTmp("relay-backwards")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try write(a, "notes/one.md", "one\n")
    let first = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let firstHead = try XCTUnwrap(first.pushedHead)
    _ = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    try write(a, "notes/two.md", "two\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    _ = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(b, "notes/two.md"), "two\n")

    // Someone force-pushes main back to the first head.
    try await driver.setRef(repoPath: relay, name: RemoteSyncRefPolicy.mainRef, to: firstHead)
    try write(a, "notes/three.md", "three\n")
    let refused = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(refused.status, .error)
    XCTAssertTrue(refused.message.contains("moved backwards"), refused.message)
    XCTAssertEqual(contents(b, "notes/two.md"), "two\n", "B keeps the newer history")
  }

  // MARK: - Open shared vault

  /// A member opens a shared vault from its address alone (no pairing): the clone is on main,
  /// has the vault's id, and its next round is an ordinary one that pushes back to the same main.
  func testOpenSharedVaultClonesMainAndTheCloneSyncsBack() async throws {
    let tmp = makeTmp("relay-clone")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    try write(a, "note/shared.md", "from a\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)

    let target = tmp.appendingPathComponent("b-clone")
    let cloned = try await RemoteSharedVaultClone.clone(into: target, remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(cloned.vaultId, vaultId)
    XCTAssertEqual(contents(Device(root: target, id: "b", service: a.service), "note/shared.md"), "from a\n")

    let b = RemoteRelaySyncService(repoPath: target, repoId: "relay-test-repo", deviceId: "b", writeLock: NoopRepoWriteLock())
    try write(root: target, "note/from-b.md", "from b\n")
    let round = await b.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(round.status, .complete, round.message)
    XCTAssertNotNil(round.pushedHead)
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(a, "note/from-b.md"), "from b\n")
  }

  /// An empty remote, or one holding no Poutine vault, is refused and leaves no folder behind;
  /// a folder that already holds files is never cloned into.
  func testOpenSharedVaultRefusesAnEmptyOrForeignRemoteAndANonEmptyFolder() async throws {
    let tmp = makeTmp("relay-clone-refused")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let empty = try makeRelay(under: tmp)
    let target = tmp.appendingPathComponent("clone")
    do {
      _ = try await RemoteSharedVaultClone.clone(into: target, remoteUrl: empty.path, credentials: nil)
      XCTFail("an empty remote holds no vault to open")
    } catch let error as RemoteGitRelayError {
      XCTAssertEqual(error, .notAPoutineRelay)
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))

    let busy = tmp.appendingPathComponent("busy")
    try write(root: busy, "mine.md", "mine\n")
    do {
      _ = try await RemoteSharedVaultClone.clone(into: busy, remoteUrl: empty.path, credentials: nil)
      XCTFail("a folder with files is never cloned into")
    } catch {
      XCTAssertTrue(String(describing: error).contains("already holds files"), "\(error)")
    }
    XCTAssertEqual(contents(root: busy, "mine.md"), "mine\n")
  }

  // MARK: - Erase a note from remote history (decision 6)

  /// The erasing device rewrites main and force-pushes it with an erase tag; another device that
  /// still holds the note rewrites its own copy the same way, keeps its own newer commit, and the
  /// note never comes back to the remote.
  func testAnEraseReachesTheOtherDevicesAndTheNoteNeverComesBack() async throws {
    let tmp = makeTmp("relay-erase")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try write(a, "note/secret.md", "secret\n")
    try write(a, "note/keep.md", "keep\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    _ = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(b, "note/secret.md"), "secret\n")

    try write(b, "note/b-later.md", "b's newer note\n")
    let erase = await a.service.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: "note/secret.md", previewOnly: false)
    XCTAssertEqual(erase.status, .complete, erase.message)

    let followed = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(followed.status, .complete, followed.message)
    XCTAssertNil(contents(b, "note/secret.md"), "B erased the note from its copy too")
    XCTAssertEqual(contents(b, "note/b-later.md"), "b's newer note\n", "B's own newer commit stays")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(a, "note/b-later.md"), "b's newer note\n")

    let remoteRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")
    let main = try XCTUnwrap(remoteRefs[RemoteSyncRefPolicy.mainRef])
    let log = Process()
    let logProgram = testProgram("git", ["-C", relay.path, "log", "--all", "--format=%H", "--", "note/secret.md"])
    log.executableURL = logProgram.url
    log.arguments = logProgram.arguments
    let pipe = Pipe()
    log.standardOutput = pipe
    try log.run()
    log.waitUntilExit()
    let touching = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    XCTAssertEqual(touching, "", "no commit reachable on the remote holds the note (main \(main))")
  }

  /// Two erases land before the other device syncs: it adopts both in one pass, loses both notes
  /// and keeps its own newer commit.
  func testTwoErasesBeforeAPeerSyncsAreBothAdopted() async throws {
    let tmp = makeTmp("relay-erase-two")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    try write(a, "note/secret-one.md", "one\n")
    try write(a, "note/secret-two.md", "two\n")
    try write(a, "note/keep.md", "keep\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    _ = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(contents(b, "note/secret-two.md"), "two\n")

    try write(b, "note/b-later.md", "b's newer note\n")
    for path in ["note/secret-one.md", "note/secret-two.md"] {
      let erase = await a.service.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: path, previewOnly: false)
      XCTAssertEqual(erase.status, .complete, erase.message)
    }

    let followed = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(followed.status, .complete, followed.message)
    XCTAssertNil(contents(b, "note/secret-one.md"), "B erased the first note")
    XCTAssertNil(contents(b, "note/secret-two.md"), "B erased the second note")
    XCTAssertEqual(contents(b, "note/keep.md"), "keep\n")
    XCTAssertEqual(contents(b, "note/b-later.md"), "b's newer note\n", "B's own newer commit stays")

    // The first erase's tag is replaced, not left: it would keep the second note reachable.
    for note in ["note/secret-one.md", "note/secret-two.md"] {
      let log = Process()
      let logProgram = testProgram("git", ["-C", relay.path, "log", "--all", "--format=%H", "--", note])
      log.executableURL = logProgram.url
      log.arguments = logProgram.arguments
      let pipe = Pipe()
      log.standardOutput = pipe
      try log.run()
      log.waitUntilExit()
      let touching = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
      XCTAssertEqual(touching, "", "no ref on the remote reaches \(note)")
    }
  }

  /// A protected main is refused before anything is rewritten.
  func testAnEraseOnAProtectedMainIsRefused() async throws {
    let tmp = makeTmp("relay-erase-protected")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp, privacyCheck: .answering(push: .allowed, mainProtected: true))
    try write(a, "note/secret.md", "secret\n")
    let pushed = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let erase = await a.service.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: "note/secret.md", previewOnly: false)
    XCTAssertEqual(erase.status, .error)
    XCTAssertTrue(erase.message.contains("protected"), erase.message)
    let main = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")[RemoteSyncRefPolicy.mainRef]
    XCTAssertEqual(main, pushed.pushedHead, "nothing was pushed")
    XCTAssertEqual(contents(a, "note/secret.md"), "secret\n")
  }

  /// PENDING-FORK: B's round stops on a conflict with A's `objects/task.toml`, holding the
  /// remote's main P pending, whose other change is `extraPath` (A's, after B's last completed
  /// round). Returns P.
  private func parkedRemoteImport(_ a: Device, _ b: Device, relay: URL, extraPath: String) async throws -> String {
    try write(a, "objects/task.toml", "title = \"base\"\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let seeded = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(seeded.status, .complete, seeded.message)
    try write(a, "objects/task.toml", "title = \"from A\"\n")
    try write(a, extraPath, "only in the parked import\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    try write(b, "objects/task.toml", "title = \"from B\"\n")
    let conflicted = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(conflicted.status, .conflict, conflicted.message)
    let refs = try await driver.refs(repoPath: b.root, names: [remotePendingRef])
    return try XCTUnwrap(refs[remotePendingRef])
  }

  private var remotePendingRef: String {
    GitRefPolicy.pendingRemoteTrackingBranch(deviceId: RemoteSyncRefPolicy.remotePeerId, branch: GitRefPolicy.mainBranch)
  }

  private func relayMain(_ relay: URL) async throws -> String {
    let refs = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")
    return try XCTUnwrap(refs[RemoteSyncRefPolicy.mainRef])
  }

  /// PENDING-FORK, a note-history erase: A erases a note only B's parked import holds. The erased
  /// main forks from the parked head; B rewrites the parked head the same way it rewrites its own
  /// main (`adoptErasures`), so the erased main is a descendant of it: B takes it, still stops on
  /// the conflict, and after B resolves the note is on neither B nor the remote.
  func testAnEraseOfANoteInTheParkedImportStaysErased() async throws {
    let tmp = makeTmp("relay-erase-parked")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    let parked = try await parkedRemoteImport(a, b, relay: relay, extraPath: "note/secret.md")

    let erase = await a.service.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: "note/secret.md", previewOnly: false)
    XCTAssertEqual(erase.status, .complete, erase.message)
    let erased = try await relayMain(relay)
    let forked = try await driver.isAncestor(repoPath: relay, ancestor: parked, descendant: erased)
    XCTAssertFalse(forked, "the erased main forks from the parked head")

    let followed = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(followed.status, .conflict, followed.message)
    let pending = try await driver.refs(repoPath: b.root, names: [remotePendingRef])[remotePendingRef]
    XCTAssertEqual(pending, erased)
    try await LibGit2VaultRepository(repoPath: b.root, repoId: "relay-test-repo", deviceId: "b", driver: driver)
      .commitResolvedMerge(from: RemoteSyncRefPolicy.remotePeerId, deviceId: "b")
    let pushed = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(pushed.status, .complete, pushed.message)
    XCTAssertNil(contents(b, "note/secret.md"))
    let touching = runGit(["log", "--all", "--format=%H", "--", "note/secret.md"], cwd: relay).out.trimmingCharacters(in: .whitespacesAndNewlines)
    XCTAssertEqual(touching, "", "the erased note came back to the remote")
    XCTAssertTrue(contents(b, "objects/task.toml")?.contains("from") == true)
  }

  /// PENDING-FORK, a restore from an older backup: the remote's main is restored to the head B
  /// last completed a round at, and a commit lands on top of it. That main descends from where
  /// B tracks the remote but forks from B's parked import: B keeps the parked head and stops,
  /// it never drops the parked commits.
  func testARemoteRestoredFromAnOlderBackupNeverDropsTheParkedImport() async throws {
    let tmp = makeTmp("relay-restored-parked")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    let b = try await makeDevice("b", under: tmp)
    let parked = try await parkedRemoteImport(a, b, relay: relay, extraPath: "note/a-only.md")
    let tracked = GitRefPolicy.remoteTrackingBranch(deviceId: RemoteSyncRefPolicy.remotePeerId, branch: GitRefPolicy.mainBranch)
    let trackedHead = try await driver.refs(repoPath: b.root, names: [tracked])[tracked]
    let older = try XCTUnwrap(trackedHead)
    let onTop = runGit(["commit-tree", "\(older)^{tree}", "-p", older, "-m", "After the restore"], cwd: relay).out.trimmingCharacters(in: .whitespacesAndNewlines)
    XCTAssertEqual(runGit(["update-ref", RemoteSyncRefPolicy.mainRef, onTop], cwd: relay).status, 0)

    let result = await b.service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(result.status, .error, result.message)
    let pending = try await driver.refs(repoPath: b.root, names: [remotePendingRef])[remotePendingRef]
    XCTAssertEqual(pending, parked, "the forked main replaced the parked import")
    XCTAssertEqual(contents(b, "note/a-only.md"), "only in the parked import\n")
  }

  // MARK: - Credential shape (no network)

  /// A remote on a path: `main` moves only from the head the round fetched. libgit2's local
  /// transport would write it with force, so a push racing another from the same fetched head
  /// dropped that push's commits; now the late one is behind and merges first.
  func testALocalRemotesMainMovesOnlyFromTheFetchedHead() async throws {
    let tmp = makeTmp("relay-cas")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let a = try await makeDevice("a", under: tmp)
    try write(a, "notes/one.md", "one\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let firstRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")
    let first = try XCTUnwrap(firstRefs[RemoteSyncRefPolicy.mainRef])
    try write(a, "notes/two.md", "two\n")
    _ = await a.service.sync(remoteUrl: relay.path, credentials: nil)
    let secondRefs = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")
    let second = try XCTUnwrap(secondRefs[RemoteSyncRefPolicy.mainRef])
    XCTAssertNotEqual(first, second)

    // A push that fetched `first` while `second` landed: behind, and main keeps `second`.
    XCTAssertEqual(try RemoteGitRelayTransport.moveMain(in: relay, from: "refs/poutine/incoming/late", to: first, expected: first), .behind)
    XCTAssertEqual(try RemoteGitRelayTransport.moveMain(in: relay, from: "refs/poutine/incoming/late", to: first, expected: nil), .behind, "an empty remote that got a main meanwhile")
    let kept = try await driver.listRefs(repoPath: relay, prefix: "refs/heads/")[RemoteSyncRefPolicy.mainRef]
    XCTAssertEqual(kept, second)
    XCTAssertEqual(try RemoteGitRelayTransport.moveMain(in: relay, from: "refs/poutine/incoming/next", to: second, expected: second), .pushed(head: second))
    let scratch = try await driver.listRefs(repoPath: relay, prefix: "refs/poutine/incoming/")
    XCTAssertEqual(scratch, [:], "no scratch ref stays on the remote")
  }

  /// A push that lost a race for the remote's ref lock is behind, like a non-fast-forward: the
  /// round fetches, merges and pushes again instead of failing.
  func testRefLockRaceCountsAsBehind() {
    XCTAssertTrue(RemoteGitRelayTransport.isBehind("failed to lock file '/srv/relay.git/refs/heads/main.lock' for writing: "))
    XCTAssertTrue(RemoteGitRelayTransport.isBehind("failed to create locked file '/srv/relay.git/refs/heads/main.lock': File exists"))
    XCTAssertTrue(RemoteGitRelayTransport.isBehind("cannot lock ref 'refs/heads/main': is at 1a2b but expected 3c4d"))
    XCTAssertTrue(RemoteGitRelayTransport.isBehind("non-fast-forward"))
    XCTAssertFalse(RemoteGitRelayTransport.isBehind("pre-receive hook declined"))
    XCTAssertFalse(RemoteGitRelayTransport.isBehind("protected branch hook declined"))
  }

  func testTokenCredentialShape() {
    // Default username falls back to the PAT placeholder; explicit username wins.
    XCTAssertEqual(RemoteGitCredentials(token: "tok").userpassPair().username, "x-access-token")
    XCTAssertEqual(RemoteGitCredentials(token: "tok").userpassPair().password, "tok")
    let named = RemoteGitCredentials(username: "example-user", token: "tok2").userpassPair()
    XCTAssertEqual(named.username, "example-user")
    XCTAssertEqual(named.password, "tok2")

    // Tokens embedded in URLs never survive into logs/errors.
    XCTAssertEqual(redactRemoteUrl("https://user:secret@github.com/k/vault.git"), "https://github.com/k/vault.git")
    XCTAssertEqual(redactRemoteUrl("https://github.com/k/vault.git"), "https://github.com/k/vault.git")
    XCTAssertEqual(redactRemoteUrl("/Users/example/relay.git"), "/Users/example/relay.git")
  }

  func testVaultNotStampedIsRefused() async throws {
    let tmp = makeTmp("relay-unstamped")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let relay = try makeRelay(under: tmp)
    let root = tmp.appendingPathComponent("unstamped")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    let service = RemoteRelaySyncService(repoPath: root, repoId: "relay-test-repo", deviceId: "u", writeLock: NoopRepoWriteLock())
    let summary = await service.sync(remoteUrl: relay.path, credentials: nil)
    XCTAssertEqual(summary.status, .error)
    XCTAssertTrue(summary.message.contains("no vault id"), summary.message)
  }
}
