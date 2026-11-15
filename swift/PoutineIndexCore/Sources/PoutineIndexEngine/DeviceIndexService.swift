import Foundation
import Synchronization
import PoutineJSHost
import PoutineLogging
import PoutineSQLite

/// The device index on iOS (READ-6; the desktop's is electron/indexService/indexService.ts):
/// ONE SQLite file per device for every vault, `<folder>/index-v<N>.sqlite` (N: the schema
/// version the bundled TypeScript builds), with the app-local `usage-v<N>.sqlite` and
/// `embeddings.sqlite` beside it. One writer thread and `readerCount` reader threads, each with
/// its own native connection and its own JavaScriptCore context running the shared index code,
/// behind one dispatcher (`IndexDispatcher`). Only this engine writes the file; its owner
/// (`DeviceIndexOwner`, PoutineMobileCore) tells it what changed, and web views read through it.
///
/// - Readiness: a vault answers reads only once it is built in the file the readers read; a
///   vault the file does not hold, has not finished building, or refused as a copy answers
///   `unavailable` (READ-2, READ-5), never empty rows. When a vault becomes readable it
///   broadcasts `*` for it.
/// - Versioned rebuild (STORE-7): a schema change is a new file, never a migration or a file
///   replaced while open. When only an older version's file exists, the readers stay on it while
///   the writer builds the new file vault by vault (the owner opens each vault the old file
///   names, or skips one it can't); once every one is built or skipped, the readers switch to
///   the new file and the old one is deleted.
public final class DeviceIndexService: Sendable {
  public struct Options: Sendable {
    public var folder: URL
    public var readerCount: Int
    /// WAL frames after a batch above which the dispatcher drains the readers and truncates (4 096 × 4 KiB ≈ 16 MiB).
    public var walFrameLimit: Int
    /// Objects per transaction of a rebuild (interpreter-only JavaScriptCore holds the write
    /// transaction ~1 ms per object).
    public var rebuildChunkSize: Int?
    /// The JavaScript runtime every context runs in (SYNC-5: the platform edge's choice,
    /// `JSCBundleRuntime.factory` on Apple platforms).
    public var runtime: JSBundleRuntimeFactory
    /// A read's time budget in seconds: past it SQLite interrupts the read, which answers
    /// `timeout`, so a runaway query never holds a reader or a checkpoint (the desktop: 15 s).
    public var readBudget: TimeInterval

    public init(folder: URL, runtime: @escaping JSBundleRuntimeFactory, readerCount: Int = 3, walFrameLimit: Int = 4_096, rebuildChunkSize: Int? = 50, readBudget: TimeInterval = 15) {
      self.folder = folder
      self.runtime = runtime
      self.readerCount = readerCount
      self.walFrameLimit = walFrameLimit
      self.rebuildChunkSize = rebuildChunkSize
      self.readBudget = readBudget
    }
  }

  public struct Stats: Equatable, Sendable {
    public var file: String
    public var readFile: String
    public var vaults: [IndexedVault]
    public var pendingVaults: [String]
    public var reads: Int
    public var readsCancelled: Int
    public var checkpoints: Int
    public var checkpointsBusy: Int
    public var maxWalFrames: Int
    public var lastWalFrames: Int
    public var heldReadsMax: Int
    public var writeBatches: Int
    public var indexedByVault: [String: Int]
    public var indexedPaths: [String: [String: Int]]
    public var broadcasts: Int
    /// Full rebuilds of a vault (its first build, an unknown recorded commit, the explicit rebuild).
    public var rebuilds: Int
  }

  private struct WriterStats: Decodable {
    var writeBatches: Int
    var indexedByVault: [String: Int]
    var indexedPaths: [String: [String: Int]]
  }

  public typealias ChangeListener = @Sendable (IndexChangedEvent) -> Void

  private static let logger = PoutineNativeLogger(category: "device-index")

  public let file: String
  public let schemaVersion: Int
  private let folder: URL
  private let dispatcher: IndexDispatcher

  /// Readiness, listeners and job ids. Every read and write of them holds `state`.
  private struct State: Sendable {
    var readFile: String
    var pendingVaults: [String: String]
    var builtInFile: Set<String>
    var readable: Set<String>
    var switching = false
    var broadcasts = 0
    var rebuildCount = 0
    var listeners: [UUID: ChangeListener] = [:]
    var nextJobId = 1
  }

