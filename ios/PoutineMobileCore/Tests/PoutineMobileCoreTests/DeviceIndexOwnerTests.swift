import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore
import PoutineGitCore
import PoutineSQLite
import PoutineSyncCore

// READ-6, STORE-11, APP-5: the iOS device index has one per-process owner that indexes from the
// write queues' events and commits, sync reports and the vault-open catch-up — with no web view.

private let driver = BundledLibGit2RepositoryDriver()

private final class HeardReadErrors: Sendable {
  private struct State {
    var events: [VaultReadErrorsEvent] = []
  }
  private let state = Mutex(State())
  func add(_ event: VaultReadErrorsEvent) { state.withLock { s in s.events.append(event) } }
  func all() -> [VaultReadErrorsEvent] { state.withLock { s in s.events } }
}

/// The priority each commit step ran at, by the commit it was for.
private final class HeardPriorities: Sendable {
  private struct State {
    var heard: [(head: String, priority: TaskPriority)] = []
  }
  private let state = Mutex(State())
  func add(_ head: String, _ priority: TaskPriority) { state.withLock { s in s.heard.append((head, priority)) } }
  var count: Int { state.withLock { s in s.heard.count } }
  var all: [TaskPriority] { state.withLock { s in s.heard.map(\.priority) } }
  func priority(of head: String) -> TaskPriority? { state.withLock { s in s.heard.first { $0.head == head }?.priority } }
}

/// Holds the first task `DeviceIndexOwner.track` starts until it has ended, before `track`
/// stores it (the calling thread waits: call `track` off the cooperative pool).
private final class EndBeforeStore: Sendable {
  private struct State {
    var used = false
  }
  private let state = Mutex(State())
  func hold(_ task: Task<Void, Never>) {
    guard state.withLock({ s -> Bool in defer { s.used = true }; return !s.used }) else { return }
    let ended = DispatchSemaphore(value: 0)
    Task.detached { await task.value; ended.signal() }
    ended.wait()
  }
}

private func task(_ id: String, _ name: String, status: String = "open") -> String {
  """
  format = "poutine.task.v1"
  id = "\(id)"
  createdAt = 2026-06-27T10:00:00.000Z
  updatedAt = 2026-10-01T08:00:00.000Z
  pinned = false
  archived = false
  name = "\(name)"
  sequence = 0
  status = "\(status)"
  assignees = []
  urgent = false
  sourceQuoteText = ""
  recurrence = ""

  """
}

/// Whether the fixture's vault is mounted in the app (the owner's `isVaultRoot`).
private final class Mounted: Sendable {
  private struct State {
    var mounted = true
    var clients: Set<String>?
  }
  private let state = Mutex(State())
  var isMounted: Bool { state.withLock { s in s.mounted } }
  func unmount() { state.withLock { s in s.mounted = false } }
  /// The web views that mounted it (nil: every web view, as for the primary vault).
  func mountedOnly(by clients: Set<String>) { state.withLock { s in s.clients = clients } }
  func isMounted(for client: String) -> Bool { state.withLock { s in s.mounted && (s.clients?.contains(client) ?? true) } }
}

/// A bootstrapped vault (its own repository) with a stamped id, and an owner over a temporary
/// index folder that indexes only it.
private struct Fixture {
  let folder: URL
  let root: URL
  let vault: MobileMountedVault
  let owner: DeviceIndexOwner
  let mounted: Mounted

  /// `stamped: false` leaves the vault's settings without its id (a first launch) from the
  /// start, before any queue event can open it.
  static func make(
    _ vaultId: String,
    stamped: Bool = true,
    changesSince: (@Sendable (String, String?) async throws -> DeviceIndexOwnerEnvironment.ChangesSince)? = nil,
    commitChanges: (@Sendable (String, String, String) async throws -> DeviceIndexOwnerEnvironment.CommitChanges)? = nil,
    observe: Bool = true
  ) async throws -> Fixture {
    let base = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-index-owner-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    let folder = URL(fileURLWithPath: DeviceIndexOwner.canonical(base.path), isDirectory: true)
    let root = folder.appendingPathComponent("vault", isDirectory: true)
    let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: vaultId, deviceId: "ipad_owner_test", deviceName: "iPad")
    _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: vaultId, deviceId: "ipad_owner_test")
    let stamp = stamped ? "vaultId: \(vaultId)\ncreatedAt: \"2026-09-01T00:00:00.000Z\"\n" : ""
    try "format: poutine.settings.v1\n\(stamp)name: Test\nsystemPrompt: \"\"\n"
      .write(to: root.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    let rootPath = DeviceIndexOwner.canonical(root.path)
    let mounted = Mounted()
    let owner = DeviceIndexOwner(environment: DeviceIndexOwnerEnvironment(
      engine: .init(folder: folder.appendingPathComponent("index"), runtime: PoutineMobileJSRuntime.factory, rebuildChunkSize: 2),
      isVaultRoot: { $0 == rootPath && mounted.isMounted },
      isClientVaultRoot: { client, root in root == rootPath && mounted.isMounted(for: client) },
      changesSince: changesSince ?? DeviceIndexOwnerEnvironment.gitChangesSince,
      commitChanges: commitChanges ?? DeviceIndexOwnerEnvironment.gitCommitChanges
    ))
    if observe { owner.observeWriteQueues() }
    return Fixture(folder: folder, root: URL(fileURLWithPath: rootPath, isDirectory: true), vault: vault, owner: owner, mounted: mounted)
  }

  var rootPath: String { root.path }
  var queue: VaultWriteQueue { VaultWriteQueue.forVault(root) }

  /// A commit job of the vault's queue that reports its commit (as MobileVaultCommits does).
  func commit() async throws {
    try await queue.commit {
      try await queue.reportingCommit(head: { try? await driver.refs(repoPath: root, names: ["main"])["main"] }) {
        try await vault.repository.commitLocalChanges(deviceId: "ipad_owner_test")
      }
    }
  }

  func head() async throws -> String? {
    try await driver.refs(repoPath: root, names: ["main"])["main"]
  }

  func read(_ op: String, _ args: [String: Any], vaultId: String, client: String = "scene-1") async -> [String: Any] {
    await read(op, args, scopeJson: "\"\(vaultId)\"", client: client)
  }

  func read(_ op: String, _ args: [String: Any], scopeJson: String, client: String = "scene-1") async -> [String: Any] {
    let argsJson = String(decoding: (try? JSONSerialization.data(withJSONObject: args)) ?? Data("{}".utf8), as: UTF8.self)
    let text = await owner.read(client: client, id: 1, op: op, argsJson: argsJson, scopeJson: scopeJson, supersedes: nil)
    return (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) ?? [:]
  }

  func taskIds(_ vaultId: String) async -> [String]? {
    let answer = await read("listRows", ["input": ["kind": "task", "page": ["limit": 100, "offset": 0]]], vaultId: vaultId)
    guard answer["ok"] as? Bool == true, let value = answer["value"] as? [String: Any] else { return nil }
    let rows = value["rows"] as? [[String: Any]] ?? (value["rows"] as? [String: Any]).map(Self.unpackedRows) ?? []
    return rows.compactMap { $0["id"] as? String }.sorted()
  }

  private static func unpackedRows(_ packed: [String: Any]) -> [[String: Any]] {
    guard let columns = packed["columns"] as? [String], let rows = packed["rows"] as? [[Any]] else { return [] }
    return rows.map { Dictionary(uniqueKeysWithValues: zip(columns, $0)) }
  }

  func indexedCommit(_ vaultId: String) async -> String? {
    (await read("indexedVaultCommit", [:], vaultId: vaultId))["value"] as? String
  }

  func remove() {
    try? FileManager.default.removeItem(at: folder)
  }
}

