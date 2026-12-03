#if os(Linux) || os(Windows)
import Foundation
#if os(Linux)
import Glibc
#elseif os(Windows)
import WinSDK
#endif
import PoutineJSHost
import Synchronization

/// The Swift tests' `JSBundleRuntime` on Linux and Windows (test support only). Neither ships JavaScriptCore:
/// `PoutineGitRemote` asks Electron to run the bundles, and the tests ask Node, the same V8, through
/// scripts/lib/jsBundleHost.mjs. One node process per runtime. `POUTINE_NODE` names the node; else
/// the one on PATH.
/// isolation: the process and its pipes are touched only while `lock` is held.
public final class NodeJSBundleRuntime: JSBundleRuntime, @unchecked Sendable {
  /// Hosts are started and loaded one at a time: on Windows, processes started together can take each
  /// other's pipe handles and then wait on each other.
  private static let spawnLock = NSLock() // isolation: guards only process creation and the first load

  public static let factory: JSBundleRuntimeFactory = { spec in NodeJSBundleRuntime(spec) }

  public let spec: JSBundleSpec
  private let lock = NSLock() // isolation: one lock around the process, the buffer and the state
  private var process: Process?
  private var input: FileHandle?
  private var output: FileHandle?
  private var buffer = Data()
  private var hostFunctions: [Int: JSBundleHostFunction] = [:]
  private var loadResult: JSBundleFailure??

  public init(_ spec: JSBundleSpec) {
    self.spec = spec
  }

  deinit {
    try? input?.close() // best-effort: the host exits when its stdin closes
    #if os(Windows)
    // A child started at the same time can inherit this pipe's write end, so the host would never see
    // its stdin close and the wait would never return.
    process?.terminate()
    #endif
    process?.waitUntilExit()
  }

  @discardableResult
  public func load() -> JSBundleFailure? {
    lock.lock()
    defer { lock.unlock() }
    return loadLocked()
  }

  public func call(_ method: String, _ arguments: [JSBundleArgument]) -> Result<JSBundleValue, JSBundleFailure> {
    lock.lock()
    defer { lock.unlock() }
    if let failure = loadLocked() { return .failure(failure) }
    var functions = hostFunctions
    var encoded: [[String: Any]] = []
    for (index, argument) in arguments.enumerated() {
      switch argument {
      case .value(let value): encoded.append(Self.encode(value))
      case .function(let function):
        let id = 1_000_000 + index
        functions[id] = function
        encoded.append(["t": "fn", "id": id])
      }
    }
    return exchange(["op": "call", "method": method, "args": encoded], functions: functions)
  }

  public func property(_ name: String) -> Result<JSBundleValue, JSBundleFailure> {
    lock.lock()
    defer { lock.unlock() }
    if let failure = loadLocked() { return .failure(failure) }
    return exchange(["op": "property", "name": name], functions: hostFunctions)
  }

  private func loadLocked() -> JSBundleFailure? {
    if let loadResult { return loadResult }
    let failure = start()
    loadResult = .some(failure)
    return failure
  }

  private func start() -> JSBundleFailure? {
    #if os(Linux)
    signal(SIGPIPE, SIG_IGN)
    #endif
    // This file is swift/PoutineSyncCore/Tests/PoutineSyncTestSupport/NodeJSBundleRuntime.swift.
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0 ..< 5 { root.deleteLastPathComponent() }
    let child = Process()
    let toChild = Pipe()
    let fromChild = Pipe()
    let node = longLivedTestProgram(testProgram(
      ProcessInfo.processInfo.environment["POUTINE_NODE"] ?? "node",
      [root.appendingPathComponent("scripts/lib/jsBundleHost.mjs").path]))
    child.executableURL = node.url
    child.arguments = node.arguments
    child.standardInput = toChild
    child.standardOutput = fromChild
    Self.spawnLock.lock()
    defer { Self.spawnLock.unlock() }
    do { try child.run() } catch { return .unavailable }
    process = child
    input = toChild.fileHandleForWriting
    output = fromChild.fileHandleForReading

    var objects: [[String: Any]] = []
    var nextId = 1
    for object in spec.hostObjects {
      var names: [[String: Any]] = []
      for (name, function) in object.functions {
        hostFunctions[nextId] = function
        names.append(["name": name, "id": nextId])
        nextId += 1
      }
      objects.append(["name": object.name, "functions": names])
    }
    guard
      send(["op": "load", "source": spec.source, "globalName": spec.globalName, "hostObjects": objects]),
      let reply = receive(functions: hostFunctions)
    else { return .unavailable }
    switch reply["op"] as? String {
    case "loaded": return nil
    case "load-threw": return .loadThrew(reply["message"] as? String ?? "an exception")
    case "missing-global": return .missingGlobal(spec.globalName)
    default: return .unavailable
    }
  }