  private let state: Mutex<State>

  /// Opens the engine over `options.folder` (creating it): the current version's file for the
  /// writer, the readers on it — or on the newest older version's file until every vault it
  /// names is built in the new one.
  public init(options: Options) throws {
    try FileManager.default.createDirectory(at: options.folder, withIntermediateDirectories: true)
    folder = options.folder
    let writer = IndexEngineWorker(label: "Poutine device index writer", role: .writer(rebuildChunkSize: options.rebuildChunkSize), qos: .utility, runtime: options.runtime)
    schemaVersion = try writer.context.schemaVersion().mapError { IndexEngineError(code: "failed", message: $0.message) }.get()
    file = options.folder.appendingPathComponent(Self.fileName(schemaVersion)).path
    let older = FileManager.default.fileExists(atPath: file) ? [] : Self.olderFiles(in: options.folder, below: schemaVersion)
    // The writer installs the schema once when it opens the file; a current-version file that
    // holds another schema (a damaged stamp) is not open anywhere yet: it is removed and built
    // again, never written through.
    if case .failure = Self.call(writer, "{\"type\":\"open\",\"path\":\(IndexDispatcher.jsonString(file))}") {
      Self.removeIndexFile(file)
      try Self.call(writer, "{\"type\":\"open\",\"path\":\(IndexDispatcher.jsonString(file))}").get()
    }
    let readers = (0..<max(1, options.readerCount)).map { IndexEngineWorker(label: "Poutine device index reader \($0 + 1)", role: .reader, qos: .userInitiated, runtime: options.runtime) }
    let readFileAtStart = older.first ?? file
    for reader in readers {
      if case .failure(let error) = Self.openReader(reader, readFileAtStart) { throw error }
    }
    let olderVaults = older.first.map { Self.vaults(ofFile: $0, runtime: options.runtime) } ?? []
    let pendingVaults = Dictionary(olderVaults.map { ($0.vaultId, $0.root) }, uniquingKeysWith: { first, _ in first })
    let held: [IndexedVault]
    do {
      held = try WorkerReplyDecoder.decode([IndexedVault].self, from: Self.reply(writer, "{\"type\":\"vaults\"}")) ?? []
    } catch {
      Self.logger.exception("native.device_index.held_vaults", error)
      held = []
    }
    let builtInFile = Set(held.filter { $0.built == true }.map(\.vaultId))
    let readable = readFileAtStart == file ? builtInFile : Set(olderVaults.map(\.vaultId))
    dispatcher = IndexDispatcher(writer: writer, readers: readers, walFrameLimit: options.walFrameLimit, readBudget: options.readBudget) { event, details in
      Self.logger.warn(event, .safe(details.mapValues { .string($0) }))
    }
    state = Mutex(State(readFile: readFileAtStart, pendingVaults: pendingVaults, builtInFile: builtInFile, readable: readable))
    Self.logger.info("native.device_index.ready", .safe(["file": .string(file), "readFile": .string(readFileAtStart), "pendingVaults": .int(pendingVaults.count)]))
    maybeSwitch()
  }

  /// A failed read's outcome JSON (`{"ok":false,"reason":"<code>"}`).
  public static func failureOutcome(reason: String) -> String {
    IndexDispatcher.failureOutcome(reason: reason)
  }

  /// `index-v<N>.sqlite`.
  public static func fileName(_ version: Int) -> String { "index-v\(version).sqlite" }

  /// The schema version of an index file name, or nil for any other file.
  public static func fileVersion(_ name: String) -> Int? {
    guard name.hasPrefix("index-v"), name.hasSuffix(".sqlite") else { return nil }
    return Int(name.dropFirst("index-v".count).dropLast(".sqlite".count))
  }

  /// The vaults an older index file named when the engine opened: each is opened (and so
  /// rebuilt in the new file) by the owner, or skipped.
  public var vaultsPendingRebuild: [(vaultId: String, root: String)] {
    state.withLock { $0.pendingVaults.map { (vaultId: $0.key, root: $0.value) }.sorted { $0.vaultId < $1.vaultId } }
  }

  public var currentReadFile: String { state.withLock { $0.readFile } }

