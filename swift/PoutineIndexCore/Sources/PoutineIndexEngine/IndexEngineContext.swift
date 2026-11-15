import Foundation
import Synchronization
import PoutineJSHost
import PoutineLogging
import PoutineSQLite

/// One owner thread's JavaScript context (a `JSBundleRuntime`, SYNC-5: the platform edge's
/// runtime, JavaScriptCore on Apple platforms) running the device index's TypeScript
/// (`PoutineIndexBundle`, src/services/deviceIndex/indexBundleEntry.ts): the writer's, or one
/// reader's. Its SQL runs on native SQLite connections of this context only and its file reads
/// are native, through synchronous host functions (`__poutineIndexHost`, the contract of
/// src/services/deviceIndex/jscPlatform.ts). Not thread-safe: the owner calls it from one
/// serial queue (its thread).
public final class IndexEngineContext: Sendable {
  public enum Role: Sendable, Equatable {
    /// The index's one writer; a rebuild commits every `rebuildChunkSize` objects.
    case writer(rebuildChunkSize: Int?)
    case reader
  }

  public struct Failure: Error, CustomStringConvertible, Equatable {
    public let message: String
    public var description: String { message }
  }

  public let role: Role
  private let host: any JSBundleRuntime
  private let connections: ConnectionRegistry
  private let started = Mutex(false)

  /// A context in `runtime`'s JavaScript runtime.
  public init(role: Role, name: String, runtime: JSBundleRuntimeFactory, source: String = PoutineIndexBundle.source) {
    self.role = role
    let connections = ConnectionRegistry()
    self.connections = connections
    host = runtime(JSBundleSpec(name: name, source: source, globalName: "PoutineIndexEngine", hostObjects: [Self.hostObject(connections)]))
  }

  deinit {
    connections.closeAll()
  }

  /// The schema version the bundle builds (`workspaceIndexSchemaVersion`).
  public func schemaVersion() -> Result<Int, Failure> {
    host.property("schemaVersion")
      .map(\.jsInt32)
      .mapError { Failure(message: "The index bundle reports no schema version: \($0)") }
  }

  /// One writer command (`WriterWorkerRequest` JSON) → its `WorkerReply` JSON.
  public func write(_ requestJson: String) -> Result<String, Failure> {
    guard case .writer = role else { return .failure(Failure(message: "A reader context runs no writer command.")) }
    return startedCall("write", [requestJson])
  }

  /// One reader request (`open`, `close`; `ReaderWorkerRequest` JSON) → its `WorkerReply` JSON.
  public func reader(_ requestJson: String) -> Result<String, Failure> {
    guard role == .reader else { return .failure(Failure(message: "The writer context runs no reader request.")) }
    return startedCall("reader", [requestJson])
  }

  /// One read-model operation → its outcome JSON (`IndexReadOutcome`, value packed; wire JSON).
  /// `deadline`: every connection of this context interrupts the read's SQL past it.
  public func read(op: String, argsJson: String, scopeJson: String, deadline: DispatchTime? = nil) -> Result<String, Failure> {
    guard role == .reader else { return .failure(Failure(message: "The writer context runs no read.")) }
    connections.setDeadline(deadline)
    defer { connections.setDeadline(nil) }
    return startedCall("read", [op, argsJson, scopeJson])
  }

  /// The key the vault at `root` is indexed under (its stamped id, else its path id).
  public func vaultKey(root: String) -> Result<String, Failure> {
    startedCall("vaultKeyForRoot", [root])
  }

  /// Open native connections of this context (tests: none leaks).
  public var openConnectionCount: Int { connections.count }

  private func startedCall(_ method: String, _ arguments: [String]) -> Result<String, Failure> {
    let already = started.withLock { $0 }
    if !already {
      let start: Result<JSBundleValue, JSBundleFailure> = switch role {
      case .writer(let chunk):
        host.call("startWriter", [.string(chunk.map { "{\"rebuildChunkSize\":\($0)}" } ?? "{}")])
      case .reader: host.call("startReader", [])
      }
      if case .failure(let failure) = start { return .failure(Failure(message: "The index engine did not start: \(failure)")) }
      started.withLock { $0 = true }
    }
    return host.callString(method, strings: arguments).mapError { Failure(message: "The index engine \($0)") }
  }

  // MARK: Host functions

  /// `__poutineIndexHost` (the contract of src/services/deviceIndex/jscPlatform.ts). A thrown
  /// error makes the JavaScript call throw: a SQLite error with its message and, as node:sqlite
  /// on desktop, `code` ERR_SQLITE_ERROR and `errcode` its extended result code.
  private static func hostObject(_ connections: ConnectionRegistry) -> JSBundleHostObject {
    func hosted(_ body: @escaping @Sendable ([JSBundleValue]) throws -> JSBundleValue) -> JSBundleHostFunction {
      { arguments in
        do {
          return try body(arguments)
        } catch let error as SQLiteError {
          throw JSBundleHostError(error.message, fields: ["code": .string("ERR_SQLITE_ERROR"), "errcode": .number(Double(error.code))])
        } catch {
          throw JSBundleHostError(String(describing: error))
        }
      }
    }
    let functions: [String: JSBundleHostFunction] = [
      "sqlOpen": hosted { args in
        let options = SQLiteConnection.Options(readOnly: args.argument(1).jsBool, busyTimeoutMs: args.argument(2).jsInt32, autoCheckpoint: args.argument(3).jsBool)
        return try .number(Double(connections.open(path: args.argument(0).jsString, options: options)))
      },
      "sqlRun": hosted { args in
        try connections.connection(args.argument(0).jsInt32).run(args.argument(1).jsString, SQLiteJSON.parameters(args.argument(2).jsString))
        return .undefined
      },
      "sqlAll": hosted { args in
        try .string(SQLiteJSON.rows(connections.connection(args.argument(0).jsInt32), args.argument(1).jsString, SQLiteJSON.parameters(args.argument(2).jsString)))
      },
      "sqlExec": hosted { args in
        try connections.connection(args.argument(0).jsInt32).exec(args.argument(1).jsString)
        return .undefined
      },
      "sqlClose": hosted { args in
        connections.close(args.argument(0).jsInt32)
        return .undefined
      },
      "fileRead": hosted { args in
        try VaultFileReads.text(at: args.argument(0).jsString, within: args.argument(1).jsString).map(JSBundleValue.string) ?? .null
      },
      "fileList": hosted { args in .string(VaultFileReads.files(under: args.argument(0).jsString).joined(separator: "\n")) },
      "fileIsDirectory": hosted { args in .bool(VaultFileReads.isDirectory(args.argument(0).jsString)) },
      "fileExists": hosted { args in .bool(FileManager.default.fileExists(atPath: args.argument(0).jsString)) },
    ]
    return JSBundleHostObject(name: "__poutineIndexHost", functions: functions)
  }
}

