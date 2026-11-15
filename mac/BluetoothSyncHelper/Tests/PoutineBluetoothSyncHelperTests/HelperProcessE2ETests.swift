import Foundation
import PoutineChaosTestSupport
import PoutineSyncCore
import PoutineTestSkip
import Synchronization
import XCTest

/// Process-level E2E (sync-test-depth §5.7): two REAL `PoutineLanSyncHelper`
/// processes on loopback, driven over the same stdio JSON protocol Electron
/// uses. Identity keys + trust stores are files (`POUTINE_HELPER_TEST_TRUST_DIR`,
/// never the Keychain), Bonjour is off (`POUTINE_HELPER_NO_BONJOUR`) and peers
/// are reached via `set_peer_endpoint`. Covers ready → start_sync_transport →
/// advertise/pair with a scanned QR payload or typed code → sync (both directions converge) →
/// list_conflicts, plus `kill -9` of a helper mid-sync, respawn, and recovery.
final class HelperProcessE2ETests: XCTestCase {
  private var helpers: [HelperProcess] = []

  override func tearDown() {
    for helper in helpers { helper.kill9() }
    helpers = []
    super.tearDown()
  }

  private static var helperBinary: URL? {
    for bundle in Bundle.allBundles where bundle.bundlePath.hasSuffix(".xctest") {
      let url = bundle.bundleURL.deletingLastPathComponent().appendingPathComponent("PoutineLanSyncHelper")
      if FileManager.default.isExecutableFile(atPath: url.path) { return url }
    }
    return nil
  }

  @discardableResult
  private func git(_ args: [String], in dir: URL) -> String {
    var env = ProcessInfo.processInfo.environment
    env["GIT_AUTHOR_NAME"] = "Poutine Test"; env["GIT_AUTHOR_EMAIL"] = "test@poutine.app"
    env["GIT_COMMITTER_NAME"] = "Poutine Test"; env["GIT_COMMITTER_EMAIL"] = "test@poutine.app"
    return runTestProcess(["git"] + args, in: dir, environment: env).out
  }

  private func makeVaults(under tmp: URL) throws -> (a: URL, b: URL) {
    let a = tmp.appendingPathComponent("vault-a"), b = tmp.appendingPathComponent("vault-b")
    try FileManager.default.createDirectory(at: a.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: vault_helpere2e01\nname: Helper E2E\n".write(to: a.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try ".poutine/\n".write(to: a.appendingPathComponent(".gitignore"), atomically: true, encoding: .utf8)
    try "seed\n".write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8)
    git(["init", "-q", "-b", "main"], in: a)
    git(["add", "-A"], in: a)
    git(["commit", "-q", "-m", "seed"], in: a)
    git(["clone", "-q", a.path, b.path], in: tmp)
    git(["remote", "remove", "origin"], in: b)
    return (a, b)
  }

  private func spawn(_ id: String, repo: URL, tmp: URL, environment: [String: String] = [:]) throws -> HelperProcess {
    guard let binary = Self.helperBinary else { throw TestSkip.missing("PoutineLanSyncHelper binary not built next to the test bundle") }
    let helper = try HelperProcess(binary: binary, deviceId: id, repo: repo, trustDir: tmp.appendingPathComponent("trust-\(id)"), environment: environment)
    helpers.append(helper)
    try helper.waitUntilReady()
    return helper
  }

  /// start_sync_transport → the listener's ephemeral port.
  private func startTransport(_ helper: HelperProcess) throws -> Int {
    helper.send(["command": "start_sync_transport"])
    let started = try helper.waitFor("sync_transport_started") { $0.kind == "sync_transport_started" }
    guard let message = started.message, let range = message.range(of: #"port (\d+)"#, options: .regularExpression),
          let port = Int(message[range].dropFirst(5)) else {
      throw HelperProtocolMismatch(description: "could not read the helper's listening port from: \(started.message ?? "nil")")
    }
    return port
  }

  private func pair(advertiser: HelperProcess, advertiserPort: Int, responder: HelperProcess) throws {
    let advertiseId = advertiser.send([
      "command": "advertise", "pairingSessionId": "session-\(UUID().uuidString)",
      "nonce": UUID().uuidString, "localDeviceName": advertiser.deviceId,
    ])
    let advertised = try advertiser.waitFor("advertise reply") { $0.commandId == advertiseId }
    // The responder "scans" the QR payload from the advertise reply (v2: secret + key fingerprint).
    let invitation = try XCTUnwrap(advertised.raw["pairingInvitation"] as? [String: Any], "advertise must return the QR invitation")
    let qrPayload = try XCTUnwrap(invitation["uri"] as? String)
    XCTAssertTrue(qrPayload.hasPrefix("poutine-pair:v2?"))
    XCTAssertFalse((invitation["qrModules"] as? [String] ?? []).isEmpty)
    // No Bonjour here: the endpoint is stored under the locator the code makes, as discovery would.
    let locator = try XCTUnwrap(PairingLocator.token(code: try PairingInvitation.parse(qrPayload).code))
    responder.send(["command": "set_peer_endpoint", "deviceId": PairingLocator.endpointKey(token: locator), "peerPort": advertiserPort])
    responder.send(["command": "pair", "pairingCode": qrPayload])
    _ = try responder.waitFor("responder paired") { $0.kind == "paired" }
    _ = try advertiser.waitFor("advertiser paired") { $0.kind == "paired" }
  }

  private func connect(_ helper: HelperProcess, to peer: HelperProcess, port: Int) throws {
    let id = helper.send(["command": "set_peer_endpoint", "deviceId": peer.deviceId, "peerPort": port])
    _ = try helper.waitFor("endpoint set") { $0.commandId == id }
  }

  private func waitUntil(_ what: String, timeout: TimeInterval = 40, _ condition: () -> Bool) throws {
    if pollUntil(timeout: timeout, condition) { return }
    let transcript = helpers.map { "\($0.deviceId):\n\($0.transcript(last: 25))" }.joined(separator: "\n")
    XCTFail("timed out waiting for \(what)\n\(transcript)")
    throw HelperTimeout(description: "aborting after timeout: \(what)")
  }

  private func contents(_ repo: URL, _ path: String) -> String? {
    try? String(contentsOf: repo.appendingPathComponent(path), encoding: .utf8)
  }

  private func converged(_ a: URL, _ b: URL, files: [String: String]) -> Bool {
    files.allSatisfy { contents(a, $0.key) == $0.value && contents(b, $0.key) == $0.value }
      && git(["rev-parse", "main^{tree}"], in: a) == git(["rev-parse", "main^{tree}"], in: b)
  }

  private func assertCleanGit(_ repo: URL, file: StaticString = #filePath, line: UInt = #line) {
    for leftover in ["MERGE_HEAD", "index.lock"] {
      XCTAssertFalse(FileManager.default.fileExists(atPath: repo.appendingPathComponent(".git/\(leftover)").path), "\(repo.lastPathComponent) left .git/\(leftover)", file: file, line: line)
    }
    XCTAssertEqual(git(["status", "--porcelain", "--untracked-files=no"], in: repo), "", "tracked files must be committed", file: file, line: line)
  }

  // Shared with HelperSyncLatencyE2ETests (L1): the same vault/helper/pair setup.
  @discardableResult func gitForLatency(_ args: [String], in dir: URL) -> String { git(args, in: dir) }
  func makeVaultsForLatency(under tmp: URL) throws -> (a: URL, b: URL) { try makeVaults(under: tmp) }
  func spawnForLatency(_ id: String, repo: URL, tmp: URL) throws -> HelperProcess {
    guard let binary = Self.helperBinary else { throw TestSkip.missing("PoutineLanSyncHelper binary not built next to the test bundle") }
    let helper = try HelperProcess(binary: binary, deviceId: id, repo: repo, trustDir: tmp.appendingPathComponent("trust-\(id)"))
    try helper.waitUntilReady()
    return helper
  }
  func startTransportForLatency(_ helper: HelperProcess) throws -> Int { try startTransport(helper) }
  func pairForLatency(advertiser: HelperProcess, advertiserPort: Int, responder: HelperProcess) throws {
    try pair(advertiser: advertiser, advertiserPort: advertiserPort, responder: responder)
  }
  func connectForLatency(_ helper: HelperProcess, to peer: HelperProcess, port: Int) throws { try connect(helper, to: peer, port: port) }

  /// Main asks for the lasting device id at boot with one-shot arguments, before it configures the helper.
  func testDeviceIdSaveThenLoadPrintsTheSavedId() throws {
    guard let binary = Self.helperBinary else { throw TestSkip.missing("PoutineLanSyncHelper binary not built next to the test bundle") }
    let trustDir = FileManager.default.temporaryDirectory.appendingPathComponent("helper-e2e-device-id-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: trustDir) }
    var env = ProcessInfo.processInfo.environment
    env["POUTINE_HELPER_TEST_TRUST_DIR"] = trustDir.path
    XCTAssertEqual(runTestProcess([binary.path, "--device-id-save", "device-xyz"], environment: env).status, 0)
    let loaded = runTestProcess([binary.path, "--device-id-load"], environment: env)
    XCTAssertEqual(loaded.out.trimmingCharacters(in: .whitespacesAndNewlines), "device-xyz")
  }

  /// HelperChaosE2ETests kill -9 seed 3: a helper killed after a sync moved main but before
  /// it checked the new tree out leaves a PendingCheckout record, and Electron's snapshot
  /// commit waits while it is there. The next helper finishes that checkout as its transport
  /// starts, not at its next sync.
  func testTheTransportStartFinishesACheckoutAKilledSyncLeft() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-e2e-checkout-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, _) = try makeVaults(under: tmp)
    let head = { self.git(["rev-parse", "HEAD"], in: repoA).trimmingCharacters(in: .whitespacesAndNewlines) }
    let from = head()
    // The peer's commit moved onto main, the index and working tree still on `from`.
    git(["checkout", "-q", "-b", "peer"], in: repoA)
    try "from the peer\n".write(to: repoA.appendingPathComponent("peer.md"), atomically: true, encoding: .utf8)
    git(["add", "peer.md"], in: repoA)
    git(["commit", "-q", "-m", "peer"], in: repoA)
    let to = head()
    git(["checkout", "-q", "main"], in: repoA)
    git(["update-ref", "refs/heads/main", to], in: repoA)
    let record = repoA.appendingPathComponent(".poutine/sync/checkout-pending.json")
    try FileManager.default.createDirectory(at: record.deletingLastPathComponent(), withIntermediateDirectories: true)
    try #"{"branch":"main","from":"\#(from)","paths":["peer.md"],"to":"\#(to)"}"#.write(to: record, atomically: true, encoding: .utf8)
    XCTAssertEqual(git(["status", "--porcelain", "--untracked-files=no"], in: repoA), "D  peer.md", "the state a kill leaves")

    _ = try startTransport(try spawn("helper-a", repo: repoA, tmp: tmp))
    XCTAssertFalse(FileManager.default.fileExists(atPath: record.path), "the record is gone once the transport started")
    XCTAssertEqual(try String(contentsOf: repoA.appendingPathComponent("peer.md"), encoding: .utf8), "from the peer\n")
    XCTAssertEqual(git(["status", "--porcelain", "--untracked-files=no"], in: repoA), "")
  }

