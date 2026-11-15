import Foundation
import Testing
@testable import PoutineCapture

// RULE-1: the web source identity iOS captures use is the desktop's, pinned by the shared
// vectors shared/contracts/source-uri/cases.json (TS: src/domain/sourceUriContract.test.ts).
// A link clipped on iOS and on the Mac is one source, and a re-clip lands on it.

private let contracts = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineCaptureTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/source-uri/cases.json")

private struct Vectors: Decodable {
  struct Case: Decodable { let name: String; let uri: String; let canonicalUri: String; let sourceId: String }
  let cases: [Case]
}

@Test func webSourceIdentityMatchesTheSharedVectors() throws {
  installTomlFieldRuntimeForTests()
  let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: contracts)).cases
  #expect(vectors.count >= 20)
  for vector in vectors {
    #expect(SourceUriIdentity.canonicalize(vector.uri) == vector.canonicalUri, "\(vector.name)")
    #expect(SourceUriIdentity.sourceId(forWebUri: vector.uri) == vector.sourceId, "\(vector.name)")
  }
}

private struct Silent: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}

@Test func reClippingALinkLandsOnItsSourceAndKeepsItsEdits() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let processor = CaptureProcessor(outbox: outbox, transcriber: Silent(), vault: { CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }) })
  try outbox.add(ShareCaptureMapper.clip(url: "https://example.com/recipe?utm_source=feed", title: "Recipe", selectedText: "Two cups of flour", id: "clip-1", createdAt: Date(timeIntervalSince1970: 1_000)))
  _ = await processor.processOutstanding()

  let sourceId = try #require(SourceUriIdentity.sourceId(forWebUri: "https://example.com/recipe"))
  let sourcePath = "source/\(sourceId).toml"
  let first = try String(contentsOf: vault.appendingPathComponent(sourcePath), encoding: .utf8)
  #expect(first.contains("canonicalUri = \"https://example.com/recipe\""))
  let edited = first.replacingOccurrences(of: "name = \"Recipe\"", with: "name = \"Grandma's recipe\"")
  try edited.write(to: vault.appendingPathComponent(sourcePath), atomically: true, encoding: .utf8)

  try outbox.add(ShareCaptureMapper.clip(url: "https://EXAMPLE.com/recipe/?utm_medium=share", title: "Recipe", selectedText: "Bake for 20 minutes", id: "clip-2", createdAt: Date(timeIntervalSince1970: 2_000)))
  let report = await processor.processOutstanding()

  #expect(report.saved == ["clip-2"])
  #expect(outbox.item(id: "clip-2")?.saved?.objectId == sourceId, "the re-clip is the same source")
  let sources = (try FileManager.default.contentsOfDirectory(atPath: vault.appendingPathComponent("source").path))
  #expect(sources == ["\(sourceId).toml"], "no duplicate source")
  #expect(try String(contentsOf: vault.appendingPathComponent(sourcePath), encoding: .utf8) == edited, "the source's edits are kept")
  // Both clips' text is one companion note linked to the source: the second is appended, nothing is lost.
  let noteId = ClipIdentity.companionNoteId(forSourceId: sourceId)
  #expect(try FileManager.default.contentsOfDirectory(atPath: vault.appendingPathComponent("note").path) == ["\(noteId).md"])
  let note = try String(contentsOf: vault.appendingPathComponent("note/\(noteId).md"), encoding: .utf8)
  #expect(note.contains("sourceId = \"\(sourceId)\""))
  #expect(note.contains("Two cups of flour"))
  #expect(note.contains("## Clipped again"))
  #expect(note.contains("Bake for 20 minutes"))
}
