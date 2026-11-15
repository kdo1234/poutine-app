import Foundation
@testable import PoutineIndexEngine
import PoutineJSHostJSC
import Testing

/// Routine report fields (unit 98): the device index reads a report's `model`, `durationMs` and `reads`
/// from the vault file the way the TS index does, so a phone's routine page lists them (READ-1).
@Suite(.serialized) struct DeviceIndexReportFieldsSuite {
  static let report = """
  +++
  format = "poutine.report.v1"
  id = "report_a"
  createdAt = 2026-11-01T00:31:03.604Z
  updatedAt = 2026-11-01T00:31:03.604Z
  pinned = false
  archived = false
  title = "Morning brief"
  routineId = "routine_a"
  status = "ok"
  model = "anthropic/claude-x"
  durationMs = 4200
  reads = ["overdue", "people"]
  +++
  Hello
  """

  @Test func indexesAReportsModelDurationAndReads() async throws {
    let folder = TestFolders.make("report-fields")
    defer { TestFolders.remove(folder) }
    let root = folder.appendingPathComponent("vault_r")
    try TestFolders.write(["settings/settings.yaml": VaultFixture.settings("vault_r"), "report/report_a.md": Self.report], into: root)
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory, rebuildChunkSize: 1))
    _ = try await service.openVault(vaultId: "vault_r", root: root.path)
    let built = try await service.rebuild(vaultId: "vault_r", root: root.path, head: String(repeating: "a", count: 40))
    #expect(built.read == 1 && built.errors.isEmpty)
    let input: [String: Any] = ["kind": "report", "page": ["limit": 10, "offset": 0]]
    let answer = ReadAnswer(await service.read(client: "web", id: 1, op: "listRows", argsJson: JSONValue.text(["input": input]), vaultId: "vault_r", supersedes: nil))
    let rows = (answer.value as? [String: Any])?["rows"] as? [[String: Any]] ?? []
    #expect(rows.map { $0["id"] as? String } == ["report_a"])
    let row = try #require(rows.first)
    #expect(row["model"] as? String == "anthropic/claude-x")
    #expect((row["durationMs"] as? NSNumber)?.intValue == 4200)
    let fields = row["fields"] as? [String: Any] ?? [:]
    #expect(fields["reads"] as? String == #"["overdue","people"]"#)
    await service.shutdown()
  }
}
