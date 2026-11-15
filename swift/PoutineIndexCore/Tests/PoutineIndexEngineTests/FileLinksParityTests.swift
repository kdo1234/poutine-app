import Foundation
@testable import PoutineIndexEngine
import PoutineJSHostJSC
import PoutineSQLite
import Testing

/// The path-link index on iOS (READ-6, RULE-1): shared/contracts/file-links/cases.json run through the
/// bundled TypeScript in JavaScriptCore. The bundle exports only the index engine, so each case is a
/// note whose body holds the link; the `file_links` rows the writer built are read back from the
/// SQLite file. A note lives in `note/`, so a case's `from` folder is expressed by a `../<from>/`
/// prefix on its target, which resolves to the same file.
@Suite struct FileLinksParitySuite {
  private struct Contract {
    let normalize: [[String: Any]]
    let sameKey: [[String: Any]]
    let scan: [[String: Any]]

    static func load() throws -> Contract {
      var url = URL(fileURLWithPath: #filePath)
      for _ in 0..<5 { url.deleteLastPathComponent() }
      let data = try Data(contentsOf: url.appendingPathComponent("shared/contracts/file-links/cases.json"))
      let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
      return Contract(normalize: root["normalize"] as? [[String: Any]] ?? [], sameKey: root["sameKey"] as? [[String: Any]] ?? [], scan: root["scan"] as? [[String: Any]] ?? [])
    }
  }

  private struct Row: Hashable {
    let toPath: String
    let n: Int64
    let isImage: Int64
  }

  /// The case-insensitive comparison key (NFC, lower case) the desktop stores.
  private static func key(_ path: String) -> String { path.precomposedStringWithCanonicalMapping.lowercased() }

  /// A target written from folder `from`, rewritten to resolve the same from the `note/` folder.
  private static func relocated(_ raw: String, from: String) -> String {
    var target = raw.trimmingCharacters(in: .whitespaces)
    if target.hasPrefix("<"), target.hasSuffix(">") { target = String(target.dropFirst().dropLast()) }
    let keepsAsWritten = target.isEmpty || target.hasPrefix("/") || target.hasPrefix("#") || target.hasPrefix("//") || target.range(of: "^[A-Za-z][A-Za-z0-9+.-]*:", options: .regularExpression) != nil
    return keepsAsWritten ? target : "../" + (from.isEmpty ? "" : from + "/") + target
  }

  private static func note(_ id: String, body: String) -> String {
    "+++\nformat = \"poutine.note.v1\"\nid = \"\(id)\"\ncreatedAt = 2026-06-27T10:00:00.000Z\nupdatedAt = 2026-10-02T08:00:00.000Z\npinned = false\narchived = false\nsequence = 0\n+++\n\(body)\n"
  }

  /// Builds a vault of `notes` (id → body) with the bundle and returns each note's `file_links` rows.
  private func indexed(_ notes: [String: String]) throws -> [String: Set<Row>] {
    let folder = TestFolders.make("file-links")
    defer { TestFolders.remove(folder) }
    let root = folder.appendingPathComponent("vault").path
    try TestFolders.write(Dictionary(uniqueKeysWithValues: notes.map { ("note/\($0.key).md", Self.note($0.key, body: $0.value)) }), into: URL(fileURLWithPath: root))
    let writer = IndexEngineContext(role: .writer(rebuildChunkSize: 50), name: "file-links writer", runtime: JSCBundleRuntime.factory)
    let version = try writer.schemaVersion().get()
    let indexFile = folder.appendingPathComponent("index/index-v\(version).sqlite").path
    try FileManager.default.createDirectory(atPath: folder.appendingPathComponent("index").path, withIntermediateDirectories: true)
    func send(_ command: [String: Any], job: Int) throws {
      let reply = try writer.write(JSONValue.text(["jobId": job, "command": command])).get()
      #expect(reply.contains("\"ok\":true"), "\(command["type"] ?? ""): \(reply.prefix(300))")
    }
    try send(["type": "open", "path": indexFile], job: 1)
    try send(["type": "open-vault", "vaultId": "vault_links", "root": root], job: 2)
    try send(["type": "rebuild", "vaultId": "vault_links", "root": root, "head": String(repeating: "a", count: 40)], job: 3)
    let conn = try SQLiteConnection(path: indexFile, options: .init(readOnly: true))
    defer { conn.close() }
    let result = try conn.query("SELECT from_id, to_path, n, is_image FROM file_links WHERE vault_id = ?", [.text("vault_links")])
    var rows: [String: Set<Row>] = [:]
    for row in result.rows {
      guard case .text(let id) = row[0], case .text(let path) = row[1], let n = row[2].integerValue, let image = row[3].integerValue else { continue }
      rows[id, default: []].insert(Row(toPath: path, n: n, isImage: image))
    }
    return rows
  }