  /// The SQLite the engine runs: the running library's source id and the one the vendored
  /// header (the pin) names. They differ only if another copy's code were running.
  public static var sqliteSourceIDs: (running: String, vendored: String) {
    (SQLiteConnection.sourceID, SQLiteConnection.headerSourceID)
  }

  // MARK: Change broadcasts

  @discardableResult
  public func onChanged(_ listener: @escaping ChangeListener) -> UUID {
    let id = UUID()
    state.withLock { $0.listeners[id] = listener }
    return id
  }

  public func removeListener(_ id: UUID) {
    _ = state.withLock { $0.listeners.removeValue(forKey: id) }
  }

  private func broadcast(_ event: IndexChangedEvent) {
    let current = state.withLock { state -> [ChangeListener] in
      state.broadcasts += 1
      return Array(state.listeners.values)
    }
    for listener in current { listener(event) }
  }

  // MARK: Reads

  /// Whether every vault of `scope` answers reads (built in the file the readers read).
  public func unreadableVaults(_ vaultIds: [String]) -> [String] {
    state.withLock { state in vaultIds.filter { !state.readable.contains($0) } }
  }

  /// One read-model operation for `client` (a web view) over `scopeJson` — one vault id (a JSON
  /// string) or a session's vault set (a JSON array), as the web view sent it; the outcome JSON
  /// (`IndexReadOutcome`, wire JSON). A vault not built in the file answers `unavailable`.
  public func read(client: String, id: Int, op: String, argsJson: String, scopeJson: String, supersedes: String? = nil) async -> String {
    let parsed: Any?
    if let data = scopeJson.data(using: .utf8) {
      do {
        parsed = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
      } catch {
        Self.logger.exception("native.device_index.scope", error)
        return IndexDispatcher.failureOutcome(reason: "scope")
      }
    } else {
      parsed = nil
    }
    let vaultIds = (parsed as? String).map { [$0] } ?? (parsed as? [String]) ?? []
    guard !vaultIds.isEmpty else { return IndexDispatcher.failureOutcome(reason: "scope") }
    let unreadable = unreadableVaults(vaultIds)
    if !unreadable.isEmpty {
      return IndexDispatcher.failureOutcome(reason: "unavailable")
    }
    return await withCheckedContinuation { continuation in
      dispatcher.read(client: client, id: id, op: op, argsJson: argsJson, scopeJson: scopeJson, supersedes: supersedes) { continuation.resume(returning: $0) }
    }
  }

  /// `read` of one vault.
  public func read(client: String, id: Int, op: String, argsJson: String, vaultId: String, supersedes: String? = nil) async -> String {
    await read(client: client, id: id, op: op, argsJson: argsJson, scopeJson: IndexDispatcher.jsonString(vaultId), supersedes: supersedes)
  }

  public func cancel(client: String, id: Int) {
    dispatcher.cancel(client: client, id: id)
  }

  public func cancelClient(_ client: String) {
    dispatcher.cancelClient(client)
  }

  // MARK: Writes

  public func openVault(vaultId: String, root: String) async throws -> OpenVaultResult {
    let reply = try await write(["type": "open-vault", "vaultId": vaultId, "root": root])
    let result = try WorkerReplyDecoder.openVault(reply)
    guard case .opened(let opened, _, _, _, let rekeyed, let retired) = result else { return result }
    let carriedReadable = state.withLock { state -> Bool in
      // Rows re-keyed to the opened id are built as they were under the old one.
      let carriedBuilt = rekeyed.map { state.builtInFile.contains($0.from) } ?? false
      // A retired id's rows are gone (or moved): it answers no read any more.
      for vaultId in retired {
        state.builtInFile.remove(vaultId)
        state.readable.remove(vaultId)
      }
      if carriedBuilt { state.builtInFile.insert(opened) }
      return carriedBuilt && state.readFile == file
    }
    if carriedReadable, let rekeyed { becameReadable(opened, indexVersion: rekeyed.indexVersion) }
    return result
  }

  /// Reindexes the changed paths of a vault in one batch (recording `head` with it when every file was read).
  /// `covered` (a catch-up): the paths of its diff it does not read because the batch just before did (a sync's report).
  public func apply(vaultId: String, root: String, changes: [VaultIndexChange], head: String? = nil, source: IndexWriteSource, covered: [String] = []) async throws -> IndexWriteResult {
    var command: [String: Any] = ["type": "apply", "vaultId": vaultId, "root": root, "changes": changes.map { ["path": $0.path, "status": $0.status] }, "source": source.rawValue]
    if let head { command["head"] = head }
    if !covered.isEmpty { command["covered"] = covered }
    let result = try decodeWrite(try await write(command))
    wrote(result)
    return result
  }

