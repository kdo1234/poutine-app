import Foundation
import Testing
@testable import PoutineCapture

private func goldenFile(_ path: String, from file: String = #filePath) throws -> Data {
  var url = URL(fileURLWithPath: file)
  while url.path != "/" {
    url.deleteLastPathComponent()
    if FileManager.default.fileExists(atPath: url.appendingPathComponent("shared/contracts").path) { return try Data(contentsOf: url.appendingPathComponent(path)) }
  }
  fatalError("the repository root was not found above \(file)")
}

@Test func markerRecognisesTheFileTypeScriptWrote() throws {
  installTomlFieldRuntimeForTests()
  // The golden task has `id = "task_golden01"` and a bare `createdAt = 2026-01-01T00:00:00.000Z`.
  let data = try goldenFile("tests/fixtures/cfg-golden/task/golden.toml")
  #expect(CaptureFileMarker(id: "task_golden01", createdAt: "2026-01-01T00:00:00.000Z").matches(data))
  #expect(CaptureFileMarker(id: "task_golden01", createdAt: "2026-01-01T00:00:00Z").matches(data))
  #expect(!CaptureFileMarker(id: "task_golden99", createdAt: "2026-01-01T00:00:00.000Z").matches(data))
  #expect(!CaptureFileMarker(id: "task_golden01", createdAt: "2026-01-02T00:00:00.000Z").matches(data))
}

@Test func markerReadsTheFrontMatterOfAMarkdownObjectOnly() throws {
  installTomlFieldRuntimeForTests()
  let note = Data("+++\nid = \"note_a\"\ncreatedAt = \"2026-01-01T00:00:00.000Z\"\n+++\nid = \"note_other\"\n".utf8)
  #expect(CaptureFileMarker(id: "note_a", createdAt: "2026-01-01T00:00:00.000Z").matches(note))
  #expect(!CaptureFileMarker(id: "note_other", createdAt: "2026-01-01T00:00:00.000Z").matches(note))
}

@Test func localDayIsTheGregorianDayOfTheCapture() {
  installTomlFieldRuntimeForTests()
  // 2026-03-04 05:33:20 UTC; in this machine's zone it is the 3rd, 4th or 5th of March, in any calendar the year is 2026.
  #expect(CaptureObjectFiles.localDay(Date(timeIntervalSince1970: 1_772_600_000)).hasPrefix("2026-03-"))
}
