import Foundation
import Synchronization
import PoutineSyncCore
import XCTest
@testable import PoutineGitCore

/// The shared merge vectors through the JavaScriptCore bridge (SYNC-2): the SAME files
/// src/domain/objectMergeContract.test.ts and src/domain/tomlSharedContract.test.ts run against
/// the TypeScript engine (shared/contracts/merge/cases.json, files.json,
/// shared/contracts/toml/parse-shapes.json) run here through `MergeEngine`, which evaluates the
/// bundled engine. Passing both proves the bundle Swift runs is the engine TS runs.
final class MergeContractTests: XCTestCase {
  override class func setUp() {
    super.setUp()
    TestJSRuntime.install()
  }

  /// A decoded JSON value, compared exactly: strings scalar by scalar (Swift `String ==` folds
  /// canonically equivalent spellings, which the engine keeps apart), object keys in any order.
  indirect enum JSONValue: Decodable, Equatable, CustomStringConvertible {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
      self.init(try PreservedJSONValue(from: decoder))
    }

    init(_ value: PreservedJSONValue) {
      switch value {
      case .null: self = .null
      case .bool(let value): self = .bool(value)
      case .integer(let value): self = .number(Double(value))
      case .number(let value): self = .number(value)
      case .string(let value): self = .string(value)
      case .array(let values): self = .array(values.map(JSONValue.init))
      case .object(let fields): self = .object(fields.mapValues(JSONValue.init))
      }
    }

    static func == (left: JSONValue, right: JSONValue) -> Bool {
      switch (left, right) {
      case let (.string(a), .string(b)): return a.unicodeScalars.elementsEqual(b.unicodeScalars)
      case let (.number(a), .number(b)): return a == b
      case let (.bool(a), .bool(b)): return a == b
      case let (.array(a), .array(b)): return a.count == b.count && zip(a, b).allSatisfy { $0 == $1 }
      case let (.object(a), .object(b)): return JSONValue.sameFields(a, b)
      case (.null, .null): return true
      default: return false
      }
    }

    /// Two field maps with the same keys (scalar by scalar) and equal values.
    static func sameFields(_ a: [String: JSONValue], _ b: [String: JSONValue]) -> Bool {
      let key = { (text: String) in text.unicodeScalars.map { String($0.value) }.joined(separator: ",") }
      let left = Dictionary(uniqueKeysWithValues: a.map { (key($0.key), $0.value) })
      let right = Dictionary(uniqueKeysWithValues: b.map { (key($0.key), $0.value) })
      return left.count == right.count && left.allSatisfy { right[$0.key] == $0.value }
    }

