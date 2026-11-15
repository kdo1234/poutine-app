import XCTest
@testable import PoutineGitCore
import PoutineSyncCore

/// The structured merge must see a TOML multi-line string (`"""…"""`, written by TS for any
/// string containing a newline) as ONE value. Before: the parser stored just `"""`, so a
/// peer's edit to `project.description` / `card.front` / `transcript.transcript` compared
/// equal on all three sides and was silently dropped.
final class TomlMultilineMergeTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private func toml(description: String, front: String = "'''\nfront line 1\nfront line 2'''", title: String = "\"Project\"") -> String {
    """
    format = "poutine.project.v1"
    id = "p1"
    createdAt = 2026-10-01T09:00:00.000Z
    name = "P"
    title = \(title)
    description = \(description)
    front = \(front)
    updatedAt = 2026-10-01T09:00:00.000Z

    """
  }

  private func merge(_ base: String, _ ours: String, _ theirs: String, path: String = "project/p1.toml") -> WorkspaceObjectTextMergeResult {
    TomlMergeTestSupport.merge(base, ours, theirs, path: path)
  }

  func testPeerEditToMultilineFieldIsKept() {
    let base = toml(description: "'''\nline one\nline two'''")
    let ours = toml(description: "'''\nline one\nline two'''", title: "\"Renamed\"")
    let theirs = toml(description: "'''\nline one\nline two EDITED by peer'''")
    guard case .merged(let text) = merge(base, ours, theirs) else { return XCTFail("expected a clean merge") }
    XCTAssertTrue(text.contains("line two EDITED by peer"), text)
    XCTAssertTrue(text.contains("title = \"Renamed\""), text)
    XCTAssertFalse(text.contains("\nline two\n"), text)
  }

  func testConcurrentEditsToDifferentMultilineFieldsMerge() {
    let base = toml(description: "'''\nd1\nd2'''")
    let ours = toml(description: "'''\nd1 ours\nd2'''")
    let theirs = toml(description: "'''\nd1\nd2'''", front: "'''\nfront line 1\nfront THEIRS'''")
    guard case .merged(let text) = merge(base, ours, theirs) else { return XCTFail("expected a clean merge") }
    XCTAssertTrue(text.contains("description = '''\nd1 ours\nd2'''"), text)
    XCTAssertTrue(text.contains("front = '''\nfront line 1\nfront THEIRS'''"), text)
    XCTAssertEqual(text.components(separatedBy: "front line 2").count, 1, "the old front lines must be replaced, not left behind: \(text)")
  }

  func testConcurrentEditsToSameMultilineFieldConflict() {
    let base = toml(description: "'''\nd1\nd2'''")
    let ours = toml(description: "'''\nd1 ours\nd2'''")
    let theirs = toml(description: "'''\nd1 theirs\nd2'''")
    guard case .conflicted(let conflicts) = merge(base, ours, theirs) else { return XCTFail("expected a conflict") }
    XCTAssertEqual(conflicts.map(\.field), ["description"])
    XCTAssertEqual(conflicts.first?.localValue, "'''\nd1 ours\nd2'''")
    XCTAssertEqual(conflicts.first?.remoteValue, "'''\nd1 theirs\nd2'''")
  }

  func testContentLinesThatLookLikeKeysOrHeadersDoNotCorrupt() {
    let tricky = "'''\nx = 1\n[x]\n[[y]]\nupdatedAt = 1999-01-01T00:00:00Z'''"
    let base = toml(description: tricky)
    let ours = toml(description: tricky, title: "\"Ours\"")
    let theirs = toml(description: "'''\nx = 2\n[x]\n[[y]]\nupdatedAt = 1999-01-01T00:00:00Z'''")
    guard case .merged(let text) = merge(base, ours, theirs) else { return XCTFail("expected a clean merge") }
    XCTAssertTrue(text.contains("description = '''\nx = 2\n[x]\n[[y]]\nupdatedAt = 1999-01-01T00:00:00Z'''"), text)
    XCTAssertTrue(text.contains("title = \"Ours\""), text)
    XCTAssertTrue(text.contains("updatedAt = 2026-10-01T09:00:00.000Z"), text)
  }

  func testLiteralMultilineStringsKeepQuotesAndBackslashes() {
    // Spec TOML (D6): a literal string holds `"""` and backslashes exactly as written.
    let base = toml(description: "'''\na \"\"\" not the end\nb'''", front: "'''\nraw \\ text'''")
    let ours = toml(description: "'''\na \"\"\" not the end\nb'''", front: "'''\nraw \\ text ours'''")
    let theirs = toml(description: "'''\na \"\"\" not the end\nb theirs'''", front: "'''\nraw \\ text'''")
    guard case .merged(let text) = merge(base, ours, theirs) else { return XCTFail("expected a clean merge") }
    XCTAssertTrue(text.contains("description = '''\na \"\"\" not the end\nb theirs'''"), text)
    XCTAssertTrue(text.contains("raw \\ text ours'''"), text)
  }

  func testUnterminatedMultilineStringFallsBackToWholeObjectConflict() {
    let base = toml(description: "'''\nd1'''")
    let broken = "format = \"poutine.project.v1\"\ndescription = \"\"\"\nnever closed\n"
    guard case .conflicted(let conflicts) = merge(base, base, broken) else { return XCTFail("expected a conflict") }
    XCTAssertEqual(conflicts.count, 1)
    XCTAssertNil(conflicts.first?.field)
  }

  func testMarkdownFrontmatterMultilineField() {
    let doc = { (summary: String, body: String) in "+++\nid = \"n1\"\nsummary = '''\n\(summary)'''\n+++\n\(body)\n" }
    let base = doc("s1\ns2", "body")
    let ours = doc("s1\ns2", "body ours")
    let theirs = doc("s1\ns2 theirs", "body")
    guard case .merged(let text) = merge(base, ours, theirs, path: "note/n1.md") else { return XCTFail("expected a clean merge") }
    XCTAssertTrue(text.contains("s2 theirs"), text)
    XCTAssertTrue(text.contains("body ours"), text)
  }

  // MARK: - Shared vectors (shared/contracts/toml/*.json; TS: src/domain/tomlSharedContract.test.ts)

  private struct MultilineCase: Decodable { let name: String; let value: String; let encoded: String }

  func testSharedMultilineVectorsMergeAsOneValue() throws {
    let cases = try TomlMergeTestSupport.contract("multiline-strings.json", as: MultilineCase.self)
    XCTAssertFalse(cases.isEmpty)
    for vector in cases {
      let base = toml(description: "'''\nbase 1\nbase 2'''")
      let ours = toml(description: "'''\nbase 1\nbase 2'''", title: "\"Ours\"")
      let theirs = toml(description: vector.encoded)
      guard case .merged(let text) = merge(base, ours, theirs) else { XCTFail("\(vector.name): expected a clean merge"); continue }
      XCTAssertTrue(text.contains("description = \(vector.encoded)\n"), "\(vector.name): \(text)")
      XCTAssertTrue(text.contains("title = \"Ours\""), "\(vector.name): \(text)")
      XCTAssertTrue(text.contains("updatedAt = 2026-10-01T09:00:00.000Z"), "\(vector.name): \(text)")
      // And the reverse: our edit survives their unrelated change.
      guard case .merged(let reverse) = merge(base, theirs, ours) else { XCTFail("\(vector.name): expected a clean merge"); continue }
      XCTAssertTrue(reverse.contains("description = \(vector.encoded)\n"), "\(vector.name): \(reverse)")
    }
  }
}

/// Shared vectors under shared/contracts/toml/ (TS half: src/domain/tomlSharedContract.test.ts).
enum TomlMergeTestSupport {
  private struct Vectors<Case: Decodable>: Decodable { let cases: [Case] }

  static func contract<Case: Decodable>(_ name: String, as _: Case.Type) throws -> [Case] {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/toml/\(name)")
    return try JSONDecoder().decode(Vectors<Case>.self, from: Data(contentsOf: url)).cases
  }

  static func merge(_ base: String, _ ours: String, _ theirs: String, path: String = "project/p1.toml") -> WorkspaceObjectTextMergeResult {
    PoutineConflictResolver.mergeWorkspaceObject(path: path, objectType: "project", base: base, ours: ours, theirs: theirs)
  }

  /// Every field of a file as the merge engine reads it, each as the TOML text the canonical
  /// writer writes (`"a"`, `2026-10-01T09:00:00.000Z`, `["x", "y"]`); nil when unreadable.
  static func fields(_ text: String, path: String? = nil) -> [String: String]? {
    guard let data = MergeEngine.shared.readFieldsJson(path: path, text: text, asToml: true) else { return nil }
    return try? JSONDecoder().decode([String: String].self, from: data)
  }
}
