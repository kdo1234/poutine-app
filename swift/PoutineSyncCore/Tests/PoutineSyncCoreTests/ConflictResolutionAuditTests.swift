import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct ConflictResolutionAuditSuite {
  @Test func appendsOneRedactedJsonlLinePerResolutionWithAMillisecondTimestamp() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }

    // SEC-7: an object path can name a document or a person: only its path token is kept.
    ConflictResolutionAudit.log(repoPath: tmp, objectPath: "attachment/Harbor lease contract.pdf", field: "title", decision: "keepRemote", deviceId: "A", beforeHash: "aaa", afterHash: "bbb", at: Date(timeIntervalSince1970: 1_792_000_000.125))
    ConflictResolutionAudit.log(repoPath: tmp, objectPath: "tasks/t.toml", field: "status", decision: "keepLocal", deviceId: "A", beforeHash: "bbb", afterHash: "ccc")

    let url = tmp.appendingPathComponent(".poutine/diagnostics/conflict-resolutions.jsonl")
    let text = try String(contentsOf: url, encoding: .utf8)
    let lines = text.split(separator: "\n")
    #expect(lines.count == 2)
    #expect(!text.contains("attachment/"))
    #expect(!text.contains("Harbor"))
    let first = try JSONSerialization.jsonObject(with: Data(lines[0].utf8)) as? [String: Any]
    #expect(first?["objectPath"] as? String == PoutineLogRedaction.pathToken("attachment/Harbor lease contract.pdf"))
    #expect(PoutineLogRedaction.pathToken("attachment/Harbor lease contract.pdf").hasSuffix(".pdf]"))
    #expect(first?["field"] as? String == "title")
    #expect(first?["decision"] as? String == "keepRemote")
    #expect(first?["deviceId"] as? String == "A")
    #expect(first?["beforeHash"] as? String == "aaa")
    // STORE-10: an ISO 8601 UTC string with milliseconds.
    #expect(first?["at"] as? String == "2026-10-14T17:46:40.125Z")
  }

  /// A content hash is the whole SHA-256 and reaches the file as it is, never as the redaction's "[secret]".
  @Test func aContentHashSurvivesTheLogRedaction() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let before = try #require(ConflictResolutionAudit.contentHash(Data([0x89, 0x50, 0x00, 0xFF])))
    let after = try #require(ConflictResolutionAudit.contentHash(Data("text\n".utf8)))

    ConflictResolutionAudit.log(repoPath: tmp, objectPath: "attachment/photo.png", field: nil, decision: "resolution-applied", deviceId: "B", beforeHash: before, afterHash: after)

    let text = try String(contentsOf: tmp.appendingPathComponent(".poutine/diagnostics/conflict-resolutions.jsonl"), encoding: .utf8)
    let line = try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    #expect(before == SHA256.hash(data: Data([0x89, 0x50, 0x00, 0xFF])).map { String(format: "%02x", $0) }.joined())
    #expect(before.count == 64)
    #expect(line["beforeHash"] as? String == before)
    #expect(line["afterHash"] as? String == after)
  }

  @Test func contentHashIsStableAndNilSafe() {
    #expect(ConflictResolutionAudit.contentHash(nil) == nil)
    let h1 = ConflictResolutionAudit.contentHash(Data("x".utf8))
    #expect(h1 == ConflictResolutionAudit.contentHash(Data("x".utf8)))
    #expect(h1 != ConflictResolutionAudit.contentHash(Data("y".utf8)))
  }
}
