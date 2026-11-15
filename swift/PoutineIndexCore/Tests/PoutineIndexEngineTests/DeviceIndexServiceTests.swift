import Foundation
import Synchronization
@testable import PoutineIndexEngine
import PoutineJSHostJSC
import PoutineSQLite
import Testing

/// Vault files for the engine tests (the shared contract's texts, so they parse as the TS does).
enum VaultFixture {
  static func settings(_ vaultId: String) -> String {
    "format: poutine.settings.v1\nvaultId: \(vaultId)\ncreatedAt: \"2026-09-01T00:00:00.000Z\"\nname: Test\nsystemPrompt: \"\"\n"
  }

  static func task(_ id: String, name: String, status: String = "open", updatedAt: String = "2026-10-01T08:00:00.000Z") -> String {
    """
    format = "poutine.task.v1"
    id = "\(id)"
    createdAt = 2026-06-27T10:00:00.000Z
    updatedAt = \(updatedAt)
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

  /// A vault folder stamped `vaultId` holding `tasks` (id → name).
  static func vault(in folder: URL, vaultId: String, tasks: [(String, String)]) throws -> String {
    let root = folder.appendingPathComponent(vaultId)
    var files = ["settings/settings.yaml": settings(vaultId)]
    for (id, name) in tasks { files["task/\(id).toml"] = task(id, name: name) }
    try TestFolders.write(files, into: root)
    return root.path
  }
}

/// Reads an engine answers, decoded for assertions.
// isolation: JSONSerialization's `[String: Any]` is not Sendable; `json` is written once in init.
struct ReadAnswer: @unchecked Sendable {
  let json: [String: Any]

  init(_ text: String) {
    json = (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) ?? [:]
  }

  var ok: Bool { json["ok"] as? Bool == true }
  var errorCode: String? { json["reason"] as? String }
  var value: Any { JSONValue.unpack(json["value"] ?? NSNull()) }

  var rowIds: [String] {
    ((value as? [String: Any])?["rows"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
  }
}

final class EventLog: Sendable {
  private let events = Mutex<[IndexChangedEvent]>([])

  func append(_ event: IndexChangedEvent) { events.withLock { $0.append(event) } }
  var all: [IndexChangedEvent] { events.withLock { $0 } }
}

func listTasks(_ service: DeviceIndexService, _ vaultId: String, client: String = "web", id: Int = 1, search: String? = nil, supersedes: String? = nil) async -> ReadAnswer {
  var input: [String: Any] = ["kind": "task", "page": ["limit": 100, "offset": 0]]
  if let search { input["search"] = search }
  return ReadAnswer(await service.read(client: client, id: id, op: "listRows", argsJson: JSONValue.text(["input": input]), vaultId: vaultId, supersedes: supersedes))
}

@Suite(.serialized) struct DeviceIndexServiceSuite {
  @Test func buildsAVaultThatAnswersOnlyOnceBuiltAndBroadcastsEachBatch() async throws {
    let folder = TestFolders.make("service")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_alpha", tasks: [("task_a", "Harbor plan"), ("task_b", "Plain task")])
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory, rebuildChunkSize: 1))
    let events = EventLog()
    service.onChanged { events.append($0) }
    #expect(service.file.hasSuffix("/index/index-v\(service.schemaVersion).sqlite"))

    // Not built yet: unavailable, never empty rows (READ-2, READ-5).
    #expect(await listTasks(service, "vault_alpha").errorCode == "unavailable")
    guard case .opened(let vaultId, _, nil, nil, nil, []) = try await service.openVault(vaultId: "vault_alpha", root: root) else {
      Issue.record("expected the vault to open")
      return
    }
    #expect(vaultId == "vault_alpha")
    let built = try await service.rebuild(vaultId: "vault_alpha", root: root, head: String(repeating: "a", count: 40))
    #expect(built.read == 2 && built.errors.isEmpty && built.indexedCommit == String(repeating: "a", count: 40))
    #expect(await listTasks(service, "vault_alpha").rowIds.sorted() == ["task_a", "task_b"])
    #expect(await listTasks(service, "vault_alpha", search: "harbor").rowIds == ["task_a"])
    #expect(events.all.map(\.changed) == [[.everything]])

    try TestFolders.write(["task/task_c.toml": VaultFixture.task("task_c", name: "Harbor dock", status: "open")], into: URL(fileURLWithPath: root))
    try FileManager.default.removeItem(atPath: root + "/task/task_b.toml")
    let applied = try await service.apply(vaultId: "vault_alpha", root: root, changes: [.init(path: "task/task_c.toml", status: "A"), .init(path: "task/task_b.toml", status: "D")], source: .queue)
    #expect(applied.changed == [IndexChangedObject(kind: "task", id: "task_b"), IndexChangedObject(kind: "task", id: "task_c")])
    #expect(events.all.last == IndexChangedEvent(vaultId: "vault_alpha", indexVersion: applied.indexVersion, changed: applied.changed, source: .queue))
    #expect(await listTasks(service, "vault_alpha", search: "harbor").rowIds.sorted() == ["task_a", "task_c"])

    // STORE-11: a commit is recorded from the held commit after it reads every changed path
    // that no batch read. The queue already indexed task_c and the deletion of task_b (S21e: a
    // save is read once); task_a, written with no batch (crash residue), is the commit's read.
    try TestFolders.write(["task/task_a.toml": VaultFixture.task("task_a", name: "Harbor plan, edited elsewhere", status: "open")], into: URL(fileURLWithPath: root))
    let commitChanges: [VaultIndexChange] = [.init(path: "task/task_c.toml", status: "A"), .init(path: "task/task_b.toml", status: "D"), .init(path: "task/task_a.toml", status: "M")]
    let recorded = try await service.committed(vaultId: "vault_alpha", root: root, from: String(repeating: "a", count: 40), head: String(repeating: "b", count: 40), changes: commitChanges, pending: [])
    #expect(recorded.indexedCommit == String(repeating: "b", count: 40))
    #expect(recorded.source == .commit && recorded.read == 1 && recorded.changed == [IndexChangedObject(kind: "task", id: "task_a")])
    #expect(events.all.last?.source == .commit)
    // From a commit the vault is not recorded at: nothing changes.
    let ignored = try await service.committed(vaultId: "vault_alpha", root: root, from: String(repeating: "9", count: 40), head: String(repeating: "c", count: 40), changes: commitChanges, pending: [])
    #expect(ignored.indexedCommit == String(repeating: "b", count: 40) && ignored.changed.isEmpty)
    let stats = await service.stats()
    #expect(stats.vaults == [IndexedVault(vaultId: "vault_alpha", root: root, built: true)])
    #expect(stats.indexedByVault["vault_alpha"] == 5)
    await service.shutdown()
  }

  @Test func reopensTheFileWithItsVaultsBuiltAndRefusesACopy() async throws {
    let folder = TestFolders.make("reopen")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_beta", tasks: [("task_x", "Reopened")])
    let copy = folder.appendingPathComponent("copy").path
    try TestFolders.write(["settings/settings.yaml": VaultFixture.settings("vault_beta")], into: URL(fileURLWithPath: copy))
    let indexFolder = folder.appendingPathComponent("index")
    do {
      let service = try DeviceIndexService(options: .init(folder: indexFolder, runtime: JSCBundleRuntime.factory))
      _ = try await service.openVault(vaultId: "vault_beta", root: root)
      _ = try await service.rebuild(vaultId: "vault_beta", root: root, head: nil)
      await service.shutdown()
    }
    let service = try DeviceIndexService(options: .init(folder: indexFolder, runtime: JSCBundleRuntime.factory))
    // Built in the file: readable before anything is opened again.
    #expect(await listTasks(service, "vault_beta").rowIds == ["task_x"])
    guard case .rootConflict(_, _, let existingRoot, _) = try await service.openVault(vaultId: "vault_beta", root: copy) else {
      Issue.record("a second folder carrying the id is a copy")
      return
    }
    #expect(existingRoot == root)
    await service.shutdown()
  }

  @Test func reKeysAVaultStampedWithItsDurableIdReadableAtOnceWithNoRebuild() async throws {
    let folder = TestFolders.make("rekey")
    defer { TestFolders.remove(folder) }
    // `vault_firstkey` stands for the folder's path id: the stamp below makes the folder carry another.
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_firstkey", tasks: [("task_k", "Keyed harbor task")])
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory))
    let events = EventLog()
    service.onChanged { events.append($0) }
    _ = try await service.openVault(vaultId: "vault_firstkey", root: root)
    _ = try await service.rebuild(vaultId: "vault_firstkey", root: root, head: String(repeating: "a", count: 40))
    try TestFolders.write(["settings/settings.yaml": VaultFixture.settings("vault_stampedkey")], into: URL(fileURLWithPath: root))
    let opened = try await service.openVault(vaultId: "vault_stampedkey", root: root)
    #expect(opened == .opened(vaultId: "vault_stampedkey", root: root, indexedCommit: String(repeating: "a", count: 40), movedFrom: nil, rekeyed: .init(from: "vault_firstkey", indexVersion: 1), retired: ["vault_firstkey"]))
    #expect(await listTasks(service, "vault_stampedkey", search: "harbor").rowIds == ["task_k"])
    #expect(await listTasks(service, "vault_firstkey").errorCode == "unavailable")
    #expect(events.all.last == IndexChangedEvent(vaultId: "vault_stampedkey", indexVersion: 1, changed: [.everything], source: .rebuild))
    let stats = await service.stats()
    #expect(stats.rebuilds == 1)
    #expect(stats.vaults == [IndexedVault(vaultId: "vault_stampedkey", root: root, built: true)])
    await service.shutdown()
  }

  @Test func aNewerReadWithTheSameKeySupersedesAndACancelledReadAnswersCancelled() async throws {
    let folder = TestFolders.make("supersede")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_gamma", tasks: (0..<40).map { ("task_\($0)", "Task \($0)") })
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory, readerCount: 1))
    _ = try await service.openVault(vaultId: "vault_gamma", root: root)
    _ = try await service.rebuild(vaultId: "vault_gamma", root: root, head: nil)
    let results = await withTaskGroup(of: (Int, ReadAnswer).self) { group in
      for id in 1...6 {
        group.addTask { (id, await listTasks(service, "vault_gamma", client: "web", id: id, supersedes: "list")) }
      }
      group.addTask {
        try? await Task.sleep(nanoseconds: 1_000_000)
        service.cancelClient("other")
        return (0, ReadAnswer("{\"ok\":true}"))
      }
      var collected: [Int: ReadAnswer] = [:]
      for await (id, answer) in group where id > 0 { collected[id] = answer }
      return collected
    }
    // Every read answers once; the last one submitted is never superseded.
    #expect(results.count == 6)
    let cancelled = results.values.filter { $0.errorCode == "cancelled" }.count
    let answered = results.values.filter(\.ok).count
    #expect(cancelled + answered == 6)
    #expect(answered >= 1)
    let stats = await service.stats()
    #expect(stats.readsCancelled == cancelled)
    await service.shutdown()
  }

  @Test func readsOnlyFilesInsideTheVaultNoDotDotPathAndNoSymlinkOut() async throws {
    let folder = TestFolders.make("contained")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_contained", tasks: [("task_inside", "Inside")])
    let outside = folder.appendingPathComponent("outside")
    try TestFolders.write(["task_secret.toml": VaultFixture.task("task_secret", name: "Outside the vault")], into: outside)
    try FileManager.default.createSymbolicLink(atPath: root + "/task/task_secret.toml", withDestinationPath: outside.appendingPathComponent("task_secret.toml").path)
    try FileManager.default.createSymbolicLink(atPath: root + "/task/task_alias.toml", withDestinationPath: root + "/task/task_inside.toml")
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory))
    _ = try await service.openVault(vaultId: "vault_contained", root: root)
    _ = try await service.rebuild(vaultId: "vault_contained", root: root, head: nil)
    // The attacks: a link out of the vault, and a reported path that climbs out of it.
    let applied = try await service.apply(vaultId: "vault_contained", root: root, changes: [
      .init(path: "task/task_secret.toml", status: "M"),
      .init(path: "task/../../outside/task_secret.toml", status: "M"),
      .init(path: "task/task_alias.toml", status: "M"),
    ], source: .queue)
    // The alias stays inside but holds task_inside under another name: the identity rule (SD2) refuses it.
    #expect(applied.errors.map(\.path) == ["task/task_secret.toml", "task/task_alias.toml"])
    #expect(await listTasks(service, "vault_contained").rowIds == ["task_inside"])
    await service.shutdown()
  }

  /// a file with no value for a required field is reported by path and the rest of
  /// the batch still indexes; its row stays as the app last read it.
  @Test func aFileMissingARequiredFieldIsReportedAndTheRestOfTheBatchIndexes() async throws {
    let folder = TestFolders.make("missing-required")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_required", tasks: [("task_kept", "Kept"), ("task_good", "Good")])
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory))
    _ = try await service.openVault(vaultId: "vault_required", root: root)
    let built = try await service.rebuild(vaultId: "vault_required", root: root, head: nil)
    #expect(built.errors.isEmpty)
    try VaultFixture.task("task_kept", name: "Kept").replacingOccurrences(of: "name = \"Kept\"\n", with: "")
      .write(toFile: root + "/task/task_kept.toml", atomically: true, encoding: .utf8)
    try VaultFixture.task("task_new", name: "New").write(toFile: root + "/task/task_new.toml", atomically: true, encoding: .utf8)
    let applied = try await service.apply(vaultId: "vault_required", root: root, changes: [
      .init(path: "task/task_kept.toml", status: "M"),
      .init(path: "task/task_new.toml", status: "A"),
    ], source: .queue)
    #expect(applied.errors.map(\.path) == ["task/task_kept.toml"])
    #expect(applied.errors.first?.message.contains("name") == true)
    #expect(await listTasks(service, "vault_required").rowIds.sorted() == ["task_good", "task_kept", "task_new"])
    await service.shutdown()
  }

  @Test func throwsASQLiteErrorIntoTheBundleWithItsCodeAsNodeSqliteDoes() throws {
    // FTS5's integrity check over an index that misses its content row: SQLITE_CORRUPT_VTAB (267),
    // the code src/services/readModel/validation.ts reads on desktop and here alike.
    let engine = IndexEngineContext(role: .reader, name: "sqlite error", runtime: JSCBundleRuntime.factory, source: """
    globalThis.PoutineIndexEngine = {
      startReader() {},
      vaultKeyForRoot() {
        const host = __poutineIndexHost
        const handle = host.sqlOpen(':memory:', false, 1000, true)
        host.sqlExec(handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT); CREATE VIRTUAL TABLE f USING fts5(body, content='t', content_rowid='id'); INSERT INTO t VALUES (1, 'hello');")
        try { host.sqlRun(handle, "INSERT INTO f (f, rank) VALUES ('integrity-check', 1)", '[]'); return 'no throw' } catch (error) { return `${error.code} ${error.errcode}` } finally { host.sqlClose(handle) }
      },
    }
    """)
    #expect(engine.vaultKey(root: "/unused") == .success("ERR_SQLITE_ERROR 267"))
  }

  @Test func interruptsARunawayReadAtItsBudgetAndKeepsServingReadsAndCheckpoints() async throws {
    let folder = TestFolders.make("runaway")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_runaway", tasks: [("task_1", "One")])
    let service = try DeviceIndexService(options: .init(folder: folder.appendingPathComponent("index"), runtime: JSCBundleRuntime.factory, readerCount: 1, readBudget: 0.3))
    _ = try await service.openVault(vaultId: "vault_runaway", root: root)
    _ = try await service.rebuild(vaultId: "vault_runaway", root: root, head: nil)
    // A recursive CTE that never ends: the progress handler interrupts it at the budget.
    let started = Date()
    let sql = "with recursive c(x) as (select 1 union all select x + 1 from c) select count(*) from c"
    let cut = ReadAnswer(await service.read(client: "web", id: 1, op: "sqlConsole", argsJson: JSONValue.text(["sql": sql]), vaultId: "vault_runaway"))
    #expect(cut.errorCode == "timeout")
    #expect(Date().timeIntervalSince(started) < 3)
    // The one reader serves the next read, and a checkpoint (which drains the readers) runs.
    #expect(await listTasks(service, "vault_runaway", id: 2).rowIds == ["task_1"])
    _ = try await service.checkpoint()
    // The console's own cap holds an endless result to its row limit.
    let capped = ReadAnswer(await service.read(client: "web", id: 3, op: "sqlConsole", argsJson: JSONValue.text(["sql": "with recursive c(x) as (select 1 union all select x + 1 from c) select x from c"]), vaultId: "vault_runaway"))
    let result = (capped.value as? [[String: Any]])?.first
    #expect((result?["values"] as? [Any])?.count == 1_000)
    #expect(result?["truncated"] as? Bool == true)
    await service.shutdown()
  }

  @Test func keepsTheWalBoundedUnderAContinuousReadLoad() async throws {
    let folder = TestFolders.make("wal")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_load", tasks: [])
    let indexFolder = folder.appendingPathComponent("index")
    let service = try DeviceIndexService(options: .init(folder: indexFolder, runtime: JSCBundleRuntime.factory, walFrameLimit: 1_000))
    _ = try await service.openVault(vaultId: "vault_load", root: root)
    _ = try await service.rebuild(vaultId: "vault_load", root: root, head: nil)
    let writing = Flag()
    let readCount = Counter()
    let maxWalBytes = Counter()
    let walPath = service.file + "-wal"
    await withTaskGroup(of: Void.self) { group in
      for client in 0..<6 {
        group.addTask {
          var id = 0
          while writing.isSet || id < 5 {
            id += 1
            _ = await listTasks(service, "vault_load", client: "reader\(client)", id: id)
            readCount.add(1)
            let size = (try? FileManager.default.attributesOfItem(atPath: walPath)[.size] as? Int) ?? 0
            maxWalBytes.max(size)
          }
        }
      }
      group.addTask {
        writing.set(true)
        for batch in 0..<40 {
          var files: [String: String] = [:]
          var changes: [VaultIndexChange] = []
          for index in 0..<40 {
            let id = "task_w\(batch)_\(index)"
            files["task/\(id).toml"] = VaultFixture.task(id, name: "Batch \(batch) row \(index) " + String(repeating: "launch notes ", count: 20))
            changes.append(.init(path: "task/\(id).toml", status: "A"))
          }
          try? TestFolders.write(files, into: URL(fileURLWithPath: root))
          _ = try? await service.apply(vaultId: "vault_load", root: root, changes: changes, source: .queue)
        }
        _ = try? await service.checkpoint()
        writing.set(false)
      }
    }
    let stats = await service.stats()
    print("MEASURE wal: max \(maxWalBytes.value) bytes, max \(stats.maxWalFrames) frames after a batch, \(stats.checkpoints) checkpoints, \(readCount.value) reads, held reads max \(stats.heldReadsMax)")
    #expect(stats.checkpoints > 0)
    #expect(stats.checkpointsBusy == 0)
    #expect(readCount.value > 40)
    // 1 000 frames × 4 KiB ≈ 4 MB, plus the batch that crossed the limit
    // (config/ios-index-performance-targets.json `swift.walMaxBytes`).
    let walMaxBytes = try DeviceIndexPerformanceTargets.targets().walMaxBytes
    #expect(maxWalBytes.value < walMaxBytes, "WAL peaked at \(maxWalBytes.value) bytes (\(stats.maxWalFrames) frames)")
    #expect(await listTasks(service, "vault_load").rowIds.count == 100)
    await service.shutdown()
  }

  @Test func rebuildsAnOlderVersionsVaultsIntoTheNewFileWhileReadsStayOnTheOldOne() async throws {
    let folder = TestFolders.make("versioned")
    defer { TestFolders.remove(folder) }
    let root = try VaultFixture.vault(in: folder, vaultId: "vault_old", tasks: [("task_old", "Old file task")])
    let indexFolder = folder.appendingPathComponent("index")
    var version = 0
    do {
      let service = try DeviceIndexService(options: .init(folder: indexFolder, runtime: JSCBundleRuntime.factory))
      version = service.schemaVersion
      _ = try await service.openVault(vaultId: "vault_old", root: root)
      _ = try await service.rebuild(vaultId: "vault_old", root: root, head: nil)
      await service.shutdown()
    }
    // That file is now "the older version's" file.
    let current = indexFolder.appendingPathComponent(DeviceIndexService.fileName(version)).path
    let older = indexFolder.appendingPathComponent(DeviceIndexService.fileName(version - 1)).path
    for suffix in ["", "-wal", "-shm"] where FileManager.default.fileExists(atPath: current + suffix) {
      try FileManager.default.moveItem(atPath: current + suffix, toPath: older + suffix)
    }
    let service = try DeviceIndexService(options: .init(folder: indexFolder, runtime: JSCBundleRuntime.factory))
    let events = EventLog()
    service.onChanged { events.append($0) }
    #expect(service.currentReadFile == older)
    #expect(service.vaultsPendingRebuild.map(\.vaultId) == ["vault_old"])
    #expect(await listTasks(service, "vault_old").rowIds == ["task_old"])
    _ = try await service.openVault(vaultId: "vault_old", root: root)
    _ = try await service.rebuild(vaultId: "vault_old", root: root, head: nil)
    // The switch and the older file's removal both land after the rebuild returns: wait for
    // both (bounded), not only the switch, so a loaded machine never sees the file mid-removal.
    for _ in 0..<500 where service.currentReadFile != service.file || FileManager.default.fileExists(atPath: older) {
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    #expect(service.currentReadFile == service.file)
    #expect(!FileManager.default.fileExists(atPath: older))
    #expect(events.all.contains { $0.vaultId == "vault_old" && $0.changed == [.everything] })
    #expect(await listTasks(service, "vault_old").rowIds == ["task_old"])
    await service.shutdown()
  }
}

final class Flag: Sendable {
  private let value = Mutex(false)
  var isSet: Bool { value.withLock { $0 } }
  func set(_ next: Bool) { value.withLock { $0 = next } }
}

final class Counter: Sendable {
  private let current = Mutex(0)
  var value: Int { current.withLock { $0 } }
  func add(_ amount: Int) { current.withLock { $0 += amount } }
  func max(_ candidate: Int) { current.withLock { $0 = Swift.max($0, candidate) } }
}
