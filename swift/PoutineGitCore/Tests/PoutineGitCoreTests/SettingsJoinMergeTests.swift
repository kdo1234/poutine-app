import PoutineSyncCore
import XCTest
@testable import PoutineGitCore

/// F2 / Phase 0 gap: when a fresh device joins an established vault it adopts
/// the peer's `vaultId` (VaultJoinRule), but the rest of its own
/// `settings/settings.yaml` (its own `createdAt`, `name`, empty bootstrap keys)
/// still differs. Those non-vaultId keys must merge deterministically through
/// the production driver + structured resolver — never land in the conflict
/// inbox and never diverge between the two devices.
final class SettingsJoinMergeTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private let identity = GitCommitIdentity(name: "Poutine Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = StructuredPoutineGitConflictResolver()
  private let excl = PoutineGitExclusions.defaultExcludedPaths
  private let settingsPath = VaultIdentity.settingsRelativePath

  private func makeRepo(_ name: String, under tmp: URL, settings: String) async throws -> URL {
    let root = tmp.appendingPathComponent(name)
    try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try Data(settings.utf8).write(to: root.appendingPathComponent(settingsPath))
    try await driver.ensureRepository(at: root, mainBranch: "main", deviceBranch: "main")
    try await commitIfDirty(root)
    return root
  }

  private func commitIfDirty(_ root: URL) async throws {
    guard try await driver.hasWorkingTreeChanges(repoPath: root) else { return }
    try await driver.stageAllVaultFiles(repoPath: root, excluding: excl)
    _ = try await driver.commit(repoPath: root, message: "save", identity: identity, branch: "main")
  }

  @discardableResult
  private func pull(into target: URL, from source: URL, sourceId: String, tmp: URL) async throws -> GitMergeResult {
    try await commitIfDirty(source)
    try await commitIfDirty(target)
    let refs = try await driver.refs(repoPath: source, names: ["main"])
    let head = try XCTUnwrap(refs["main"])
    let bundle = tmp.appendingPathComponent("bundles/\(UUID().uuidString).bundle")
    try FileManager.default.createDirectory(at: bundle.deletingLastPathComponent(), withIntermediateDirectories: true)
    try await driver.createBundle(repoPath: source, baseCommit: nil, headCommit: head, branch: "main", destination: bundle)
    let imported = try await driver.importBundle(bundle, repoPath: target, remoteDeviceId: sourceId, branch: "main")
    return try await driver.merge(repoPath: target, branch: imported.branch, into: "main", conflictResolver: resolver, excluding: excl)
  }

  private func settings(_ root: URL) -> String? {
    try? String(contentsOf: root.appendingPathComponent(settingsPath), encoding: .utf8)
  }

  private let established = """
  format: poutine.settings.v1
  systemPrompt: Keep answers short.
  currentUserId: ""
  vaultId: vault_established01
  createdAt: "2026-01-02T03:04:05.000Z"
  name: Work

  """

  /// iOS bootstrap (`MobileVaultBootstrap`) + TS `ensureVaultIdentity` stamp,
  /// then the handshake's adopt restamp of `vaultId` only.
  private func joinerSettings(crlf: Bool = false) -> String {
    let lines = [
      "format: poutine.settings.v1",
      "systemPrompt: \"\"",
      "currentUserId: \"\"",
      "vaultId: vault_established01",
      "createdAt: \"2026-09-20T10:00:00.000Z\"",
      "name: iPhone Vault",
    ]
    return lines.joined(separator: crlf ? "\r\n" : "\n") + (crlf ? "\r\n" : "\n")
  }

  private func assertJoinConverged(crlf: Bool) async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("settings-join-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = try await makeRepo("a", under: tmp, settings: established)
    let b = try await makeRepo("b", under: tmp, settings: joinerSettings(crlf: crlf))

    let intoB = try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    XCTAssertEqual(intoB, .clean, "the joiner's settings.yaml must merge without an inbox conflict")
    let intoA = try await pull(into: a, from: b, sourceId: "B", tmp: tmp)
    XCTAssertEqual(intoA, .clean, "the return sync must merge cleanly too")

    let merged = try XCTUnwrap(settings(a))
    XCTAssertEqual(settings(a), settings(b), "both devices must hold byte-identical settings.yaml")
    XCTAssertEqual(VaultIdentity.parseVaultId(fromYaml: merged), "vault_established01")
    XCTAssertTrue(merged.contains("name: Work\n"), "the established (older) vault keeps its name: \(merged)")
    XCTAssertTrue(merged.contains("createdAt: \"2026-01-02T03:04:05.000Z\"\n"), "earliest createdAt wins: \(merged)")
    XCTAssertTrue(merged.contains("systemPrompt: Keep answers short.\n"), "an empty bootstrap value never beats a real one: \(merged)")
    XCTAssertFalse(merged.contains("\r"), "merged settings are LF-normalized")
    XCTAssertFalse(merged.contains("<<<<<<<"))
  }

  func testFreshJoinerSettingsMergeWithoutConflict() async throws {
    try await assertJoinConverged(crlf: false)
  }

  func testFreshJoinerCrlfSettingsMergeWithoutConflict() async throws {
    try await assertJoinConverged(crlf: true)
  }

  /// Add/add with two DIFFERENT vaultIds (e.g. through a relay, which has no
  /// handshake): the merge is still deterministic — the older vault's identity
  /// wins on both devices.
  func testAddAddDifferentVaultIdsResolveDeterministically() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("settings-ids-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = try await makeRepo("a", under: tmp, settings: established)
    let b = try await makeRepo("b", under: tmp, settings: joinerSettings().replacingOccurrences(of: "vault_established01", with: "vault_aaaa_newer"))
    let intoB = try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    let intoA = try await pull(into: a, from: b, sourceId: "B", tmp: tmp)
    XCTAssertEqual(intoB, .clean)
    XCTAssertEqual(intoA, .clean)
    XCTAssertEqual(settings(a), settings(b))
    XCTAssertEqual(settings(a).flatMap { VaultIdentity.parseVaultId(fromYaml: $0) }, "vault_established01")
  }

  /// Concurrent edits of the SAME non-identity key with a shared base are a real
  /// conflict: it must still surface (never silently pick a side).
  func testConcurrentSameKeyEditStillSurfaces() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("settings-3way-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = try await makeRepo("a", under: tmp, settings: established)
    let b = tmp.appendingPathComponent("b")
    try await driver.ensureRepository(at: b, mainBranch: "main", deviceBranch: "main")
    try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    try Data(established.replacingOccurrences(of: "Keep answers short.", with: "From A.").utf8).write(to: a.appendingPathComponent(settingsPath))
    try Data(established.replacingOccurrences(of: "Keep answers short.", with: "From B.").utf8).write(to: b.appendingPathComponent(settingsPath))
    let result = try await pull(into: b, from: a, sourceId: "A", tmp: tmp)
    guard case .conflicts(let conflicts) = result else {
      return XCTFail("a same-key concurrent settings edit must surface, got \(result)")
    }
    XCTAssertTrue(conflicts.contains { $0.path == settingsPath })
  }

  /// SYNC-2: `createdAt` is compared as an instant, not as text (merge.yaml `files`, run by the
  /// one merge engine): as text, "…09:00:00.500Z" sorted before "…09:00:00Z" and
  /// "…10:00:00+02:00" after "…09:00:00Z". Vectors: shared/contracts/merge/files.json.
  func testCreatedAtIsComparedAsAnInstant() {
    func doc(_ created: String, _ id: String) -> String {
      "format: poutine.settings.v1\nvaultId: \(id)\nname: Vault \(id)\ncreatedAt: \"\(created)\"\n"
    }
    for (earlier, later) in [
      ("2026-10-01T09:00:00Z", "2026-10-01T09:00:00.500Z"),
      ("2026-10-01T10:00:00+02:00", "2026-10-01T09:00:00Z"),
    ] {
      let older = doc(earlier, "vault_older"), newer = doc(later, "vault_newer")
      for result in [MergeEngine.shared.mergeVaultFile(path: settingsPath, base: nil, ours: older, theirs: newer), MergeEngine.shared.mergeVaultFile(path: settingsPath, base: nil, ours: newer, theirs: older)] {
        guard case .merged(let text) = result else { return XCTFail("expected a clean merge, got \(result)") }
        XCTAssertTrue(text.contains("createdAt: \"\(earlier)\""), text)
        XCTAssertTrue(text.contains("vaultId: vault_older"), text)
      }
    }
  }
}