/// The native connections one context opened, by handle.
private final class ConnectionRegistry: Sendable {
  private struct State: Sendable {
    var connections: [Int: SQLiteConnection] = [:]
    var next = 1
  }

  private let state = Mutex(State())

  var count: Int { state.withLock { $0.connections.count } }

  func open(path: String, options: SQLiteConnection.Options) throws -> Int {
    let conn = try SQLiteConnection(path: path, options: options)
    return state.withLock { state in
      let handle = state.next
      state.next += 1
      state.connections[handle] = conn
      return handle
    }
  }

  func connection(_ handle: Int) throws -> SQLiteConnection {
    try state.withLock { state in
      guard let conn = state.connections[handle] else { throw SQLiteError(code: 21, message: "No open connection \(handle).") }
      return conn
    }
  }

  func close(_ handle: Int) {
    state.withLock { $0.connections.removeValue(forKey: handle) }?.close()
  }

  /// Every open connection interrupts its statements past `deadline` (nil: none).
  func setDeadline(_ deadline: DispatchTime?) {
    let connections = state.withLock { Array($0.connections.values) }
    for conn in connections { conn.setDeadline(deadline) }
  }

  func closeAll() {
    let connections = state.withLock { state -> [SQLiteConnection] in
      let values = Array(state.connections.values)
      state.connections.removeAll()
      return values
    }
    for conn in connections { conn.close() }
  }
}

/// The vault file reads the index writer makes (STORE-2: rows come only from file text).
enum VaultFileReads {
  private static let logger = PoutineNativeLogger(category: "device-index")

  struct OutsideVault: Error, CustomStringConvertible {
    var description: String { "The file resolves outside the vault." }
  }

  /// A missing path (READ-2). Permission and I/O errors are not absence.
  static func isAbsent(_ error: Error) -> Bool {
    if let cocoa = error as? CocoaError, cocoa.code == .fileReadNoSuchFile || cocoa.code == .fileNoSuchFile { return true }
    let ns = error as NSError
    return ns.domain == NSPOSIXErrorDomain && (ns.code == Int(ENOENT) || ns.code == Int(ENOTDIR))
  }

  /// The text of the file at `path` of the vault at `root` (SEC-1): nil when it does not exist;
  /// throws when its real path, every symlink resolved, is not inside the real `root`.
  static func text(at path: String, within root: String) throws -> String? {
    guard FileManager.default.fileExists(atPath: path) else { return nil }
    let real = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    let realRoot = URL(fileURLWithPath: root, isDirectory: true).resolvingSymlinksInPath().standardizedFileURL.path
    guard real.hasPrefix(realRoot.hasSuffix("/") ? realRoot : realRoot + "/") else { throw OutsideVault() }
    return try text(at: real)
  }

  /// The file's text (invalid UTF-8 repaired, as Node's `utf8` read does), nil when it does
  /// not exist; throws when it exists but can't be read (READ-2: unreadable is not absent).
  static func text(at path: String) throws -> String? {
    do {
      let data = try Data(contentsOf: URL(fileURLWithPath: path))
      return String(decoding: data, as: UTF8.self)
    } catch {
      if isAbsent(error) { return nil }
      throw error
    }
  }

  /// Every regular file under `root` (absolute paths spelled from `root` as given), skipping
  /// directories whose name starts with `.` and symbolic links (as the desktop's walk does).
  static func files(under root: String) -> [String] {
    var files: [String] = []
    walk(root.hasSuffix("/") && root.count > 1 ? String(root.dropLast()) : root, into: &files)
    return files
  }

  private static func walk(_ folder: String, into files: inout [String]) {
    let names: [String]
    do {
      names = try FileManager.default.contentsOfDirectory(atPath: folder)
    } catch {
      if !isAbsent(error) { logger.exception("native.device_index.walk_list", error) }
      return
    }
    for name in names.sorted() {
      let path = folder + "/" + name
      let attributes: [FileAttributeKey: Any]
      do {
        attributes = try FileManager.default.attributesOfItem(atPath: path)
      } catch {
        if !isAbsent(error) { logger.exception("native.device_index.walk_stat", error) }
        continue
      }
      guard let type = attributes[.type] as? FileAttributeType else { continue }
      if type == .typeDirectory {
        if !name.hasPrefix(".") { walk(path, into: &files) }
      } else if type == .typeRegular {
        files.append(path)
      }
    }
  }

  static func isDirectory(_ path: String) -> Bool {
    var directory: ObjCBool = false
    return FileManager.default.fileExists(atPath: path, isDirectory: &directory) && directory.boolValue
  }
}