  /// Rebuilds a vault from all its files (its first build, or one whose recorded commit is unknown).
  public func rebuild(vaultId: String, root: String, head: String?) async throws -> IndexWriteResult {
    let result = try decodeWrite(try await write(["type": "rebuild", "vaultId": vaultId, "root": root, "head": head ?? NSNull()]))
    state.withLock { $0.rebuildCount += 1 }
    wrote(result)
    return result
  }

  /// A queue commit made `head` (STORE-11): `changes` is what it changed since `from`, the
  /// commit the vault is recorded at. The writer reads the paths no batch read since (a
  /// snapshot's outside edits; none for a normal save) and records `head` with them; nothing
  /// changes when the vault is not recorded at `from` any more. `pending`: the queue's
  /// uncommitted paths. The result's `indexedCommit` is the commit the vault is indexed up to.
  public func committed(vaultId: String, root: String, from: String, head: String, changes: [VaultIndexChange], pending: [String]) async throws -> IndexWriteResult {
    let command: [String: Any] = [
      "type": "committed", "vaultId": vaultId, "root": root, "from": from, "head": head,
      "changes": changes.map { ["path": $0.path, "status": $0.status] }, "pending": pending,
    ]
    let result = try decodeWrite(try await write(command))
    wrote(result)
    return result
  }

  /// A web view's write to an app-local store (`IndexStoreCommand` JSON: usage, embeddings), in order with the batches.
  public func store(commandJson: String) async throws {
    let reply = try await writeRaw("{\"type\":\"store\",\"command\":\(commandJson)}")
    struct Stored: Decodable {
      var vaultId: String
      var indexVersion: Int
      var changed: Bool
    }
    if let stored = try WorkerReplyDecoder.decode(Stored.self, from: reply), stored.changed {
      broadcast(IndexChangedEvent(vaultId: stored.vaultId, indexVersion: stored.indexVersion, changed: [IndexChangedObject(kind: "embedding")], source: .store))
    }
  }

  private struct ForgetVaultReply: Decodable {
    var root: String
    var forgotten: [String]
  }

  /// The device no longer knows the vault at `root` (its folder grant was revoked, or it left
  /// the device's vault registry; never a web view's unmount): every vault id indexed from that
  /// folder loses its rows (the shared writer's `forgetVaultRoot`) and answers no read any more.
  /// Returns the ids whose rows went.
  @discardableResult
  public func forgetVault(root: String) async throws -> [String] {
    let reply = try await write(["type": "forget-vault", "root": root])
    let forgotten = (try WorkerReplyDecoder.decode(ForgetVaultReply.self, from: reply))?.forgotten ?? []
    let switchable = state.withLock { state -> Bool in
      let fromRoot = state.pendingVaults.filter { $0.value == root }.map(\.key)
      var removedPending = false
      for vaultId in Set(forgotten + fromRoot) {
        state.builtInFile.remove(vaultId)
        state.readable.remove(vaultId)
        if state.pendingVaults.removeValue(forKey: vaultId) != nil { removedPending = true }
      }
      return removedPending
    }
    if switchable { maybeSwitch() }
    return forgotten
  }

  /// The owner can't open a vault the older file named: the switch no longer waits for it.
  public func skipVault(_ vaultId: String) {
    let skipped = state.withLock { $0.pendingVaults.removeValue(forKey: vaultId) != nil }
    if skipped { maybeSwitch() }
  }

  /// Drains the readers and truncates the WAL now (after the writes already submitted).
  public func checkpoint() async throws -> IndexCheckpointResult {
    try await withCheckedThrowingContinuation { continuation in
      dispatcher.checkpoint { continuation.resume(with: $0) }
    }
  }

  /// Every write submitted so far has finished.
  public func writesIdle() async {
    await withCheckedContinuation { continuation in dispatcher.writesIdle { continuation.resume() } }
  }