  /// Wave 7 (two Macs): the Mac helper merged with the no-op conflict resolver, so every
  /// concurrent edit to one file landed in the conflict inbox whole-file — a joining vault's
  /// settings.yaml (only createdAt differs), the seeded Inbox project — where
  /// iOS merges them field by field (StructuredPoutineGitConflictResolver).
  func testConcurrentEditsToDifferentFieldsMergeWithoutConflicts() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-e2e-merge-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try makeVaults(under: tmp)
    let task = "format = \"poutine.task.v1\"\nid = \"task_merge01\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"Plan\"\nurgent = false\nstatus = \"open\"\n"
    try FileManager.default.createDirectory(at: repoA.appendingPathComponent("task"), withIntermediateDirectories: true)
    try task.write(to: repoA.appendingPathComponent("task/task_merge01.toml"), atomically: true, encoding: .utf8)
    git(["add", "-A"], in: repoA)
    git(["commit", "-q", "-m", "task"], in: repoA)
    git(["fetch", "-q", repoA.path, "main:shared"], in: repoB)
    git(["merge", "-q", "--ff-only", "shared"], in: repoB)
    git(["branch", "-q", "-D", "shared"], in: repoB)

    let a = try spawn("helper-a", repo: repoA, tmp: tmp)
    let b = try spawn("helper-b", repo: repoB, tmp: tmp)
    let portA = try startTransport(a)
    let portB = try startTransport(b)
    try pair(advertiser: a, advertiserPort: portA, responder: b)
    try connect(a, to: b, port: portB)
    try connect(b, to: a, port: portA)

    try task.replacingOccurrences(of: "name = \"Plan\"", with: "name = \"Plan the retro\"")
      .write(to: repoA.appendingPathComponent("task/task_merge01.toml"), atomically: true, encoding: .utf8)
    try task.replacingOccurrences(of: "urgent = false", with: "urgent = true")
      .write(to: repoB.appendingPathComponent("task/task_merge01.toml"), atomically: true, encoding: .utf8)
    // Both saves are committed, as the desktop app does on save.
    for repo in [repoA, repoB] { git(["commit", "-qam", "edit"], in: repo) }
    let syncId = b.send(["command": "sync", "deviceId": a.deviceId])
    let outcome = try b.waitFor("sync result") { $0.commandId == syncId && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(outcome.kind, "sync_complete", outcome.message ?? "")
    // B may not own the connection: then its `sync` only notifies A ("it will sync back")
    // and completes at once, and the merge lands moments later. Wait for it — a conflict
    // would keep B's own value forever and time out here.
    let bothFields = { (repo: URL) -> Bool in
      let text = self.contents(repo, "task/task_merge01.toml") ?? ""
      return text.contains("name = \"Plan the retro\"") && text.contains("urgent = true")
    }
    try waitUntil("both edits merged on both devices", timeout: 20) { bothFields(repoA) && bothFields(repoB) }
    for helper in [a, b] {
      let listId = helper.send(["command": "list_conflicts"])
      let listed = try helper.waitFor("list_conflicts") { $0.commandId == listId }
      XCTAssertEqual((listed.raw["conflictEntries"] as? [Any])?.count ?? -1, 0, "different fields must merge, not conflict: \(listed.raw)")
    }
  }

  /// Multi-device soak finding: B unpaired A while A kept saving. Every A auto-sync to B
  /// failed and was rerun at once; each held A's repo write lock for the full 5 s draft-
  /// flush timeout, because the flush ack sat in stdin behind a lock-needing command the
  /// stdio loop was awaiting (a conflict resolve). The helper stopped answering, and the
  /// desktop app — which takes the same lock to commit a save — waited forever.
  func testALockNeedingCommandAndTheAppStillGetTheLockWhileAutoSyncKeepsFailing() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-e2e-starve-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try makeVaults(under: tmp)
    let a = try spawn("helper-a", repo: repoA, tmp: tmp)
    let b = try spawn("helper-b", repo: repoB, tmp: tmp)
    let portA = try startTransport(a)
    let portB = try startTransport(b)
    try pair(advertiser: a, advertiserPort: portA, responder: b)
    try connect(a, to: b, port: portB)
    try connect(b, to: a, port: portA)
    _ = try a.waitFor("A connected to B") { $0.kind == "sync_peer_connected" }
    let revokeId = b.send(["command": "revoke", "deviceId": a.deviceId])
    _ = try b.waitFor("B revoked A") { $0.commandId == revokeId && $0.kind == "revoked" }

