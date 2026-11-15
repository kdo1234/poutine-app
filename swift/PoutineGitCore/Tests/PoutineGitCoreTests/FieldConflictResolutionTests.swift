import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Multi-device soak finding: when two devices edit the same field of an object, the
/// merge surfaces a field conflict and pins the object to the LOCAL file — without the
/// peer's edits to that object's OTHER fields. Resolving the field (keep local or keep
/// remote) then committed that file as the merge, recording the peer's other edits as
/// reverted: they silently vanished on every device.
@Suite(.serialized) struct FieldConflictResolutionSuite {
  init() {
    TestJSRuntime.install()
  }

  private let task = "objects/task_1.toml"

  private func toml(title: String, status: String) -> String {
    "title = \"\(title)\"\nstatus = \"\(status)\"\nnotes = \"-\"\n"
  }

  @Test(arguments: [ConflictResolutionDecision.keepLocal, .keepRemote])
  func resolvingAFieldConflictKeepsThePeersOtherFieldEdits(decision: ConflictResolutionDecision) async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("field-conflict-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile(task, toml(title: "base", status: "open"))
    #expect(try await runLanSync(active: a, passive: b, tmp: tmp).status == .complete)

    a.repo.writeFile(task, toml(title: "from A", status: "open"))
    b.repo.writeFile(task, toml(title: "from B", status: "done"))
    let first = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(first.status == .conflict)
    #expect(first.conflicts.map(\.field) == ["title"])
    #expect(a.repo.fileContents(task)?.contains("status = \"done\"") == true, "B's non-conflicting edit is applied while the title waits: \(a.repo.fileContents(task) ?? "nil")")

    let service = ConflictResolutionService(repoPath: a.repo.repoPath, repository: a.repo)
    let entries = try await service.listConflicts()
    #expect(entries.map(\.pendingFields) == [["title"]])
    try await service.resolve(id: try #require(entries.first).id, decision: decision, deviceId: "A")
    _ = try await runLanSync(active: a, passive: b, tmp: tmp)
    _ = try await runLanSync(active: b, passive: a, tmp: tmp)

    let title = decision == .keepLocal ? "from A" : "from B"
    for peer in [a, b] {
      #expect(peer.repo.fileContents(task) == toml(title: title, status: "done"), "\(peer.id): \(peer.repo.fileContents(task) ?? "nil")")
    }
    #expect(a.repo.treeHash == b.repo.treeHash)
  }
}
