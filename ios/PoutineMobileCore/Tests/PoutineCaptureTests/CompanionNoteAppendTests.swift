import Foundation
import Testing
@testable import PoutineCapture

private let existing = "+++\nformat = \"poutine.note.v1\"\nid = \"note_x\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\nupdatedAt = 2026-01-01T00:00:00.000Z\nsourceId = \"source_a\"\n+++\nFirst clip text\n"

private func change(addition: String, sourceId: String = "source_a") -> CaptureVaultChange {
  let clip = CompanionNoteAppend(sourceId: sourceId, addition: addition, day: "2026-03-04", updatedAt: "2026-03-04T05:00:00.000Z")
  return CaptureVaultChange(captureId: "capture_1", writes: [CaptureFileWrite(relativePath: "note/note_x.md", content: .text("+++\nid = \"note_x\"\n+++\n\(addition)\n"), rule: .appendClip(clip))])
}

private func decide(_ change: CaptureVaultChange, current: String?) throws -> CaptureVaultChangeDecision.Result {
  try CaptureVaultChangeDecision.decide(change, read: { _ in current.map { Data($0.utf8) } })
}

@Test func theFirstClipCreatesTheCompanionNote() throws {
  installTomlFieldRuntimeForTests()
  guard case .write(let plan) = try decide(change(addition: "First clip text"), current: nil) else { Issue.record("not written"); return }
  #expect(plan.writes.map(\.path) == ["note/note_x.md"])
}

@Test func aLaterClipAppendsUnderADatedHeadingAndKeepsTheRest() throws {
  installTomlFieldRuntimeForTests()
  guard case .write(let plan) = try decide(change(addition: "Second clip"), current: existing) else { Issue.record("not written"); return }
  let text = try #require(plan.writes.first.flatMap { String(data: $0.data, encoding: .utf8) })
  #expect(text.contains("createdAt = \"2026-01-01T00:00:00.000Z\""))
  #expect(text.contains("updatedAt = \"2026-03-04T05:00:00.000Z\""))
  #expect(text.contains("First clip text"))
  #expect(text.hasSuffix("\n\n## Clipped again 2026-03-04\n\nSecond clip\n"))
}

@Test func theSameTextAgainIsLeftAlone() throws {
  installTomlFieldRuntimeForTests()
  guard case .write(let plan) = try decide(change(addition: "First clip text"), current: existing) else { Issue.record("not written"); return }
  #expect(plan.writes.isEmpty)
  #expect(plan.kept == ["note/note_x.md"])
}

@Test func aNoteOfAnotherSourceAtTheIdIsAClashNotOverwritten() throws {
  installTomlFieldRuntimeForTests()
  guard case .refuse(.clash(let path, _), _) = try decide(change(addition: "Second clip", sourceId: "source_other"), current: existing) else { Issue.record("not refused"); return }
  #expect(path == "note/note_x.md")
}