private final class Received: Sendable {
  private struct State {
    var events: [IndexChangedEvent] = []
  }
  private let state = Mutex(State())
  func add(_ event: IndexChangedEvent) { state.withLock { s in s.events.append(event) } }
  var all: [IndexChangedEvent] { state.withLock { s in s.events } }
}

/// True on the first `take()` only.
private final class FromLog: Sendable {
  private let state = Mutex<[String]>([])
  func append(_ from: String) { state.withLock { $0.append(from) } }
  var all: [String] { state.withLock { $0 } }
}

private final class FailFirst: Sendable {
  private struct State {
    var taken = false
  }
  private let state = Mutex(State())
  func take() -> Bool { state.withLock { s in defer { s.taken = true }; return !s.taken } }
  var taken: Bool { state.withLock { $0.taken } }
  func markTaken() { state.withLock { $0.taken = true } }
}

/// `fire` is true once, and only after `arm` (the catch-up that follows a sync report).
private final class FixtureBox: @unchecked Sendable {
  var fixture: Fixture?
}

private final class Once: Sendable {
  private struct State {
    var armed = false
    var fired = false
  }
  private let state = Mutex(State())
  func arm() { state.withLock { s in s.armed = true } }
  func fire() -> Bool {
    state.withLock { s in
      guard s.armed, !s.fired else { return false }
      s.fired = true
      return true
    }
  }
}

@Suite(.serialized) struct DeviceIndexOwnerSuite {
  @Test func servesAWebViewOnlyTheVaultsTheAppHasMounted() async throws {
    let fixture = try await Fixture.make("vault_owner_bound")
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_bound.toml", text: task("task_bound", "Mine"), source: .localNative)
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.taskIds("vault_owner_bound") == ["task_bound"])
    let page: [String: Any] = ["input": ["kind": "task", "page": ["limit": 5, "offset": 0]]]
    // The attack: a read whose scope names a vault the app has not mounted, alone or beside its own.
    for scope in ["\"vault_never_mounted\"", "[\"vault_owner_bound\",\"vault_never_mounted\"]"] {
      let refused = await fixture.read("listRows", page, scopeJson: scope)
      #expect(refused["ok"] as? Bool == false)
      #expect((refused["reason"] as? String) == "unavailable")
    }
    let console = await fixture.read("sqlConsole", ["sql": "select id from task"], vaultId: "vault_owner_bound")
    #expect(console["ok"] as? Bool == true)
    // A store write (vectors, usage) only for a mounted vault: the attack names another one.
    try await fixture.owner.store(client: "scene-1", commandJson: #"{"kind":"embeddings-clear","vaultId":"vault_owner_bound"}"#)
    await #expect(throws: (any Error).self) {
      try await fixture.owner.store(client: "scene-1", commandJson: #"{"kind":"embeddings-clear","vaultId":"vault_never_mounted"}"#)
    }
    // Unmounted: its rows stay in the index but no web view reads them.
    fixture.mounted.unmount()
    let unmounted = await fixture.read("listRows", page, vaultId: "vault_owner_bound")
    #expect((unmounted["reason"] as? String) == "unavailable")
  }

  /// SEC-1 per web view: a vault one iPad window mounted answers that window, never another
  /// window's web view that did not mount it (reads and store writes alike).
  @Test func servesAWebViewOnlyTheVaultsThatWebViewMounted() async throws {
    let fixture = try await Fixture.make("vault_owner_window")
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_window.toml", text: task("task_window", "Mine"), source: .localNative)
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    fixture.mounted.mountedOnly(by: ["scene-1"])
    let page: [String: Any] = ["input": ["kind": "task", "page": ["limit": 5, "offset": 0]]]
    let mine = await fixture.read("listRows", page, vaultId: "vault_owner_window", client: "scene-1")
    #expect(mine["ok"] as? Bool == true)
    let other = await fixture.read("listRows", page, vaultId: "vault_owner_window", client: "scene-2")
    #expect((other["reason"] as? String) == "unavailable")
    await #expect(throws: (any Error).self) {
      try await fixture.owner.store(client: "scene-2", commandJson: #"{"kind":"embeddings-clear","vaultId":"vault_owner_window"}"#)
    }
  }