  public func stats() async -> Stats {
    let writerStats = await writerValue(WriterStats.self, command: "{\"type\":\"stats\"}", event: "native.device_index.stats")
    let vaults = await writerValue([IndexedVault].self, command: "{\"type\":\"vaults\"}", event: "native.device_index.vaults") ?? []
    let counters = dispatcher.stats
    return state.withLock { state in
      Stats(
        file: file, readFile: state.readFile, vaults: vaults, pendingVaults: state.pendingVaults.keys.sorted(),
        reads: counters.reads, readsCancelled: counters.readsCancelled, checkpoints: counters.checkpoints, checkpointsBusy: counters.checkpointsBusy,
        maxWalFrames: counters.maxWalFrames, lastWalFrames: counters.lastWalFrames, heldReadsMax: counters.heldReadsMax,
        writeBatches: writerStats?.writeBatches ?? 0, indexedByVault: writerStats?.indexedByVault ?? [:], indexedPaths: writerStats?.indexedPaths ?? [:],
        broadcasts: state.broadcasts, rebuilds: state.rebuildCount
      )
    }
  }

  /// Stops the engine: cancels the reads, waits for the writes, closes the writer's file.
  public func shutdown() async {
    dispatcher.close()
    await writesIdle()
    do {
      _ = try await writeRaw("{\"type\":\"close\"}")
    } catch {
      Self.logger.exception("native.device_index.close", error)
    }
    for reader in dispatcher.readers {
      reader.queue.sync { _ = reader.context.reader("{\"type\":\"close\",\"jobId\":0}") }
    }
  }

  // MARK: Internals

  private func write(_ command: [String: Any]) async throws -> String {
    let data = try JSONSerialization.data(withJSONObject: command)
    return try await writeRaw(String(decoding: data, as: UTF8.self))
  }

  private func writeRaw(_ commandJson: String) async throws -> String {
    let jobId = state.withLock { state -> Int in
      defer { state.nextJobId += 1 }
      return state.nextJobId
    }
    let request = "{\"jobId\":\(jobId),\"command\":\(commandJson)}"
    return try await withCheckedThrowingContinuation { continuation in
      dispatcher.write(request) { continuation.resume(with: $0) }
    }
  }

  private func decodeWrite(_ reply: String) throws -> IndexWriteResult {
    guard let result = try WorkerReplyDecoder.decode(IndexWriteResult.self, from: reply) else {
      throw IndexEngineError(code: "failed", message: "The index writer answered no batch result.")
    }
    return result
  }

  /// After a batch: what it changed reaches every listener; a first build makes a vault readable.
  private func wrote(_ result: IndexWriteResult) {
    let built = result.source == .rebuild || result.source == .catchUp
    let (wasReadable, inCurrentFile) = state.withLock { state -> (Bool, Bool) in
      if built { state.builtInFile.insert(result.vaultId) }
      return (state.readable.contains(result.vaultId), state.readFile == file)
    }
    // A rebuild replaced the vault's rows wholesale: web views refetch everything of it.
    if !result.changed.isEmpty, wasReadable {
      broadcast(IndexChangedEvent(
        vaultId: result.vaultId, indexVersion: result.indexVersion,
        changed: result.source == .rebuild ? [.everything] : result.changed,
        source: result.source, transitions: result.transitions.isEmpty ? nil : result.transitions
      ))
    }
    if built, inCurrentFile { becameReadable(result.vaultId, indexVersion: result.indexVersion) }
    if result.source == .rebuild {
      let pending = state.withLock { $0.pendingVaults.removeValue(forKey: result.vaultId) != nil }
      if pending { maybeSwitch() }
    }
  }

  private func becameReadable(_ vaultId: String, indexVersion: Int) {
    let added = state.withLock { $0.readable.insert(vaultId).inserted }
    if added { broadcast(IndexChangedEvent(vaultId: vaultId, indexVersion: indexVersion, changed: [.everything], source: .rebuild)) }
  }

