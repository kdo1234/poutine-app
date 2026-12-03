import Foundation
@testable import PoutineIndexEngine
import Testing

/// The device index's shared contract (shared/contracts/device-index/cases.json), run here
/// through the iOS owner's JavaScriptCore contexts over native SQLite: the same cases
/// src/services/deviceIndex/deviceIndexContract.test.ts runs on node:sqlite, with the same
/// answers (READ-6: one index code, two owners).
@Suite struct DeviceIndexContractSuite {
  @Test func everyCaseAnswersAsRecorded() throws {
    let cases = try ContractFile.load()
    #expect(!cases.isEmpty)
    for testCase in cases {
      let folder = TestFolders.make("contract")
      defer { TestFolders.remove(folder) }
      let answers = try ContractRunner.run(testCase, in: folder)
      var answer = 0
      for step in testCase.steps where step["writer"] != nil || step["read"] != nil {
        let expected = step["expect"] ?? NSNull()
        let actual = answer < answers.count ? answers[answer] : NSNull()
        #expect(JSONValue.equal(JSONValue.dropZeroKeys(actual), JSONValue.dropZeroKeys(expected)), "\(testCase.name): step \(answer)\n actual: \(JSONValue.text(actual).prefix(600))\n expected: \(JSONValue.text(expected).prefix(600))")
        answer += 1
      }
    }
  }
}

struct ContractCase {
  let name: String
  let files: [String: String]
  let steps: [[String: Any]]
}

enum ContractFile {
  static func url() -> URL {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    return url.appendingPathComponent("shared/contracts/device-index/cases.json")
  }

  static func load() throws -> [ContractCase] {
    let data = try Data(contentsOf: url())
    guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any], let cases = root["cases"] as? [[String: Any]] else {
      throw ContractError("cases.json holds no cases")
    }
    return cases.map { entry in
      ContractCase(name: entry["name"] as? String ?? "", files: entry["files"] as? [String: String] ?? [:], steps: entry["steps"] as? [[String: Any]] ?? [])
    }
  }
}

struct ContractError: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}

enum TestFolders {
  static func make(_ prefix: String) -> URL {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-\(prefix)-\(UUID().uuidString)", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    // The canonical path (`/private/var/...`), as the owner and the vault queue key it.
    return URL(fileURLWithPath: (folder.path as NSString).resolvingSymlinksInPath, isDirectory: true)
  }

  static func remove(_ folder: URL) {
    try? FileManager.default.removeItem(at: folder)
  }

  static func write(_ files: [String: String], into root: URL) throws {
    for (path, text) in files {
      let url = root.appendingPathComponent(path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text.utf8).write(to: url)
    }
  }
}

enum ContractRunner {
  /// Runs one case: the answers of its `writer` and `read` steps, normalized as the TS runner does.
  static func run(_ testCase: ContractCase, in folder: URL) throws -> [Any] {
    let root = folder.appendingPathComponent("vault").path
    let copy = folder.appendingPathComponent("copy").path
    try TestFolders.write(testCase.files, into: URL(fileURLWithPath: root))
    try TestFolders.write(testCase.files, into: URL(fileURLWithPath: copy))
    let indexFolder = folder.appendingPathComponent("index")
    try FileManager.default.createDirectory(at: indexFolder, withIntermediateDirectories: true)
    let writer = IndexEngineContext(role: .writer(rebuildChunkSize: 5), name: "contract writer", runtime: testIndexRuntime)
    let indexFile = indexFolder.appendingPathComponent("index-v\(try writer.schemaVersion().get()).sqlite").path
    let reader = IndexEngineContext(role: .reader, name: "contract reader", runtime: testIndexRuntime)
    var jobId = 1
    func unwrap(_ result: Result<String, IndexEngineContext.Failure>) throws -> Any {
      let text = try result.get()
      guard let reply = try JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed]) as? [String: Any] else { throw ContractError("no reply: \(text)") }
      guard reply["ok"] as? Bool == true else { throw ContractError("failed: \(text)") }
      return JSONValue.unpack(reply["value"] ?? NSNull())
    }
    _ = try unwrap(writer.write(JSONValue.text(["jobId": jobId, "command": ["type": "open", "path": indexFile]])))
    jobId += 1
    _ = try unwrap(reader.reader(JSONValue.text(["type": "open", "jobId": jobId, "path": indexFile])))
    jobId += 1
    let scope = testCase.name.hasPrefix("builds") ? "vault_contract" : "vault_moving"
    var answers: [Any] = []
    for step in testCase.steps {
      if let write = step["write"] as? [String: String] {
        try TestFolders.write(write, into: URL(fileURLWithPath: root))
      } else if let remove = step["remove"] as? [String] {
        for path in remove { try FileManager.default.removeItem(atPath: root + "/" + path) }
      } else if let command = step["writer"] {
        let rooted = JSONValue.text(command).replacingOccurrences(of: "$ROOT", with: root).replacingOccurrences(of: "$COPY", with: copy)
        let request = "{\"jobId\":\(jobId),\"command\":\(rooted)}"
        jobId += 1
        answers.append(JSONValue.normalize(try unwrap(writer.write(request)), root: root, copy: copy))
      } else if let read = step["read"] as? [String: Any], let op = read["op"] as? String {
        let outcome = try reader.read(op: op, argsJson: JSONValue.text(read["args"] ?? NSNull()), scopeJson: JSONValue.text(read["scope"] ?? scope)).get()
        guard var parsed = try JSONSerialization.jsonObject(with: Data(outcome.utf8), options: [.fragmentsAllowed]) as? [String: Any] else { throw ContractError("no outcome: \(outcome)") }
        if let value = parsed["value"] { parsed["value"] = JSONValue.unpack(value) }
        answers.append(JSONValue.normalize(parsed, root: root, copy: copy))
      }
    }
    return answers
  }
}