  private func exchange(
    _ message: [String: Any], functions: [Int: JSBundleHostFunction]
  ) -> Result<JSBundleValue, JSBundleFailure> {
    guard send(message), let reply = receive(functions: functions) else { return .failure(.unavailable) }
    switch reply["op"] as? String {
    case "result": return .success(Self.decode(reply["value"] as? [String: Any] ?? [:]))
    case "threw": return .failure(.threw(reply["message"] as? String ?? "an exception"))
    case "no-result": return .failure(.noResult)
    default: return .failure(.unavailable)
    }
  }

  /// The next reply that is not a callback; callbacks are run and answered on the way.
  private func receive(functions: [Int: JSBundleHostFunction]) -> [String: Any]? {
    while let object = readObject() {
      guard object["op"] as? String == "callback" else { return object }
      let id = (object["fn"] as? NSNumber)?.intValue ?? -1
      let arguments = (object["args"] as? [[String: Any]] ?? []).map(Self.decode)
      var answer: [String: Any]
      do {
        guard let function = functions[id] else { throw JSBundleHostError("unknown host function") }
        answer = ["op": "callback-result", "value": Self.encode(try function(arguments))]
      } catch {
        let hostError = error as? JSBundleHostError
        answer = [
          "op": "callback-error",
          "message": hostError?.message ?? String(describing: error),
          "fields": (hostError?.fields ?? [:]).mapValues(Self.encode),
        ]
      }
      if !send(answer) { return nil }
    }
    return nil
  }

  private func send(_ object: [String: Any]) -> Bool {
    guard let input, var data = try? JSONSerialization.data(withJSONObject: object) else { return false }
    data.append(0x0A)
    do { try input.write(contentsOf: data) } catch { return false }
    return true
  }

  private func readObject() -> [String: Any]? {
    guard let output else { return nil }
    while true {
      if let newline = buffer.firstIndex(of: 0x0A) {
        let line = Data(buffer[buffer.startIndex ..< newline])
        buffer = Data(buffer[buffer.index(after: newline)...])
        return (try? JSONSerialization.jsonObject(with: line)) as? [String: Any]
      }
      #if os(Windows)
      // One ReadFile returns what is there; Foundation's reads wait for the full count or a closed pipe.
      var storage = [UInt8](repeating: 0, count: 65_536)
      var received: DWORD = 0
      let ok = storage.withUnsafeMutableBytes { raw in
        ReadFile(output._handle, raw.baseAddress, DWORD(raw.count), &received, nil)
      }
      if !ok || received == 0 { return nil }
      buffer.append(contentsOf: storage.prefix(Int(received)))
      #else
      // Linux Foundation's `read(upToCount:)` waits for the full count; `read` returns what is there.
      var storage = [UInt8](repeating: 0, count: 65_536)
      let count = storage.withUnsafeMutableBytes { raw in Glibc.read(output.fileDescriptor, raw.baseAddress, raw.count) }
      if count > 0 { buffer.append(contentsOf: storage.prefix(count)) }
      else if count == 0 || errno != EINTR { return nil }
      #endif
    }
  }

  private static func encode(_ value: JSBundleValue) -> [String: Any] {
    switch value {
    case .undefined, .object: ["t": "undefined"]
    case .null: ["t": "null"]
    case .bool(let flag): ["t": "bool", "v": flag]
    case .number(let number): ["t": "number", "v": number.isFinite ? "\(number)" : number.isNaN ? "NaN" : number < 0 ? "-Infinity" : "Infinity"]
    case .string(let text): ["t": "string", "v": text]
    }
  }

  private static func decode(_ object: [String: Any]) -> JSBundleValue {
    switch object["t"] as? String {
    case "null": .null
    case "bool": .bool((object["v"] as? NSNumber)?.boolValue ?? false)
    case "number": .number(Double(object["v"] as? String ?? "") ?? .nan)
    case "string": .string(object["v"] as? String ?? "")
    case "object": .object
    default: .undefined
    }
  }
}
#endif