  @Test func theBundleBuildsTheDesktopsSchemaVersion() throws {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    let source = try String(contentsOf: url.appendingPathComponent("src/services/sqliteIndex.ts"), encoding: .utf8)
    let match = try #require(source.range(of: "export const workspaceIndexSchemaVersion = [0-9]+", options: .regularExpression))
    let desktop = try #require(Int(source[match].split(separator: " ").last ?? ""))
    let context = IndexEngineContext(role: .reader, name: "file-links version", runtime: JSCBundleRuntime.factory)
    #expect(try context.schemaVersion().get() == desktop)
    #expect(desktop >= 36)
  }

  @Test func everyNormalizeCaseStoresTheSharedKeyOrNoRow() throws {
    let cases = try Contract.load().normalize
    #expect(!cases.isEmpty)
    var bodies: [String: String] = [:]
    for (index, entry) in cases.enumerated() {
      bodies["note_n\(index)"] = "[l](<\(Self.relocated(entry["raw"] as? String ?? "", from: entry["from"] as? String ?? ""))>)"
    }
    let rows = try indexed(bodies)
    for (index, entry) in cases.enumerated() {
      let got = Set((rows["note_n\(index)"] ?? []).map(\.toPath))
      var expected = Set<String>()
      if let path = entry["path"] as? String { expected = [(entry["key"] as? String) ?? Self.key(path)] }
      #expect(got == expected, "\(entry["name"] ?? ""): \(got) != \(expected)")
    }
  }

  @Test func caseVariantsOfOneTargetShareOneKey() throws {
    let cases = try Contract.load().sameKey
    #expect(!cases.isEmpty)
    var bodies: [String: String] = [:]
    for (index, entry) in cases.enumerated() {
      let from = entry["from"] as? String ?? ""
      bodies["note_a\(index)"] = "[l](<\(Self.relocated(entry["a"] as? String ?? "", from: from))>)"
      bodies["note_b\(index)"] = "[l](<\(Self.relocated(entry["b"] as? String ?? "", from: from))>)"
    }
    let rows = try indexed(bodies)
    for (index, entry) in cases.enumerated() {
      let a = Set((rows["note_a\(index)"] ?? []).map(\.toPath))
      let b = Set((rows["note_b\(index)"] ?? []).map(\.toPath))
      #expect(a.count == 1 && a == b, "\(entry["name"] ?? ""): \(a) vs \(b)")
    }
  }

  @Test func everyScanCaseFindsTheSharedLinks() throws {
    let cases = try Contract.load().scan
    #expect(!cases.isEmpty)
    var bodies: [String: String] = [:]
    for (index, entry) in cases.enumerated() { bodies["note_s\(index)"] = entry["markdown"] as? String ?? "" }
    let rows = try indexed(bodies)
    for (index, entry) in cases.enumerated() {
      var expected = Set<Row>()
      var counts: [String: (n: Int64, image: Int64)] = [:]
      for link in entry["links"] as? [[String]] ?? [] where !link[1].contains("://") {
        let target = link[1]
        let path = target.hasPrefix("../") ? String(target.dropFirst(3)) : "note/" + target
        let seen = counts[Self.key(path)] ?? (0, 0)
        counts[Self.key(path)] = (seen.n + 1, max(seen.image, link[0] == "image" ? 1 : 0))
      }
      for (path, count) in counts { expected.insert(Row(toPath: path, n: count.n, isImage: count.image)) }
      #expect(rows["note_s\(index)"] ?? [] == expected, "\(entry["name"] ?? ""): \(rows["note_s\(index)"] ?? []) != \(expected)")
    }
  }
}
