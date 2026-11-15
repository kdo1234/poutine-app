import CSQLite
import Foundation
import Synchronization

/// The minimal SQLite surface the device index needs (READ-6): open, prepare/step/bind/column,
/// exec, the WAL pragmas and checkpoints. Everything that names the C API lives in this target.
/// The library is the vendored amalgamation (`CSQLite`, Sources/CSQLite/README.md): the SQLite
/// of Electron's `node:sqlite`, so the desktop's index service and the iOS owner run one SQLite
/// version, feature set and query planner. Its symbols carry a `poutine_` prefix: Apple's
/// frameworks load the system libsqlite3 into the same process, and the prefix keeps either
/// copy from binding to the other.
///
/// Each connection is configured as `node:sqlite` configures a `DatabaseSync` by default:
/// foreign keys enforced, double-quoted string literals refused, defensive mode on, extension
/// loading off (compiled in, never enabled).
///
/// A connection belongs to one thread (`SQLITE_OPEN_NOMUTEX`): the index owner gives its writer
/// thread and each reader thread a connection of its own and never shares one.
public final class SQLiteConnection: Sendable {
  public struct Options: Sendable {
    /// A reader: the file is opened read-only (it must exist, in WAL).
    public var readOnly: Bool
    /// How long a statement waits on a lock before SQLITE_BUSY.
    public var busyTimeoutMs: Int
    /// Leave the WAL to SQLite's automatic checkpoints. The index writer turns them off: its
    /// dispatcher owns checkpoints (a continuous read load starves the automatic ones).
    public var autoCheckpoint: Bool

    public init(readOnly: Bool = false, busyTimeoutMs: Int = 5_000, autoCheckpoint: Bool = true) {
      self.readOnly = readOnly
      self.busyTimeoutMs = busyTimeoutMs
      self.autoCheckpoint = autoCheckpoint
    }
  }

  /// The result rows of one statement: column names in order, each row's values in that order.
  public struct Rows: Equatable, Sendable {
    public var columns: [String]
    public var rows: [[SQLiteValue]]
  }

  public struct Checkpoint: Equatable, Sendable {
    /// A reader or writer kept it from completing (RESTART and TRUNCATE then leave the WAL as it was).
    public var busy: Bool
    /// Frames in the WAL.
    public var log: Int
    /// Frames copied into the database.
    public var checkpointed: Int
  }

  public enum CheckpointMode: String, Sendable {
    case passive = "PASSIVE"
    case restart = "RESTART"
    case truncate = "TRUNCATE"
  }

  /// The SQLite library's version (`sqlite3_libversion`).
  public static var libraryVersion: String { String(cString: poutine_sqlite3_libversion()) }

  /// The SQLite library's source id (`sqlite3_sourceid`): the check-in it was built from, the
  /// one `Sources/CSQLite/sqlite-version.json` pins.
  public static var sourceID: String { String(cString: poutine_sqlite3_sourceid()) }

  /// The source id of the header this target was compiled against (`SQLITE_SOURCE_ID` of the
  /// vendored `sqlite3.h`, which `npm run sqlite:check` holds to the pin). `sourceID` equals it
  /// only when the code that runs is the vendored copy.
  public static let headerSourceID: String = SQLITE_SOURCE_ID

  /// `node:sqlite`'s `DatabaseSync` defaults: `enableForeignKeyConstraints: true`,
  /// `enableDoubleQuotedStringLiterals: false` (DML and DDL), `defensive: true`,
  /// `allowExtension: false`.
  private static let nodeSqliteDefaults: [(option: Int32, value: Int32)] = [
    (SQLITE_DBCONFIG_ENABLE_FKEY, 1),
    (SQLITE_DBCONFIG_DQS_DML, 0),
    (SQLITE_DBCONFIG_DQS_DDL, 0),
    (SQLITE_DBCONFIG_DEFENSIVE, 1),
    (SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION, 0),
    // Not a node:sqlite default: both owners turn it off (the desktop with `PRAGMA trusted_schema`),
    // so no schema object (a view, a trigger) calls a function with side effects (SEC-1).
    (SQLITE_DBCONFIG_TRUSTED_SCHEMA, 0),
  ]