/// JSON values as Foundation objects: the wire's packing undone (`unpackIndexValue`, then the
/// `JSON.stringify` the TS runner records with), normalized and compared.
enum JSONValue {
  static func text(_ value: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .sortedKeys]) else { return "null" }
    return String(decoding: data, as: UTF8.self)
  }

  /// Packed rows → objects; the undefined marker → absent (an object key) or null (an array item).
  static func unpack(_ value: Any) -> Any {
    if let array = value as? [Any] { return array.map { isUndefined($0) ? NSNull() : unpack($0) } }
    guard let object = value as? [String: Any] else { return value }
    if isUndefined(object) { return NSNull() }
    if (object["__poutinePacked"] as? Int) == 1, let columns = object["columns"] as? [String], let rows = object["rows"] as? [[Any]] {
      return rows.map { row in
        var out: [String: Any] = [:]
        for (index, column) in columns.enumerated() where index < row.count && !isUndefined(row[index]) { out[column] = unpack(row[index]) }
        return out
      }
    }
    var out: [String: Any] = [:]
    for (key, entry) in object where !isUndefined(entry) { out[key] = unpack(entry) }
    return out
  }

  private static func isUndefined(_ value: Any) -> Bool {
    (value as? [String: Any]).map { $0.count == 1 && ($0["__poutineUndefined"] as? Int) == 1 } ?? false
  }

  static func normalize(_ value: Any, root: String, copy: String) -> Any {
    if let array = value as? [Any] { return array.map { normalize($0, root: root, copy: copy) } }
    if let object = value as? [String: Any] {
      var out: [String: Any] = [:]
      for (key, entry) in object where key != "durationMs" && key != "walFrames" { out[key] = normalize(entry, root: root, copy: copy) }
      return out
    }
    if let text = value as? String { return text.replacingOccurrences(of: root, with: "$ROOT").replacingOccurrences(of: copy, with: "$COPY") }
    return value
  }

  static func equal(_ left: Any, _ right: Any) -> Bool {
    #if canImport(Darwin)
    return (left as AnyObject).isEqual(right as AnyObject)
    #else
    // Foundation off Apple compares parsed JSON through NSObject.
    return (left as? NSObject) == (right as? NSObject) || NSDictionary(dictionary: ["v": left]).isEqual(NSDictionary(dictionary: ["v": right]))
    #endif
  }

  /// A new kind counted at 0 matches a recorded case that does not name that key. A non-zero count that differs still fails.
  static func dropZeroKeys(_ value: Any) -> Any {
    if let array = value as? [Any] { return array.map { dropZeroKeys($0) } }
    guard let object = value as? [String: Any] else { return value }
    var out: [String: Any] = [:]
    for (key, entry) in object {
      if isNumericZero(entry) { continue }
      out[key] = dropZeroKeys(entry)
    }
    return out
  }

  private static func isNumericZero(_ value: Any) -> Bool {
    guard let number = value as? NSNumber else { return false }
    #if canImport(Darwin)
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return false }
    #else
    if ["c", "B"].contains(String(cString: number.objCType)) { return false }
    #endif
    return number.doubleValue == 0
  }
}
