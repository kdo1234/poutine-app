import Foundation
import Testing
@testable import PoutineCapture

// Swift half of the shared fixtures the TS tests also run:
// shared/contracts/toml/basic-strings.json, shared/contracts/source-file-names.json and
// shared/contracts/inbox-project.json, and the per-file cap in shared/contracts/limits.json.

private let contracts = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineCaptureTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts")

private struct Cases<Case: Decodable>: Decodable { let cases: [Case] }
private struct BasicStringCase: Decodable { let name: String; let value: String; let encoded: String }
private struct FileNameCase: Decodable { let name: String; let input: String; let expected: String }
private struct InboxFixture: Decodable {
  let id: String
  let name: String
  let format: String
  let fields: [String: JSONValue]
}
private enum JSONValue: Decodable, Equatable {
  case string(String), bool(Bool), array([JSONValue])
  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let value = try? container.decode(Bool.self) { self = .bool(value) } else if let value = try? container.decode(String.self) { self = .string(value) } else { self = .array(try container.decode([JSONValue].self)) }
  }
  var captureValue: QuickCaptureDefaultValue {
    switch self {
    case .string(let value): .string(value)
    case .bool(let value): .bool(value)
    case .array(let values): .array(values.map(\.captureValue))
    }
  }
}

@Test func captureTomlStringsMatchTheSharedVectors() throws {
  installTomlFieldRuntimeForTests()
  let cases = try JSONDecoder().decode(Cases<BasicStringCase>.self, from: Data(contentsOf: contracts.appendingPathComponent("toml/basic-strings.json"))).cases
  #expect(!cases.isEmpty)
  for vector in cases {
    #expect(CaptureObjectFiles.literal(.string(vector.value)) == vector.encoded, "\(vector.name)")
  }
  #expect(CaptureObjectFiles.literal(.string("a\u{7F}")) == "\"a\\u007f\"")
}

@Test func captureSourceFileNamesMatchTheSharedVectors() throws {
  installTomlFieldRuntimeForTests()
  let cases = try JSONDecoder().decode(Cases<FileNameCase>.self, from: Data(contentsOf: contracts.appendingPathComponent("source-file-names.json"))).cases
  #expect(!cases.isEmpty)
  for vector in cases {
    #expect(SourceFileName.sanitized(vector.input) == vector.expected, "\(vector.name)")
    #expect(CaptureOutbox.storedAttachmentName(index: 3, originalName: vector.input) == "3-\(vector.expected)", "outbox \(vector.name)")
  }
}

@Test func inboxProjectMatchesTheSharedFixtureAndUsesMembers() throws {
  installTomlFieldRuntimeForTests()
  let fixture = try JSONDecoder().decode(InboxFixture.self, from: Data(contentsOf: contracts.appendingPathComponent("inbox-project.json")))
  #expect(InboxProject.id == fixture.id)
  #expect(InboxProject.name == fixture.name)
  #expect(InboxProject.fields == fixture.fields.mapValues(\.captureValue))
  let toml = InboxProject.toml(timestamp: "2026-10-12T09:00:00.000Z")
  #expect(toml.contains("format = \"\(fixture.format)\""))
  #expect(toml.contains("members = []"))
  #expect(!toml.contains("participants"))
}

private struct LinkTextCase: Decodable { let name: String; let title: String; let id: String; let markdown: String }

@Test func markdownLinkTextMatchesTheSharedVectors() throws {
  installTomlFieldRuntimeForTests()
  let cases = try JSONDecoder().decode(Cases<LinkTextCase>.self, from: Data(contentsOf: contracts.appendingPathComponent("links/markdown-link-text.json"))).cases
  #expect(!cases.isEmpty)
  for vector in cases {
    #expect(CaptureObjectFiles.objectReferenceMarkdown(id: vector.id, title: vector.title) == vector.markdown, "\(vector.name)")
  }
}

private struct Limits: Decodable { let maxSourceBytes: Int }

@Test func theOutboxCapIsTheSharedPerFileCap() throws {
  installTomlFieldRuntimeForTests()
  let limits = try JSONDecoder().decode(Limits.self, from: Data(contentsOf: contracts.appendingPathComponent("limits.json")))
  #expect(CaptureOutbox.maxSourceBytes == limits.maxSourceBytes)
}

@Test func captureTimestampsCarryMillisecondsLikeTS() {
  installTomlFieldRuntimeForTests()
  #expect(CaptureObjectFiles.iso8601(Date(timeIntervalSince1970: 1_800_000_000.5)) == "2027-01-15T08:00:00.500Z")
}

private func clipPlanPaths(id: String, text: String, url: String?) throws -> [String] {
  let item = CaptureItem(id: id, source: "share", target: .source, text: text, url: url, title: "Page")
  let plan = try CaptureObjectFiles.plan(for: item) { _ in URL(fileURLWithPath: "/dev/null") }
  return plan.files.map(\.relativePath)
}

@Test func twoClipsOfOnePageShareTheirCompanionNoteAndAClipWithoutUrlIsIdentifiedByItsText() throws {
  installTomlFieldRuntimeForTests()
  let first = try clipPlanPaths(id: "clip_a", text: "One", url: "https://example.com/page")
  let second = try clipPlanPaths(id: "clip_b", text: "Two", url: "https://example.com/page")
  #expect(first.filter { $0.hasPrefix("note/") } == second.filter { $0.hasPrefix("note/") })
  #expect(first.filter { $0.hasPrefix("note/") }.count == 1)
  let loose = try clipPlanPaths(id: "clip_c", text: "Same text", url: nil)
  let again = try clipPlanPaths(id: "clip_d", text: "Same text", url: nil)
  #expect(loose.filter { $0.hasPrefix("source/") } == again.filter { $0.hasPrefix("source/") })
  #expect(loose.filter { $0.hasPrefix("source/") }.count == 1)
}
