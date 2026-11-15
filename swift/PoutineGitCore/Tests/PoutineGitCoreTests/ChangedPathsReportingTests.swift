import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// What a sync reports it changed (STORE-11): "unknown" is nil — the host reindexes the vault —
/// never [] ("nothing changed"), which left the index without the peer's changes.
struct ChangedPathsReportingTests {
  @Test func aDiffThatFailsIsUnknownNotNothing() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("changed-paths-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let repo = LanTestRepo.initialized(at: root, repoId: "r", deviceId: "mac")
    try "a\n".write(to: root.appendingPathComponent("a.txt"), atomically: true, encoding: .utf8)
    runGit(["add", "-A"], cwd: root)
    runGit(["commit", "-q", "-m", "a"], cwd: root)
    let head = try #require(try await repo.readLocalRefs().heads["main"])
    // A base this repository doesn't have: the driver diffs the head against an empty tree, so
    // every path reads as changed — never as nothing.
    let missingBase = String(repeating: "0", count: 39) + "1"
    let all = try #require(await repo.changedPathsSinceHead(missingBase, status: .complete))
    #expect(all.map(\.path).contains("a.txt"))
    #expect(await repo.changedPathsSinceHead(head, status: .complete) == [])
    // A head whose commit object is gone: git can't diff it, so the change is unknown.
    let object = String(head.prefix(2)) + "/" + String(head.dropFirst(2))
    try FileManager.default.removeItem(at: root.appendingPathComponent(".git/objects/\(object)"))
    #expect(await repo.changedPathsSinceHead(missingBase, status: .complete) == nil)
    #expect(await repo.changedPathsSinceHead(missingBase, status: .error) == nil)
  }
}
