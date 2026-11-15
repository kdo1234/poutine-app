import PoutineSyncCore
import XCTest
@testable import PoutineGitCore

/// Found by the convergence fuzzer (seed 3, 60 ops): gossip sync routinely
/// produces CRISS-CROSS histories (two devices merge each other), which have
/// two merge bases. Merging against just one of them makes a field that only
/// ONE side changed look changed on both sides → a spurious conflict. The
/// merge must use a recursive (virtual) base like `git merge`.
final class CrissCrossMergeTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = StructuredPoutineGitConflictResolver()
  private let excl = PoutineGitExclusions.defaultExcludedPaths
  private let path = "objects/task_cc.toml"

  private func write(_ root: URL, _ text: String) throws {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try text.write(to: url, atomically: true, encoding: .utf8)
  }

  private func commit(_ root: URL) async throws {
    guard try await driver.hasWorkingTreeChanges(repoPath: root) else { return }
    try await driver.stageAllVaultFiles(repoPath: root, excluding: excl)
    _ = try await driver.commit(repoPath: root, message: "save", identity: identity, branch: "main")
  }

  @discardableResult
  private func pull(into target: URL, from source: URL, sourceId: String, tmp: URL) async throws -> GitMergeResult {
    let refs = try await driver.refs(repoPath: source, names: ["main"])
    let head = try XCTUnwrap(refs["main"])
    let bundle = tmp.appendingPathComponent("bundles/\(UUID().uuidString).bundle")
    try FileManager.default.createDirectory(at: bundle.deletingLastPathComponent(), withIntermediateDirectories: true)
    try await driver.createBundle(repoPath: source, baseCommit: nil, headCommit: head, branch: "main", destination: bundle)
    let imported = try await driver.importBundle(bundle, repoPath: target, remoteDeviceId: sourceId, branch: "main")
    return try await driver.merge(repoPath: target, branch: imported.branch, into: "main", conflictResolver: resolver, excluding: excl)
  }

  private func toml(a: String, b: String) -> String {
    "title = \"cc\"\nf_a = \"\(a)\"\nf_b = \"\(b)\"\n"
  }

  func testCrissCrossHistoryMergesOneSidedFieldEditsCleanly() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("crisscross-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = tmp.appendingPathComponent("a"), b = tmp.appendingPathComponent("b")
    for root in [a, b] {
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    }
    // Shared base S.
    try write(a, toml(a: "-", b: "-"))
    try await commit(a)
    try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    // A1 / B1: each edits its own field.
    try write(a, toml(a: "a1", b: "-"))
    try await commit(a)
    try write(b, toml(a: "-", b: "b1"))
    try await commit(b)
    // Criss-cross: A merges B1 while B merges A1 (both see the ORIGINAL heads).
    let aSnapshot = tmp.appendingPathComponent("a-snapshot")
    try FileManager.default.copyItem(at: a, to: aSnapshot)
    let crossA = try await pull(into: a, from: b, sourceId: "B", tmp: tmp)
    let crossB = try await pull(into: b, from: aSnapshot, sourceId: "A", tmp: tmp)
    XCTAssertEqual(crossA, .clean)
    XCTAssertEqual(crossB, .clean)
    // A2 / B2: each edits its own field again on top of its own merge.
    try write(a, toml(a: "a2", b: "b1"))
    try await commit(a)
    try write(b, toml(a: "a1", b: "b2"))
    try await commit(b)

    // Two merge bases now (A1, B1). A one-base merge conflicts on whichever
    // field the chosen base predates; the recursive base merges both cleanly.
    let result = try await pull(into: a, from: b, sourceId: "B", tmp: tmp)
    XCTAssertEqual(result, .clean, "one-sided edits over a criss-cross history must not conflict")
    let merged = try String(contentsOf: a.appendingPathComponent(path), encoding: .utf8)
    XCTAssertTrue(merged.contains("f_a = \"a2\""), merged)
    XCTAssertTrue(merged.contains("f_b = \"b2\""), merged)
  }

  private func toml(seq: Int, a: String, b: String) -> String {
    "title = \"cc\"\nseq = \(seq)\nf_a = \"\(a)\"\nf_b = \"\(b)\"\n"
  }

  /// Multi-device soak finding: when the criss-cross merge bases THEMSELVES disagree on a
  /// field (a contended field both devices resolved "keep mine"), libgit2's virtual base
  /// holds conflict markers and StructuredVirtualBase gave up, so the structured resolver
  /// could not parse the base and raised a WHOLE-FILE conflict. Resolving that (keep local
  /// or keep remote, the only choices for a whole file) silently dropped every other
  /// device's one-sided field edits. Only the genuinely contended field may conflict.
  func testCrissCrossWithConflictingBasesConflictsOnlyOnTheContendedField() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("crisscross-contended-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = tmp.appendingPathComponent("a"), b = tmp.appendingPathComponent("b")
    for root in [a, b] {
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    }
    try write(a, toml(seq: 0, a: "-", b: "-"))
    try await commit(a)
    try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    // A1 / B1: both change the contended `seq`, each also its own field.
    try write(a, toml(seq: 1, a: "a1", b: "-"))
    try await commit(a)
    try write(b, toml(seq: 2, a: "-", b: "b1"))
    try await commit(b)
    // Criss-cross, each side resolving the seq conflict "keep mine".
    let aSnapshot = tmp.appendingPathComponent("a-snapshot")
    try FileManager.default.copyItem(at: a, to: aSnapshot)
    for (target, source, sourceId) in [(a, b, "B"), (b, aSnapshot, "A")] {
      guard case .conflicts(let conflicts) = try await pull(into: target, from: source, sourceId: sourceId, tmp: tmp) else {
        return XCTFail("seq was changed on both sides and must conflict")
      }
      XCTAssertEqual(conflicts.map(\.field), ["seq"])
      _ = try await driver.commitMergeResolution(
        repoPath: target, branch: GitRefPolicy.pendingRemoteTrackingBranch(deviceId: sourceId), into: "main",
        identity: identity, message: "keep local", excluding: excl
      )
    }
    // A2 / B2: each edits only its own field on top of its own resolution.
    try write(a, toml(seq: 1, a: "a2", b: "b1"))
    try await commit(a)
    try write(b, toml(seq: 2, a: "a1", b: "b2"))
    try await commit(b)

    let result = try await pull(into: a, from: b, sourceId: "B", tmp: tmp)
    guard case .conflicts(let conflicts) = result else { return XCTFail("seq still differs (1 vs 2) and must conflict") }
    XCTAssertEqual(conflicts.map { $0.field ?? "<whole file>" }, ["seq"], "only the contended field may conflict")
    let merged = try String(contentsOf: a.appendingPathComponent(path), encoding: .utf8)
    XCTAssertTrue(merged.contains("f_a = \"a2\"") && merged.contains("f_b = \"b2\"") && merged.contains("seq = 1"),
                  "the working copy holds both one-sided edits while seq waits: \(merged)")
  }
}