  public let path: String
  private let gate = Mutex(())
  /// Uptime (ns) past which a statement is interrupted; 0: none. The progress handler reads it.
  private let deadline = Mutex(UInt64(0))
  // isolation: the sqlite handle is not Sendable; every use holds `gate`.
  nonisolated(unsafe) private var db: OpaquePointer?
  // isolation: cached statements are not Sendable; every use holds `gate`.
  nonisolated(unsafe) private var statements: [String: OpaquePointer] = [:]
  // isolation: statement order is not Sendable; every use holds `gate`.
  nonisolated(unsafe) private var statementOrder: [String] = []
  private let maxCachedStatements = 512

  /// Opens (creating it unless read-only) the database at `path` (`:memory:` for a private
  /// in-memory database). A file database runs in WAL with `synchronous=NORMAL`.
  public init(path: String, options: Options = Options()) throws {
    self.path = path
    let flags = (options.readOnly ? SQLITE_OPEN_READONLY : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE)) | SQLITE_OPEN_NOMUTEX
    var handle: OpaquePointer?
    let code = poutine_sqlite3_open_v2(path, &handle, flags, nil)
    guard code == SQLITE_OK, let handle else {
      let message = handle.map { String(cString: poutine_sqlite3_errmsg($0)) } ?? "unable to open"
      poutine_sqlite3_close_v2(handle)
      throw SQLiteError(code: code, message: "\(message) (\(path))")
    }
    db = handle
    poutine_sqlite3_extended_result_codes(handle, 1)
    for setting in Self.nodeSqliteDefaults {
      let configured = poutine_csqlite_db_config_int(handle, setting.option, setting.value)
      guard configured == SQLITE_OK else {
        close()
        throw SQLiteError(code: configured, message: "sqlite3_db_config(\(setting.option)) failed (\(path))")
      }
    }
    poutine_sqlite3_busy_timeout(handle, Int32(max(0, options.busyTimeoutMs)))
    // Every 1 000 VM steps: past the deadline (`setDeadline`) the statement stops with
    // SQLITE_INTERRUPT, so a runaway read (a recursive CTE) never holds the connection.
    poutine_sqlite3_progress_handler(handle, 1_000, { context in
      guard let context else { return 0 }
      let due = Unmanaged<SQLiteConnection>.fromOpaque(context).takeUnretainedValue().deadline.withLock { $0 }
      return due != 0 && DispatchTime.now().uptimeNanoseconds > due ? 1 : 0
    }, Unmanaged.passUnretained(self).toOpaque())
    let file = path != ":memory:" && !path.isEmpty
    if file, !options.readOnly {
      try exec("PRAGMA journal_mode = WAL")
      try exec("PRAGMA synchronous = NORMAL")
      // PV11: a deleted note's text is zeroed, not left in free pages (the index duplicates vault text).
      try exec("PRAGMA secure_delete = ON")
      if !options.autoCheckpoint { try exec("PRAGMA wal_autocheckpoint = 0") }
    }
  }

  deinit {
    close()
  }

  public var isOpen: Bool { gate.withLock { _ in db != nil } }

  /// Statements run after this are interrupted once `deadline` passes (nil: never).
  public func setDeadline(_ deadline: DispatchTime?) {
    let nanos = deadline?.uptimeNanoseconds ?? 0
    self.deadline.withLock { $0 = nanos }
  }

  /// Finalizes every cached statement and closes the database.
  public func close() {
    gate.withLock { _ in closeLocked() }
  }

  private func closeLocked() {
    for statement in statements.values { poutine_sqlite3_finalize(statement) }
    statements.removeAll()
    statementOrder.removeAll()
    if let db { poutine_sqlite3_close_v2(db) }
    db = nil
  }

  /// Runs a script of one or more statements (DDL, transaction control), no parameters.
  public func exec(_ sql: String) throws {
    try gate.withLock { _ in try execLocked(sql) }
  }

  private func execLocked(_ sql: String) throws {
    let db = try handle()
    var message: UnsafeMutablePointer<CChar>?
    let code = poutine_sqlite3_exec(db, sql, nil, nil, &message)
    if code != SQLITE_OK {
      let text = message.map { String(cString: $0) } ?? errorMessage(db)
      poutine_sqlite3_free(message)
      throw SQLiteError(code: code, message: text)
    }
  }

  /// Runs one statement and discards its rows.
  public func run(_ sql: String, _ params: [SQLiteValue] = []) throws {
    try gate.withLock { _ in try runLocked(sql, params) }
  }

  private func runLocked(_ sql: String, _ params: [SQLiteValue]) throws {
    let statement = try prepared(sql)
    defer { poutine_sqlite3_reset(statement) }
    try bind(statement, params)
    var code = poutine_sqlite3_step(statement)
    while code == SQLITE_ROW { code = poutine_sqlite3_step(statement) }
    if code != SQLITE_DONE { throw SQLiteError(code: code, message: errorMessage(try handle())) }
  }

  /// Every result row of one statement.
  public func query(_ sql: String, _ params: [SQLiteValue] = []) throws -> Rows {
    try gate.withLock { _ in try queryLocked(sql, params) }
  }

  private func queryLocked(_ sql: String, _ params: [SQLiteValue]) throws -> Rows {
    var result = Rows(columns: [], rows: [])
    try stepLocked(sql, params, columns: { result.columns = $0 }, row: { result.rows.append($0) })
    return result
  }

  /// Steps one statement, handing each row to `row` (as values in column order) without
  /// collecting them: the JSON encoders build their payload as they go.
  public func step(_ sql: String, _ params: [SQLiteValue], columns: ([String]) -> Void, row: ([SQLiteValue]) throws -> Void) throws {
    try gate.withLock { _ in try stepLocked(sql, params, columns: columns, row: row) }
  }

  private func stepLocked(_ sql: String, _ params: [SQLiteValue], columns: ([String]) -> Void, row: ([SQLiteValue]) throws -> Void) throws {
    let statement = try prepared(sql)
    defer { poutine_sqlite3_reset(statement) }
    try bind(statement, params)
    let count = poutine_sqlite3_column_count(statement)
    columns((0..<count).map { String(cString: poutine_sqlite3_column_name(statement, $0)) })
    var code = poutine_sqlite3_step(statement)
    while code == SQLITE_ROW {
      try row((0..<count).map { column(statement, $0) })
      code = poutine_sqlite3_step(statement)
    }
    if code != SQLITE_DONE { throw SQLiteError(code: code, message: errorMessage(try handle())) }
  }

  /// Runs a WAL checkpoint (`PRAGMA wal_checkpoint(<mode>)`).
  public func checkpoint(_ mode: CheckpointMode) throws -> Checkpoint {
    let rows = try gate.withLock { _ in try queryLocked("PRAGMA wal_checkpoint(\(mode.rawValue))", []) }
    let values = rows.rows.first ?? []
    func int(_ index: Int) -> Int { index < values.count ? Int(values[index].integerValue ?? 0) : 0 }
    return Checkpoint(busy: int(0) != 0, log: int(1), checkpointed: int(2))
  }

  /// Whether the database is inside a transaction (autocommit is off).
  public var inTransaction: Bool {
    gate.withLock { _ in
      guard let db else { return false }
      return poutine_sqlite3_get_autocommit(db) == 0
    }
  }

  // MARK: Statements

  private func handle() throws -> OpaquePointer {
    guard let db else { throw SQLiteError(code: SQLITE_MISUSE, message: "The database is closed.") }
    return db
  }

  private func errorMessage(_ db: OpaquePointer) -> String {
    String(cString: poutine_sqlite3_errmsg(db))
  }

  /// The cached prepared statement of `sql` (one statement; a statement text after the first is refused).
  private func prepared(_ sql: String) throws -> OpaquePointer {
    if let cached = statements[sql] {
      poutine_sqlite3_reset(cached)
      poutine_sqlite3_clear_bindings(cached)
      return cached
    }
    let db = try handle()
    var statement: OpaquePointer?
    var trailing = false
    let code = sql.withCString { text in
      var tail: UnsafePointer<CChar>?
      let code = poutine_sqlite3_prepare_v3(db, text, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, &tail)
      // `tail` points into `text`, which only lives inside this closure: read it here (read
      // after it, it was freed memory, and a single statement was sometimes refused as two).
      if let tail { trailing = !String(cString: tail).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
      return code
    }
    guard code == SQLITE_OK, let statement else {
      throw SQLiteError(code: code, message: "\(errorMessage(db)) in: \(sql.prefix(300))")
    }
    if trailing {
      poutine_sqlite3_finalize(statement)
      throw SQLiteError(code: SQLITE_MISUSE, message: "One statement expected (use exec for a script): \(sql.prefix(300))")
    }
    if statements.count >= maxCachedStatements, let oldest = statementOrder.first {
      statementOrder.removeFirst()
      if let evicted = statements.removeValue(forKey: oldest) { poutine_sqlite3_finalize(evicted) }
    }
    statements[sql] = statement
    statementOrder.append(sql)
    return statement
  }

  private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

  private func bind(_ statement: OpaquePointer, _ params: [SQLiteValue]) throws {
    let expected = Int(poutine_sqlite3_bind_parameter_count(statement))
    if params.count != expected {
      throw SQLiteError(code: SQLITE_RANGE, message: "The statement takes \(expected) parameters, \(params.count) given.")
    }
    for (offset, value) in params.enumerated() {
      let index = Int32(offset + 1)
      let code: Int32 = switch value {
      case .null: poutine_sqlite3_bind_null(statement, index)
      case .integer(let number): poutine_sqlite3_bind_int64(statement, index, number)
      case .real(let number): poutine_sqlite3_bind_double(statement, index, number)
      case .text(let text): poutine_sqlite3_bind_text(statement, index, text, -1, Self.transient)
      case .blob(let data):
        data.withUnsafeBytes { bytes in
          poutine_sqlite3_bind_blob(statement, index, bytes.baseAddress, Int32(bytes.count), Self.transient)
        }
      }
      if code != SQLITE_OK { throw SQLiteError(code: code, message: errorMessage(try handle())) }
    }
  }

  private func column(_ statement: OpaquePointer, _ index: Int32) -> SQLiteValue {
    switch poutine_sqlite3_column_type(statement, index) {
    case SQLITE_INTEGER:
      return .integer(poutine_sqlite3_column_int64(statement, index))
    case SQLITE_FLOAT:
      return .real(poutine_sqlite3_column_double(statement, index))
    case SQLITE_TEXT:
      guard let text = poutine_sqlite3_column_text(statement, index) else { return .text("") }
      let count = Int(poutine_sqlite3_column_bytes(statement, index))
      return .text(String(decoding: UnsafeBufferPointer(start: text, count: count), as: UTF8.self))
    case SQLITE_BLOB:
      let count = Int(poutine_sqlite3_column_bytes(statement, index))
      guard count > 0, let bytes = poutine_sqlite3_column_blob(statement, index) else { return .blob(Data()) }
      return .blob(Data(bytes: bytes, count: count))
    default:
      return .null
    }
  }
}

/// A SQLite value as bound and read.
public enum SQLiteValue: Equatable, Sendable {
  case null
  case integer(Int64)
  case real(Double)
  case text(String)
  case blob(Data)

  public var integerValue: Int64? {
    switch self {
    case .integer(let value): value
    case .real(let value): Int64(exactly: value.rounded(.towardZero))
    case .text(let value): Int64(value)
    default: nil
    }
  }

  public var textValue: String? {
    switch self {
    case .text(let value): value
    case .integer(let value): String(value)
    case .real(let value): String(value)
    default: nil
    }
  }
}

public struct SQLiteError: Error, CustomStringConvertible, Equatable, Sendable {
  /// The (extended) SQLite result code.
  public let code: Int32
  public let message: String

  public init(code: Int32, message: String) {
    self.code = code
    self.message = message
  }

  public var description: String { message }

  /// SQLITE_BUSY or SQLITE_LOCKED (any extended form).
  public var isBusy: Bool { code & 0xFF == SQLITE_BUSY || code & 0xFF == SQLITE_LOCKED }
}
