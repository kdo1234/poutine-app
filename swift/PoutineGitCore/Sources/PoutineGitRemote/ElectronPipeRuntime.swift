import Foundation
import PoutineJSHost
#if os(Linux)
import Glibc
#elseif os(Windows)
import WinSDK
#endif

/// One JavaScript call's decoded reply.
enum ElectronPipeReply {
  case value(JSBundleValue)
  case failure(JSBundleFailure)
}

/// Stdio session shared by every bundle runtime in this process.
///
/// Electron owns the merge (SYNC-5): this process writes one JSON line per call and reads the
/// reply. A function argument is a callback line that Electron answers before the call's result,
/// because `MergeEngine` invokes the resolver while the call is still on the stack. One call is
/// in flight. A host function must not enter the runtime again.
/// isolation: FileHandle and the buffer stay on this lock, so the class is unchecked.
final class ElectronPipeSession: @unchecked Sendable {
  private let input: FileHandle
  private let output: FileHandle
  private let lock = NSLock() // isolation: one lock around the pipe, the buffer and the call id
  private var buffer = Data()
  private var nextId = 1

  init(input: FileHandle = .standardInput, output: FileHandle = .standardOutput) {
    self.input = input
    self.output = output
  }

  /// The one command Electron writes before any merge call.
  func readCommand() throws -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let line = try readLineLocked()
    guard let object = try jsonObject(line) else {
      throw ElectronPipeError.malformed("the command was not a JSON object")
    }
    return object
  }

  func call(global: String, method: String, arguments: [JSBundleArgument]) -> Result<JSBundleValue, JSBundleFailure> {
    lock.lock()
    defer { lock.unlock() }
    let id = nextId
    nextId += 1
    var functions: [Int: JSBundleHostFunction] = [:]
    var encoded: [[String: Any]] = []
    for (index, argument) in arguments.enumerated() {
      switch argument {
      case let .value(value):
        encoded.append(Self.encode(value))
      case let .function(function):
        functions[index] = function
        encoded.append(["t": "fn", "id": index])
      }
    }
    do {
      try writeLocked(["op": "js", "id": id, "global": global, "method": method, "args": encoded])
      while true {
        let line = try readLineLocked()
        guard let object = try jsonObject(line) else { return .failure(.threw("the merge reply was not JSON")) }
        let op = object["op"] as? String ?? ""
        let replyId = (object["id"] as? NSNumber)?.intValue
        if op == "callback", replyId == id {
          let fn = (object["fn"] as? NSNumber)?.intValue ?? -1
          let args = (object["args"] as? [[String: Any]] ?? []).map(Self.decode)
          guard let function = functions[fn] else {
            try writeLocked(["op": "callback-error", "id": id, "fn": fn, "message": "unknown merge callback"])
            continue
          }
          do {
            let value = try function(args)
            try writeLocked(["op": "callback-result", "id": id, "fn": fn, "value": Self.encode(value)])
          } catch {
            let hostError = error as? JSBundleHostError
            try writeLocked(["op": "callback-error", "id": id, "fn": fn, "message": hostError?.message ?? String(describing: error)])
          }
          continue
        }
        if op == "js-result", replyId == id {
          guard let value = object["value"] as? [String: Any] else { return .failure(.noResult) }
          return .success(Self.decode(value))
        }
        if op == "js-error", replyId == id {
          let message = object["message"] as? String ?? "the merge call failed"
          if message.hasPrefix("defines no ") { return .failure(.missingGlobal(global)) }
          return .failure(.threw(message))
        }
        return .failure(.threw("unexpected merge reply"))
      }
    } catch {
      return .failure(.unavailable)
    }
  }

  func property(global: String, name: String) -> Result<JSBundleValue, JSBundleFailure> {
    lock.lock()
    defer { lock.unlock() }
    let id = nextId
    nextId += 1
    do {
      try writeLocked(["op": "property", "id": id, "global": global, "name": name])
      let line = try readLineLocked()
      guard let object = try jsonObject(line), (object["id"] as? NSNumber)?.intValue == id else { return .failure(.noResult) }
      if (object["op"] as? String) == "js-result", let value = object["value"] as? [String: Any] {
        let decoded = Self.decode(value)
        return decoded == .undefined ? .failure(.noResult) : .success(decoded)
      }
      let message = object["message"] as? String ?? "the property read failed"
      return .failure(message.hasPrefix("defines no ") ? .missingGlobal(global) : .threw(message))
    } catch {
      return .failure(.unavailable)
    }
  }

  func writeResult(_ fields: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    try? writeLocked(fields) // best-effort: a reply the pipe already closed cannot be written
  }

  private func writeLocked(_ object: [String: Any]) throws {
    var data = try JSONSerialization.data(withJSONObject: object)
    data.append(0x0A)
    try output.write(contentsOf: data)
  }

  /// Linux and Windows Foundation's `FileHandle.read(upToCount:)` waits until that
  /// many bytes arrive or the pipe closes. Electron keeps stdin open for the reply,
  /// so a one-line command would never return. `read` and `ReadFile` return what is there.
  private func readChunk() throws -> Data {
    #if os(Windows)
    var storage = [UInt8](repeating: 0, count: 4096)
    var received: DWORD = 0
    let ok = storage.withUnsafeMutableBytes { raw in
      ReadFile(GetStdHandle(STD_INPUT_HANDLE), raw.baseAddress, DWORD(raw.count), &received, nil)
    }
    guard ok, received > 0 else { throw ElectronPipeError.closed }
    return Data(storage.prefix(Int(received)))
    #elseif os(Linux)
    var storage = [UInt8](repeating: 0, count: 4096)
    while true {
      let count = storage.withUnsafeMutableBytes { raw -> Int in
        guard let base = raw.baseAddress else { return -1 }
        return Glibc.read(input.fileDescriptor, base, raw.count)
      }
      if count > 0 { return Data(storage.prefix(count)) }
      if count == 0 { throw ElectronPipeError.closed }
      if errno == EINTR { continue }
      throw ElectronPipeError.closed
    }
    #else
    guard let chunk = try input.read(upToCount: 65_536), !chunk.isEmpty else { throw ElectronPipeError.closed }
    return chunk
    #endif
  }

  private func readLineLocked() throws -> String {
    while true {
      if let newline = buffer.firstIndex(of: 0x0A) {
        let line = buffer.prefix(upTo: newline)
        buffer.removeSubrange(..<buffer.index(after: newline))
        let bytes = line.last == 0x0D ? line.dropLast() : line
        return String(decoding: bytes, as: UTF8.self)
      }
      buffer.append(try readChunk())
    }
  }

  private func jsonObject(_ line: String) throws -> [String: Any]? {
    guard let data = line.data(using: .utf8), !data.isEmpty else { return nil }
    let parsed = try JSONSerialization.jsonObject(with: data)
    return parsed as? [String: Any]
  }

  private static func encode(_ value: JSBundleValue) -> [String: Any] {
    switch value {
    case .undefined: ["t": "undefined"]
    case .null: ["t": "null"]
    case let .bool(flag): ["t": "bool", "v": flag]
    case let .number(number): ["t": "number", "v": number]
    case let .string(text): ["t": "string", "v": text]
    case .object: ["t": "object"]
    }
  }

  private static func decode(_ object: [String: Any]) -> JSBundleValue {
    switch object["t"] as? String {
    case "null": .null
    case "bool": .bool((object["v"] as? NSNumber)?.boolValue ?? false)
    case "number": .number((object["v"] as? NSNumber)?.doubleValue ?? 0)
    case "string": .string(object["v"] as? String ?? "")
    case "object": .object
    default: .undefined
    }
  }
}

enum ElectronPipeError: Error {
  case closed
  case malformed(String)
}

/// `JSBundleRuntime` whose calls run in Electron. The bundle source stays in the library;
/// Electron runs the same TypeScript entry, not a second copy of the engine.
/// isolation: the session owns the mutable pipe state; this class only forwards calls.
final class ElectronPipeRuntime: JSBundleRuntime, @unchecked Sendable {
  let spec: JSBundleSpec
  private let session: ElectronPipeSession

  init(spec: JSBundleSpec, session: ElectronPipeSession) {
    self.spec = spec
    self.session = session
  }

  func load() -> JSBundleFailure? {
    spec.hostObjects.isEmpty ? nil : .loadThrew("this runtime does not install host objects")
  }

  func call(_ method: String, _ arguments: [JSBundleArgument]) -> Result<JSBundleValue, JSBundleFailure> {
    if let failure = load() { return .failure(failure) }
    return session.call(global: spec.globalName, method: method, arguments: arguments)
  }

  func property(_ name: String) -> Result<JSBundleValue, JSBundleFailure> {
    if let failure = load() { return .failure(failure) }
    return session.property(global: spec.globalName, name: name)
  }
}
