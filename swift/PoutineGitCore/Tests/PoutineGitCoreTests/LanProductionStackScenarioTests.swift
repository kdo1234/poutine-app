import Foundation
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// LAN production-stack parity (sync-test-depth §5.1): the scenarios the
/// git-CLI double cannot express, run over real loopback TCP through the
/// production `LanTcpSyncTransport` + `SyncCoordinator` + `LibGit2VaultRepository`
/// + `StructuredPoutineGitConflictResolver`. At quiescence every device must
/// hold the identical `main^{tree}`, no conflict markers, no `MERGE_HEAD` /
/// `index.lock`, and empty incoming bundle directories.
@Suite(.serialized) struct LanProductionStackScenarioSuite {
  init() {
    TestJSRuntime.install()
  }

  private func pair(_ prefix: String) -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    return (tmp, a, b)
  }

  /// Seed `files` on A, then one sync so both devices share that base.
  private func seeded(_ prefix: String, _ files: [String: String]) async throws -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer) {
    let fx = pair(prefix)
    for (path, text) in files { fx.a.repo.writeFile(path, text) }
    let seed = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(seed.status == .complete, "seed sync: \(seed.message ?? "nil")")
    return fx
  }

  private func incomingBundles(_ tmp: URL) -> [String] {
    let dirs = (try? FileManager.default.contentsOfDirectory(at: tmp, includingPropertiesForKeys: nil)) ?? []
    return dirs.filter { $0.lastPathComponent.hasSuffix("-in") }.flatMap { dir in
      ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
        .filter { $0.pathExtension == "bundle" }.map(\.path)
    }
  }

  /// Quiescence oracle shared by every scenario.
  private func expectQuiescent(_ peers: [ConvergencePeer], tmp: URL, converged: Bool = true, sourceLocation: SourceLocation = #_sourceLocation) {
    if converged {
      let trees = Set(peers.map(\.repo.treeHash))
      #expect(trees.count == 1, "main^{tree} differs: \(peers.map { "\($0.id)=\($0.repo.treeHash)" })", sourceLocation: sourceLocation)
    }
    for peer in peers {
      #expect(peer.repo.gitLeftovers.isEmpty, "\(peer.id) left \(peer.repo.gitLeftovers)", sourceLocation: sourceLocation)
      #expect(peer.repo.filesWithConflictMarkers.isEmpty, "\(peer.id) committed markers in \(peer.repo.filesWithConflictMarkers)", sourceLocation: sourceLocation)
    }
    #expect(incomingBundles(tmp).isEmpty, "leftover incoming bundles: \(incomingBundles(tmp))", sourceLocation: sourceLocation)
  }

  private func toml(title: String, tags: String, updatedAt: String) -> String {
    "title = \"\(title)\"\ntags = \(tags)\nupdatedAt = \"\(updatedAt)\"\n"
  }

  private func note(title: String, body: String) -> String {
    "+++\ntitle = \"\(title)\"\n+++\n\(body)\n"
  }

  // MARK: - TOML

  @Test func tomlSameFieldSetMergeConvergesOverTcp() async throws {
    let path = "objects/task_1.toml"
    let fx = try await seeded("lanprod-toml-set", [path: toml(title: "t", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z")])
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(path, toml(title: "t", tags: "[\"base\", \"alpha\"]", updatedAt: "2026-01-02T00:00:00Z"))
    fx.b.repo.writeFile(path, toml(title: "t", tags: "[\"base\", \"bravo\"]", updatedAt: "2026-01-03T00:00:00Z"))
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .complete, "\(first.message ?? "nil") \(first.conflicts)")
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    let merged = fx.a.repo.fileContents(path) ?? ""
    #expect(merged.contains("alpha") && merged.contains("bravo"), "both tags survive: \(merged)")
    #expect(merged.contains("2026-01-03T00:00:00Z"), "updatedAt is the max: \(merged)")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp)
  }

  @Test func tomlSameFieldConflictSurfacesAtFieldLevel() async throws {
    let path = "objects/task_2.toml"
    let fx = try await seeded("lanprod-toml-conflict", [path: toml(title: "base", tags: "[]", updatedAt: "2026-01-01T00:00:00Z")])
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(path, toml(title: "from A", tags: "[]", updatedAt: "2026-01-02T00:00:00Z"))
    fx.b.repo.writeFile(path, toml(title: "from B", tags: "[]", updatedAt: "2026-01-03T00:00:00Z"))
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .conflict)
    #expect(result.conflicts.contains { $0.path == path && $0.field == "title" }, "\(result.conflicts)")
    // Each side keeps its own content (never a marker-mangled file).
    #expect(fx.a.repo.fileContents(path)?.contains("from A") == true)
    #expect(fx.b.repo.fileContents(path)?.contains("from B") == true)
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp, converged: false)
  }

  // MARK: - Markdown

  @Test func mdBodyDivergenceMergesNonOverlappingEdits() async throws {
    let path = "notes/n.md"
    let body = "first paragraph\n\nmiddle\n\nlast paragraph"
    let fx = try await seeded("lanprod-md", [path: note(title: "n", body: body)])
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(path, note(title: "n", body: body.replacingOccurrences(of: "first paragraph", with: "first paragraph (A)")))
    fx.b.repo.writeFile(path, note(title: "n", body: body.replacingOccurrences(of: "last paragraph", with: "last paragraph (B)")))
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    let merged = fx.a.repo.fileContents(path) ?? ""
    let bothKept = merged.contains("(A)") && merged.contains("(B)")
    #expect(bothKept || first.status == .conflict, "a body edit must never be silently lost: \(first.status) \(merged)")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp, converged: first.status != .conflict)
  }

  // MARK: - Binary

  @Test func binaryAttachmentEditedOnBothSurfacesWithoutCorruption() async throws {
    let path = "attachments/photo.bin"
    let fx = pair("lanprod-binary")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeData(path, Data((0 ..< 4096).map { UInt8($0 % 251) }))
    _ = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    let ours = Data((0 ..< 4096).map { UInt8(($0 * 7) % 256) }) + Data([0, 0xFF, 0x3C, 0x3C])
    let theirs = Data((0 ..< 5000).map { UInt8(($0 * 13) % 256) })
    fx.a.repo.writeData(path, ours)
    fx.b.repo.writeData(path, theirs)
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .conflict, "\(result.status) \(result.message ?? "")")
    #expect(result.conflicts.contains { $0.path == path })
    #expect(fx.a.repo.fileBytes(path) == ours, "A's binary bytes must be intact")
    #expect(fx.b.repo.fileBytes(path) == theirs, "B's binary bytes must be intact")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp, converged: false)
  }

  // MARK: - Delete vs edit, rename vs edit

  @Test func deleteVsEditIsSurfacedNotSilentlyLost() async throws {
    let path = "notes/doomed.txt"
    let fx = try await seeded("lanprod-delete", [path: "v1\n"])
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.removeFile(path)
    fx.b.repo.writeFile(path, "v2 edited on B\n")
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .conflict, "delete-vs-edit must surface, got \(result.status)")
    #expect(fx.b.repo.fileContents(path) == "v2 edited on B\n", "the edit must survive on the editing device")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp, converged: false)
  }

  @Test func renameVsEditKeepsTheEdit() async throws {
    let body = (1 ... 30).map { "line \($0)" }.joined(separator: "\n") + "\n"
    let fx = try await seeded("lanprod-rename", ["docs/old.txt": body])
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.moveFile("docs/old.txt", to: "docs/new.txt")
    fx.b.repo.writeFile("docs/old.txt", body.replacingOccurrences(of: "line 30", with: "line 30 edited on B"))
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    let editSurvives = [fx.a, fx.b].allSatisfy { peer in
      ["docs/new.txt", "docs/old.txt"].contains { peer.repo.fileContents($0)?.contains("edited on B") == true }
    }
    #expect(editSurvives || first.status == .conflict, "rename-vs-edit must not drop B's edit (status \(first.status))")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp, converged: first.status != .conflict)
  }

  // MARK: - CRLF

  @Test func crlfContentAndSettingsRoundTripByteExact() async throws {
    let fx = pair("lanprod-crlf")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let crlfNote = "line one\r\nline two\r\n"
    fx.a.repo.writeFile("notes/windows.txt", crlfNote)
    fx.b.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\r\nname: CRLF Vault\r\n")
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .complete, "\(result.message ?? "nil")")
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(fx.b.repo.fileContents("notes/windows.txt") == crlfNote, "CRLF bytes must cross unchanged")
    #expect(fx.a.repo.fileContents("settings/settings.yaml") == "format: poutine.settings.v1\r\nname: CRLF Vault\r\n")
    expectQuiescent([fx.a, fx.b], tmp: fx.tmp)
  }

  // MARK: - Three devices over TCP

  @Test func threeDeviceTomlFieldEditsConvergeOverTcp() async throws {
    let path = "objects/task_3.toml"
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("lanprod-3dev-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    a.repo.writeFile(path, toml(title: "t", tags: "[\"base\"]", updatedAt: "2026-01-01T00:00:00Z"))
    try await a.repo.commitLocalChanges(deviceId: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    let c = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("c"), deviceId: "C"), id: "C")
    a.repo.writeFile(path, toml(title: "t", tags: "[\"base\", \"alpha\"]", updatedAt: "2026-01-02T00:00:00Z"))
    b.repo.writeFile(path, toml(title: "t", tags: "[\"base\", \"bravo\"]", updatedAt: "2026-01-03T00:00:00Z"))
    c.repo.writeFile(path, toml(title: "t", tags: "[\"base\", \"charlie\"]", updatedAt: "2026-01-04T00:00:00Z"))
    for (x, y) in [(a, b), (b, c), (c, a), (a, b), (b, c)] {
      let result = try await runLanSync(active: x, passive: y, tmp: tmp)
      #expect(result.status == .complete, "\(x.id)→\(y.id): \(result.message ?? "nil") \(result.conflicts)")
    }
    let merged = a.repo.fileContents(path) ?? ""
    for tag in ["alpha", "bravo", "charlie"] { #expect(merged.contains(tag), "\(tag) lost: \(merged)") }
    expectQuiescent([a, b, c], tmp: tmp)
  }
}
