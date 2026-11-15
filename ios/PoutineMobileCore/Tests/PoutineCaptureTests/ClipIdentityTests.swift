import Foundation
import Testing
@testable import PoutineCapture

private func contractCases(from file: String = #filePath) throws -> [[String: String]] {
  var url = URL(fileURLWithPath: file)
  while url.path != "/" {
    url.deleteLastPathComponent()
    let candidate = url.appendingPathComponent("shared/contracts/source-uri/companion-note-ids.json")
    if FileManager.default.fileExists(atPath: candidate.path) {
      let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: candidate)) as? [String: Any])
      return try #require(root["cases"] as? [[String: String]])
    }
  }
  fatalError("the repository root was not found above \(file)")
}

@Test func companionNoteIdsMatchTheSharedVectors() throws {
  let cases = try contractCases()
  #expect(cases.count == 4)
  for entry in cases {
    #expect(ClipIdentity.companionNoteId(forSourceId: try #require(entry["sourceId"])) == entry["noteId"])
  }
}

@Test func aClipWithoutAUrlIsIdentifiedByItsText() {
  #expect(ClipIdentity.sourceId(forClipText: " hello \n") == "source_clip_2cf24dba5fb0")
  #expect(ClipIdentity.sourceId(forClipText: "hello") == ClipIdentity.sourceId(forClipText: "hello\n"))
  #expect(ClipIdentity.sourceId(forClipText: "  \n") == nil)
}
