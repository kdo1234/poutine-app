import Foundation
import Testing
@testable import PoutineCapture

@Test func sourceFileIdMatchesTheCaptureSourceHash() {
  let hash = SourceFileCapture.contentHash(of: Data("%PDF-1.4\n".utf8))
  #expect(hash == "e5c62df5dab5c87b6a015ef3d43597074d1eec433b15f51aec63b8582d0e4ab4")
  #expect(SourceFileCapture.sourceId(contentHash: hash) == "source_file_e5c62df5dab5")
}

@Test func sourceFileDecisionsMatchCaptureSource() {
  let png = Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  let zip = Data([0x50, 0x4b, 0x03, 0x04])
  expectKept("Paper.pdf", Data("%PDF-1.4\n".utf8), "pdf", "application/pdf")
  expectKept("Shot.png", png, "image", "image/png")
  expectKept("Scan.pdf", png, "image", "image/png")
  expectKept("Letter.eml", Data("From: a@b.c\n".utf8), "email", "message/rfc822")
  expectKept("Sheet.csv", Data("a,b\n".utf8), "office", "text/csv")
  expectKept("Notes.txt", Data("hello".utf8), "text", "text/plain")
  expectKept("Page.md", Data("# page".utf8), "text", "text/markdown")
  expectKept("Deck.pptx", zip, "office", "application/vnd.openxmlformats-officedocument.presentationml.presentation")
  expectKept("Notes", Data("hello".utf8), "text", "text/plain")

  expectKept("Bundle.zip", zip, "other", "application/zip")
  expectKept("Clip.mp4", Data([0, 0, 0, 1]), "other", "video/mp4")
  expectKept("Data.json", Data("{\"a\":1}".utf8), "other", "application/json")
  #expect(refused("Budget.doc", Data([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) == "“Budget.doc” is an old Office format. Save it as .docx and add it again.")
}

@Test func aPngNamedPdfIsPlannedAsAnImageSource() throws {
  installTomlFieldRuntimeForTests()
  let png = Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  let file = makeOutboxDirectory("scan").appendingPathComponent("Scan.pdf")
  try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
  try png.write(to: file)
  var item = CaptureItem(id: "scan", source: "share", target: .source)
  item.attachments = [CaptureAttachment(fileName: "Scan.pdf", originalName: "Scan.pdf", mimeType: "application/pdf", byteSize: png.count)]
  let plan = try CaptureObjectFiles.plan(for: item) { _ in file }
  guard case .text(let toml) = plan.files.first(where: { $0.relativePath.hasPrefix("source/") })?.content else {
    Issue.record("expected source toml")
    return
  }
  #expect(toml.contains("mediaType = \"image\""))
  #expect(toml.contains("mimeType = \"image/png\""))
  #expect(toml.contains("originalFileName = \"Scan.pdf\""))
  #expect(toml.contains("extractionStatus = \"unavailable\""))
  #expect(!toml.contains("readableText"))
  #expect(plan.files.contains { $0.relativePath.hasSuffix("/Scan.pdf") })
}

@Test func aZipIsPlannedAsAnOtherSource() throws {
  let file = makeOutboxDirectory("zip-plan").appendingPathComponent("Bundle.zip")
  try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data([0x50, 0x4b, 0x03, 0x04]).write(to: file)
  var item = CaptureItem(id: "zip", source: "share", target: .source)
  item.attachments = [CaptureAttachment(fileName: "Bundle.zip", originalName: "Bundle.zip", mimeType: "application/zip", byteSize: 4)]
  let plan = try CaptureObjectFiles.plan(for: item) { _ in file }
  guard case .text(let toml) = plan.files.first(where: { $0.relativePath.hasPrefix("source/") })?.content else {
    Issue.record("expected source toml")
    return
  }
  #expect(toml.contains("mediaType = \"other\""))
  #expect(plan.files.contains { $0.relativePath.hasSuffix("/Bundle.zip") })
}

private func kept(_ name: String, _ head: Data) -> (String, String)? {
  guard case .keep(let mediaType, let mimeType) = SourceFileCapture.decision(name: name, head: head) else { return nil }
  return (mediaType, mimeType)
}

private func expectKept(_ name: String, _ head: Data, _ media: String, _ mime: String) {
  let decision = kept(name, head)
  #expect(decision?.0 == media)
  #expect(decision?.1 == mime)
}

private func refused(_ name: String, _ head: Data) -> String? {
  guard case .refuse(let message) = SourceFileCapture.decision(name: name, head: head) else { return nil }
  return message
}

private struct KeepCase: Decodable {
  let name: String
  let fileName: String
  let head: String
  let keep: Bool
  let mediaType: String?
  let mimeType: String?
}

// Shared with captureSource.test.ts: shared/contracts/source-media/keep-decision.json.
@Test func sourceFileDecisionsMatchTheSharedKeepVectors() throws {
  let url = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("shared/contracts/source-media/keep-decision.json")
  struct File: Decodable { let cases: [KeepCase] }
  let cases = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
  #expect(!cases.isEmpty)
  for testCase in cases {
    let hex = Array(testCase.head)
    var head = Data()
    var index = 0
    while index + 1 < hex.count {
      head.append(UInt8(String(hex[index...index + 1]), radix: 16) ?? 0)
      index += 2
    }
    let decision = SourceFileCapture.decision(name: testCase.fileName, head: head)
    switch decision {
    case .keep(let mediaType, let mimeType):
      #expect(testCase.keep, "\(testCase.name)")
      #expect(mimeType == testCase.mimeType, "\(testCase.name)")
      if let expected = testCase.mediaType {
        #expect(mediaType == expected, "\(testCase.name)")
      }
    case .refuse:
      #expect(!testCase.keep, "\(testCase.name)")
    }
  }
}
