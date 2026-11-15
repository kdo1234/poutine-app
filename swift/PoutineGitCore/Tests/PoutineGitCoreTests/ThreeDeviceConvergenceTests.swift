import XCTest
@testable import PoutineGitCore
import PoutineSyncCore

/// Multi-device convergence harness (roadmap Theme 1.4): three real git
/// repositories (devices A/B/C) in temp dirs, driven through the PRODUCTION
/// merge machinery — the bundled libgit2 driver + `StructuredPoutineGitConflictResolver`
/// (deterministic per-field 3-way merge + `sync-resolutions.json` records) —
/// with NO networking: each "sync" is the real bundle → import → merge flow,
/// exactly what the transport hands to the repository layer.
///
/// These tests are the measuring stick for multi-peer correctness: concurrent
/// same-field edits on all three devices, pairwise syncs in varying orders,
/// offline-then-rejoin, and resolution-record union-merge must all converge to
/// byte-identical content on every device.
final class ThreeDeviceConvergenceTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = StructuredPoutineGitConflictResolver()
  private let excl = PoutineGitExclusions.defaultExcludedPaths

  private struct Device {
    let root: URL
    let id: String
  }

  private struct Fixture {
    let tmp: URL
    let a: Device
    let b: Device
    let c: Device
    var all: [Device] { [a, b, c] }
    func cleanup() { try? FileManager.default.removeItem(at: tmp) }
  }

  // MARK: - Harness

  private func makeDevice(_ id: String, under tmp: URL) async throws -> Device {
    let root = tmp.appendingPathComponent(id.lowercased())
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    return Device(root: root, id: id)
  }

  private func write(_ device: Device, _ path: String, _ contents: String) throws {
    let url = device.root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try contents.write(to: url, atomically: true, encoding: .utf8)
  }

  private func contents(_ device: Device, _ path: String) -> String? {
    try? String(contentsOf: device.root.appendingPathComponent(path), encoding: .utf8)
  }

  private func commitIfDirty(_ device: Device) async throws {
    guard try await driver.hasWorkingTreeChanges(repoPath: device.root) else { return }
    try await driver.stageAllVaultFiles(repoPath: device.root, excluding: excl)
    _ = try await driver.commit(repoPath: device.root, message: "save \(device.id)", identity: identity, branch: "main")
  }

  private func head(_ device: Device) async throws -> String {
    let refs = try await driver.refs(repoPath: device.root, names: ["main"])
    return try XCTUnwrap(refs["main"], "\(device.id) has no main head")
  }

  /// One direction of a sync: full bundle from `source`, imported + merged into
  /// `target` via the production driver + structured resolver. Returns the merge
  /// result so tests can assert surfaced conflicts.
  @discardableResult
  private func pull(into target: Device, from source: Device, tmp: URL) async throws -> GitMergeResult {
    let sourceHead = try await head(source)
    let bundle = tmp.appendingPathComponent("bundles/\(source.id)-to-\(target.id)-\(UUID().uuidString).bundle")
    try FileManager.default.createDirectory(at: bundle.deletingLastPathComponent(), withIntermediateDirectories: true)
    try await driver.createBundle(repoPath: source.root, baseCommit: nil, headCommit: sourceHead, branch: "main", destination: bundle)
    let imported = try await driver.importBundle(bundle, repoPath: target.root, remoteDeviceId: source.id, branch: "main")
    return try await driver.merge(repoPath: target.root, branch: imported.branch, into: "main", conflictResolver: resolver, excluding: excl)
  }

  /// A full pairwise sync round, mirroring the coordinator's bidirectional flow:
  /// commit local changes on both, pull x→y, then pull y→x. Returns both merge results.
  @discardableResult
  private func syncPair(_ x: Device, _ y: Device, tmp: URL) async throws -> (xToY: GitMergeResult, yToX: GitMergeResult) {
    try await commitIfDirty(x)
    try await commitIfDirty(y)
    let xToY = try await pull(into: y, from: x, tmp: tmp)
    let yToX = try await pull(into: x, from: y, tmp: tmp)
    return (xToY, yToX)
  }

  /// A shared three-device fixture: A seeds an object, then pairwise first syncs
  /// give every device the same base history.
  private func seededFixture(prefix: String, seed: [(path: String, contents: String)]) async throws -> Fixture {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
    let a = try await makeDevice("A", under: tmp)
    let b = try await makeDevice("B", under: tmp)
    let c = try await makeDevice("C", under: tmp)
    let fixture = Fixture(tmp: tmp, a: a, b: b, c: c)
    for file in seed { try write(a, file.path, file.contents) }
    try await commitIfDirty(a)
    try await syncPair(a, b, tmp: tmp)
    try await syncPair(a, c, tmp: tmp)
    for device in fixture.all {
      for file in seed {
        XCTAssertEqual(contents(device, file.path), file.contents, "seed \(file.path) must reach \(device.id)")
      }
    }
    return fixture
  }

  private func assertIdentical(_ fixture: Fixture, _ path: String, file: StaticString = #filePath, line: UInt = #line) {
    let a = contents(fixture.a, path)
    let b = contents(fixture.b, path)
    let c = contents(fixture.c, path)
    XCTAssertNotNil(a, "\(path) missing on A", file: file, line: line)
    XCTAssertEqual(a, b, "\(path) differs between A and B", file: file, line: line)
    XCTAssertEqual(b, c, "\(path) differs between B and C", file: file, line: line)
  }

  private let taskPath = "objects/task.toml"
  private func taskToml(title: String, tags: String, updatedAt: String) -> String {
    """
    title = "\(title)"
    tags = \(tags)
    updatedAt = "\(updatedAt)"

    """
  }

  // MARK: - 1. Concurrent same-field edits on all three devices

  /// All three devices concurrently edit the SAME field of the SAME object
  /// (`tags`, a set-merged array) plus `updatedAt`. After pairwise syncs the
  /// content must be byte-identical everywhere — and identical across two
  /// DIFFERENT pairwise orders (deterministic merge, order-independent result).
  func testThreeDeviceSameFieldConcurrentEditsConvergeInAnyOrder() async throws {
    func run(order: [(Character, Character)]) async throws -> String {
      let fixture = try await seededFixture(
        prefix: "conv3-field",
        seed: [(taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))]
      )
      defer { fixture.cleanup() }
      // Concurrent edits BEFORE any further sync: same field, three devices.
      try write(fixture.a, taskPath, taskToml(title: "base", tags: "[\"base\", \"alpha\"]", updatedAt: "2026-01-02T00:00:00Z"))
      try write(fixture.b, taskPath, taskToml(title: "base", tags: "[\"base\", \"bravo\"]", updatedAt: "2026-01-03T00:00:00Z"))
      try write(fixture.c, taskPath, taskToml(title: "base", tags: "[\"base\", \"charlie\"]", updatedAt: "2026-01-04T00:00:00Z"))
      func device(_ ch: Character) -> Device {
        switch ch { case "A": fixture.a; case "B": fixture.b; default: fixture.c }
      }
      for (x, y) in order {
        try await syncPair(device(x), device(y), tmp: fixture.tmp)
      }
      assertIdentical(fixture, taskPath)
      let merged = try XCTUnwrap(contents(fixture.a, taskPath))
      // Every device's addition survives; updatedAt is the deterministic max.
      XCTAssertTrue(merged.contains("alpha"), "A's tag lost: \(merged)")
      XCTAssertTrue(merged.contains("bravo"), "B's tag lost: \(merged)")
      XCTAssertTrue(merged.contains("charlie"), "C's tag lost: \(merged)")
      XCTAssertTrue(merged.contains("2026-01-04T00:00:00Z"), "updatedAt must be the max: \(merged)")
      return merged
    }

    // Two different pairwise orders, each with enough gossip for full propagation.
    let first = try await run(order: [("A", "B"), ("B", "C"), ("A", "B"), ("A", "C")])
    let second = try await run(order: [("C", "B"), ("A", "C"), ("B", "A"), ("C", "B"), ("A", "C")])
    XCTAssertEqual(first, second, "merge result must be order-independent")
  }

  // MARK: - 2. Offline device rejoins after several rounds

  /// C misses several A↔B rounds (edits + updates) while making its own offline
  /// edit, then rejoins: everything must converge on all three devices.
  func testOfflineDeviceRejoinsAndConverges() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-offline",
      seed: [(taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))]
    )
    defer { fixture.cleanup() }

    // C offline. Round 1: A creates a note.
    try write(fixture.a, "notes/a.md", "a v1\n")
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    // Round 2: B creates a note.
    try write(fixture.b, "notes/b.md", "b v1\n")
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    // Round 3: A updates its note.
    try write(fixture.a, "notes/a.md", "a v2\n")
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    // Meanwhile C edited offline.
    try write(fixture.c, "notes/c.md", "c offline\n")

    // Rejoin: C syncs with B, then a gossip round reaches A.
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)

    for path in ["notes/a.md", "notes/b.md", "notes/c.md", taskPath] {
      assertIdentical(fixture, path)
    }
    XCTAssertEqual(contents(fixture.c, "notes/a.md"), "a v2\n")
    XCTAssertEqual(contents(fixture.c, "notes/b.md"), "b v1\n")
    XCTAssertEqual(contents(fixture.a, "notes/c.md"), "c offline\n")
  }

  // MARK: - 3. Resolution-record union-merge across three devices

  /// Each device records resolutions in its own `sync-resolutions.json`; two
  /// devices record DIFFERENT winners for the SAME key. After gossip the stores
  /// must be the identical union everywhere, with the deterministic
  /// `(at, deviceId)` winner for the contested key.
  func testResolutionStoreUnionMergesAcrossThreeDevices() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-store",
      seed: [(taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))]
    )
    defer { fixture.cleanup() }

    let sharedKey = ConflictResolutionStore.key(objectPath: taskPath, field: "title", local: "\"x\"", remote: "\"y\"")
    func record(_ deviceId: String, key: String, value: String, at: String) throws {
      let device = try XCTUnwrap(fixture.all.first { $0.id == deviceId })
      var store = try ConflictResolutionStore.load(repoPath: device.root)
      store.put(
        ConflictResolutionRecord(objectPath: taskPath, field: "title", resolvedValue: value, decision: "manual", deviceId: deviceId, at: at),
        forKey: key
      )
      try store.save(repoPath: device.root)
    }
    // Distinct keys on each device + the same contested key on A and B.
    try record("A", key: ConflictResolutionStore.key(objectPath: "objects/one.toml", field: "f", local: "1", remote: "2"), value: "1", at: "2026-02-01T00:00:00.000Z")
    try record("B", key: ConflictResolutionStore.key(objectPath: "objects/two.toml", field: "f", local: "3", remote: "4"), value: "4", at: "2026-02-01T00:00:00.000Z")
    try record("C", key: ConflictResolutionStore.key(objectPath: "objects/three.toml", field: "f", local: "5", remote: "6"), value: "5", at: "2026-02-01T00:00:00.000Z")
    try record("A", key: sharedKey, value: "\"x\"", at: "2026-02-02T00:00:00.000Z")
    try record("B", key: sharedKey, value: "\"y\"", at: "2026-02-03T00:00:00.000Z") // later ⇒ wins

    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)

    let stores = try fixture.all.map { try ConflictResolutionStore.load(repoPath: $0.root) }
    XCTAssertEqual(stores[0], stores[1], "A and B stores must be identical")
    XCTAssertEqual(stores[1], stores[2], "B and C stores must be identical")
    XCTAssertEqual(stores[0].records.count, 4, "union of all records: \(stores[0].records.count)")
    let winner = try XCTUnwrap(stores[0].record(forKey: sharedKey))
    XCTAssertEqual(winner.deviceId, "B", "later `at` must win deterministically")
    XCTAssertEqual(winner.resolvedValue, "\"y\"")
  }

  /// Y4: records of an object deleted on one device, or left in a folder that is no
  /// longer an object directory (a renamed kind), are pruned at every device's commit and
  /// the stores still converge; the record of a live object stays.
  func testResolutionStorePrunesDeletedAndRenamedObjectsAndConverges() async throws {
    let kept = "task/kept.md", deleted = "task/deleted.md", renamed = "oldkind/renamed.md"
    let fixture = try await seededFixture(
      prefix: "conv3-prune",
      seed: [(kept, "kept\n"), (deleted, "deleted\n"), (renamed, "renamed\n")]
    )
    defer { fixture.cleanup() }
    var store = ConflictResolutionStore()
    for path in [kept, deleted, renamed] {
      store.put(
        ConflictResolutionRecord(objectPath: path, field: "title", resolvedValue: "x", decision: "manual", deviceId: "A", at: "2026-02-01T00:00:00.000Z"),
        forKey: ConflictResolutionStore.key(objectPath: path, field: "title", local: "x", remote: "y")
      )
    }
    try store.save(repoPath: fixture.a.root)
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)
    XCTAssertEqual(try ConflictResolutionStore.load(repoPath: fixture.c.root).records.count, 3)

    try FileManager.default.removeItem(at: fixture.b.root.appendingPathComponent(deleted))
    // Every commit prunes first (LibGit2VaultRepository.commitLocalChanges).
    func prunedSync(_ x: Device, _ y: Device) async throws {
      try ConflictResolutionStore.pruneInWorkingTree(repoPath: x.root)
      try ConflictResolutionStore.pruneInWorkingTree(repoPath: y.root)
      try await syncPair(x, y, tmp: fixture.tmp)
    }
    try await prunedSync(fixture.b, fixture.c)
    try await prunedSync(fixture.a, fixture.c)
    try await prunedSync(fixture.a, fixture.b)
    try await prunedSync(fixture.b, fixture.c)

    let stores = try fixture.all.map { try ConflictResolutionStore.load(repoPath: $0.root) }
    XCTAssertEqual(stores[0], stores[1])
    XCTAssertEqual(stores[1], stores[2])
    XCTAssertEqual(stores[0].records.values.map(\.objectPath), [kept])
  }

  // MARK: - 4. Manual resolution record propagates and converges

  /// A and B (and C) concurrently set the SAME scalar field to divergent values —
  /// a genuine conflict the auto-merge must surface, not silently resolve. One
  /// device then records a resolution; the record must propagate and every peer
  /// must apply the SAME winner, converging without further manual steps.
  func testManualResolutionRecordPropagatesToThirdDevice() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-manual",
      seed: [(taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))]
    )
    defer { fixture.cleanup() }

    try write(fixture.a, taskPath, taskToml(title: "alpha", tags: "[\"base\"]", updatedAt: "2026-01-05T00:00:00Z"))
    try write(fixture.b, taskPath, taskToml(title: "bravo", tags: "[\"base\"]", updatedAt: "2026-01-06T00:00:00Z"))
    try write(fixture.c, taskPath, taskToml(title: "bravo", tags: "[\"base\"]", updatedAt: "2026-01-07T00:00:00Z"))

    // First A↔B sync: the divergent title must SURFACE as a conflict (lost-update safety).
    let first = try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    guard case .conflicts(let surfaced) = first.xToY else {
      return XCTFail("divergent same-field edit must surface a conflict, got \(first.xToY)")
    }
    let titleConflict = try XCTUnwrap(surfaced.first { $0.field == "title" })
    XCTAssertEqual(titleConflict.path, taskPath)

    // B resolves: keep A's value. Recorded EXACTLY like the production resolution
    // service — a store record keyed by the divergent value pair.
    var store = try ConflictResolutionStore.load(repoPath: fixture.b.root)
    let key = ConflictResolutionStore.key(
      objectPath: taskPath, field: "title",
      local: titleConflict.localValue, remote: titleConflict.remoteValue
    )
    store.put(
      ConflictResolutionRecord(objectPath: taskPath, field: "title", resolvedValue: "\"alpha\"",
                               decision: "keepRemote", deviceId: "B", at: "2026-01-08T00:00:00.000Z"),
      forKey: key
    )
    try store.save(repoPath: fixture.b.root)

    // Re-sync A↔B: the record now auto-applies the winner on both sides.
    let second = try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    XCTAssertEqual(second.xToY, .clean, "record must resolve the conflict on B")
    XCTAssertEqual(second.yToX, .clean, "record must resolve the conflict on A")
    XCTAssertTrue(contents(fixture.b, taskPath)?.contains("title = \"alpha\"") == true)

    // C still holds "bravo": when the resolved state + record reach it, the SAME
    // divergent pair is found in the store and C applies the same winner.
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)

    // Regression (formerly a known convergence bug): the merge index's
    // non-conflicted deltas are materialized into the worktree even when the
    // merge goes through the conflict resolver, so B's committed
    // `sync-resolutions.json` — a CLEAN "added by theirs" delta riding in C's
    // conflicted pull — reaches C and resolves the very conflict blocking it.
    assertIdentical(fixture, taskPath)
    assertIdentical(fixture, ConflictResolutionStore.relativePath)
    let final = contents(fixture.c, taskPath) ?? ""
    XCTAssertTrue(final.contains("title = \"alpha\""), "C must converge to the recorded winner: \(final)")
    XCTAssertNotNil(try ConflictResolutionStore.load(repoPath: fixture.c.root).record(forKey: key),
                    "the resolution record must reach C")
  }

  // MARK: - 5. Clean changes riding alongside an auto-resolved conflict

  /// A adds a NEW file in the same round as a same-field (auto-mergeable)
  /// concurrent edit: the peer's merge must keep BOTH the auto-merged object and
  /// the unrelated new file — clean deltas must never be dropped because a
  /// conflict happened elsewhere in the merge.
  func testCleanChangesSurviveAlongsideAutoResolvedConflict() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-mixed",
      seed: [(taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))]
    )
    defer { fixture.cleanup() }

    // A: new unrelated file + a tags edit. B: a divergent tags edit (auto set-merge).
    try write(fixture.a, "notes/new-from-a.md", "hello from A\n")
    try write(fixture.a, taskPath, taskToml(title: "base", tags: "[\"base\", \"alpha\"]", updatedAt: "2026-01-02T00:00:00Z"))
    try write(fixture.b, taskPath, taskToml(title: "base", tags: "[\"base\", \"bravo\"]", updatedAt: "2026-01-03T00:00:00Z"))

    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)

    let mergedOnB = try XCTUnwrap(contents(fixture.b, taskPath))
    XCTAssertTrue(mergedOnB.contains("alpha") && mergedOnB.contains("bravo"), "tags must set-merge: \(mergedOnB)")

    // Regression (formerly a known data-loss bug): the merge index's
    // non-conflicted deltas (A's new file) are checked out before the resolution
    // commit, so a merge containing ANY conflict no longer drops clean deltas —
    // nor records the drop as a DELETION that destroys the file on the origin
    // device during the return sync.
    XCTAssertEqual(contents(fixture.b, "notes/new-from-a.md"), "hello from A\n",
                   "a clean new file must survive a merge that also auto-resolved a conflict")
    // And the new file must not be recorded as deleted when the merge flows back.
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    XCTAssertEqual(contents(fixture.a, "notes/new-from-a.md"), "hello from A\n",
                   "the origin device must keep its own file after the peer's merge returns")
  }

  // MARK: - 6. Clean deletion riding alongside an auto-resolved conflict

  /// The deletion twin of test 5: A DELETES a previously synced file in the same
  /// round as an auto-mergeable concurrent edit. The peer's conflicted merge must
  /// apply the clean deletion (not resurrect the file), and the deletion must
  /// hold everywhere after the round trip.
  func testCleanDeletionSurvivesAlongsideAutoResolvedConflict() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-mixed-del",
      seed: [
        (taskPath, taskToml(title: "base", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z")),
        ("notes/doomed.md", "delete me\n"),
      ]
    )
    defer { fixture.cleanup() }

    // A: delete the note + a tags edit. B: a divergent tags edit (auto set-merge).
    try FileManager.default.removeItem(at: fixture.a.root.appendingPathComponent("notes/doomed.md"))
    try write(fixture.a, taskPath, taskToml(title: "base", tags: "[\"base\", \"alpha\"]", updatedAt: "2026-01-02T00:00:00Z"))
    try write(fixture.b, taskPath, taskToml(title: "base", tags: "[\"base\", \"bravo\"]", updatedAt: "2026-01-03T00:00:00Z"))

    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)

    let mergedOnB = try XCTUnwrap(contents(fixture.b, taskPath))
    XCTAssertTrue(mergedOnB.contains("alpha") && mergedOnB.contains("bravo"), "tags must set-merge: \(mergedOnB)")
    XCTAssertNil(contents(fixture.b, "notes/doomed.md"),
                 "a clean deletion must apply in a merge that also auto-resolved a conflict")

    // Round trip: the deletion must hold on A and the file must not resurrect anywhere.
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    XCTAssertNil(contents(fixture.a, "notes/doomed.md"), "the deletion must hold on the origin device")
    XCTAssertNil(contents(fixture.b, "notes/doomed.md"), "the deletion must not resurrect on the peer")
    XCTAssertEqual(contents(fixture.a, taskPath), contents(fixture.b, taskPath), "task must converge on A and B")
  }

  // MARK: - SG2 tombstones and interrupted rounds across three devices

  /// A deletes a note and B deletes another while C is offline and edits the first. When C
  /// rejoins, its edit to the deleted note is a conflict and stays on C until it is resolved
  /// (never dropped), and the deletion C did not touch reaches it second-hand and stays deleted.
  func testDeleteEditRejoinKeepsTombstonesAndNeverDropsTheEditSilently() async throws {
    let fixture = try await seededFixture(
      prefix: "conv3-tombstone",
      seed: [("notes/edited.md", "base\n"), ("notes/gone.md", "gone\n")]
    )
    defer { fixture.cleanup() }

    try FileManager.default.removeItem(at: fixture.a.root.appendingPathComponent("notes/edited.md"))
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    try FileManager.default.removeItem(at: fixture.b.root.appendingPathComponent("notes/gone.md"))
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    try write(fixture.c, "notes/edited.md", "edited offline\n")

    let rejoin = try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)
    let surfaced = [rejoin.xToY, rejoin.yToX].contains { if case .conflicts(let records) = $0 { return !records.isEmpty } else { return false } }
    XCTAssertTrue(surfaced, "an edit to a note another device deleted is a conflict")
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)

    for device in fixture.all {
      XCTAssertNil(contents(device, "notes/gone.md"), "B's deletion reaches \(device.id) second-hand and stays deleted")
    }
    XCTAssertEqual(contents(fixture.c, "notes/edited.md"), "edited offline\n", "the edit waits on C for its conflict's answer")
    XCTAssertEqual(contents(fixture.a, "notes/edited.md"), contents(fixture.b, "notes/edited.md"), "A and B agree")
  }

  /// A round cut off after the bundle was imported (no merge) and a round cut off after one
  /// direction leave nothing half-applied: the next full rounds converge every device.
  func testInterruptedRoundsConvergeOnTheNextFullRound() async throws {
    let fixture = try await seededFixture(prefix: "conv3-interrupted", seed: [("notes/base.md", "base\n")])
    defer { fixture.cleanup() }

    try write(fixture.a, "notes/a.md", "from a\n")
    try await commitIfDirty(fixture.a)
    let bundle = fixture.tmp.appendingPathComponent("bundles/cut-\(UUID().uuidString).bundle")
    try FileManager.default.createDirectory(at: bundle.deletingLastPathComponent(), withIntermediateDirectories: true)
    try await driver.createBundle(repoPath: fixture.a.root, baseCommit: nil, headCommit: try await head(fixture.a), branch: "main", destination: bundle)
    _ = try await driver.importBundle(bundle, repoPath: fixture.b.root, remoteDeviceId: fixture.a.id, branch: "main")
    XCTAssertNil(contents(fixture.b, "notes/a.md"), "an imported bundle changes no file before its merge")

    try write(fixture.b, "notes/b.md", "from b\n")
    try await commitIfDirty(fixture.b)
    try await pull(into: fixture.c, from: fixture.b, tmp: fixture.tmp)
    try write(fixture.c, "notes/c.md", "from c\n")

    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.c, tmp: fixture.tmp)
    try await syncPair(fixture.a, fixture.b, tmp: fixture.tmp)

    for path in ["notes/base.md", "notes/a.md", "notes/b.md", "notes/c.md"] {
      assertIdentical(fixture, path)
    }
  }

  // MARK: - Y1 vault-format sync gate

  /// A device whose build is behind refuses the commits of a peer that stamped a newer vault
  /// format, before anything in its vault changes; the third device, also behind, refuses the
  /// same commits arriving second-hand. Devices on the same format still converge.
  func testPeerWithANewerVaultFormatIsRefused() async throws {
    let fixture = try await seededFixture(prefix: "vault-format", seed: [(taskPath, taskToml(title: "Seed", tags: "[]", updatedAt: "2026-01-01T00:00:00Z"))])
    defer { fixture.cleanup() }
    try write(fixture.a, PoutineVaultFormatMarker.relativePath, #"{"format":"poutine.vaultFormat.v99"}"#)
    try write(fixture.a, taskPath, taskToml(title: "New shape", tags: "[]", updatedAt: "2026-01-02T00:00:00Z"))
    try await commitIfDirty(fixture.a)
    let headBefore = try await head(fixture.b)

    do {
      try await pull(into: fixture.b, from: fixture.a, tmp: fixture.tmp)
      XCTFail("B merged a vault format it does not have")
    } catch let refusal as VaultFormatUpdateRequired {
      XCTAssertEqual(refusal.requirements, ["poutine.vaultFormat.v99"])
      XCTAssertEqual(refusal.errorDescription, "Update Poutine on this device. This vault needs a newer version (poutine.vaultFormat.v99).")
    }
    let headAfter = try await head(fixture.b)
    XCTAssertEqual(headAfter, headBefore, "the refused merge moved nothing")
    XCTAssertNil(contents(fixture.b, PoutineVaultFormatMarker.relativePath))
    XCTAssertTrue(contents(fixture.b, taskPath)?.contains("Seed") == true)

    // B and C (same build) still sync with each other.
    try write(fixture.c, "objects/c.toml", "title = \"C\"\n")
    try await syncPair(fixture.b, fixture.c, tmp: fixture.tmp)
    XCTAssertEqual(contents(fixture.b, "objects/c.toml"), "title = \"C\"\n")
  }
}