  /// Once every vault of the older file is built (or skipped), the readers move to the new file.
  private func maybeSwitch() {
    let start = state.withLock { state -> Bool in
      guard state.readFile != file, state.pendingVaults.isEmpty, !state.switching else { return false }
      state.switching = true
      return true
    }
    guard start else { return }
    dispatcher.switchReaders(to: file) { [self] result in
      switch result {
      case .success:
        let (old, refetch) = state.withLock { state -> (String, Set<String>) in
          let old = state.readFile
          state.readFile = file
          // The readers now read the new file: only what was built in it answers.
          let before = state.readable
          state.readable = state.builtInFile
          state.switching = false
          return (old, before.union(state.builtInFile))
        }
        for vaultId in refetch.sorted() { broadcast(IndexChangedEvent(vaultId: vaultId, indexVersion: 0, changed: [.everything], source: .rebuild)) }
        for older in Self.olderFiles(in: folder, below: schemaVersion) { Self.removeIndexFile(older) }
        Self.logger.info("native.device_index.switched", .safe(["from": .string(old), "to": .string(file)]))
      case .failure(let error):
        state.withLock { $0.switching = false }
        Self.logger.error("native.device_index.switch_failed", .safe(["message": .string(error.message)]))
      }
    }
  }

  private static func reply(_ worker: IndexEngineWorker, _ commandJson: String) -> String {
    worker.queue.sync {
      do {
        return try worker.context.write("{\"jobId\":0,\"command\":\(commandJson)}").get()
      } catch {
        Self.logger.exception("native.device_index.reply", error)
        return "{\"ok\":false}"
      }
    }
  }

  private func writerValue<T: Decodable>(_ type: T.Type, command: String, event: String) async -> T? {
    do {
      return try WorkerReplyDecoder.decode(type, from: try await writeRaw(command))
    } catch {
      Self.logger.exception(event, error)
      return nil
    }
  }

  private static func call(_ worker: IndexEngineWorker, _ commandJson: String) -> Result<Void, IndexEngineError> {
    Result { try WorkerReplyDecoder.check(reply(worker, commandJson)) }.mapError { ($0 as? IndexEngineError) ?? IndexEngineError(code: "failed", message: String(describing: $0)) }
  }

  private static func openReader(_ reader: IndexEngineWorker, _ path: String) -> Result<Void, IndexEngineError> {
    reader.queue.sync {
      switch reader.context.reader("{\"type\":\"open\",\"jobId\":0,\"path\":\(IndexDispatcher.jsonString(path))}") {
      case .success(let text): Result { try WorkerReplyDecoder.check(text) }.mapError { ($0 as? IndexEngineError) ?? IndexEngineError(code: "failed", message: String(describing: $0)) }
      case .failure(let error): .failure(IndexEngineError(code: "failed", message: error.message))
      }
    }
  }

  /// The vaults an older index file holds (read once, through a reader context), [] when it can't be read.
  private static func vaults(ofFile path: String, runtime: JSBundleRuntimeFactory) -> [IndexedVault] {
    let probe = IndexEngineContext(role: .reader, name: "Poutine device index probe", runtime: runtime)
    guard case .success(let opened) = probe.reader("{\"type\":\"open\",\"jobId\":0,\"path\":\(IndexDispatcher.jsonString(path))}") else { return [] }
    defer { _ = probe.reader("{\"type\":\"close\",\"jobId\":0}") }
    do {
      try WorkerReplyDecoder.check(opened)
    } catch {
      Self.logger.exception("native.device_index.probe_open", error)
      return []
    }
    guard case .success(let text) = probe.reader("{\"type\":\"vaults\",\"jobId\":0}") else { return [] }
    do {
      return try WorkerReplyDecoder.decode([IndexedVault].self, from: text) ?? []
    } catch {
      Self.logger.exception("native.device_index.probe_vaults", error)
      return []
    }
  }

  /// Older versions' index files in `folder`, newest first.
  static func olderFiles(in folder: URL, below version: Int) -> [String] {
    let names: [String]
    do {
      names = try FileManager.default.contentsOfDirectory(atPath: folder.path)
    } catch {
      if !VaultFileReads.isAbsent(error) { logger.exception("native.device_index.older_files", error) }
      return []
    }
    return names.compactMap { name in fileVersion(name).flatMap { $0 < version ? (name, $0) : nil } }
      .sorted { $0.1 > $1.1 }
      .map { folder.appendingPathComponent($0.0).path }
  }

  /// Removes an index file that is open nowhere (and its WAL and shared memory).
  static func removeIndexFile(_ path: String) {
    for suffix in ["", "-wal", "-shm"] {
      do {
        try FileManager.default.removeItem(atPath: path + suffix)
      } catch {
        if !VaultFileReads.isAbsent(error) { logger.exception("native.device_index.remove_file", error) }
      }
    }
  }
}