    // A keeps saving (committing under the shared write lock, like the desktop app), so
    // its auto-sync to B keeps firing and failing.
    let lockDir = repoA.appendingPathComponent(".poutine/sync/.writer.lock")
    let saving = SaveLoop(repo: repoA, lockDir: lockDir, harness: self, helper: a)
    saving.start()
    defer { saving.stop() }
    try waitUntil("A's saves and failed auto-syncs") { saving.saves > 3 && saving.failedSyncs >= 2 }
    for attempt in 1 ... 3 {
      let started = Date()
      // A lock-needing command (an unknown conflict id: it takes the lock, then fails).
      let resolveId = a.send(["command": "resolve_conflict", "conflictId": "none", "decision": "keepLocal"])
      _ = try a.waitFor("resolve reply \(attempt)", timeout: 60) { $0.commandId == resolveId }
      let waited = Date().timeIntervalSince(started)
      XCTAssertLessThan(waited, 8, "attempt \(attempt): a lock-needing command waited \(String(format: "%.1f", waited)) s\n\(a.transcript(last: 12))")
    }
    XCTAssertLessThan(saving.longestLockWait, 8, "the app waited \(String(format: "%.1f", saving.longestLockWait)) s for the repo write lock")
    XCTAssertGreaterThan(saving.saves, 3)
  }

  func testTwoHelperProcessesPairSyncAndSurviveKill9() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-e2e-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try makeVaults(under: tmp)
    let a = try spawn("helper-a", repo: repoA, tmp: tmp)
    var b = try spawn("helper-b", repo: repoB, tmp: tmp)
    let portA = try startTransport(a)
    var portB = try startTransport(b)

    try pair(advertiser: a, advertiserPort: portA, responder: b)
    try connect(a, to: b, port: portB)
    try connect(b, to: a, port: portA)

    // 1. Sync: each side's edit reaches the other.
    try "from A\n".write(to: repoA.appendingPathComponent("a.md"), atomically: true, encoding: .utf8)
    try "from B\n".write(to: repoB.appendingPathComponent("b.md"), atomically: true, encoding: .utf8)
    let syncId = a.send(["command": "sync", "deviceId": b.deviceId])
    let outcome = try a.waitFor("sync result") { $0.commandId == syncId && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(outcome.kind, "sync_complete", outcome.message ?? "")
    try waitUntil("first convergence") { converged(repoA, repoB, files: ["a.md": "from A\n", "b.md": "from B\n"]) }

    // 2. The conflict inbox answers over the protocol (nothing conflicted).
    let listId = b.send(["command": "list_conflicts"])
    let listed = try b.waitFor("list_conflicts") { $0.commandId == listId }
    XCTAssertEqual(listed.kind, "conflicts")

    // 3. kill -9 the passive helper mid-sync, respawn it, and recover.
    let big = (0 ..< 40000).map { "line \($0) \(UUID().uuidString)" }.joined(separator: "\n") + "\n"
    try big.write(to: repoA.appendingPathComponent("big.md"), atomically: true, encoding: .utf8)
    try "B again\n".write(to: repoB.appendingPathComponent("b2.md"), atomically: true, encoding: .utf8)
    _ = a.send(["command": "sync", "deviceId": b.deviceId])
    _ = try? b.waitFor("passive sync activity", timeout: 10) { $0.kind == "progress" && $0.status != nil }
    b.kill9()
    helpers.removeAll { $0 === b }
    b = try spawn("helper-b", repo: repoB, tmp: tmp)
    portB = try startTransport(b)
    try connect(a, to: b, port: portB)
    try connect(b, to: a, port: portA)
    try waitUntil("recovery after kill -9") {
      let retryId = a.send(["command": "sync", "deviceId": b.deviceId])
      _ = try? a.waitFor("retry result", timeout: 20) { $0.commandId == retryId && ($0.kind == "sync_complete" || $0.kind == "error") }
      return converged(repoA, repoB, files: ["a.md": "from A\n", "b.md": "from B\n", "b2.md": "B again\n", "big.md": big])
    }
    assertCleanGit(repoA)
    assertCleanGit(repoB)
    XCTAssertEqual(git(["fsck", "--no-dangling"], in: repoB).contains("error"), false)
  }

  /// The owner's flow (36b/36d), through two real helper processes: A's vault is created and used, B is
  /// installed fresh with its own new vault. B pairs with A's code and joins A's vault (whichever
  /// vault id is smaller), and the sync is accepted. With `restart`, both helpers are killed and
  /// relaunched between pairing and that sync.
  func testAFreshlyPairedDeviceJoinsTheOwnersVaultOnItsFirstSync() throws {
    for restart in [false, true] {
      try runPairedJoin(restart: restart)
    }
  }

  /// The same join with A's connect-time sync moved against B's first sync: each of A's
  /// background syncs starts 0-400 ms late (`POUTINE_HELPER_TEST_BACKGROUND_SYNC_DELAY_MS`), so B
  /// gets further into its sync before they cross. Several rounds, since where they cross varies.
  func testAFreshlyPairedDeviceJoinsWhenThePeersConnectTimeSyncOverlapsItsFirstSync() throws {
    continueAfterFailure = false
    for _ in 0..<6 {
      try runPairedJoin(restart: false, environmentOfA: ["POUTINE_HELPER_TEST_BACKGROUND_SYNC_DELAY_MS": "400"])
    }
  }

  private func runPairedJoin(restart: Bool, environmentOfA: [String: String] = [:]) throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-join-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let repoA = try makeCreatedVault("vault-a", vaultId: "vault_zzzzzzzzzzzz", under: tmp)
    let repoB = try makeCreatedVault("vault-b", vaultId: "vault_aaaaaaaaaaaa", under: tmp) // smaller id
    try "used on A\n".write(to: repoA.appendingPathComponent("a.md"), atomically: true, encoding: .utf8)
    var a = try spawn("helper-a", repo: repoA, tmp: tmp, environment: environmentOfA)
    var b = try spawn("helper-b", repo: repoB, tmp: tmp)
    var portA = try startTransport(a)
    var portB = try startTransport(b)
    try pair(advertiser: a, advertiserPort: portA, responder: b)
    if restart {
      for helper in [a, b] { helper.kill9() }
      helpers.removeAll()
      a = try spawn("helper-a", repo: repoA, tmp: tmp, environment: environmentOfA)
      b = try spawn("helper-b", repo: repoB, tmp: tmp)
      portA = try startTransport(a)
      portB = try startTransport(b)
    }
    try connect(a, to: b, port: portB)
    try connect(b, to: a, port: portA)
    // B's sync overlaps A's connect-time sync: crossed syncs settle on A's, and neither fails.
    let syncId = b.send(["command": "sync", "deviceId": a.deviceId])
    let outcome = try b.waitFor("join sync result", timeout: 40) { $0.commandId == syncId && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(outcome.kind, "sync_complete", "restart \(restart): \(outcome.message ?? "")\n\(b.transcript(last: 20))\n\(a.transcript(last: 20))")
    // B's own sync may only notify A ("it will sync back"): then a.md comes with A's sync back,
    // and B has it once B's passive sync_complete lists it (A's checkout writes it in place).
    func bringsA(_ event: HelperProcess.Event) -> Bool {
      (event.raw["changedPaths"] as? [[String: Any]])?.contains { $0["path"] as? String == "a.md" } == true
    }
    if !bringsA(outcome) {
      try b.waitFor("restart \(restart): B's passive sync of A's vault", timeout: 40) {
        $0.kind == "sync_complete" && $0.raw["passive"] as? Bool == true && bringsA($0)
      }
    }
    // Read B's files only once the sync that writes A's vault into them has completed: while A's
    // sync back writes its merge into B, settings/settings.yaml is briefly absent or empty, even
    // when B joined (vault_join) before its own heads-only sync_complete.
    let settingsB = contents(repoB, "settings/settings.yaml")
    XCTAssertTrue(settingsB?.contains("vault_zzzzzzzzzzzz") == true, "restart \(restart): B joins A's vault; B's settings.yaml: \(settingsB ?? "absent")")
    XCTAssertEqual(contents(repoB, "a.md"), "used on A\n", "restart \(restart)")
    for helper in helpers { helper.kill9() }
    helpers.removeAll()
  }

  /// A vault created on its own device: its own history and vault id, never synced.
  private func makeCreatedVault(_ name: String, vaultId: String, under tmp: URL) throws -> URL {
    let root = tmp.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\nname: \(name)\n".write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try ".poutine/\n".write(to: root.appendingPathComponent(".gitignore"), atomically: true, encoding: .utf8)
    git(["init", "-q", "-b", "main"], in: root)
    git(["add", "-A"], in: root)
    git(["commit", "-q", "-m", "create \(name)"], in: root)
    return root
  }
}

