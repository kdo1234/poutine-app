import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// a file with no value for a required field fails to merge. On the production
/// stack (libgit2, the merge engine through JavaScriptCore, the LAN coordinator) it is one
/// whole-file conflict holding both sides' bytes, and every other file still syncs.
@Suite(.serialized) struct MissingRequiredFieldSyncSuite {
  init() {
    TestJSRuntime.install()
  }

  private let team = "team/team_1.md"
  private let x = "task/task_x.toml"
  private let y = "task/task_y.toml"

  private func task(_ id: String, title: String) -> String {
    "format = \"poutine.task.v1\"\nid = \"\(id)\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"\(title)\"\nstatus = \"new\"\n"
  }

  private func teamText(name: String?, body: String) -> String {
    let nameLine = name.map { "name = \"\($0)\"\n" } ?? ""
    return "+++\nformat = \"poutine.team.v1\"\nid = \"team_1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\n\(nameLine)+++\n\(body)\n"
  }

  private func pair() async throws -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("missing-required-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile(team, teamText(name: "Core", body: "base"))
    a.repo.writeFile(x, task("task_x", title: "x base"))
    a.repo.writeFile(y, task("task_y", title: "y base"))
    let seed = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(seed.status == .complete, "seed: \(seed.message ?? "nil")")
    return (tmp, a, b)
  }

  @Test func aMergeWithNoValueForARequiredFieldIsOneWholeFileConflictHoldingBothSides() {
    let base = teamText(name: "Core", body: "base")
    let ours = teamText(name: nil, body: "ours")
    let theirs = teamText(name: "Core", body: "theirs")
    let result = PoutineConflictResolver.mergeWorkspaceObject(path: team, objectType: "team", base: base, ours: ours, theirs: theirs)
    guard case .conflicted(let records) = result else { return #expect(Bool(false), "expected a conflict, got \(result)") }
    #expect(records.count == 1)
    #expect(records.first?.field == nil)
    #expect(records.first?.localValue == ours)
    #expect(records.first?.remoteValue == theirs)
    #expect(records.first?.baseValue == base)
  }

  @Test func theFileGoesToTheInboxWithBothSidesAndOtherFilesStillArrive() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let mine = teamText(name: nil, body: "edited on A with its name removed")
    let theirs = teamText(name: "Core", body: "edited on B")
    fx.a.repo.writeFile(team, mine)
    fx.a.repo.writeFile(x, task("task_x", title: "x from A"))
    fx.b.repo.writeFile(team, theirs)
    fx.b.repo.writeFile(y, task("task_y", title: "y from B"))
    fx.b.repo.writeFile("task/task_new.toml", task("task_new", title: "new on B"))

    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .conflict)
    #expect(Set(first.conflicts.map(\.path)) == [team], "only the refused file: \(first.conflicts.map(\.path))")
    #expect(first.conflicts.first?.field == nil)

    // Neither side's bytes are lost, and B's other files are on A's disk.
    #expect(fx.a.repo.fileContents(team) == mine)
    #expect(fx.b.repo.fileContents(team) == theirs)
    #expect(fx.a.repo.fileContents(y) == task("task_y", title: "y from B"))
    #expect(fx.a.repo.fileContents("task/task_new.toml") == task("task_new", title: "new on B"))
    #expect(fx.a.repo.fileContents(x) == task("task_x", title: "x from A"))

    // The inbox names the file; keeping B's side finishes the sync for both devices.
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    let entries = try await service.listConflicts()
    #expect(entries.map(\.objectPath) == [team])
    let outcome = try await service.resolveGroup(entries.map { .init(id: $0.id, decision: .keepRemote) }, deviceId: "A")
    #expect(outcome.committed)
    let second = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(second.status == .complete, "\(second.message ?? "nil")")
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents(team) == theirs, "\(peer.id) team")
      #expect(peer.repo.fileContents(x) == task("task_x", title: "x from A"), "\(peer.id) x")
      #expect(peer.repo.fileContents(y) == task("task_y", title: "y from B"), "\(peer.id) y")
    }
    #expect(fx.a.repo.treeHash == fx.b.repo.treeHash)
  }

  @Test func theOtherDeviceGetsTheOtherFilesFromItsOwnSyncWhileTheConflictIsOpen() async throws {
    let fx = try await pair()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let mine = teamText(name: nil, body: "edited on A with its name removed")
    let theirs = teamText(name: "Core", body: "edited on B")
    fx.a.repo.writeFile(team, mine)
    fx.a.repo.writeFile(x, task("task_x", title: "x from A"))
    fx.b.repo.writeFile(team, theirs)

    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let fromB = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(fromB.status == .conflict)
    #expect(fx.b.repo.fileContents(x) == task("task_x", title: "x from A"))
    #expect(fx.b.repo.fileContents(team) == theirs)
    #expect(fx.a.repo.fileContents(team) == mine)
  }
}
