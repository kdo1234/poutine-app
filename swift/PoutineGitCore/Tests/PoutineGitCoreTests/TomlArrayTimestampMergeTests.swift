import XCTest
@testable import PoutineGitCore

/// Array set-merge and timestamp clocks through the merge engine: a list of plain strings is a
/// set (commas inside strings are part of the value), any other list is one ordered value, and
/// timestamps compare as instants (shared/contracts/toml/timestamp-order.json).
final class TomlArrayTimestampMergeTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  private struct TimestampCase: Decodable { let name: String; let left: String; let right: String; let order: Int }

  private func merge(_ base: String, _ ours: String, _ theirs: String) -> WorkspaceObjectTextMergeResult {
    TomlMergeTestSupport.merge(base, ours, theirs)
  }

  private func merged(_ base: String, _ ours: String, _ theirs: String, file: StaticString = #filePath, line: UInt = #line) -> [String: String]? {
    guard case .merged(let text) = merge(base, ours, theirs) else {
      XCTFail("expected a clean merge", file: file, line: line)
      return nil
    }
    return TomlMergeTestSupport.fields(text)
  }

  func testArrayWithCommasInsideStringsMergesAsSet() {
    let fields = merged("tags = [\"a, b\", \"c\"]\n", "tags = [\"a, b\", \"c\", \"d\"]\n", "tags = [\"c\"]\n")
    XCTAssertEqual(fields?["tags"], "[\"c\", \"d\"]")
  }

  func testArrayOfInlineTablesConflictsInsteadOfSetMerging() {
    let base = "links = [{ id = \"a\", label = \"x,y\" }]\n"
    let ours = "links = [{ id = \"a\", label = \"x,y\" }, { id = \"b\" }]\n"
    let theirs = "links = [{ id = \"c\" }]\n"
    guard case .conflicted(let conflicts) = merge(base, ours, theirs) else { return XCTFail("expected a conflict") }
    // A list of tables can't be applied as one field value: the whole file is the conflict.
    XCTAssertEqual(conflicts.map(\.field), [nil])
  }

  func testNumericArraysKeepOrder() {
    // Ordered numbers are not a set: a reorder is a real change, not equal values.
    let base = "nums = [1, 2]\n"
    XCTAssertEqual(merged(base, base, "nums = [2, 1]\n")?["nums"], "[2, 1]")
  }

  func testTimestampsCompareByInstantNotText() {
    // A quoted value used to sort below any bare datetime ('"' < '2').
    let base = "updatedAt = 2026-01-01T00:00:00Z\n"
    let ours = "updatedAt = \"2026-10-05T00:00:00.000Z\"\n"
    let theirs = "updatedAt = 2026-10-01T00:00:00Z\n"
    // Spec TOML (D6): the quoted value stays a quoted string after the merge.
    XCTAssertEqual(merged(base, ours, theirs)?["updatedAt"], "\"2026-10-05T00:00:00.000Z\"")
    XCTAssertEqual(merged(base, theirs, ours)?["updatedAt"], "\"2026-10-05T00:00:00.000Z\"")
  }

  func testSecondPrecisionAndMillisecondsCompareAsTimes() {
    // 09:00:01Z vs 09:00:00.999Z: as text 'Z' > '.' would pick the wrong one.
    let createdBase = "createdAt = 2026-10-01T09:00:01Z\n"
    XCTAssertEqual(merged(createdBase, createdBase, "createdAt = 2026-10-01T09:00:00.999Z\n")?["createdAt"], "2026-10-01T09:00:00.999Z")
  }

  func testSharedTimestampOrderVectors() throws {
    let cases = try TomlMergeTestSupport.contract("timestamp-order.json", as: TimestampCase.self)
    XCTAssertFalse(cases.isEmpty)
    let base = "updatedAt = 2000-01-01T00:00:00Z\n"
    for vector in cases {
      let left = "updatedAt = \(vector.left)\n", right = "updatedAt = \(vector.right)\n"
      let forward = merged(base, left, right)?["updatedAt"], backward = merged(base, right, left)?["updatedAt"]
      // Both devices pick the same value, and the later instant when they differ.
      XCTAssertEqual(forward, backward, vector.name)
      if vector.order != 0 {
        let later = TomlMergeTestSupport.fields(vector.order > 0 ? left : right)?["updatedAt"]
        XCTAssertEqual(forward, later, vector.name)
      }
    }
  }
}