/// Multi-vault runtime (M1): ONE helper process per device serving TWO mounted vaults
/// (the launch --repo-path plus one add_repo), each with its own engine/port. Each vault
/// syncs only with its counterpart on the other device; events carry repoPath/vaultId;
/// removing a vault stops only its context.
final class HelperMultiVaultE2ETests: XCTestCase {
  private var helpers: [HelperProcess] = []

  override func tearDown() {
    for helper in helpers { helper.kill9() }
    helpers = []
    super.tearDown()
  }

  private static var helperBinary: URL? {
    for bundle in Bundle.allBundles where bundle.bundlePath.hasSuffix(".xctest") {
      let url = bundle.bundleURL.deletingLastPathComponent().appendingPathComponent("PoutineLanSyncHelper")
      if FileManager.default.isExecutableFile(atPath: url.path) { return url }
    }
    return nil
  }

  private func contents(_ repo: URL, _ path: String) -> String? {
    try? String(contentsOf: repo.appendingPathComponent(path), encoding: .utf8)
  }

  /// A seeded vault with its own git history plus a clone of it for the other device.
  private func makeVaultPair(_ name: String, vaultId: String, under tmp: URL, harness: HelperProcessE2ETests) throws -> (a: URL, b: URL) {
    let a = tmp.appendingPathComponent("\(name)-a"), b = tmp.appendingPathComponent("\(name)-b")
    try FileManager.default.createDirectory(at: a.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try "format: poutine.settings.v1\nvaultId: \(vaultId)\nname: \(name)\n".write(to: a.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    try ".poutine/\n".write(to: a.appendingPathComponent(".gitignore"), atomically: true, encoding: .utf8)
    try "\(name) seed\n".write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8)
    harness.gitForLatency(["init", "-q", "-b", "main"], in: a)
    harness.gitForLatency(["add", "-A"], in: a)
    harness.gitForLatency(["commit", "-q", "-m", "seed \(name)"], in: a)
    harness.gitForLatency(["clone", "-q", a.path, b.path], in: tmp)
    harness.gitForLatency(["remote", "remove", "origin"], in: b)
    return (a, b)
  }

  /// Every `sync_transport_started` of `helper`, keyed by the repo it was tagged with.
  private func transportPorts(_ helper: HelperProcess, repos: [URL]) throws -> [String: Int] {
    helper.send(["command": "start_sync_transport"])
    var ports: [String: Int] = [:]
    while ports.count < repos.count {
      let started = try helper.waitFor("sync_transport_started") { $0.kind == "sync_transport_started" }
      guard let repo = started.raw["repoPath"] as? String, let message = started.message,
            let range = message.range(of: #"port (\d+)"#, options: .regularExpression),
            let port = Int(message[range].dropFirst(5)) else {
        throw HelperProtocolMismatch(description: "untagged or unparsable transport start: \(started.raw)")
      }
      ports[repo] = port
    }
    return ports
  }

  func testOneHelperSyncsTwoMountedVaultsWithoutCrossVaultWrites() throws {
    guard let binary = Self.helperBinary else { throw TestSkip.missing("PoutineLanSyncHelper binary not built next to the test bundle") }
    let harness = HelperProcessE2ETests()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-multivault-\(UUID().uuidString)").resolvingSymlinksInPath()
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let work = try makeVaultPair("work", vaultId: "vault_workmv01", under: tmp, harness: harness)
    let home = try makeVaultPair("home", vaultId: "vault_homemv01", under: tmp, harness: harness)

    let a = try HelperProcess(binary: binary, deviceId: "mv-a", repo: work.a, trustDir: tmp.appendingPathComponent("trust-a")); helpers.append(a)
    let b = try HelperProcess(binary: binary, deviceId: "mv-b", repo: work.b, trustDir: tmp.appendingPathComponent("trust-b")); helpers.append(b)
    try a.waitUntilReady()
    try b.waitUntilReady()
    for (helper, repo) in [(a, home.a), (b, home.b)] {
      let addId = helper.send(["command": "add_repo", "repoPath": repo.path])
      let added = try helper.waitFor("repo_added") { $0.commandId == addId }
      XCTAssertEqual(added.kind, "repo_added")
      XCTAssertEqual(added.raw["repoPath"] as? String, repo.path)
      XCTAssertEqual(added.raw["vaultId"] as? String, "vault_homemv01")
    }
    let portsA = try transportPorts(a, repos: [work.a, home.a])
    let portsB = try transportPorts(b, repos: [work.b, home.b])
    XCTAssertEqual(Set(portsA.keys), [work.a.path, home.a.path])
    XCTAssertNotEqual(portsA[work.a.path], portsA[home.a.path])

    // Pair once (device-level, on each helper's first vault engine).
    let advertiseId = a.send(["command": "advertise", "pairingSessionId": "session-\(UUID().uuidString)", "nonce": UUID().uuidString, "localDeviceName": "mv-a"])
    let advertised = try a.waitFor("advertise reply") { $0.commandId == advertiseId }
    // Typed-code fallback: the grouped code shown under the QR.
    let typedCode = try XCTUnwrap((advertised.raw["pairingInvitation"] as? [String: Any])?["code"] as? String)
    let locator = try XCTUnwrap(PairingLocator.token(code: typedCode))
    b.send(["command": "set_peer_endpoint", "deviceId": PairingLocator.endpointKey(token: locator), "peerPort": try XCTUnwrap(portsA[work.a.path])])
    b.send(["command": "pair", "pairingCode": typedCode.lowercased()])
    _ = try b.waitFor("b paired") { $0.kind == "paired" }
    _ = try a.waitFor("a paired") { $0.kind == "paired" }

    // Point each vault's engine at its counterpart's engine.
    for pair in [work, home] {
      a.send(["command": "set_peer_endpoint", "deviceId": "mv-b", "peerPort": try XCTUnwrap(portsB[pair.b.path]), "repoPath": pair.a.path])
      b.send(["command": "set_peer_endpoint", "deviceId": "mv-a", "peerPort": try XCTUnwrap(portsA[pair.a.path]), "repoPath": pair.b.path])
    }

    // Work edit on A → only work on B; home edit on B → only home on A.
    try "work from A\n".write(to: work.a.appendingPathComponent("work-a.md"), atomically: true, encoding: .utf8)
    try "home from B\n".write(to: home.b.appendingPathComponent("home-b.md"), atomically: true, encoding: .utf8)
    a.consumeAll()
    let syncWork = a.send(["command": "sync", "deviceId": "mv-b", "repoPath": work.a.path])
    let workDone = try a.waitFor("work sync", timeout: 40) { $0.commandId == syncWork && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(workDone.kind, "sync_complete", workDone.message ?? "")
    XCTAssertEqual(workDone.raw["repoPath"] as? String, work.a.path)
    XCTAssertEqual(workDone.raw["vaultId"] as? String, "vault_workmv01")
    let syncHome = b.send(["command": "sync", "deviceId": "mv-a", "repoPath": home.b.path])
    let homeDone = try b.waitFor("home sync", timeout: 40) { $0.commandId == syncHome && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(homeDone.kind, "sync_complete", homeDone.message ?? "")
    XCTAssertEqual(homeDone.raw["vaultId"] as? String, "vault_homemv01")

    pollUntil(timeout: 30) { contents(work.b, "work-a.md") != nil && contents(home.a, "home-b.md") != nil }
    XCTAssertEqual(contents(work.b, "work-a.md"), "work from A\n")
    XCTAssertEqual(contents(home.a, "home-b.md"), "home from B\n")
    // No cross-vault writes: neither vault ever received the other's file or seed.
    for repo in [home.a, home.b] { XCTAssertNil(contents(repo, "work-a.md")); XCTAssertEqual(contents(repo, "seed.md"), "home seed\n") }
    for repo in [work.a, work.b] { XCTAssertNil(contents(repo, "home-b.md")); XCTAssertEqual(contents(repo, "seed.md"), "work seed\n") }

    // Unmounting home on A stops only home: a home sync is refused, work still syncs.
    let removeId = a.send(["command": "remove_repo", "repoPath": home.a.path])
    XCTAssertEqual(try a.waitFor("repo_removed") { $0.commandId == removeId }.kind, "repo_removed")
    let refusedId = a.send(["command": "sync", "deviceId": "mv-b", "repoPath": home.a.path])
    let refused = try a.waitFor("refused home sync") { $0.commandId == refusedId }
    XCTAssertEqual(refused.kind, "error")
    try "work again\n".write(to: work.a.appendingPathComponent("work-a2.md"), atomically: true, encoding: .utf8)
    let again = a.send(["command": "sync", "deviceId": "mv-b", "repoPath": work.a.path])
    XCTAssertEqual(try a.waitFor("work sync again", timeout: 40) { $0.commandId == again && ($0.kind == "sync_complete" || $0.kind == "error") }.kind, "sync_complete")
  }
}

/// L1 budgets (sync responsiveness): with both helpers up on the same network, a local
/// commit reaches the other device with NO sync command — the helper notices its own
/// commit and pushes — within ~5 s; a device that was away catches up within ~5 s of
/// coming back. Measured latencies are printed for the Wave 7 record.
final class HelperSyncLatencyE2ETests: XCTestCase {
  private var helpers: [HelperProcess] = []
  private let budget: TimeInterval = 5
  private let stormWindow: TimeInterval = 6
  private let maxTrailingSyncs = 2

  override func tearDown() {
    for helper in helpers { helper.kill9() }
    helpers = []
    super.tearDown()
  }

  private func env() -> HelperProcessE2ETests { HelperProcessE2ETests() }

  private func commit(_ repo: URL, _ path: String, _ text: String, harness: HelperProcessE2ETests) throws {
    try text.write(to: repo.appendingPathComponent(path), atomically: true, encoding: .utf8)
    harness.gitForLatency(["add", "-A"], in: repo)
    harness.gitForLatency(["commit", "-q", "-m", "edit \(path)"], in: repo)
  }

  private func waitFor(_ what: String, timeout: TimeInterval, _ condition: () -> Bool) -> TimeInterval? {
    let start = Date()
    return pollUntil(timeout: timeout, condition) ? Date().timeIntervalSince(start) : nil
  }

  /// One sync each way, each awaited by its reply: whatever the connect or an earlier edit started has settled.
  private func syncBothWays(_ a: HelperProcess, _ b: HelperProcess) throws {
    for (from, to) in [(a, b), (b, a)] {
      let id = from.send(["command": "sync", "deviceId": to.deviceId])
      let done = try from.waitFor("sync \(from.deviceId) → \(to.deviceId)", timeout: 40) { $0.commandId == id && ($0.kind == "sync_complete" || $0.kind == "error") }
      XCTAssertEqual(done.kind, "sync_complete", "\(done.message ?? "")\n\(from.transcript(last: 20))")
    }
  }

  private func contents(_ repo: URL, _ path: String) -> String? {
    try? String(contentsOf: repo.appendingPathComponent(path), encoding: .utf8)
  }

  /// Whether nothing starts by itself on `helper` for `window`, after at most `maxTrailingSyncs`
  /// that syncs already over set off: one running with a rerun queued behind it, at the most.
  private func goesQuiet(_ helper: HelperProcess, window: TimeInterval) -> Bool {
    for _ in 0...maxTrailingSyncs {
      let start = try? helper.waitFor("\(helper.deviceId) starts a sync by itself", timeout: window) { $0.status == "committing" }
      if start == nil { return true }
    }
    return false
  }

  func testLocalCommitReachesPeerWithinBudgetWithoutASyncCommand() throws {
    let harness = env()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-latency-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try harness.makeVaultsForLatency(under: tmp)
    let a = try harness.spawnForLatency("helper-a", repo: repoA, tmp: tmp); helpers.append(a)
    let b = try harness.spawnForLatency("helper-b", repo: repoB, tmp: tmp); helpers.append(b)
    let portA = try harness.startTransportForLatency(a)
    let portB = try harness.startTransportForLatency(b)
    try harness.pairForLatency(advertiser: a, advertiserPort: portA, responder: b)
    try harness.connectForLatency(a, to: b, port: portB)
    try harness.connectForLatency(b, to: a, port: portA)
    _ = try a.waitFor("A connected to B", timeout: 15) { $0.kind == "sync_peer_connected" }
    try syncBothWays(a, b) // the connect-time sync has settled

    // A (the connection owner) edits → B has it.
    a.consumeAll()
    try commit(repoA, "a.md", "from A\n", harness: harness)
    let aToB = waitFor("A → B", timeout: 15) { contents(repoB, "a.md") == "from A\n" }
    // The pushing side reports its helper-driven sync (status indicator: last synced).
    let pushed = try? a.waitFor("A reports the push to B", timeout: 5) {
      $0.kind == "sync_complete" && ($0.raw["device"] as? [String: Any])?["id"] as? String == b.deviceId
    }
    XCTAssertEqual(pushed?.raw["passive"] as? Bool, true, "A's helper-driven push must emit a passive sync_complete\n\(a.transcript(last: 20))")
    // B (the non-owner: pushes heads, A drives) edits → A has it.
    try commit(repoB, "b.md", "from B\n", harness: harness)
    let bToA = waitFor("B → A", timeout: 15) { contents(repoA, "b.md") == "from B\n" }
    print("L1 latency: edit on A → applied on B \(aToB.map { String(format: "%.2f s", $0) } ?? "never"); B → A \(bToA.map { String(format: "%.2f s", $0) } ?? "never")")
    XCTAssertNotNil(aToB, "A's commit never reached B\n\(a.transcript(last: 20))\n\(b.transcript(last: 20))")
    XCTAssertNotNil(bToA, "B's commit never reached A\n\(a.transcript(last: 20))\n\(b.transcript(last: 20))")
    XCTAssertLessThan(aToB ?? .infinity, budget)
    XCTAssertLessThan(bToA ?? .infinity, budget)

    // No sync storm: once converged, a further sync each way commits nothing, and what those
    // syncs set off ends. A line from an earlier round cannot say when that is, so a few trailing
    // syncs are allowed and the check is that they stop: nothing starts by itself for
    // `stormWindow`, which is longer than any pause between a sync and one it sets off
    // (LanSyncEngine.failedAutoSyncRetryDelaySeconds, 2 s, and localCommitPollIntervalSeconds,
    // 0.5 s), so a storm of any pace up to it never gets there.
    try syncBothWays(a, b)
    let countA = harness.gitForLatency(["rev-list", "--count", "main"], in: repoA)
    let countB = harness.gitForLatency(["rev-list", "--count", "main"], in: repoB)
    try syncBothWays(a, b)
    a.consumeAll()
    b.consumeAll()
    XCTAssertTrue(goesQuiet(a, window: stormWindow), "A keeps starting syncs after convergence\n\(a.transcript(last: 20))")
    XCTAssertTrue(goesQuiet(b, window: 0), "B keeps starting syncs after convergence\n\(b.transcript(last: 20))")
    XCTAssertEqual(harness.gitForLatency(["rev-list", "--count", "main"], in: repoA), countA, "A kept committing after convergence")
    XCTAssertEqual(harness.gitForLatency(["rev-list", "--count", "main"], in: repoB), countB, "B kept committing after convergence")
  }

  /// Two devices that sync each other at once, forced to cross: B's sync has taken its sync lock
  /// and waits for its commit in the write queue the test holds, when A's connect-time sync starts.
  /// Released, B's heads reach A while A's own sync runs. B's sync ends at once without a failure,
  /// A's goes on and syncs back, and both devices end on one head.
  func testCrossedSyncsEndWithoutAFailureAndConvergeWithinBudget() throws {
    let harness = env()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-crossed-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try harness.makeVaultsForLatency(under: tmp)
    let a = try harness.spawnForLatency("helper-a", repo: repoA, tmp: tmp); helpers.append(a)
    let b = try harness.spawnForLatency("helper-b", repo: repoB, tmp: tmp); helpers.append(b)
    let portA = try harness.startTransportForLatency(a)
    let portB = try harness.startTransportForLatency(b)
    try harness.pairForLatency(advertiser: a, advertiserPort: portA, responder: b)
    try commit(repoA, "edit-a.md", "from A\n", harness: harness)
    try commit(repoB, "edit-b.md", "from B\n", harness: harness)
    try harness.connectForLatency(b, to: a, port: portA)
    let syncB: String = try b.writeSection {
      let id = b.send(["command": "sync", "deviceId": a.deviceId])
      _ = try b.waitFor("B's sync waits for its commit", timeout: 15) { $0.kind == "queue_hold_request" }
      try harness.connectForLatency(a, to: b, port: portB)
      _ = try a.waitFor("A's own sync runs", timeout: 15) { $0.status == "exchanging_heads" }
      return id
    }
    let released = Date()
    let outcomeB = try b.waitFor("B's sync ends", timeout: 40) { $0.commandId == syncB && ($0.kind == "sync_complete" || $0.kind == "error") }
    XCTAssertEqual(outcomeB.kind, "sync_complete", "\(outcomeB.message ?? "")\n\(b.transcript(last: 20))\n\(a.transcript(last: 20))")
    XCTAssertEqual(outcomeB.status, "complete", outcomeB.message ?? "")
    XCTAssertEqual(outcomeB.raw["headsOnly"] as? Bool, true, "B's sync must have yielded to A's: \(outcomeB.message ?? "")")
    func head(_ repo: URL) -> String { harness.gitForLatency(["rev-parse", "main"], in: repo) }
    let converged = waitFor("both devices hold both edits on one head", timeout: 30) {
      contents(repoA, "edit-b.md") == "from B\n" && contents(repoB, "edit-a.md") == "from A\n" && head(repoA) == head(repoB)
    }
    XCTAssertNotNil(converged, "\(a.transcript(last: 25))\n\(b.transcript(last: 25))")
    XCTAssertLessThan(Date().timeIntervalSince(released), budget)
    func failed(_ event: HelperProcess.Event) -> Bool { event.kind == "error" || event.status == "error" }
    for helper in [a, b] {
      let failure = try? helper.waitFor("a failure", timeout: 0, failed)
      XCTAssertNil(failure, "\(helper.deviceId): \(failure?.message ?? "")\n\(helper.transcript(last: 25))")
    }
  }

  func testDeviceThatWasAwayCatchesUpWithinBudgetOfComingBack() throws {
    let harness = env()
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-catchup-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (repoA, repoB) = try harness.makeVaultsForLatency(under: tmp)
    let a = try harness.spawnForLatency("helper-a", repo: repoA, tmp: tmp); helpers.append(a)
    var b = try harness.spawnForLatency("helper-b", repo: repoB, tmp: tmp); helpers.append(b)
    let portA = try harness.startTransportForLatency(a)
    var portB = try harness.startTransportForLatency(b)
    try harness.pairForLatency(advertiser: a, advertiserPort: portA, responder: b)
    try harness.connectForLatency(a, to: b, port: portB)
    try harness.connectForLatency(b, to: a, port: portA)
    _ = try a.waitFor("A connected to B", timeout: 15) { $0.kind == "sync_peer_connected" }

    // B goes away (phone suspended) and A keeps editing. A's sync of that edit dials B's old port,
    // and is still dialing when B comes back within seconds.
    b.kill9()
    helpers.removeAll { $0 === b }
    try commit(repoA, "while-away.md", "made while B was away\n", harness: harness)
    _ = try a.waitFor("A saw B go", timeout: 30) { $0.kind == "sync_peer_disconnected" }

    // B comes back on a new port; A rediscovers it (Bonjour → set_peer_endpoint), which abandons
    // that dial for the new port.
    b = try harness.spawnForLatency("helper-b", repo: repoB, tmp: tmp); helpers.append(b)
    portB = try harness.startTransportForLatency(b)
    try harness.connectForLatency(b, to: a, port: portA)
    let back = Date()
    try harness.connectForLatency(a, to: b, port: portB)
    let caughtUp = waitFor("B catches up", timeout: 30) { contents(repoB, "while-away.md") == "made while B was away\n" }
    print("L1 latency: device back → caught up in \(caughtUp.map { String(format: "%.2f s", $0) } ?? "never") (since rediscovery at \(back))")
    XCTAssertNotNil(caughtUp, "B never caught up\n\(a.transcript(last: 25))")
    XCTAssertLessThan(caughtUp ?? .infinity, budget)
  }
}

/// One helper process speaking the stdio JSON protocol. Auto-acks
/// `flush_drafts_request` (there is no renderer) so syncs don't wait 5 s, and stands in for
/// Electron main's vault write queue (electron/syncHelperQueueHold.ts): one job at a time,
/// first come first served, where a job is a `queue_hold_request` (granted when it reaches the
/// front, ended by its `queue_hold_release` or the helper's exit) or a test's `writeSection`.
final class HelperProcess: Sendable {
  struct Event {
    let raw: [String: Any]
    var kind: String? { raw["kind"] as? String }
    var commandId: String? { raw["commandId"] as? String }
    var message: String? { raw["message"] as? String }
    var status: String? { raw["status"] as? String }
  }

  /// Event records. `[String: Any]` is not Sendable, so this stays beside `recordsLock`.
  private struct Records {
    var events: [Event] = []
    var buffer = Data()
    var stderrLines: [String] = []
    var stderrBuffer = Data()
    var consumed = Set<Int>()
    var eventWaiters: [DispatchSemaphore] = []
  }

  /// The write queue: the running job (a hold id, or a `writeSection` token) and the jobs waiting behind it.
  private struct QueueState: Sendable {
    var running: String?
    var waiting: [String] = []
    var writeTokens = Set<String>()
    /// When the running hold was granted or last sent `queue_hold_heartbeat`.
    var holdBeat = Date()
    var waiters: [DispatchSemaphore] = []

    /// Starts the next job when none runs (caller holds `queueState`). Returns the hold id to grant, if it is one, and the waiters to wake.
    mutating func advance() -> (granted: String?, waiters: [DispatchSemaphore]) {
      guard running == nil, !waiting.isEmpty else { return (nil, []) }
      let next = waiting.removeFirst()
      running = next
      holdBeat = Date()
      let waking = waiters
      waiters.removeAll()
      return (writeTokens.contains(next) ? nil : next, waking)
    }
  }

  private enum WriteStep: Sendable {
    case ready
    case kill(String)
    case wait(Date)
  }

  let deviceId: String
  private let process = Process()
  private let stdin = Pipe()
  private let stdout = Pipe()
  private let stderr = Pipe()
  /// Guards the event list, and wakes `waitFor` on a new event or on the process's exit.
  private let recordsLock = Mutex(())
  // isolation: Event stores [String: Any], which is not Sendable; every read and write of `records` holds `recordsLock`.
  nonisolated(unsafe) private var records = Records()
  private let queueState = Mutex(QueueState())
  /// Main's `syncHelperHoldHeartbeatTimeoutMs`: a hold that missed its heartbeat this long ends and main stops the helper.
  private static let holdHeartbeatTimeout: TimeInterval = 15

  init(binary: URL, deviceId: String, repo: URL, trustDir: URL, environment: [String: String] = [:]) throws {
    self.deviceId = deviceId
    try FileManager.default.createDirectory(at: trustDir, withIntermediateDirectories: true)
    process.executableURL = binary
    process.arguments = ["--device-id", deviceId, "--repo-id", "vault", "--repo-path", repo.path, "--device-name", deviceId]
    var env = ProcessInfo.processInfo.environment
    env["POUTINE_HELPER_TEST_TRUST_DIR"] = trustDir.path
    env["POUTINE_HELPER_NO_BONJOUR"] = "1"
    env.merge(environment) { _, extra in extra }
    process.environment = env
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = stderr
    stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
      self?.consume(handle.availableData)
    }
    stderr.fileHandleForReading.readabilityHandler = { [weak self] handle in
      self?.consumeStderr(handle.availableData)
    }
    process.terminationHandler = { [weak self] _ in
      guard let self else { return }
      var waiters: [DispatchSemaphore] = []
      recordsLock.withLock { _ in
        waiters = records.eventWaiters
        records.eventWaiters.removeAll()
      }
      wake(waiters)
      endHolds()
    }
    try process.run()
  }

  private func consumeStderr(_ data: Data) {
    guard !data.isEmpty else { return }
    recordsLock.withLock { _ in
      records.stderrBuffer.append(data)
      while let newline = records.stderrBuffer.firstIndex(of: 0x0A) {
        let line = records.stderrBuffer[records.stderrBuffer.startIndex ..< newline]
        records.stderrLines.append(String(decoding: line, as: UTF8.self))
        records.stderrBuffer.removeSubrange(records.stderrBuffer.startIndex ... newline)
      }
      if records.stderrLines.count > 200 { records.stderrLines.removeFirst(records.stderrLines.count - 200) }
    }
  }

  private func consume(_ data: Data) {
    guard !data.isEmpty else { return }
    var parsed: [Event] = []
    var waiters: [DispatchSemaphore] = []
    recordsLock.withLock { _ in
      records.buffer.append(data)
      while let newline = records.buffer.firstIndex(of: 0x0A) {
        let line = records.buffer[records.buffer.startIndex ..< newline]
        records.buffer.removeSubrange(records.buffer.startIndex ... newline)
        let object: Any
        do {
          object = try JSONSerialization.jsonObject(with: line)
        } catch {
          continue
        }
        guard let fields = object as? [String: Any] else { continue }
        parsed.append(Event(raw: fields))
      }
      records.events.append(contentsOf: parsed)
      waiters = records.eventWaiters
      records.eventWaiters.removeAll()
    }
    wake(waiters)
    for event in parsed where event.kind == "flush_drafts_request" {
      if let id = event.commandId { send(["id": id, "command": "flush_drafts_done"]) }
    }
    for event in parsed {
      guard let id = event.commandId else { continue }
      if event.kind == "queue_hold_request" { enqueue(id) }
      if event.kind == "queue_hold_release" { finish(id) }
      if event.kind == "queue_hold_heartbeat" {
        queueState.withLock { state in
          if state.running == id { state.holdBeat = Date() }
        }
      }
    }
  }

  /// A file write or commit of the app, run as a job of the vault's write queue: it waits for
  /// the helper's write section that holds the queue, and a hold asked for meanwhile waits for it,
  /// so the edit never lands mid-merge (STORE-9, SYNC-4).
  func writeSection<T>(_ body: () throws -> T) rethrows -> T {
    let token = UUID().uuidString
    queueState.withLock { state in
      _ = state.writeTokens.insert(token)
    }
    enqueue(token)
    var ready = false
    while !ready {
      let sem = DispatchSemaphore(value: 0)
      let step = queueState.withLock { state -> WriteStep in
        if state.running == token { return .ready }
        if let hold = state.running, !state.writeTokens.contains(hold), Date().timeIntervalSince(state.holdBeat) >= Self.holdHeartbeatTimeout {
          // The hold missed its heartbeat (a hung helper): main ends it and stops the helper.
          return .kill(hold)
        }
        state.waiters.append(sem)
        return .wait(state.holdBeat.addingTimeInterval(Self.holdHeartbeatTimeout))
      }
      switch step {
      case .ready:
        ready = true
      case .kill(let hold):
        kill9()
        finish(hold)
      case .wait(let until):
        let remaining = until.timeIntervalSinceNow
        if remaining > 0 { _ = sem.wait(timeout: .now() + remaining) }
        queueState.withLock { state in state.waiters.removeAll { $0 === sem } }
      }
    }
    defer { finish(token) }
    return try body()
  }

  private func enqueue(_ job: String) {
    let (granted, waiters) = queueState.withLock { state -> (String?, [DispatchSemaphore]) in
      state.waiting.append(job)
      return state.advance()
    }
    wake(waiters)
    grant(granted)
  }

  private func finish(_ job: String) {
    let (granted, waiters) = queueState.withLock { state -> (String?, [DispatchSemaphore]) in
      if state.running == job { state.running = nil } else { state.waiting.removeAll { $0 == job } }
      state.writeTokens.remove(job)
      return state.advance()
    }
    wake(waiters)
    grant(granted)
  }

  /// The helper exited: its holds end (main ends a hold whose helper exited).
  private func endHolds() {
    let waiters = queueState.withLock { state -> [DispatchSemaphore] in
      state.waiting.removeAll { !state.writeTokens.contains($0) }
      if let running = state.running, !state.writeTokens.contains(running) { state.running = nil }
      return state.advance().waiters
    }
    wake(waiters)
  }

  /// Signals waiters after the lock that collected them has been released.
  private func wake(_ waiters: [DispatchSemaphore]) {
    for waiter in waiters { waiter.signal() }
  }

  private func grant(_ hold: String?) {
    if let hold { send(["id": hold, "command": "queue_hold_granted"]) }
  }

  @discardableResult
  func send(_ command: [String: Any]) -> String {
    var command = command
    let id = (command["id"] as? String) ?? UUID().uuidString
    command["id"] = id
    guard process.isRunning, var line = try? JSONSerialization.data(withJSONObject: command) else { return id }
    line.append(0x0A)
    try? stdin.fileHandleForWriting.write(contentsOf: line)
    return id
  }

  /// Wait until the helper prints ready. A busy machine may take longer than 30 s
  /// while the process is still starting; that clock is not a failure. Exit, or a
  /// crash on stderr, is.
  func waitUntilReady() throws {
    _ = try waitFor("ready", timeout: nil) { $0.kind == "ready" }
  }

  /// Wait for the first not-yet-consumed event that matches (then consume it). A timeout says
  /// how long it waited, whether the helper is still running, and its last events and stderr,
  /// so a wait that ran out under load can be diagnosed from the failure alone.
  /// `timeout: nil` waits while the helper is still running and fails when it exits.
  @discardableResult
  func waitFor(_ what: String, timeout: TimeInterval? = 30, _ match: (Event) -> Bool) throws -> Event {
    let deadline = timeout.map { Date().addingTimeInterval($0) }
    while true {
      let sem = DispatchSemaphore(value: 0)
      var found: Event?
      var waiting = false
      recordsLock.withLock { _ in
        if let index = records.events.indices.first(where: { !records.consumed.contains($0) && match(records.events[$0]) }) {
          records.consumed.insert(index)
          found = records.events[index]
          return
        }
        // Woken by the next event or by the process's exit (the termination handler).
        if process.isRunning {
          records.eventWaiters.append(sem)
          waiting = true
        }
      }
      if let found { return found }
      if waiting {
        if let deadline {
          let remaining = deadline.timeIntervalSinceNow
          if remaining > 0 { _ = sem.wait(timeout: .now() + remaining) }
        } else {
          sem.wait()
        }
        recordsLock.withLock { _ in records.eventWaiters.removeAll { $0 === sem } }
      }
      if !process.isRunning {
        stderr.fileHandleForReading.readabilityHandler = nil
        let rest = stderr.fileHandleForReading.availableData
        if !rest.isEmpty { consumeStderr(rest) }
        throw HelperTimeout(description: "\(deviceId): helper exited \(process.terminationStatus) while waiting for \(what)\n\(transcript(last: 30))")
      }
      if let deadline, Date() >= deadline {
        throw HelperTimeout(description: "\(deviceId): timed out waiting for \(what) after \(Int(timeout ?? 0)) s (helper running)\n\(transcript(last: 30))")
      }
    }
  }

  /// Mark every event received so far as consumed (so a later waitFor only sees new ones).
  func consumeAll() {
    recordsLock.withLock { _ in records.consumed.formUnion(records.events.indices) }
  }

  /// The last `count` events as `kind [status] message`, then the last stderr lines, for failure output.
  func transcript(last count: Int) -> String {
    recordsLock.withLock { _ in
      let lines = records.events.suffix(count).map { "  \($0.kind ?? "?") \($0.status ?? "") \($0.message ?? "")" }
      let errors = records.stderrLines.suffix(count).map { "  stderr: \($0)" }
      return (lines + errors).joined(separator: "\n")
    }
  }

  func kill9() {
    stdout.fileHandleForReading.readabilityHandler = nil
    stderr.fileHandleForReading.readabilityHandler = nil
    if process.isRunning { kill(process.processIdentifier, SIGCONT) } // a stopped process must die too
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    process.waitUntilExit()
  }

  var isRunning: Bool { process.isRunning }

  /// The Mac sleeps (chaos): the process stops mid-whatever, sockets stay open.
  func suspend() {
    if process.isRunning { kill(process.processIdentifier, SIGSTOP) }
  }

  /// …and wakes.
  func resume() {
    if process.isRunning { kill(process.processIdentifier, SIGCONT) }
  }
}

struct HelperTimeout: Error, CustomStringConvertible {
  let description: String
}

/// The helper printed something the test cannot parse: a protocol change, so a failure.
struct HelperProtocolMismatch: Error, CustomStringConvertible {
  let description: String
}

/// The desktop app's save loop for the starvation e2e: take the repo write lock (the mkdir
/// protocol Electron and the helper share), write + commit a file, and save again once the
/// helper has reacted with a sync report, or after a save's patience when it stays silent.
final class SaveLoop: Sendable {
  private struct State {
    let harness: HelperProcessE2ETests
    var thread: Thread?
    var running = false
    var saves = 0
    var failedSyncs = 0
    var longestLockWait: TimeInterval = 0
  }

  private let repo: URL
  private let lockDir: URL
  private let helper: HelperProcess
  private let finished = DispatchSemaphore(value: 0)
  private let lock = Mutex(())
  // isolation: XCTestCase and Thread are not Sendable; every read and write of `state` holds `lock`.
  nonisolated(unsafe) private var state: State
  private static let patience: TimeInterval = 2

  init(repo: URL, lockDir: URL, harness: HelperProcessE2ETests, helper: HelperProcess) {
    self.repo = repo
    self.lockDir = lockDir
    self.helper = helper
    self.state = State(harness: harness)
  }

  var saves: Int { lock.withLock { _ in state.saves } }
  var failedSyncs: Int { lock.withLock { _ in state.failedSyncs } }
  var longestLockWait: TimeInterval { lock.withLock { _ in state.longestLockWait } }

  func start() {
    let thread = Thread { [self] in
      defer { finished.signal() }
      var harness: HelperProcessE2ETests?
      lock.withLock { _ in harness = state.harness }
      guard let harness else { return }
      var index = 0
      while isRunning {
        let started = Date()
        pollUntil(timeout: .infinity) {
          !isRunning || (try? FileManager.default.createDirectory(at: lockDir, withIntermediateDirectories: false)) != nil
        }
        guard isRunning else { break }
        try? "\(ProcessInfo.processInfo.processIdentifier)".write(to: lockDir.appendingPathComponent("owner"), atomically: true, encoding: .utf8)
        let waited = Date().timeIntervalSince(started)
        lock.withLock { _ in state.longestLockWait = max(state.longestLockWait, waited) }
        try? "save \(index)\n".write(to: repo.appendingPathComponent("save-\(index).md"), atomically: true, encoding: .utf8)
        harness.gitForLatency(["add", "save-\(index).md"], in: repo)
        harness.gitForLatency(["commit", "-q", "-m", "save \(index)", "--", "save-\(index).md"], in: repo)
        try? FileManager.default.removeItem(at: lockDir)
        lock.withLock { _ in state.saves += 1 }
        index += 1
        let report = try? helper.waitFor("a sync report after save \(index)", timeout: Self.patience) { $0.kind == "sync_complete" }
        if report?.raw["errorClass"] != nil { lock.withLock { _ in state.failedSyncs += 1 } }
      }
    }
    lock.withLock { _ in
      state.running = true
      state.thread = thread
    }
    thread.start()
  }

  private var isRunning: Bool { lock.withLock { _ in state.running } }

  func stop() {
    lock.withLock { _ in state.running = false }
    finished.wait()
  }
}
