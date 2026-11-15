import Foundation
import PoutineSyncCore
import Testing

private func repoFile(_ path: String, from file: String = #filePath) -> URL {
  var url = URL(fileURLWithPath: file)
  while url.path != "/" {
    url.deleteLastPathComponent()
    if FileManager.default.fileExists(atPath: url.appendingPathComponent("shared/contracts").path) { return url.appendingPathComponent(path) }
  }
  fatalError("the repository root was not found above \(file)")
}

private func contractCases(_ name: String) throws -> [[String: Any]] {
  let data = try Data(contentsOf: repoFile("shared/contracts/toml/\(name).json"))
  let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
  return try #require(root["cases"] as? [[String: Any]])
}

@Test func tomlFieldsReadsTheSharedParseShapes() throws {
  installVaultIdentityRuntimeForTests()
  var checked = 0
  for entry in try contractCases("parse-shapes") {
    let name = try #require(entry["name"] as? String)
    guard ["string", "array: mixed", "comment"].contains(where: { name.hasPrefix($0) }) else { continue }
    let text = try #require(entry["toml"] as? [String]).joined(separator: "\n")
    let expected = try #require(entry["expected"] as? [String: Any])
    for (key, value) in expected {
      if let string = value as? String {
        #expect(TomlFields.string(key, in: text) == string, "\(name): \(key)")
        checked += 1
      } else if let list = value as? [Any], list.allSatisfy({ $0 is String }) {
        #expect(TomlFields.strings(key, in: text) == list as? [String], "\(name): \(key)")
        checked += 1
      }
    }
  }
  #expect(checked >= 14)
}

@Test func tomlFieldsReadsWhatTheWritersMake() throws {
  installVaultIdentityRuntimeForTests()
  for entry in try contractCases("basic-strings") {
    let value = try #require(entry["value"] as? String), encoded = try #require(entry["encoded"] as? String)
    #expect(TomlFields.string("k", in: "a = 1\nk = \(encoded)\nz = \"after\"\n") == value, "\(entry["name"] ?? "")")
  }
  for entry in try contractCases("multiline-strings") {
    let value = try #require(entry["value"] as? String), encoded = try #require(entry["encoded"] as? String)
    let text = "a = 1\nk = \(encoded)\nz = \"after\"\n"
    #expect(TomlFields.string("k", in: text) == value, "\(entry["name"] ?? "")")
    #expect(TomlFields.string("z", in: text) == "after", "the key after \(entry["name"] ?? "")")
  }
}

@Test func tomlFieldsReadsTheGoldenFilesTypeScriptWrites() throws {
  installVaultIdentityRuntimeForTests()
  // A bare date (`date = 2026-03-04`) and a value with escaped quotes: the old native readers returned nil for the first and cut the second.
  let paper = try String(contentsOf: repoFile("tests/fixtures/cfg-golden/paper/golden.toml"), encoding: .utf8)
  #expect(TomlFields.string("date", in: paper) == "2026-03-04")
  #expect(TomlFields.string("name", in: paper) == "name alpha")
  #expect(TomlFields.strings("participants", in: paper)?.count == 2)
  let quoted = "format = \"poutine.project.v1\"\nname = \"A \\\"q\\\" B\" # a comment\nlayout = 'freeform'\n[[rows]]\nname = \"not top level\"\n"
  #expect(TomlFields.string("name", in: quoted) == "A \"q\" B")
  #expect(TomlFields.string("layout", in: quoted) == "freeform")
  #expect(TomlFields.read(quoted)["rows"] == nil)
}

@Test func tomlFieldsReadsInstantsQuotedOrBare() {
  installVaultIdentityRuntimeForTests()
  #expect(TomlFields.instant(.bare("2026-10-01T09:00:00Z")) != nil)
  #expect(TomlFields.instant(.bare("2026-10-01T09:00:00Z")) == TomlFields.instant(.string("2026-10-01T09:00:00.000Z")))
  #expect(TomlFields.instant(.bare("2026-10-01")) == nil)
}
