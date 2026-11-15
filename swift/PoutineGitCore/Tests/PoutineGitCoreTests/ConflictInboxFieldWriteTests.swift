import Foundation
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// The conflict inbox applies a field conflict's kept value through the one merge engine
/// (SYNC-2: `MergeEngine.writeConflictField`, shared/contracts/merge/field-writes.json), never
/// by editing TOML lines in Swift: the value keeps its TOML type (STORE-4), a table key lands in
/// its table, a multi-line value is replaced whole, and a Markdown body or frontmatter field is
/// set like any other.
@Suite(.serialized) struct ConflictInboxFieldWriteSuite {
  init() {
    TestJSRuntime.install()
  }

  private struct Fixture {
    let root: URL
    let objectURL: URL
    let copyURL: URL
    let inbox: ConflictInboxManager
    let id: String
    var text: String? { try? String(contentsOf: objectURL, encoding: .utf8) }
  }

  private func fixture(path: String = "task/task_1.toml", object: String, field: String, local: String?, remote: String?) async throws -> Fixture {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("conflict-field-\(UUID().uuidString)", isDirectory: true)
    let objectURL = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: objectURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(object.utf8).write(to: objectURL)
    let copyPath = ".poutine/sync/conflicts/ipad_\(path.replacingOccurrences(of: "/", with: "_"))#\(field).json"
    let copyURL = root.appendingPathComponent(copyPath)
    try FileManager.default.createDirectory(at: copyURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(ConflictRecord(id: "\(path)#\(field)", path: path, objectType: "task", field: field, localValue: local, remoteValue: remote)).write(to: copyURL)
    let inbox = ConflictInboxManager(repoPath: root, fieldWriter: MergeEngine.shared)
    let id = "ipad:\(path)#\(field)"
    try await inbox.add(ConflictInboxEntry(id: id, objectPath: path, objectType: "task", device: "iPad", pendingFields: [field], conflictCopyPath: copyPath))
    return Fixture(root: root, objectURL: objectURL, copyURL: copyURL, inbox: inbox, id: id)
  }

  private let head = "format = \"poutine.task.v1\"\nid = \"task_1\"\nstatus = \"open\"\ntitle = \"T\"\n"

  // MARK: Finding 6 — a kept value keeps its TOML type

  @Test(arguments: [
    ("priority", "5", "priority = 5"),
    ("done", "true", "done = true"),
    // Not a task schema field, so the write appends it (a schema field takes its sorted place).
    ("labels", "[\"a\", \"b\"]", "labels = [\"a\", \"b\"]"),
  ])
  func aValueTheLocalSideLackedKeepsItsType(field: String, remote: String, line: String) async throws {
    let fx = try await fixture(object: head, field: field, local: nil, remote: remote)
    defer { try? FileManager.default.removeItem(at: fx.root) }
    try await fx.inbox.resolve(id: fx.id, decision: .keepRemote)
    #expect(fx.text == head + line + "\n", "\(fx.text ?? "nil")")
  }

  @Test func aLiteralStringAndATableKeepTheirValues() async throws {
    let literal = try await fixture(object: head + "\n[external]\netag = \"e1\"\n", field: "external.etag", local: "\"e1\"", remote: "'C:\\path'")
    defer { try? FileManager.default.removeItem(at: literal.root) }
    try await literal.inbox.resolve(id: literal.id, decision: .keepRemote)
    #expect(literal.text == head + "\n[external]\netag = \"C:\\\\path\"\n", "\(literal.text ?? "nil")")

    let table = try await fixture(object: head, field: "meta", local: nil, remote: "{ a = 1 }")
    defer { try? FileManager.default.removeItem(at: table.root) }
    try await table.inbox.resolve(id: table.id, decision: .keepRemote)
    #expect(table.text == head + "\n[meta]\na = 1\n", "\(table.text ?? "nil")")
  }

  // MARK: Table, multi-line and edited values (moved from PoutineSyncCore with the engine)

  @Test func aTableFieldIsWrittenInsideItsTableAndLeavesASameNamedTopLevelKeyAlone() async throws {
    let fx = try await fixture(object: head + "color = \"top\"\n\n[meta]\ncolor = \"red\"\nsize = \"M\"\n", field: "meta.color", local: "\"red\"", remote: "\"blue\"")
    defer { try? FileManager.default.removeItem(at: fx.root) }
    try await fx.inbox.resolve(id: fx.id, decision: .keepRemote)
    #expect(fx.text == head + "color = \"top\"\n\n[meta]\ncolor = \"blue\"\nsize = \"M\"\n", "\(fx.text ?? "nil")")
    #expect(try await fx.inbox.list().isEmpty)
    #expect(!FileManager.default.fileExists(atPath: fx.copyURL.path))
  }

  @Test func aMultilineValueIsReplacedWhole() async throws {
    let object = head.replacingOccurrences(of: "title = \"T\"\n", with: "title = \"T\"\ndescription = '''\nlocal 1\ntitle = fake\n[fake]'''\n")
    let fx = try await fixture(path: "project/project_1.toml", object: object.replacingOccurrences(of: "poutine.task.v1", with: "poutine.project.v1").replacingOccurrences(of: "task_1", with: "project_1"),
                               field: "description", local: "'''\nlocal 1\ntitle = fake\n[fake]'''", remote: "'''\nremote 1\nremote 2'''")
    defer { try? FileManager.default.removeItem(at: fx.root) }
    try await fx.inbox.resolve(id: fx.id, decision: .keepRemote)
    let text = try #require(fx.text)
    #expect(text.contains("remote 1\nremote 2"), "\(text)")
    #expect(!text.contains("local 1") && !text.contains("[fake]"), "\(text)")
  }

  @Test func anEditedValueIsWrittenAsTheFieldsValue() async throws {
    let fx = try await fixture(object: head, field: "title", local: "\"T\"", remote: "\"remote\"")
    defer { try? FileManager.default.removeItem(at: fx.root) }
    try await fx.inbox.resolve(id: fx.id, decision: .keepLocal, overrideValue: "\"merged\"")
    #expect(fx.text == head.replacingOccurrences(of: "title = \"T\"", with: "title = \"merged\""))
    #expect(try await fx.inbox.list().isEmpty)
  }

  @Test func aTextThatIsNoTomlValueStaysAString() async throws {
    let fx = try await fixture(object: head, field: "title", local: "T", remote: "[Draft] 123 false")
    defer { try? FileManager.default.removeItem(at: fx.root) }
    try await fx.inbox.resolve(id: fx.id, decision: .keepRemote)
    #expect(fx.text?.contains("title = \"[Draft] 123 false\"") == true, "\(fx.text ?? "nil")")
  }

  // MARK: Finding 1 — Markdown

  @Test func aMarkdownBodyAndAFrontmatterFieldAreKept() async throws {
    let note = "+++\nformat = \"poutine.note.v1\"\nid = \"note_1\"\ntitle = \"N\"\n+++\nlocal body\n"
    let body = try await fixture(path: "note/note_1.md", object: note, field: "$body", local: "local body\n", remote: "remote body\n")
    defer { try? FileManager.default.removeItem(at: body.root) }
    try await body.inbox.resolve(id: body.id, decision: .keepRemote)
    #expect(body.text == note.replacingOccurrences(of: "local body", with: "remote body"))

    let title = try await fixture(path: "note/note_1.md", object: note, field: "title", local: "\"N\"", remote: "\"Remote\"")
    defer { try? FileManager.default.removeItem(at: title.root) }
    try await title.inbox.resolve(id: title.id, decision: .keepRemote)
    #expect(title.text == note.replacingOccurrences(of: "title = \"N\"", with: "title = \"Remote\""))
  }

  // MARK: Finding 4 — a stale side is refused

  @Test func keepLocalRefusesAFieldThatChangedAndDoesNotRewriteAFieldThatMatches() async throws {
    let stale = try await fixture(object: head.replacingOccurrences(of: "status = \"open\"", with: "status = \"blocked\""), field: "status", local: "\"open\"", remote: "\"done\"")
    defer { try? FileManager.default.removeItem(at: stale.root) }
    let before = stale.text
    await #expect(throws: ConflictInboxError.self) { try await stale.inbox.resolve(id: stale.id, decision: .keepLocal) }
    #expect(stale.text == before)
    #expect(try await stale.inbox.list().map(\.id) == [stale.id])

    let same = try await fixture(object: head, field: "title", local: "\"T\"", remote: "\"remote\"")
    defer { try? FileManager.default.removeItem(at: same.root) }
    let unchanged = same.text
    try await same.inbox.resolve(id: same.id, decision: .keepLocal)
    #expect(same.text == unchanged)
    #expect(try await same.inbox.list().isEmpty)
  }

  @Test func aFieldThatChangedSinceTheConflictWasRecordedIsNotOverwritten() async throws {
    let fx = try await fixture(object: head.replacingOccurrences(of: "status = \"open\"", with: "status = \"blocked\""), field: "status", local: "\"open\"", remote: "\"done\"")
    defer { try? FileManager.default.removeItem(at: fx.root) }
    let before = fx.text
    await #expect(throws: ConflictInboxError.self) { try await fx.inbox.resolve(id: fx.id, decision: .keepRemote) }
    #expect(fx.text == before)
    #expect(try await fx.inbox.list().map(\.id) == [fx.id])
    #expect(FileManager.default.fileExists(atPath: fx.copyURL.path))
  }
}