    var description: String {
      switch self {
      case .string(let value): return String(reflecting: value)
      case .number(let value): return String(value)
      case .bool(let value): return String(value)
      case .array(let values): return "[" + values.map(\.description).joined(separator: ", ") + "]"
      case .object(let fields): return "{" + fields.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value)" }.joined(separator: ", ") + "}"
      case .null: return "null"
      }
    }
  }

  struct Expected: Decodable {
    let merged: [String: JSONValue]?
    let conflicts: [String]?
    let rendered: [String]?
  }

  struct Expansion: Decodable {
    let text: String
    let times: Int
  }

  struct Case: Decodable {
    let name: String
    let kind: String
    let path: String
    let base: [String]
    let ours: [String]
    let theirs: [String]
    let expand: [String: Expansion]?
    let expected: Expected

    func text(_ lines: [String]) -> String {
      guard !lines.isEmpty else { return "" }
      let expanded = lines.map { line in
        (expand ?? [:]).reduce(line) { text, entry in text.replacingOccurrences(of: entry.key, with: String(repeating: entry.value.text, count: entry.value.times)) }
      }
      return expanded.joined(separator: "\n") + "\n"
    }
  }

  struct FileCase: Decodable {
    struct FileExpected: Decodable {
      let text: [String]?
      let conflict: Bool?
    }

    let name: String
    let path: String
    let base: [String]?
    let ours: [String]
    let theirs: [String]
    let crlf: String?
    let expected: FileExpected
  }

  struct ShapeCase: Decodable {
    let name: String
    let toml: [String]
    let expected: JSONValue
  }

  private struct Vectors<Item: Decodable>: Decodable { let cases: [Item] }

  static func contract<Item: Decodable>(_ path: String, as _: Item.Type) throws -> [Item] {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/\(path)")
    return try JSONDecoder().decode(Vectors<Item>.self, from: Data(contentsOf: url)).cases
  }

  private let engine = MergeEngine.shared

  /// A file's fields as the engine's reader reads them.
  private func fields(path: String?, text: String) -> [String: JSONValue]? {
    guard let data = engine.readFieldsJson(path: path, text: text) else { return nil }
    return try? JSONDecoder().decode([String: JSONValue].self, from: data)
  }

  func testSharedMergeVectorsThroughTheBridge() throws {
    let cases = try Self.contract("merge/cases.json", as: Case.self)
    XCTAssertGreaterThanOrEqual(cases.count, 80)
    for testCase in cases {
      let base = testCase.base.isEmpty ? nil : testCase.text(testCase.base)
      let ours = testCase.text(testCase.ours), theirs = testCase.text(testCase.theirs)
      var mergedTexts: [String] = []
      for (label, left, right) in [("ours/theirs", ours, theirs), ("swapped", theirs, ours)] {
        let context = "\(testCase.name) (\(label))"
        let result = engine.mergeVaultFile(path: testCase.path, base: base, ours: left, theirs: right)
        if let expectedConflicts = testCase.expected.conflicts {
          guard case .conflicted(let conflict) = result else {
            XCTFail("\(context): expected conflicts \(expectedConflicts), got \(result)")
            continue
          }
          XCTAssertEqual(conflict.fields.map(\.field).sorted(), expectedConflicts.sorted(), context)
          continue
        }
        guard case .merged(let merged) = result else {
          XCTFail("\(context): expected a clean merge, got \(result)")
          continue
        }
        mergedTexts.append(merged)
        let readBack = try XCTUnwrap(fields(path: testCase.path, text: merged), "\(context): the merged file must read back:\n\(merged)")
        XCTAssertTrue(JSONValue.sameFields(readBack, testCase.expected.merged ?? [:]), "\(context): \(readBack) != \(testCase.expected.merged ?? [:])")
        if let rendered = testCase.expected.rendered {
          XCTAssertEqual(merged, rendered.joined(separator: "\n"), "\(context): rendered bytes")
        }
      }
      if mergedTexts.count == 2 {
        XCTAssertTrue(mergedTexts[0].unicodeScalars.elementsEqual(mergedTexts[1].unicodeScalars), "\(testCase.name): both devices write the same bytes")
      }
    }
  }

  /// shared/contracts/merge/field-writes.json: `expected` omitted = no check, null = "that side
  /// lacked the field".
  struct FieldWriteCase: Decodable {
    struct Result: Decodable {
      let status: String
      let text: [String]?
    }

    let name: String
    let path: String
    let text: [String]?
    let field: String
    let checkExpected: Bool
    let expected: String?
    let value: String?
    let result: Result

    private enum CodingKeys: String, CodingKey { case name, path, text, field, expected, value, result }

    init(from decoder: Decoder) throws {
      let container = try decoder.container(keyedBy: CodingKeys.self)
      name = try container.decode(String.self, forKey: .name)
      path = try container.decode(String.self, forKey: .path)
      text = try container.decodeIfPresent([String].self, forKey: .text)
      field = try container.decode(String.self, forKey: .field)
      checkExpected = container.contains(.expected)
      expected = try container.decodeIfPresent(String.self, forKey: .expected)
      value = try container.decodeIfPresent(String.self, forKey: .value)
      result = try container.decode(Result.self, forKey: .result)
    }
  }

  /// The conflict inbox's field writes through the bridge (SYNC-2, STORE-4): the TS
  /// objectFieldWriteContract.test.ts runs the same file.
  func testSharedFieldWriteVectorsThroughTheBridge() throws {
    let cases = try Self.contract("merge/field-writes.json", as: FieldWriteCase.self)
    XCTAssertGreaterThanOrEqual(cases.count, 10)
    for testCase in cases {
      let text = testCase.text.map { $0.joined(separator: "\n") + "\n" }
      let result = engine.writeConflictField(path: testCase.path, text: text, field: testCase.field, checkExpected: testCase.checkExpected, expected: testCase.expected, value: testCase.value)
      switch (testCase.result.status, result) {
      case ("written", .written(let written)):
        XCTAssertEqual(written, (testCase.result.text ?? []).joined(separator: "\n") + "\n", testCase.name)
      case ("stale", .stale), ("unwritable", .unwritable):
        break
      default:
        XCTFail("\(testCase.name): expected \(testCase.result.status), got \(result)")
      }
    }
  }

  func testSharedNonObjectFileVectorsThroughTheBridge() throws {
    let cases = try Self.contract("merge/files.json", as: FileCase.self)
    XCTAssertFalse(cases.isEmpty)
    for testCase in cases {
      func text(_ lines: [String], crlf: Bool) -> String {
        lines.joined(separator: crlf ? "\r\n" : "\n") + (crlf ? "\r\n" : "\n")
      }
      let base = testCase.base.map { text($0, crlf: false) }
      let ours = text(testCase.ours, crlf: testCase.crlf == "ours"), theirs = text(testCase.theirs, crlf: testCase.crlf == "theirs")
      for result in [engine.mergeVaultFile(path: testCase.path, base: base, ours: ours, theirs: theirs), engine.mergeVaultFile(path: testCase.path, base: base, ours: theirs, theirs: ours)] {
        if testCase.expected.conflict == true {
          guard case .conflicted(let conflict) = result else { XCTFail("\(testCase.name): expected a conflict, got \(result)"); continue }
          XCTAssertTrue(conflict.wholeFile, testCase.name)
        } else {
          XCTAssertEqual(result, .merged(text(testCase.expected.text ?? [], crlf: false)), testCase.name)
        }
      }
    }
  }

  func testSharedTomlParseShapesThroughTheBridge() throws {
    let cases = try Self.contract("toml/parse-shapes.json", as: ShapeCase.self)
    XCTAssertFalse(cases.isEmpty)
    for testCase in cases {
      let text = testCase.toml.joined(separator: "\n") + "\n"
      let read = try XCTUnwrap(fields(path: nil, text: text), testCase.name)
      XCTAssertEqual(JSONValue.object(read), testCase.expected, testCase.name)
      guard case .merged(let merged) = engine.mergeVaultFile(path: "shapes/shape.toml", base: text, ours: text, theirs: text) else {
        XCTFail("\(testCase.name): a file merged with itself must merge")
        continue
      }
      XCTAssertEqual(fields(path: nil, text: merged).map(JSONValue.object), testCase.expected, "\(testCase.name): written back")
    }
  }

  /// The resolver's records: a Markdown body conflict is `$body`, frontmatter fields by name.
  func testConflictRecordsKeepTheirShape() {
    let note = { (body: String, project: String) in "+++\nformat = \"poutine.note.v1\"\nid = \"note_m1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nprojectId = \"\(project)\"\n+++\n\(body)\n" }
    let result = PoutineConflictResolver.mergeWorkspaceObject(
      path: "note/note_m1.md", objectType: "note",
      base: note("body", "project_a"), ours: note("local body", "project_b"), theirs: note("remote body", "project_c"))
    guard case .conflicted(let records) = result else { return XCTFail("expected conflicts, got \(result)") }
    XCTAssertEqual(records.map(\.field), ["projectId", "$body"])
    XCTAssertEqual(records.first?.localValue, "\"project_b\"")
    XCTAssertEqual(records.last?.localValue, "local body\n")
  }

  /// L2013: a text value over the merge size cap conflicts with a reason on its record; a plain conflict has none.
  func testAnOversizedTextConflictCarriesItsReason() {
    let big = String(repeating: "lorem ", count: 180_000)
    let note = { (body: String, project: String) in "+++\nformat = \"poutine.note.v1\"\nid = \"note_m1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nprojectId = \"\(project)\"\n+++\n\(body)\n" }
    let result = PoutineConflictResolver.mergeWorkspaceObject(
      path: "note/note_m1.md", objectType: "note",
      base: note("a\n\(big)\nz", "project_a"), ours: note("a, edited\n\(big)\nz", "project_b"), theirs: note("a\n\(big)\nz, edited", "project_c"))
    guard case .conflicted(let records) = result else { return XCTFail("expected conflicts, got \(result)") }
    XCTAssertEqual(records.map(\.field), ["projectId", "$body"])
    XCTAssertEqual(records.map(\.reason), [nil, "text-too-large"])
  }

  /// STORE-4: a JavaScript exception (or an engine that doesn't load) is a whole-file conflict,
  /// never merged text.
  func testAnEngineExceptionIsAWholeFileConflict() {
    let throwing = MergeEngine(source: "globalThis.PoutineMerge = { mergeVaultFileJson() { throw new Error('boom') } }", runtime: TestJSRuntime.factory)
    guard case .conflicted(let conflict) = throwing.mergeVaultFile(path: "task/task_1.toml", base: "a = 1\n", ours: "a = 2\n", theirs: "a = 3\n") else {
      return XCTFail("an exception must be a conflict")
    }
    XCTAssertTrue(conflict.wholeFile)
    XCTAssertNil(conflict.partial)
    XCTAssertTrue(conflict.reason.contains("boom"), conflict.reason)

    let broken = MergeEngine(source: "this is not JavaScript (", runtime: TestJSRuntime.factory)
    for _ in 0 ..< 2 {
      guard case .conflicted(let failed) = broken.mergeVaultFile(path: "task/task_1.toml", base: nil, ours: "a = 2\n", theirs: "a = 3\n") else {
        return XCTFail("an engine that doesn't load must conflict")
      }
      XCTAssertTrue(failed.wholeFile)
    }
    let garbage = MergeEngine(source: "globalThis.PoutineMerge = { mergeVaultFileJson() { return '{\"status\":' } }", runtime: TestJSRuntime.factory)
    guard case .conflicted = garbage.mergeVaultFile(path: "task/task_1.toml", base: nil, ours: "a = 2\n", theirs: "a = 3\n") else {
      return XCTFail("a result that doesn't decode must conflict")
    }
    let records = PoutineConflictResolver.records(for: conflict, path: "task/task_1.toml", objectType: "task", base: "a = 1\n", ours: "a = 2\n", theirs: "a = 3\n")
    XCTAssertEqual(records.count, 1)
    XCTAssertNil(records.first?.field)
    XCTAssertEqual(records.first?.remoteValue, "a = 3\n")
  }

  /// A virtual merge base (criss-cross histories) of a table-vs-plain-value collision is still
  /// one readable file: the plain key is "unknown", the table keys are dropped.
  func testVirtualBaseOfATableShapeCollisionStaysReadable() throws {
    let head = "format = \"poutine.task.v1\"\nid = \"task_m1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"Plan\"\n"
    let merged = try XCTUnwrap(PoutineConflictResolver.virtualBaseMerge(
      path: "task/task_m1.toml",
      base: head + "\n[meta]\na = \"x\"\n", ours: head + "meta = \"s\"\n", theirs: head + "\n[meta]\na = \"x\"\nb = \"y\"\n"))
    let read = try XCTUnwrap(fields(path: "task/task_m1.toml", text: merged), merged)
    XCTAssertEqual(read["meta"], .string(PoutineConflictResolver.unknownVirtualBaseValue))
    XCTAssertNil(read["meta.b"])
  }

  /// The B1 resolution lookup crosses the bridge with each side's value as TOML text.
  func testResolutionLookupCrossesTheBridge() {
    let task = { (status: String) in "format = \"poutine.task.v1\"\nid = \"task_m1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"T\"\nstatus = \"\(status)\"\n" }
    var asked: [String] = []
    let result = PoutineConflictResolver.mergeWorkspaceObject(
      path: "task/task_m1.toml", objectType: "task", base: task("open"), ours: task("done"), theirs: task("blocked"),
      resolutionFor: { field, local, remote in
        asked.append("\(field) \(local ?? "-") \(remote ?? "-")")
        return "\"blocked\""
      })
    XCTAssertEqual(asked, ["status \"done\" \"blocked\""])
    XCTAssertEqual(result, .merged(task("blocked")))
  }

  /// One context, serialized: merges from many threads at once all finish and agree.
  func testConcurrentCallsAreSerializedAndCorrect() {
    let task: @Sendable (String, String) -> String = { (name: String, status: String) in "format = \"poutine.task.v1\"\nid = \"task_m1\"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = \"\(name)\"\nstatus = \"\(status)\"\n" }
    let expected = task("Plan the long trip", "done")
    let failures = LockedCounter()
    DispatchQueue.concurrentPerform(iterations: 64) { _ in
      let result = MergeEngine.shared.mergeVaultFile(path: "task/task_m1.toml", base: task("Plan the trip", "open"), ours: task("Plan the long trip", "open"), theirs: task("Plan the trip", "done"))
      if result != .merged(expected) { failures.increment() }
    }
    XCTAssertEqual(failures.value, 0)
  }

  /// A sync can merge hundreds of files: 500 objects, each with a text merge, in seconds.
  func testFiveHundredFilesMergeInSeconds() {
    let task = { (index: Int, name: String, status: String, notes: String) in
      "format = \"poutine.task.v1\"\nid = \"task_\(index)\"\nname = \"\(name)\"\nstatus = \"\(status)\"\nassigneeTeams = [\"team_a\"]\nsourceQuoteText = '''\n\(notes)'''\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\n"
    }
    let notes = (0 ..< 40).map { "line \($0) of the meeting notes" }.joined(separator: "\n")
    _ = MergeEngine.shared.mergeVaultFile(path: "task/task_0.toml", base: nil, ours: task(0, "warm", "open", notes), theirs: task(0, "warm", "open", notes))
    let started = Date()
    var merged = 0
    for index in 0 ..< 500 {
      let base = task(index, "Plan the trip \(index)", "open", notes)
      let ours = task(index, "Plan the long trip \(index)", "open", notes.replacingOccurrences(of: "line 3 of", with: "line 3 (ours) of"))
      let theirs = task(index, "Plan the trip \(index)", "done", notes.replacingOccurrences(of: "line 30 of", with: "line 30 (theirs) of"))
      if case .merged = MergeEngine.shared.mergeVaultFile(path: "task/task_\(index).toml", base: base, ours: ours, theirs: theirs) { merged += 1 }
    }
    let elapsed = Date().timeIntervalSince(started)
    XCTAssertEqual(merged, 500)
    XCTAssertLessThan(elapsed, 5, "500 merges took \(elapsed) s")
  }
}

private final class LockedCounter: Sendable {
  private let count = Mutex(0)

  func increment() { count.withLock { $0 += 1 } }
  var value: Int { count.withLock { $0 } }
}
