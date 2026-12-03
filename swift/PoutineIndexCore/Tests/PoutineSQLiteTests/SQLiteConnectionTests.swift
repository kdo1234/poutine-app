import Foundation
import PoutineSQLite
import Testing

@Suite struct SQLiteConnectionSuite {
  private func tempFile(_ name: String = "index.sqlite") -> (folder: URL, path: String) {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("sqlite-\(UUID().uuidString)", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return (folder, folder.appendingPathComponent(name).path)
  }

  @Test func bindsAndReadsEveryValueType() throws {
    let conn = try SQLiteConnection(path: ":memory:")
    try conn.exec("CREATE TABLE t (i INTEGER, r REAL, s TEXT, b BLOB, n TEXT)")
    let blob = Data([0, 1, 2, 255])
    try conn.run("INSERT INTO t VALUES (?, ?, ?, ?, ?)", [.integer(42), .real(1.5), .text("héllo ✓"), .blob(blob), .null])
    let rows = try conn.query("SELECT i, r, s, b, n FROM t")
    #expect(rows.columns == ["i", "r", "s", "b", "n"])
    #expect(rows.rows == [[.integer(42), .real(1.5), .text("héllo ✓"), .blob(blob), .null]])
  }

  @Test func trustsNoSchema() throws {
    // SEC-1: a schema object (view, trigger) runs no function with side effects.
    let conn = try SQLiteConnection(path: ":memory:")
    #expect(try conn.query("PRAGMA trusted_schema").rows == [[.integer(0)]])
  }

  @Test func cachesStatementsAndRefusesAScriptInRun() throws {
    let conn = try SQLiteConnection(path: ":memory:")
    try conn.exec("CREATE TABLE t (v INTEGER); CREATE INDEX t_v ON t (v);")
    for value in 0..<20 { try conn.run("INSERT INTO t (v) VALUES (?)", [.integer(Int64(value))]) }
    #expect(try conn.query("SELECT COUNT(*) AS n FROM t").rows == [[.integer(20)]])
    #expect(throws: SQLiteError.self) { try conn.run("SELECT 1; SELECT 2") }
    #expect(throws: SQLiteError.self) { try conn.run("INSERT INTO t (v) VALUES (?)", []) }
    // A trailing semicolon and whitespace is one statement.
    try conn.run("DELETE FROM t WHERE v < ?; \n", [.integer(10)])
    #expect(try conn.query("SELECT COUNT(*) AS n FROM t").rows == [[.integer(10)]])
  }

  @Test func reportsErrorsWithTheirCode() throws {
    let conn = try SQLiteConnection(path: ":memory:")
    do {
      _ = try conn.query("SELECT * FROM missing")
      Issue.record("expected an error")
    } catch let error as SQLiteError {
      #expect(error.message.contains("no such table"))
    }
  }

  @Test func hasFts5WithTheTrigramTokenizer() throws {
    let conn = try SQLiteConnection(path: ":memory:")
    try conn.exec("CREATE VIRTUAL TABLE f USING fts5(body, tokenize='trigram')")
    try conn.run("INSERT INTO f (body) VALUES (?)", [.text("Launch notes for the quarterly review")])
    #expect(try conn.query("SELECT COUNT(*) FROM f WHERE body LIKE '%QUARTER%'").rows == [[.integer(1)]])
  }

  @Test func walReadersSeeCommittedRowsWhileTheWriterHoldsATransaction() throws {
    let (folder, path) = tempFile()
    defer { try? FileManager.default.removeItem(at: folder) }
    let writer = try SQLiteConnection(path: path, options: .init(autoCheckpoint: false))
    try writer.exec("CREATE TABLE t (v INTEGER)")
    try writer.run("INSERT INTO t (v) VALUES (1)")
    let reader = try SQLiteConnection(path: path, options: .init(readOnly: true))
    try writer.exec("BEGIN IMMEDIATE")
    try writer.run("INSERT INTO t (v) VALUES (2)")
    #expect(writer.inTransaction)
    // The reader is not blocked and sees the last committed state.
    #expect(try reader.query("SELECT COUNT(*) FROM t").rows == [[.integer(1)]])
    try writer.exec("COMMIT")
    #expect(try reader.query("SELECT COUNT(*) FROM t").rows == [[.integer(2)]])
    #expect(try writer.query("PRAGMA journal_mode").rows == [[.text("wal")]])
    #expect(try writer.query("PRAGMA wal_autocheckpoint").rows == [[.integer(0)]])
    // PV11: deleted rows are zeroed, so a deleted note's text does not linger in free pages.
    #expect(try writer.query("PRAGMA secure_delete").rows == [[.integer(1)]])
  }

  @Test func truncateCheckpointEmptiesTheWalUnlessAReaderHoldsASnapshot() throws {
    let (folder, path) = tempFile()
    defer { try? FileManager.default.removeItem(at: folder) }
    // No busy wait: a TRUNCATE blocked by a reader answers busy at once.
    let writer = try SQLiteConnection(path: path, options: .init(busyTimeoutMs: 0, autoCheckpoint: false))
    try writer.exec("CREATE TABLE t (v TEXT)")
    for value in 0..<200 { try writer.run("INSERT INTO t (v) VALUES (?)", [.text(String(repeating: "x", count: 500) + String(value))]) }
    let passive = try writer.checkpoint(.passive)
    #expect(passive.log > 0)
    let reader = try SQLiteConnection(path: path, options: .init(readOnly: true, busyTimeoutMs: 0))
    try reader.exec("BEGIN DEFERRED")
    _ = try reader.query("SELECT COUNT(*) FROM t")
    try writer.run("INSERT INTO t (v) VALUES ('more')")
    let busy = try writer.checkpoint(.truncate)
    #expect(busy.busy)
    try reader.exec("COMMIT")
    let truncated = try writer.checkpoint(.truncate)
    #expect(!truncated.busy)
    #expect(truncated.log == 0)
    let walSize = (try? FileManager.default.attributesOfItem(atPath: path + "-wal")[.size] as? Int) ?? -1
    #expect(walSize == 0)
  }

  @Test func readOnlyConnectionRefusesWrites() throws {
    let (folder, path) = tempFile()
    defer { try? FileManager.default.removeItem(at: folder) }
    let writer = try SQLiteConnection(path: path)
    try writer.exec("CREATE TABLE t (v INTEGER)")
    let reader = try SQLiteConnection(path: path, options: .init(readOnly: true))
    #expect(throws: SQLiteError.self) { try reader.run("INSERT INTO t (v) VALUES (1)") }
    reader.close()
    #expect(!reader.isOpen)
    #expect(throws: SQLiteError.self) { try reader.query("SELECT 1") }
  }

  /// The one pin of the vendored SQLite (Sources/CSQLite/sqlite-version.json): Electron's
  /// node:sqlite version and the compile options its build reports.
  private struct Pin: Decodable {
    var version: String
    var sourceId: String
    var compileOptions: [String]

    static func load() throws -> Pin {
      let url = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Sources/CSQLite/sqlite-version.json")
      return try JSONDecoder().decode(Pin.self, from: Data(contentsOf: url))
    }
  }

  @Test func runsTheVendoredSqliteOfElectronsNodeSqlite() throws {
    let pin = try Pin.load()
    #expect(SQLiteConnection.sourceID == pin.sourceId)
    #expect(SQLiteConnection.headerSourceID == pin.sourceId)
    #expect(SQLiteConnection.libraryVersion == pin.version)
    let conn = try SQLiteConnection(path: ":memory:")
    #expect(try conn.query("SELECT sqlite_source_id(), sqlite_version()").rows == [[.text(pin.sourceId), .text(pin.version)]])
    // The build options node:sqlite reports, but the compiler's name.
    let options = try conn.query("PRAGMA compile_options").rows.compactMap { $0.first?.textValue }
    // The threading primitive is the system's own: Windows locks are not pthreads.
    #if os(Windows)
    let expected = pin.compileOptions.map { $0 == "MUTEX_PTHREADS" ? "MUTEX_W32" : $0 }
    #else
    let expected = pin.compileOptions
    #endif
    #expect(options.filter { !$0.hasPrefix("COMPILER=") }.sorted() == expected.sorted())
  }

  /// Each connection is configured as node:sqlite's `DatabaseSync` is by default (the same
  /// probes answer the same on Electron's node:sqlite).
  @Test func configuresEachConnectionAsNodeSqliteDoes() throws {
    let conn = try SQLiteConnection(path: ":memory:")
    #expect(try conn.query("PRAGMA foreign_keys").rows == [[.integer(1)]])
    try conn.exec("CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (parent INTEGER REFERENCES parent (id))")
    #expect(throws: SQLiteError.self) { try conn.run("INSERT INTO child (parent) VALUES (7)") }
    // Double-quoted strings are identifiers only.
    do {
      _ = try conn.query("SELECT \"nocol\"")
      Issue.record("a double-quoted string literal was accepted")
    } catch let error as SQLiteError {
      #expect(error.message.contains("no such column"))
    }
    // Defensive: the schema cannot be written through writable_schema.
    try conn.exec("PRAGMA writable_schema = 1")
    #expect(throws: SQLiteError.self) { try conn.exec("UPDATE sqlite_schema SET sql = 'x' WHERE name = 'parent'") }
    // Extension loading is compiled in and disabled.
    do {
      _ = try conn.query("SELECT load_extension('missing')")
      Issue.record("load_extension ran")
    } catch let error as SQLiteError {
      #expect(error.message.contains("not authorized"))
    }
    // Features of Electron's build the system SQLite lacks.
    #expect(try conn.query("SELECT median(v) FROM (SELECT 1 AS v UNION ALL SELECT 5 UNION ALL SELECT 9)").rows == [[.real(5)]])
    #expect(try conn.query("SELECT floor(2.5)").rows == [[.real(2)]])
  }
}
