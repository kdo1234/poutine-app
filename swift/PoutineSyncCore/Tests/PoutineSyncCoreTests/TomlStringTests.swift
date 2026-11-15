import Foundation
import PoutineSyncCore
import Testing

// Swift half of shared/contracts/toml/basic-strings.json (TS: src/domain/tomlSharedContract.test.ts).
private struct BasicStringCase: Decodable { let name: String; let value: String; let encoded: String }
private struct BasicStringVectors: Decodable { let cases: [BasicStringCase] }

@Test func tomlStringMatchesTheSharedVectors() throws {
  installVaultIdentityRuntimeForTests()
  let url = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("shared/contracts/toml/basic-strings.json")
  let cases = try JSONDecoder().decode(BasicStringVectors.self, from: Data(contentsOf: url)).cases
  #expect(!cases.isEmpty)
  for vector in cases {
    #expect(TomlString.basic(vector.value) == vector.encoded, "\(vector.name)")
  }
}

@Test func tomlStringEscapesDelAndNeverEmitsARawNewline() {
  installVaultIdentityRuntimeForTests()
  // TOML forbids a raw DEL / newline in a basic string; the old escapers (only `\` and `"`)
  // produced invalid TOML for a multi-line title.
  #expect(TomlString.basic("a\u{7F}b") == "\"a\\u007fb\"")
  #expect(!TomlString.basic("one\ntwo\r\n").contains("\n"))
}