  // A vault the device no longer knows (its folder grant revoked, or removed from the vault
  // registry) loses its rows; a mere unmount (above) keeps them.
  @Test func forgetsAVaultTheDeviceNoLongerKnowsAndItAnswersNoRead() async throws {
    let fixture = try await Fixture.make("vault_owner_forget")
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_forget.toml", text: task("task_forget", "Forget me"), source: .localNative)
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.taskIds("vault_owner_forget") == ["task_forget"])

    fixture.mounted.unmount()
    #expect(await fixture.owner.forgetVault(root: fixture.rootPath) == ["vault_owner_forget"])
    let stats = await (try fixture.owner.service()).stats()
    #expect(!stats.vaults.contains { $0.vaultId == "vault_owner_forget" }, "the forgotten vault's rows stayed")
    let page: [String: Any] = ["input": ["kind": "task", "page": ["limit": 5, "offset": 0]]]
    let answer = await fixture.read("listRows", page, vaultId: "vault_owner_forget")
    #expect((answer["reason"] as? String) == "unavailable")
    #expect(await fixture.owner.forgetVault(root: fixture.rootPath) == [])
  }

  @Test func reportsTheFilesItCouldNotReadUntilABatchReadsThemAgain() async throws {
    let fixture = try await Fixture.make("vault_owner_errors")
    defer { fixture.remove() }
    let heard = HeardReadErrors()
    let subscription = fixture.owner.readErrorEvents.subscribe { heard.add($0) }
    defer { fixture.owner.readErrorEvents.unsubscribe(subscription) }
    try await fixture.queue.write("task/task_broken01.toml", text: "format = \"poutine.task.v1\"\nname = \n", source: .localNative)
    guard case .ready(let vaultId, let errors) = await fixture.owner.vaultReady(root: fixture.rootPath) else {
      Issue.record("the vault did not open")
      return
    }
    #expect(vaultId == "vault_owner_errors")
    #expect(errors.map(\.path) == ["task/task_broken01.toml"])

    // Fixed through the queue: the batch reads it again and the error is gone.
    try await fixture.queue.write("task/task_broken01.toml", text: task("task_broken01", "Fixed"), source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.owner.vaultReady(root: fixture.rootPath) == .ready(vaultId: "vault_owner_errors", readErrors: []))
    #expect(await fixture.taskIds("vault_owner_errors") == ["task_broken01"])
    // SE4: the window hears both the error and its clearing as they happen, not only at boot.
    let events = heard.all()
    #expect(events.first?.errors.map(\.path) == ["task/task_broken01.toml"])
    #expect(events.last?.errors.isEmpty == true)
    #expect(events.last?.readPaths == ["task/task_broken01.toml"])
  }

  @Test func anExplicitRebuildOfAVaultNotYetOpenBuildsItOnce() async throws {
    let fixture = try await Fixture.make("vault_owner_rebuild_once")
    defer { fixture.remove() }
    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try task("task_once", "Once").write(to: fixture.root.appendingPathComponent("task/task_once.toml"), atomically: true, encoding: .utf8)
    let before = try await fixture.owner.service().stats()
    #expect(before.rebuilds == 0)
    // Opening the vault (no recorded commit) is its full build; the rebuild must not read every file again.
    let indexed = await fixture.owner.rebuild(root: fixture.rootPath)
    #expect(indexed?.vaultId == "vault_owner_rebuild_once")
    #expect(try await fixture.owner.service().stats().rebuilds == 1)
    #expect(await fixture.taskIds("vault_owner_rebuild_once") == ["task_once"])
    // Once the vault is open, an explicit rebuild does rebuild.
    _ = await fixture.owner.rebuild(root: fixture.rootPath)
    #expect(try await fixture.owner.service().stats().rebuilds == 2)
  }

  @Test func aFirstLaunchIsOneFullBuildTheStampReKeysIt() async throws {
    // An unstamped vault (a first launch): the owner indexes it under the folder's path id.
    // Unstamped from the start: the queue write below may open the vault at once (a loaded
    // machine let it read a stamp the test removed only afterwards).
    let fixture = try await Fixture.make("vault_owner_stamped", stamped: false)
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_s1.toml", text: task("task_s1", "Before the stamp"), source: .localNative)
    try await fixture.commit()
    guard case .ready(let pathId, _) = await fixture.owner.vaultReady(root: fixture.rootPath) else {
      Issue.record("the unstamped vault did not open")
      return
    }
    #expect(pathId != "vault_owner_stamped")
    #expect(await fixture.taskIds(pathId) == ["task_s1"])
    #expect(try await fixture.owner.service().stats().rebuilds == 1)

    // The web layer stamps its durable id through the queue: the owner re-keys the rows to it
    // and catches up from the recorded commit; no second full build.
    try await fixture.queue.write("settings/settings.yaml", text: "format: poutine.settings.v1\nvaultId: vault_owner_stamped\ncreatedAt: \"2026-09-01T00:00:00.000Z\"\nname: Test\nsystemPrompt: \"\"\n", source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.owner.vaultReady(root: fixture.rootPath) == .ready(vaultId: "vault_owner_stamped", readErrors: []))
    #expect(await fixture.taskIds("vault_owner_stamped") == ["task_s1"])
    #expect(await fixture.taskIds(pathId) == nil)
    let stats = try await fixture.owner.service().stats()
    #expect(stats.rebuilds == 1)
    #expect(stats.vaults.map(\.vaultId) == ["vault_owner_stamped"])
  }

  @Test func opensAVaultWithNoRecordedCommitByRebuildingAndRecordsHead() async throws {
    let fixture = try await Fixture.make("vault_owner_open")
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_a.toml", text: task("task_a", "Alpha"), source: .localNative)
    try await fixture.commit()
    let head = try await fixture.head()

    #expect(await fixture.owner.vaultReady(root: fixture.rootPath) == .ready(vaultId: "vault_owner_open", readErrors: []))
    #expect(await fixture.taskIds("vault_owner_open") == ["task_a"])
    #expect(await fixture.indexedCommit("vault_owner_open") == head)
    let stats = await (try fixture.owner.service()).stats()
    #expect(stats.vaults.map(\.vaultId) == ["vault_owner_open"])
  }

  /// PL-5, READ-6: a write-queue save and delete reach the bundled writer through observeWriteQueues,
  /// so the `file_links` rows follow with no rebuild (the same table the desktop keeps).
  @Test func aQueueSaveAndDeleteKeepTheFileLinksRowsOfANote() async throws {
    let fixture = try await Fixture.make("vault_owner_links")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    func linkRows() throws -> [String] {
      let files = try FileManager.default.contentsOfDirectory(atPath: fixture.folder.appendingPathComponent("index").path)
      let name = try #require(files.first { $0.hasPrefix("index-v") && $0.hasSuffix(".sqlite") })
      let conn = try SQLiteConnection(path: fixture.folder.appendingPathComponent("index/\(name)").path, options: .init(readOnly: true))
      defer { conn.close() }
      let result = try conn.query("SELECT to_path FROM file_links WHERE vault_id = ? AND from_id = ? ORDER BY to_path", [.text("vault_owner_links"), .text("note_links")])
      return result.rows.compactMap { row in if case .text(let path) = row[0] { path } else { nil } }
    }
    let note = "+++\nformat = \"poutine.note.v1\"\nid = \"note_links\"\ncreatedAt = 2026-06-27T10:00:00.000Z\nupdatedAt = 2026-10-02T08:00:00.000Z\npinned = false\narchived = false\nsequence = 0\n+++\nSee ![p](../Assets/Img.PNG) and [d](../Docs/Plan.md)\n"
    #expect(try linkRows().isEmpty)
    try await fixture.queue.write("note/note_links.md", text: note, source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(try linkRows() == ["assets/img.png", "docs/plan.md"])
    try await fixture.queue.delete("note/note_links.md", source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(try linkRows().isEmpty)
  }

  @Test func indexesQueueWritesAndRecordsTheCommitThatHoldsThem() async throws {
    let fixture = try await Fixture.make("vault_owner_queue")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let sceneA = Received()
    let sceneB = Received()
    // Two scenes' bridges: both hear every batch (APP-5).
    let first = fixture.owner.events.subscribe { sceneA.add($0) }
    let second = fixture.owner.events.subscribe { sceneB.add($0) }
    defer {
      fixture.owner.events.unsubscribe(first)
      fixture.owner.events.unsubscribe(second)
    }

    try await fixture.queue.write("task/task_q1.toml", text: task("task_q1", "Queued one"), source: .localNative)
    try await fixture.queue.write("task/task_q2.toml", text: task("task_q2", "Queued two"), source: .external)
    let indexed = try #require(await fixture.owner.indexed(root: fixture.rootPath))
    #expect(indexed.vaultId == "vault_owner_queue")
    #expect(await fixture.taskIds("vault_owner_queue") == ["task_q1", "task_q2"])
    #expect(sceneA.all.flatMap(\.changed).contains(IndexChangedObject(kind: "task", id: "task_q1")))
    #expect(sceneA.all == sceneB.all)

    let before = await fixture.indexedCommit("vault_owner_queue")
    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    // Recorded: the commit's parent is the commit the vault was indexed up to.
    #expect(before != nil)
    #expect(await fixture.indexedCommit("vault_owner_queue") == head)
    // The commit's batch read nothing new: the save's batch stays the vault's last change, so a
    // scene waiting for its save still waits for that version (read-your-writes).
    #expect(await fixture.owner.indexed(root: fixture.rootPath) == indexed)

    try await fixture.queue.delete("task/task_q1.toml", source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.taskIds("vault_owner_queue") == ["task_q2"])
    // Each path was forwarded once per write: one indexing pass for both scenes.
    #expect(fixture.owner.forwardedPathCounts["vault_owner_queue"]?["task/task_q2.toml"] == 1)
  }

  /// A save commit stages the whole dirty tree (STORE-11): a file no queue job wrote (crash
  /// residue, a bootstrap rewrite) is in it, so the owner reads it before it records the commit.
  /// The queue's own write is read once, by its batch: every iOS write is reported, so the
  /// commit reads only what no batch read (S21c).
  @Test func readsWhatASaveCommitTookBeyondTheQueuesWritesBeforeRecordingIt() async throws {
    let fixture = try await Fixture.make("vault_owner_commit_diff")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let built = try await fixture.owner.service().stats()

    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try task("task_residue", "Never reported").write(to: fixture.root.appendingPathComponent("task/task_residue.toml"), atomically: true, encoding: .utf8)
    try await fixture.queue.write("task/task_saved.toml", text: task("task_saved", "Saved"), source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    #expect(await fixture.taskIds("vault_owner_commit_diff") == ["task_saved"])

    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.taskIds("vault_owner_commit_diff") == ["task_residue", "task_saved"])
    #expect(await fixture.indexedCommit("vault_owner_commit_diff") == head)
    let stats = try await fixture.owner.service().stats()
    // The queue's batch reads the save; the commit's batch reads only the residue.
    #expect(stats.writeBatches - built.writeBatches == 2)
    #expect(stats.rebuilds == built.rebuilds)
    #expect(stats.indexedPaths["vault_owner_commit_diff"]?["task/task_saved.toml"] == 1)
    #expect(stats.indexedPaths["vault_owner_commit_diff"]?["task/task_residue.toml"] == 1)

    // A later save is read by its queue batch alone: its commit is recorded with no batch.
    try await fixture.queue.write("task/task_saved.toml", text: task("task_saved", "Saved again"), source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    try await fixture.commit()
    let next = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_commit_diff") == next)
    let after = try await fixture.owner.service().stats()
    #expect(after.writeBatches - stats.writeBatches == 1)
    #expect(after.indexedPaths["vault_owner_commit_diff"]?["task/task_saved.toml"] == 2)
  }

  /// A commit libgit2 can't diff is not recorded; the next commit catches up from the recorded one.
  @Test func recordsNoCommitItCouldNotDiffAndCatchesUpFromTheRecordedOneNext() async throws {
    let failures = FailFirst()
    let fixture = try await Fixture.make("vault_owner_commit_fail", commitChanges: { root, from, head in
      if failures.take() { return .init(changes: nil, pending: []) }
      return try await DeviceIndexOwnerEnvironment.gitCommitChanges(root, from, head)
    })
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let recorded = await fixture.indexedCommit("vault_owner_commit_fail")

    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try task("task_first", "First residue").write(to: fixture.root.appendingPathComponent("task/task_first.toml"), atomically: true, encoding: .utf8)
    try await fixture.commit()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_commit_fail") == recorded)
    #expect(await fixture.taskIds("vault_owner_commit_fail") == [])

    try task("task_second", "Second residue").write(to: fixture.root.appendingPathComponent("task/task_second.toml"), atomically: true, encoding: .utf8)
    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_commit_fail") == head)
    #expect(await fixture.taskIds("vault_owner_commit_fail") == ["task_first", "task_second"])
  }

  /// An index built before the vault had a commit knows no build commit: the first commit reads
  /// the vault in full once (recording HEAD), and the next change set diffs from it.
  @Test func aFirstCommitOfAVaultBuiltWithNoCommitRebuildsOnceAndTheNextDiffsFromIt() async throws {
    let diffedFrom = FromLog()
    let unbornCatchUps = FromLog()
    let born = FailFirst()
    let fixture = try await Fixture.make("vault_owner_first_commit", changesSince: { root, since in
      if since == nil { unbornCatchUps.append("") }
      if !born.taken { return .init(head: nil, changes: nil) }
      return try await DeviceIndexOwnerEnvironment.gitChangesSince(root, since)
    }, commitChanges: { root, from, head in
      diffedFrom.append(from)
      return try await DeviceIndexOwnerEnvironment.gitCommitChanges(root, from, head)
    })
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    #expect(await fixture.indexedCommit("vault_owner_first_commit") == nil)
    let atOpen = unbornCatchUps.all.count

    born.markTaken()
    try await fixture.queue.write("task/task_first.toml", text: task("task_first", "First"), source: .localNative)
    try await fixture.commit()
    let first = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_first_commit") == first)
    #expect(unbornCatchUps.all.count == atOpen + 1, "read in full once")

    try await fixture.queue.write("task/task_second.toml", text: task("task_second", "Second"), source: .localNative)
    try await fixture.commit()
    let second = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_first_commit") == second)
    #expect(unbornCatchUps.all.count == atOpen + 1)
    #expect(diffedFrom.all == [first])
    #expect(await fixture.taskIds("vault_owner_first_commit") == ["task_first", "task_second"])
  }

  /// An index built at commit A records A: a change made outside the app and committed as B is
  /// read from the diff when B is reported, with no full rebuild.
  @Test func aCommitAfterABuildAtACommitIndexesWhatChangedBetweenWithoutARebuild() async throws {
    let unrecordedCatchUps = FromLog()
    let fixture = try await Fixture.make("vault_owner_build_commit", changesSince: { root, since in
      if since == nil { unrecordedCatchUps.append("") }
      return try await DeviceIndexOwnerEnvironment.gitChangesSince(root, since)
    })
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_a.toml", text: task("task_a", "A"), source: .localNative)
    try await fixture.commit()
    let a = try await fixture.head()
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    #expect(await fixture.indexedCommit("vault_owner_build_commit") == a)
    let built = unrecordedCatchUps.all.count

    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try task("task_external", "External").write(to: fixture.root.appendingPathComponent("task/task_external.toml"), atomically: true, encoding: .utf8)
    try await fixture.commit()
    let b = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_build_commit") == b)
    #expect(await fixture.taskIds("vault_owner_build_commit") == ["task_a", "task_external"])
    #expect(unrecordedCatchUps.all.count == built)
  }

  /// A process killed between a sync's move of main and its checkout left a PendingCheckout
  /// record: the vault-open step finishes it under the sync write lock and returns the event that
  /// makes the windows read the conflict inbox again; a vault with nothing pending returns none.
  @Test func aVaultOpenFinishesAnInterruptedCheckoutAndTellsTheWindows() async throws {
    let fixture = try await Fixture.make("vault_owner_interrupted")
    defer { fixture.remove() }
    #expect(try await InterruptedCheckoutAtOpen.finish(repository: fixture.vault.repository, root: fixture.root) == nil)

    try await fixture.queue.write("notes/x.txt", text: "one\n", source: .localNative)
    try await fixture.commit()
    let from = try #require(try await fixture.head())
    try await fixture.queue.write("notes/x.txt", text: "two\n", source: .localNative)
    try await fixture.commit()
    let to = try #require(try await fixture.head())
    let file = fixture.root.appendingPathComponent("notes/x.txt")
    try "one\n".write(to: file, atomically: true, encoding: .utf8)
    let record = fixture.root.appendingPathComponent(".poutine/sync/checkout-pending.json")
    try FileManager.default.createDirectory(at: record.deletingLastPathComponent(), withIntermediateDirectories: true)
    let pending: [String: Any] = ["branch": "main", "from": from, "to": to, "paths": ["notes/x.txt"]]
    try JSONSerialization.data(withJSONObject: pending).write(to: record)
    #expect(FileManager.default.fileExists(atPath: record.path))

    let resolution = try #require(try await InterruptedCheckoutAtOpen.finish(repository: fixture.vault.repository, root: fixture.root))

    #expect(resolution.events.map(\.id) == [InterruptedCheckoutAtOpen.refreshEventId])
    #expect(try String(contentsOf: file, encoding: .utf8) == "two\n")
    #expect(!FileManager.default.fileExists(atPath: record.path))
  }

  /// Thousands of a vault's steps queued behind each other, then waited on from a higher
  /// priority (the main actor's `idle()`): the wait escalates nothing through a chain of tasks
  /// (a chain of thousands of tasks overflowed the stack there, seeding 2000 tasks on the iPad).
  @Test func waitsOnAThousandsDeepBacklogOfOneVaultFromAHigherPriority() async throws {
    // The commits are made up: their diff answers at once (nothing to record).
    let fixture = try await Fixture.make("vault_owner_backlog", commitChanges: { _, _, _ in .init(changes: nil, pending: []) })
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let owner = fixture.owner
    let root = fixture.rootPath
    await Task(priority: .background) {
      for index in 0..<3_000 { owner.queueCommitted(root: root, parent: nil, head: String(format: "%040d", index)) }
    }.value
    await Task(priority: .userInitiated) { await owner.idle() }.value
    // Every step ran: the vault still answers, and nothing is left queued behind the backlog.
    #expect(await owner.indexed(root: root)?.vaultId == "vault_owner_backlog")
    #expect(await fixture.taskIds("vault_owner_backlog") == [])
    // Every step ran by the time `idle()` returned, in linear work: no more elements moved than
    // steps taken.
    let work = owner.chainWork
    #expect(work.popped >= 3_000)
    #expect(work.moved <= work.popped)
  }

  /// A queue observer's task that ends before `track` stores it leaves nothing in `observed`, so
  /// `idle()` never meets an ended task it still lists (it stopped there, returning before the
  /// observers' later steps had run) and returns only after every observed step ran.
  @Test func idleWaitsForEveryObservedStepWhenATrackedTaskEndsBeforeItIsStored() async throws {
    let heard = HeardPriorities()
    let fixture = try await Fixture.make("vault_owner_track", commitChanges: { _, _, head in
      heard.add(head, Task.currentPriority)
      return .init(changes: nil, pending: [])
    })
    defer { fixture.remove() }
    let owner = fixture.owner
    let root = fixture.rootPath
    _ = await owner.vaultReady(root: root)
    let endBeforeStore = EndBeforeStore()
    owner.setTrackStartedHook { endBeforeStore.hold($0) }
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      DispatchQueue.global().async {
        owner.queueCommitted(root: root, parent: nil, head: String(format: "%040d", 0))
        done.resume()
      }
    }
    owner.setTrackStartedHook(nil)
    #expect(heard.count == 1)
    #expect(owner.observedCount == 0)
    for index in 1...50 { owner.queueCommitted(root: root, parent: nil, head: String(format: "%040d", index)) }
    await owner.idle()
    #expect(heard.count == 51)
    #expect(owner.observedCount == 0)
  }

  /// The chain's FIFO drains a 3000-step backlog, with steps queued while it drains, in order and
  /// in linear work (counted, not timed): each pop is O(1), and compaction moves at most one
  /// element per element popped. A copy of the queue per step was O(n²) under the owner's lock.
  @Test func theChainsFifoDrainsAThreeThousandStepBacklogInLinearWork() {
    let fifo = StepFIFO<Int>()
    for index in 0..<3_000 { fifo.append(index) }
    var taken: [Int] = []
    while let next = fifo.popFirst() {
      taken.append(next)
      if next < 3_000, next % 3 == 0 { fifo.append(3_000 + next) }
    }
    #expect(taken == Array(0..<3_000) + stride(from: 3_000, to: 6_000, by: 3))
    #expect(fifo.isEmpty)
    #expect(fifo.work.popped == 4_000)
    #expect(fifo.work.moved <= fifo.work.popped)
  }

  /// A user's step queued behind a background caller's backlog of one vault does not run at the
  /// background priority of the caller that started the chain's worker: the worker runs at
  /// `drainPriority` (a continuation escalates nothing). The order stays the chain's.
  @Test func aUserStepQueuedBehindABackgroundBacklogRunsAtTheDrainsPriority() async throws {
    let gate = AsyncGate()
    let heard = HeardPriorities()
    let user = String(repeating: "f", count: 40)
    let fixture = try await Fixture.make("vault_owner_priority", commitChanges: { _, _, head in
      heard.add(head, Task.currentPriority)
      await gate.wait()
      return .init(changes: nil, pending: [])
    })
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let owner = fixture.owner
    let root = fixture.rootPath
    await Task(priority: .background) {
      for index in 0..<50 { owner.queueCommitted(root: root, parent: nil, head: String(format: "%040d", index)) }
    }.value
    // The worker a background caller started is held in the backlog's first step, 49 behind it.
    try await waitUntil { heard.count == 1 && owner.chainWaitingCount(root) == 49 }
    await Task(priority: .userInitiated) { owner.queueCommitted(root: root, parent: nil, head: user) }.value
    try await waitUntil { owner.chainWaitingCount(root) == 50 }
    await gate.open()
    try await waitUntil { heard.count == 51 }
    #expect(DeviceIndexOwner.drainPriority >= .userInitiated)
    #expect((heard.priority(of: user) ?? .background) >= DeviceIndexOwner.drainPriority)
    #expect(heard.all.allSatisfy { $0 >= DeviceIndexOwner.drainPriority })
  }

  @Test func indexesABackgroundSyncReportWithNoWebViewAndThenCatchesUpToHead() async throws {
    let fixture = try await Fixture.make("vault_owner_sync")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let recorded = await fixture.indexedCommit("vault_owner_sync")

    // A sync (outside the queue's file jobs: libgit2's checkout) brings a commit with a new task.
    try task("task_synced", "From the Mac").write(to: fixture.root.appendingPathComponent("task/task_synced.toml"), atomically: true, encoding: .utf8)
    try await fixture.vault.repository.commitLocalChanges(deviceId: "mac_peer")
    let head = try await fixture.head()
    #expect(head != recorded)

    await fixture.owner.syncChanged(root: fixture.rootPath, changes: [VaultIndexChange(path: "task/task_synced.toml", status: "A")])
    #expect(await fixture.taskIds("vault_owner_sync") == ["task_synced"])
    // The catch-up after the sync recorded HEAD, reading no path twice.
    #expect(await fixture.indexedCommit("vault_owner_sync") == head)
    let paths = await (try fixture.owner.service()).stats().indexedPaths["vault_owner_sync"] ?? [:]
    #expect(paths["task/task_synced.toml"] == 1)

    // A report that can't say what it changed: the catch-up diffs from the recorded commit.
    try task("task_unreported", "Unreported").write(to: fixture.root.appendingPathComponent("task/task_unreported.toml"), atomically: true, encoding: .utf8)
    try await fixture.vault.repository.commitLocalChanges(deviceId: "mac_peer")
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: nil)
    #expect(await fixture.taskIds("vault_owner_sync") == ["task_synced", "task_unreported"])
  }

  /// The iPad gate's background sync (DeviceIndexSimulatorProbe): a sync job of the vault's
  /// queue writes a file it leaves uncommitted and reports it; a window's write lands before
  /// the catch-up that follows the report (so that catch-up records HEAD with a batch), and the
  /// vault's next commit (it stages the whole dirty tree) holds the synced file. The report
  /// reads it, and neither the catch-up nor the commit reads it again (S21c).
  @Test func aBackgroundSyncsPathIsReadOnceThroughItsReportTheCatchUpAndTheCommitThatHoldsIt() async throws {
    let fixture = try await Fixture.make("vault_owner_sync_once")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let path = "task/task_sync_once.toml"
    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try await fixture.queue.exclusive(.sync) {
      try Data(task("task_sync_once", "Synced in the background").utf8).write(to: fixture.root.appendingPathComponent(path), options: .atomic)
    }
    try await fixture.queue.write("task/task_pending.toml", text: task("task_pending", "Pending"), source: .localNative)
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: [VaultIndexChange(path: path, status: "A")])
    await fixture.owner.idle()
    #expect(await fixture.taskIds("vault_owner_sync_once") == ["task_pending", "task_sync_once"])
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_once"]?[path] == 1)
    // The window write is pending in the catch-up diff. The queue's batch already read it.
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_once"]?["task/task_pending.toml"] == 1)

    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_sync_once") == head)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_once"]?[path] == 1)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_once"]?["task/task_pending.toml"] == 1)
  }

  /// The window write lands after the sync report is applied and before the catch-up asks git
  /// what changed, so the catch-up's diff names it as pending and the queue batch has not read
  /// it yet. That batch reads it once; the catch-up and the commit that stages it do not (S21d).
  @Test func aWindowWriteBetweenASyncReportAndItsCatchUpIsReadOnce() async throws {
    let between = Once()
    let windowPath = "task/task_between.toml"
    let fixture = try await Fixture.make("vault_owner_sync_between", changesSince: { root, since in
      if between.fire() {
        try await VaultWriteQueue.forVault(URL(fileURLWithPath: root, isDirectory: true)).write(windowPath, text: task("task_between", "Between"), source: .localNative)
      }
      return try await DeviceIndexOwnerEnvironment.gitChangesSince(root, since)
    })
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let synced = "task/task_sync_between.toml"
    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try await fixture.queue.exclusive(.sync) {
      try Data(task("task_sync_between", "Synced").utf8).write(to: fixture.root.appendingPathComponent(synced), options: .atomic)
    }
    between.arm()
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: [VaultIndexChange(path: synced, status: "A")])
    await fixture.owner.idle()
    #expect(await fixture.taskIds("vault_owner_sync_between") == ["task_between", "task_sync_between"])
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_between"]?[synced] == 1)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_between"]?[windowPath] == 1)

    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_sync_between") == head)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_between"]?[synced] == 1)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_sync_between"]?[windowPath] == 1)
  }

  /// The same window write, but a snapshot commit stages it before the catch-up asks git what
  /// changed: the diff then names it as committed, not pending, and the queue batch read it
  /// already. The catch-up does not read it again (S21d).
  @Test func aWindowWriteCommittedBeforeTheCatchUpIsReadOnce() async throws {
    let between = Once()
    let windowPath = "task/task_between_commit.toml"
    let holder = FixtureBox()
    let fixture = try await Fixture.make("vault_owner_sync_between_commit", changesSince: { root, since in
      if between.fire(), let fixture = holder.fixture {
        try await VaultWriteQueue.forVault(URL(fileURLWithPath: root, isDirectory: true)).write(windowPath, text: task("task_between_commit", "Between"), source: .localNative)
        try await fixture.commit()
      }
      return try await DeviceIndexOwnerEnvironment.gitChangesSince(root, since)
    })
    holder.fixture = fixture
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let synced = "task/task_sync_between_commit.toml"
    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try await fixture.queue.exclusive(.sync) {
      try Data(task("task_sync_between_commit", "Synced").utf8).write(to: fixture.root.appendingPathComponent(synced), options: .atomic)
    }
    between.arm()
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: [VaultIndexChange(path: synced, status: "A")])
    await fixture.owner.idle()
    let stats = try await fixture.owner.service().stats()
    #expect(stats.indexedPaths["vault_owner_sync_between_commit"]?[synced] == 1)
    #expect(stats.indexedPaths["vault_owner_sync_between_commit"]?[windowPath] == 1)
  }

  /// A queue write that lands before the owner observes the queues is never reported, so it is
  /// not the queue batch's read. The catch-up indexes it once. A path the queue did report stays
  /// the queue batch's read, including through the commit that stages both (S21i).
  @Test func aWriteThatLandsBeforeTheOwnerObservesTheQueueIsIndexedOnce() async throws {
    let fixture = try await Fixture.make("vault_owner_before_observe", observe: false)
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    await fixture.owner.idle()

    let early = "task/task_early.toml"
    try FileManager.default.createDirectory(at: fixture.root.appendingPathComponent("task"), withIntermediateDirectories: true)
    try await fixture.queue.write(early, text: task("task_early", "Before observe"), source: .localNative)
    fixture.owner.observeWriteQueues()
    // The open catch-up (builtOnce cleared) reads the unreported path and records HEAD together.
    await fixture.owner.vaultRestored(root: fixture.rootPath)
    await fixture.owner.idle()
    #expect(await fixture.taskIds("vault_owner_before_observe") == ["task_early"])
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[early] == 1)

    // A later catch-up still sees the path pending and must not read it again.
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: nil)
    await fixture.owner.idle()
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[early] == 1)

    let reported = "task/task_reported.toml"
    try await fixture.queue.write(reported, text: task("task_reported", "Reported"), source: .localNative)
    _ = await fixture.owner.indexed(root: fixture.rootPath)
    await fixture.owner.syncChanged(root: fixture.rootPath, changes: nil)
    await fixture.owner.idle()
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[reported] == 1)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[early] == 1)

    try await fixture.commit()
    let head = try await fixture.head()
    await fixture.owner.idle()
    #expect(await fixture.indexedCommit("vault_owner_before_observe") == head)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[early] == 1)
    #expect(try await fixture.owner.service().stats().indexedPaths["vault_owner_before_observe"]?[reported] == 1)
  }

  @Test func reopeningCatchesUpFromTheRecordedCommitWithoutARebuild() async throws {
    let fixture = try await Fixture.make("vault_owner_reopen")
    defer { fixture.remove() }
    try await fixture.queue.write("task/task_r1.toml", text: task("task_r1", "Before"), source: .localNative)
    try await fixture.commit()
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    await fixture.owner.idle()
    await (try fixture.owner.service()).shutdown()

    // While no owner ran (the app was closed): a commit that came by sync.
    try task("task_r2", "While closed").write(to: fixture.root.appendingPathComponent("task/task_r2.toml"), atomically: true, encoding: .utf8)
    try await fixture.vault.repository.commitLocalChanges(deviceId: "mac_peer")
    let rootPath = fixture.rootPath
    let reopened = DeviceIndexOwner(environment: DeviceIndexOwnerEnvironment(engine: .init(folder: fixture.folder.appendingPathComponent("index"), runtime: PoutineMobileJSRuntime.factory), isVaultRoot: { $0 == rootPath }))
    #expect(await reopened.vaultReady(root: fixture.rootPath) == .ready(vaultId: "vault_owner_reopen", readErrors: []))
    let stats = await (try reopened.service()).stats()
    // One catch-up batch, reading only the path that changed; no rebuild.
    #expect(stats.indexedPaths["vault_owner_reopen"] == ["task/task_r2.toml": 1])
    let answer = await reopened.read(client: "s", id: 1, op: "persistedObjectIds", argsJson: "{}", scopeJson: "\"vault_owner_reopen\"", supersedes: nil)
    #expect(answer.contains("task_r1") && answer.contains("task_r2"))
  }

  // PV11: the index rebuilds from the vault, so it never rides a device backup.
  @Test func keepsTheIndexFolderOutOfDeviceBackups() async throws {
    let fixture = try await Fixture.make("vault_owner_backup")
    defer { fixture.remove() }
    let service = try fixture.owner.service()
    let folder = fixture.folder.appendingPathComponent("index")
    #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    await service.shutdown()
  }

  @Test func theCatchUpIsAJobOfTheVaultsWriteQueue() async throws {
    let fixture = try await Fixture.make("vault_owner_catchup")
    defer { fixture.remove() }
    let gate = AsyncGate()
    // An exclusive job (a sync writing) holds the queue: the catch-up waits for it.
    let holding = fixture.queue.enqueueExclusive(.sync) { await gate.wait() }
    let ready = Task { await fixture.owner.vaultReady(root: fixture.rootPath) }
    // The catch-up is queued behind the exclusive sync. Under load that enqueue can take
    // longer than a fixed 300ms, so wait until the queue shows the waiter (or 2s).
    let deadline = ContinuousClock().now.advanced(by: .seconds(2))
    while fixture.queue.waitingCount < 1 && ContinuousClock().now < deadline {
      try await Task.sleep(nanoseconds: 20_000_000)
    }
    #expect(!(await gate.isOpen))
    #expect(fixture.queue.runningJob == .exclusive(.sync))
    #expect(fixture.queue.waitingCount >= 1)
    await gate.open()
    _ = try await holding.value
    #expect(await ready.value == .ready(vaultId: "vault_owner_catchup", readErrors: []))
  }

  @Test func refusesASecondFolderCarryingTheSameVaultAsACopy() async throws {
    let fixture = try await Fixture.make("vault_owner_copy")
    defer { fixture.remove() }
    _ = await fixture.owner.vaultReady(root: fixture.rootPath)
    let copy = fixture.folder.appendingPathComponent("copy", isDirectory: true)
    try FileManager.default.createDirectory(at: copy.appendingPathComponent("settings"), withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: fixture.root.appendingPathComponent("settings/settings.yaml"), to: copy.appendingPathComponent("settings/settings.yaml"))
    let copyPath = DeviceIndexOwner.canonical(copy.path)
    let rootPath = fixture.rootPath
    let both = DeviceIndexOwner(environment: DeviceIndexOwnerEnvironment(
      engine: .init(folder: fixture.folder.appendingPathComponent("index-both"), runtime: PoutineMobileJSRuntime.factory),
      isVaultRoot: { $0 == rootPath || $0 == copyPath },
      changesSince: { _, _ in .init(head: nil, changes: nil) }
    ))
    #expect(await both.vaultReady(root: rootPath) == .ready(vaultId: "vault_owner_copy", readErrors: []))
    #expect(await both.vaultReady(root: copyPath) == .rootConflict(vaultId: "vault_owner_copy", existingRoot: rootPath))
    #expect(await both.copiedVaultOriginal(vaultId: "vault_owner_copy", root: copyPath) == rootPath)
    #expect(await both.vaultReady(root: "/not/a/vault") == .notAVault("/not/a/vault is not an open vault."))

    // The copy given its own identity (the copied-vault flow writes its settings through the
    // queue): the owner re-keys it on that change and indexes it under the new id.
    try "format: poutine.settings.v1\nvaultId: vault_owner_copy_own\nname: Copy\n"
      .write(to: copy.appendingPathComponent("settings/settings.yaml"), atomically: true, encoding: .utf8)
    both.queueChanged(root: copyPath, path: "settings/settings.yaml", deleted: false)
    _ = await both.indexed(root: copyPath)
    #expect(await both.vaultReady(root: copyPath) == .ready(vaultId: "vault_owner_copy_own", readErrors: []))
    #expect(await both.vaultReady(root: rootPath) == .ready(vaultId: "vault_owner_copy", readErrors: []))
  }
}

private actor AsyncGate {
  private var waiters: [CheckedContinuation<Void, Never>] = []
  private(set) var isOpen = false

  func wait() async {
    if isOpen { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  func open() {
    isOpen = true
    for waiter in waiters { waiter.resume() }
    waiters.removeAll()
  }
}
