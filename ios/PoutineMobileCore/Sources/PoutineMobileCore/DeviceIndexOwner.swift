import Foundation
import os
import Synchronization
import PoutineCapture

/// The native contract's read-error event and entry (SE4), under the names the owner uses.
public typealias VaultReadErrorsEvent = NativePluginContracts.PoutineVault.VaultReadErrorsEvent
typealias DeviceIndexReadError = NativePluginContracts.PoutineVault.DeviceIndexReadError
@_exported import PoutineIndexEngine

/// What the owner needs of the app: which folders are vaults this process indexes, and the
/// vault-open catch-up (both injectable for tests).
public struct DeviceIndexOwnerEnvironment: Sendable {
  /// HEAD and the paths changed since `since` (nil `changes`: nothing to diff from — rebuild).
  /// `pending`: queue paths in `changes` that are not committed yet. The catch-up does not read
  /// one the queue already reported. It reads one the queue never reported, once.
  public struct ChangesSince: Equatable, Sendable {
    public var head: String?
    public var changes: [VaultIndexChange]?
    public var pending: [String]

    public init(head: String?, changes: [VaultIndexChange]?, pending: [String] = []) {
      self.head = head
      self.changes = changes
      self.pending = pending
    }
  }

  /// What a queue commit changed since the recorded commit (nil `changes`: git couldn't say),
  /// and the queue's uncommitted paths read with it.
  public struct CommitChanges: Equatable, Sendable {
    public var changes: [VaultIndexChange]?
    public var pending: [String]

    public init(changes: [VaultIndexChange]?, pending: [String]) {
      self.changes = changes
      self.pending = pending
    }
  }

  /// The engine's options (the folder holding the index files: the app container's
  /// Library/Application Support).
  public var engine: DeviceIndexService.Options
  /// Whether `root` (canonical) is a vault this process indexes: the primary or a mounted vault.
  public var isVaultRoot: @Sendable (String) -> Bool
  /// Whether the web view `client` (its `poutine-index:` scheme handler) has the vault at `root`
  /// open: the primary or a vault that web view mounted (SEC-1). Defaults to `isVaultRoot`.
  public var isClientVaultRoot: @Sendable (_ client: String, _ root: String) -> Bool
  /// The vault-open catch-up, run as a job of the vault's write queue (STORE-9, STORE-11).
  public var changesSince: @Sendable (_ root: String, _ since: String?) async throws -> ChangesSince
  /// A queue commit's diff from the recorded commit, run as a job of the vault's write queue (STORE-11).
  public var commitChanges: @Sendable (_ root: String, _ from: String, _ head: String) async throws -> CommitChanges

  public init(
    engine: DeviceIndexService.Options,
    isVaultRoot: @escaping @Sendable (String) -> Bool,
    isClientVaultRoot: (@Sendable (_ client: String, _ root: String) -> Bool)? = nil,
    changesSince: @escaping @Sendable (_ root: String, _ since: String?) async throws -> ChangesSince = DeviceIndexOwnerEnvironment.gitChangesSince,
    commitChanges: @escaping @Sendable (_ root: String, _ from: String, _ head: String) async throws -> CommitChanges = DeviceIndexOwnerEnvironment.gitCommitChanges
  ) {
    self.engine = engine
    self.isVaultRoot = isVaultRoot
    self.isClientVaultRoot = isClientVaultRoot ?? { _, root in isVaultRoot(root) }
    self.changesSince = changesSince
    self.commitChanges = commitChanges
  }

  /// A commit's diff through git (`VaultGitCatchUp.commitChanges`: a libgit2 tree diff from
  /// `from` to `head`, plus the queue's uncommitted paths), as a job of the vault's write queue
  /// so the pending paths are the writes made after the commit.
  public static let gitCommitChanges: @Sendable (String, String, String) async throws -> CommitChanges = { root, from, head in
    let repoPath = URL(fileURLWithPath: root, isDirectory: true)
    let result = try await VaultWriteQueue.forVault(repoPath).perform(.batch, source: .localNative) { _ in
      await VaultGitCatchUp.commitChanges(repoPath: repoPath, from: from, head: head, driver: BundledLibGit2RepositoryDriver())
    }
    return CommitChanges(changes: result.changes?.map { VaultIndexChange(path: $0.path, status: $0.status) }, pending: result.pending)
  }

  /// The catch-up through git (`VaultGitCatchUp`: a libgit2 tree diff from `since` to HEAD plus
  /// the queue's uncommitted paths), as a job of the vault's write queue so no write or commit
  /// lands between the diff and the pending paths it reads.
  public static let gitChangesSince: @Sendable (String, String?) async throws -> ChangesSince = { root, since in
    let repoPath = URL(fileURLWithPath: root, isDirectory: true)
    let result = try await VaultWriteQueue.forVault(repoPath).perform(.batch, source: .localNative) { _ in
      try await VaultGitCatchUp.changes(repoPath: repoPath, since: since, driver: BundledLibGit2RepositoryDriver())
    }
    return ChangesSince(head: result.head, changes: result.changes?.map { VaultIndexChange(path: $0.path, status: $0.status) }, pending: result.pending)
  }
}

/// The ONE per-process owner of the iOS device index (READ-6, APP-5; the desktop's is
/// electron/indexServiceHost.ts with its service): it holds the engine (`DeviceIndexService`:
/// one SQLite file for every vault, one writer, a reader pool, owned checkpoints) and tells it
/// what changed — with no web view involved (STORE-11):
/// (a) every change event of a vault's write queue, coalesced per vault into one batch, and
///     each queue commit (its libgit2 diff from the commit the vault is indexed up to, as a job
///     of the vault's write queue: the paths no batch read are read before the commit is
///     recorded, so a commit is never recorded before every path it changed was read);
/// (b) a sync's report of what it changed (`changedPaths`, a conflict resolution's object),
///     foreground or background, followed by a catch-up from the recorded commit to the new
///     HEAD that reads no path the sync's batch just read and no uncommitted queue path the
///     queue already reported (its batch reads that, once);
/// (c) when it first opens a vault: the git catch-up as a job of the vault's write queue, or a
///     full rebuild when the index records no commit.
/// Every message for one vault goes through one chain, in order. Its change broadcasts reach
/// every bridge through `events`; web views read through `read` (the `poutine-index:` scheme),
/// native screens (the iPad paper editor) through `nativeRead`, in-process.
public final class DeviceIndexOwner: Sendable {
  public enum VaultReady: Equatable, Sendable {
    /// `readErrors`: the vault files the index could not read (vault-relative); they keep their previous rows.
    case ready(vaultId: String, readErrors: [VaultIndexReadError])
    case rootConflict(vaultId: String, existingRoot: String)
    case notAVault(String)
    case failed(String)
  }

  /// After the writes reported for a vault so far were indexed: its index version and how many objects the last batch changed.
  public struct Indexed: Equatable, Sendable {
    public var vaultId: String
    public var indexVersion: Int
    public var changed: Int
  }

  private enum VaultState: Sendable {
    case open(vaultId: String)
    case refused(vaultId: String, existingRoot: String)
    case failed(vaultId: String, message: String)
  }

  private static let logger = PoutineNativeLogger(category: "device-index")

  /// Marks `folder` (the device index's, which the engine created) as excluded from device
  /// backups (PV11). The vault, CaptureOutbox and speech journal are user data and stay in backup.
  @discardableResult
  static func excludeFromBackup(_ folder: URL) -> Bool {
    var url = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    do {
      try url.setResourceValues(values)
      return true
    } catch {
      return false
    }
  }
  private static let settingsPath = "settings/settings.yaml"
  /// Set once, by the first `install`.
  private static let installed = Mutex<DeviceIndexOwner?>(nil)

  /// The process's owner (`install` runs at launch).
  public static var shared: DeviceIndexOwner? { installed.withLock { $0 } }

  /// Installs the process's one owner (once; later calls return the first).
  @discardableResult
  public static func install(_ environment: DeviceIndexOwnerEnvironment) -> DeviceIndexOwner {
    installed.withLock { installed in
      if let installed { return installed }
      let owner = DeviceIndexOwner(environment: environment)
      owner.observeWriteQueues()
      installed = owner
      return owner
    }
  }

  /// Every change broadcast, for every live bridge (APP-5).
  public let events = NativeEventFanout<IndexChangedEvent>()

  /// A batch that added or cleared a vault file's read error (SE4): every live bridge shows it as it happens.
  public let readErrorEvents = NativeEventFanout<VaultReadErrorsEvent>()

  private struct State {
    var engine: DeviceIndexService?
    var engineFailure: String?
    var vaults: [String: VaultState] = [:]
    var openings: [String: Task<VaultState, Never>] = [:]
    /// Per vault: the steps waiting to run, in order, and whether its one worker is draining them.
    var chainSteps: [String: StepFIFO<@Sendable () async -> Void>] = [:]
    var chainRunning: Set<String> = []
    /// The drained FIFOs' work so far (tests: a backlog drains in linear work).
    var retiredChainWork = StepFIFOWork()
    var queued: [String: [(path: String, status: String)]] = [:]
    /// Paths a queue change event has reported for this root since the observer was installed.
    /// Pending paths in this set are the queue batch's read. A pending path missing from it
    /// landed before `observeWriteQueues`, so the catch-up reads it once (S21i).
    var reportedByQueue: [String: Set<String>] = [:]
    var indexedCommits: [String: String?] = [:]
    var lastIndexed: [String: Indexed] = [:]
    /// Per vault root: the files the index could not read, by vault-relative path (a rebuild reports
    /// them all again; a batch clears the paths it read and adds what it could not).
    var readErrors: [String: [String: String]] = [:]
    var builtOnce: Set<String> = []
    /// Vaults whose open just rebuilt them (no recorded commit): an explicit rebuild that opened the vault skips its own.
    var rebuiltOnOpen: Set<String> = []
    var forwardedPaths: [String: [String: Int]] = [:]
    var nativeReadCount = 0
    var observers: [UUID] = []
    /// Work the queue observers started (a commit, a restore): `idle()` waits for it too.
    var observed: [UUID: Task<Void, Never>] = [:]
    /// Tracked tasks that ended before `track` stored them: `track` stores nothing for them.
    var observedEndedEarly: Set<UUID> = []
    /// Tests: runs with a task `track` started, before it stores it.
    var trackStartedHook: (@Sendable (Task<Void, Never>) -> Void)?
    /// Tests: runs (with the vault root) after a flush took the vault's queued writes, before it waits for them.
    var flushClaimedHook: (@Sendable (String) async -> Void)?
  }

  private let environment: DeviceIndexOwnerEnvironment
  private let state = OSAllocatedUnfairLock(uncheckedState: State())
  private let probe = DispatchQueue(label: "Poutine device index vault keys")
  private let keyContextStore = OSAllocatedUnfairLock<IndexEngineContext?>(uncheckedState: nil)

  private func locked<T>(_ body: (inout State) throws -> T) rethrows -> T {
    try state.withLockUnchecked { try body(&$0) }
  }

  private func keyContext() -> IndexEngineContext {
    keyContextStore.withLockUnchecked { stored in
      if let stored { return stored }
      let created = IndexEngineContext(role: .reader, name: "Poutine device index vault keys", runtime: environment.engine.runtime)
      stored = created
      return created
    }
  }

  public init(environment: DeviceIndexOwnerEnvironment) {
    self.environment = environment
  }

  deinit {
    for id in state.withLockUnchecked({ $0.observers }) {
      VaultWriteQueue.removeChangeObserver(id)
      VaultWriteQueue.removeCommitObserver(id)
      VaultWriteQueue.removeRestoreObserver(id)
    }
  }

  /// (a) The queues' change events and commits (every vault's queue, native or web-view writes).
  public func observeWriteQueues() {
    let changes = VaultWriteQueue.addChangeObserver { [weak self] event in
      for change in event.changes { self?.queueChanged(root: event.root, path: change.relativePath, deleted: change.event == .unlink) }
    }
    let commits = VaultWriteQueue.addCommitObserver { [weak self] event in
      self?.queueCommitted(root: event.root, parent: event.parent, head: event.head)
    }
    let restores = VaultWriteQueue.addRestoreObserver { [weak self] root in
      guard let self else { return }
      self.track { await self.vaultRestored(root: root) }
    }
    locked { s in s.observers = [changes, commits, restores] }
  }

  /// The engine, opened on first use (lazily: launch never waits for it).
  public func service() throws -> DeviceIndexService {
    try locked { s in
      if let engine = s.engine { return engine }
      do {
        // STORE-11: no other app reaches the vault, so every write reaches the index as a queue
        // change or a sync's report and is read by that batch; a commit reads only the paths no
        // batch read (S21c, S21e: a save is read once).
        let opened = try DeviceIndexService(options: environment.engine)
        // PV11: the index rebuilds from the vault, so it stays out of iCloud and iTunes backups.
        if !Self.excludeFromBackup(environment.engine.folder) {
          Self.logger.warn("native.device_index.backup_exclusion_failed")
        }
        opened.onChanged { [weak self] event in self?.events.publish(event) }
        s.engine = opened
        let pending = opened.vaultsPendingRebuild
        if !pending.isEmpty { Task { await self.rebuildPendingVaults(pending) } }
        return opened
      } catch {
        s.engineFailure = String(describing: error)
        Self.logger.error("native.device_index.open_failed", .safe(["message": .string(s.engineFailure ?? "")]))
        throw error
      }
    }
  }

  // MARK: Web views

  /// One read-model operation for a web view (`client`); the outcome JSON. SEC-1: the web view
  /// reads only the vaults it has open (the primary vault and those it mounted beside it,
  /// `isClientVaultRoot`), each once it is open here: any other vault in the read's scope is
  /// refused, even one another window mounted, so a vault that was unmounted keeps its rows in
  /// the index but answers no web view.
  public func read(client: String, id: Int, op: String, argsJson: String, scopeJson: String, supersedes: String?) async -> String {
    let allowed = mountedVaultIds(client: client)
    let outside = Self.scopeVaultIds(scopeJson).filter { !allowed.contains($0) }
    if !outside.isEmpty {
      return DeviceIndexService.failureOutcome(reason: "unavailable")
    }
    do {
      return try await service().read(client: client, id: id, op: op, argsJson: argsJson, scopeJson: scopeJson, supersedes: supersedes)
    } catch {
      return DeviceIndexService.failureOutcome(reason: "unavailable")
    }
  }

  public func cancel(client: String, id: Int) {
    (try? service())?.cancel(client: client, id: id) // best-effort: a cancel when the index service is already gone
  }

  /// A web view went away (closed, reloaded): its reads are cancelled.
  public func cancelClient(_ client: String) {
    locked { s in s.engine }?.cancelClient(client)
  }

  // MARK: Native screens

  /// One read-model operation for a native screen of this process (the iPad paper editor): the
  /// same registered operation a web view sends (READ-7), run by this owner's readers with no web
  /// view and no scheme hop. The vault at `root` answers once it is open and built; a folder that
  /// is no indexed vault, a refused copy, an engine that would not open or a failed read answer
  /// `.unavailable`, never an empty value (READ-2, READ-5). `client` names the screen, so
  /// `cancelClient` drops its reads when it closes.
  public func nativeRead(client: String, op: String, argsJson: String, root rawRoot: String) async -> NativeIndexRead {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return .unavailable("\(rawRoot) is not an open vault.") }
    let vaultId: String
    if case .open(let openId)? = locked({ s in s.vaults[root] }) {
      vaultId = openId
    } else {
      switch await vaultReady(root: root) {
      case .ready(let readyId, _): vaultId = readyId
      case .rootConflict: return .unavailable("The device index refused this vault as a copy.")
      case .notAVault(let message), .failed(let message): return .unavailable(message)
      }
    }
    let id = locked { s -> Int in
      s.nativeReadCount += 1
      return s.nativeReadCount
    }
    let outcome: String
    do {
      outcome = try await service().read(client: client, id: id, op: op, argsJson: argsJson, vaultId: vaultId)
    } catch {
      return .unavailable("The device index is unavailable: \(error)")
    }
    return NativeIndexRead(outcomeJson: outcome)
  }

  /// A store write named a vault the app has not mounted (SEC-1).
  public struct DeviceIndexStoreRefused: Error, CustomStringConvertible {
    public let vaultId: String
    public var description: String { "This web view has not mounted \(vaultId.isEmpty ? "a vault" : vaultId)." }
  }

  /// The ids of the open vaults the web view `client` has open: what it may read (SEC-1).
  public func mountedVaultIds(client: String) -> Set<String> {
    let open = locked { s in s.vaults.compactMap { root, state -> (String, String)? in
      if case .open(let vaultId) = state { return (root, vaultId) }
      return nil
    } }
    return Set(open.filter { environment.isClientVaultRoot(client, $0.0) }.map(\.1))
  }

  /// The vault ids a read's scope JSON names (one id, or an array of them); unreadable JSON names none.
  static func scopeVaultIds(_ scopeJson: String) -> [String] {
    guard let value = SurfacedMobileFailure.optional("mobile.device_index_owner.json_object", { try JSONSerialization.jsonObject(with: Data(scopeJson.utf8), options: [.fragmentsAllowed]) }) else { return [] }
    if let one = value as? String { return one.isEmpty ? [] : [one] }
    return (value as? [Any] ?? []).compactMap { $0 as? String }.filter { !$0.isEmpty }
  }

  /// A web view's write to an app-local store (usage telemetry, embedding vectors), only for a
  /// vault the web view `client` has open (SEC-1, as for reads).
  public func store(client: String, commandJson: String) async throws {
    let command = (SurfacedMobileFailure.optional("mobile.device_index_owner.json_object_2", { try JSONSerialization.jsonObject(with: Data(commandJson.utf8)) })) as? [String: Any]
    let vaultId = command?["vaultId"] as? String ?? ""
    guard !vaultId.isEmpty, mountedVaultIds(client: client).contains(vaultId) else {
      throw DeviceIndexStoreRefused(vaultId: vaultId)
    }
    try await service().store(commandJson: commandJson)
  }

  /// A web view waits for its vault: opened, built and caught up to HEAD (reads are served
  /// from then on), or refused as a copy (the copied-vault flow).
  public func vaultReady(root rawRoot: String) async -> VaultReady {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return .notAVault("\(rawRoot) is not an open vault.") }
    let state = await chain(root) { await self.ensureVault(root) }
    switch state {
    case .open(let vaultId)?:
      let errors = locked { s in s.readErrors[root] ?? [:] }
      return .ready(vaultId: vaultId, readErrors: errors.sorted { $0.key < $1.key }.map { VaultIndexReadError(path: $0.key, message: $0.value) })
    case .refused(let vaultId, let existingRoot)?: return .rootConflict(vaultId: vaultId, existingRoot: existingRoot)
    case .failed(_, let message)?: return .failed(message)
    case nil: return .notAVault("\(rawRoot) is not an open vault.")
    }
  }

  /// Read-your-writes: every write the vault's queue reported so far is indexed.
  public func indexed(root rawRoot: String) async -> Indexed? {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return nil }
    await flush(root)
    await waitForChain(root)
    return locked { s in s.lastIndexed[root] }
  }

  /// The explicit "Rebuild index" of a vault: every file read again, HEAD recorded.
  public func rebuild(root rawRoot: String) async -> Indexed? {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return nil }
    await flush(root)
    return await chain(root) {
      let wasOpen = self.locked { s in s.vaults[root] != nil }
      guard case .open(let vaultId)? = await self.ensureVault(root) else { return nil }
      // Opening it just read every file (its first build): don't read them all again.
      if !wasOpen, self.locked({ s in s.rebuiltOnOpen.remove(root) != nil }) {
        return self.locked { s in s.lastIndexed[root] }
      }
      do {
        let head = try await self.environment.changesSince(root, nil).head
        self.noteWrite(root, try await self.service().rebuild(vaultId: vaultId, root: root, head: head))
      } catch {
        Self.logger.warn("native.device_index.rebuild_failed", .safe(["message": .string(String(describing: error))]))
      }
      return self.locked { s in s.lastIndexed[root] }
    }
  }

  /// The folder the index holds `vaultId` from when `root` (carrying that id) is a copy of it.
  public func copiedVaultOriginal(vaultId: String, root rawRoot: String) async -> String? {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return nil }
    let state = await chain(root) { await self.ensureVault(root) }
    if case .refused(let refusedId, let existingRoot)? = state, refusedId == vaultId { return existingRoot }
    return nil
  }

  // MARK: Triggers

  /// The owner opens a vault (a mount, a launch, a web view's boot): indexed from now on.
  @discardableResult
  public func vaultOpened(root rawRoot: String) async -> VaultReady {
    await vaultReady(root: rawRoot)
  }

  /// (a) One change event of a vault's write queue (vault-relative `/` path).
  public func queueChanged(root rawRoot: String, path: String, deleted: Bool) {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return }
    let first = locked { s -> Bool in
      var reported = s.reportedByQueue[root] ?? []
      reported.insert(path)
      s.reportedByQueue[root] = reported
      let isFirst = s.queued[root] == nil
      var list = s.queued[root] ?? []
      list.removeAll { $0.path == path }
      list.append((path: path, status: deleted ? "D" : "M"))
      s.queued[root] = list
      return isFirst
    }
    if first {
      // One batch per burst: the next turn takes everything queued by then.
      DispatchQueue.global(qos: .utility).async { Task { await self.flush(root) } }
    }
  }

  /// (a) A queue commit made `head` on top of `parent` (after the writes it holds were reported).
  /// A save commit stages the whole dirty tree, so it can hold paths no batch read (STORE-11):
  /// the vault is caught up by libgit2 from the commit it is recorded at (`parent`, normally; an
  /// older one when an earlier commit could not be recorded) to `head`, the writer reads the
  /// changed paths no batch read yet (none, for a normal save) and records `head` with them.
  /// When the diff can't be computed nothing is recorded: the next commit or catch-up repairs it.
  public func queueCommitted(root rawRoot: String, parent: String?, head: String) {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return }
    track {
      await self.flush(root)
      await self.chain(root) {
        guard case .open(let vaultId)? = self.locked({ s in s.vaults[root] }) else { return }
        let recorded = self.locked({ s in s.indexedCommits[root] ?? nil })
        guard recorded != head else { return }
        guard let from = recorded else {
          // No build commit is known (the index was built before the vault had a commit): the
          // vault is read in full once, which records HEAD, so later commits diff from it.
          do {
            try await self.catchUp(root: root, vaultId: vaultId, since: nil)
          } catch {
            Self.logger.warn("native.device_index.commit_failed", .safe(["message": .string(String(describing: error))]))
          }
          return
        }
        do {
          let diff = try await self.environment.commitChanges(root, from, head)
          guard let changes = diff.changes else {
            Self.logger.warn("native.device_index.commit_diff_failed", .safe(["parentIsRecorded": .bool(parent == from)]))
            return
          }
          let result = try await self.service().committed(vaultId: vaultId, root: root, from: from, head: head, changes: changes, pending: diff.pending)
          self.noteWrite(root, result, read: changes.map(\.path))
          if result.indexedCommit == head { self.keepReportedPending(root, pending: diff.pending) }
        } catch {
          Self.logger.warn("native.device_index.commit_failed", .safe(["message": .string(String(describing: error))]))
        }
      }
    }
  }

  /// (b) A sync's report of the paths it changed in the vault at `root` (`nil`: it couldn't say).
  public func syncChanged(root rawRoot: String, changes: [VaultIndexChange]?) async {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root), changes?.isEmpty != true else { return }
    await flush(root)
    await chain(root) {
      guard case .open(let vaultId)? = await self.ensureVault(root) else { return }
      do {
        if let changes {
          self.noteWrite(root, try await self.service().apply(vaultId: vaultId, root: root, changes: changes, source: .sync), read: changes.map(\.path))
        }
        // A sync merged or fast-forwarded commits the vault is not recorded at: catch up from the
        // recorded commit to the new HEAD (the sync's paths are already indexed), so HEAD is
        // recorded and the next catch-up stays small.
        let since = self.locked { s in s.indexedCommits[root] ?? nil }
        try await self.catchUp(root: root, vaultId: vaultId, since: since, alreadyIndexed: Set((changes ?? []).map(\.path)))
      } catch {
        Self.logger.warn("native.device_index.sync_index_failed", .safe(["message": .string(String(describing: error))]))
      }
    }
  }

  /// A restore replaced the vault's history: it is opened again (a catch-up from the commit the
  /// index records, a diff in whichever direction, or a rebuild when the history lacks it).
  public func vaultRestored(root rawRoot: String) async {
    let root = Self.canonical(rawRoot)
    guard environment.isVaultRoot(root) else { return }
    await flush(root)
    _ = await chain(root) { () -> VaultState? in
      self.locked { s in
        _ = s.vaults.removeValue(forKey: root)
        _ = s.builtOnce.remove(root)
      }
      return await self.ensureVault(root)
    }
  }

  /// The device no longer knows the vault at `root`: its folder grant was revoked, or it left
  /// the device's vault registry (never a web view's unmount: a vault the device still knows
  /// keeps its rows, so reopening it is instant). After the vault's queued writes and chain, every
  /// row indexed from that folder goes and the owner forgets its state, so a later mount opens
  /// and builds it afresh. Returns the vault ids whose rows went. Runs whether or not the folder
  /// is still a vault root: a removed vault's rows go too.
  @discardableResult
  public func forgetVault(root rawRoot: String) async -> [String] {
    let root = Self.canonical(rawRoot)
    locked { s in _ = s.queued.removeValue(forKey: root) }
    return await chain(root) { () -> [String] in
      do {
        let forgotten = try await self.service().forgetVault(root: root)
        self.locked { s in
          _ = s.vaults.removeValue(forKey: root)
          _ = s.lastIndexed.removeValue(forKey: root)
          _ = s.indexedCommits.removeValue(forKey: root)
          _ = s.readErrors.removeValue(forKey: root)
          _ = s.builtOnce.remove(root)
          _ = s.rebuiltOnOpen.remove(root)
          _ = s.reportedByQueue.removeValue(forKey: root)
        }
        if !forgotten.isEmpty { Self.logger.info("native.device_index.vault_forgotten", .safe(["count": .int(forgotten.count)])) }
        return forgotten
      } catch {
        Self.logger.warn("native.device_index.vault_forget_failed", .safe(["message": .string(String(describing: error))]))
        return []
      }
    }
  }

  /// Runs `operation` (started by a queue observer) so that `idle()` waits for it. The task can
  /// end before `track` stores it: it then marks itself ended and `track` stores nothing, so no
  /// ended task stays in `observed` (where `idle()` stopped at it, before later work had run).
  private func track(_ operation: @escaping @Sendable () async -> Void) {
    let id = UUID()
    let task = Task {
      await operation()
      self.locked { s in
        if s.observed.removeValue(forKey: id) == nil { s.observedEndedEarly.insert(id) }
      }
    }
    locked { s in s.trackStartedHook }?(task)
    locked { s in
      if s.observedEndedEarly.remove(id) == nil { s.observed[id] = task }
    }
  }

  /// Tests: run `hook` with each task `track` starts, before it stores it.
  // periphery:ignore - read only by tests
  func setTrackStartedHook(_ hook: (@Sendable (Task<Void, Never>) -> Void)?) {
    locked { s in s.trackStartedHook = hook }
  }

  /// Tests: how many tracked tasks `idle()` would wait for.
  // periphery:ignore - read only by tests
  var observedCount: Int { locked { s in s.observed.count } }

  /// Every message sent for the vaults so far has been handled (tests, background windows).
  public func idle() async {
    while let pending = locked({ s in s.observed.values.first }) {
      await pending.value
      if locked({ s in s.observed.values.contains(where: { $0 == pending }) }) { break }
    }
    let roots = locked { s in Array(s.queued.keys) }
    for root in roots { await flush(root) }
    let busy = locked { s in Array(s.chainRunning) }
    for root in busy { await waitForChain(root) }
    if let engine = locked({ s in s.engine }) { await engine.writesIdle() }
  }

  /// Tests: pause a flush between taking the queued writes and waiting for them to be indexed.
  // periphery:ignore - read only by tests
  func setFlushClaimedHook(_ hook: (@Sendable (String) async -> Void)?) {
    locked { s in s.flushClaimedHook = hook }
  }

  /// Per vault and path: how many queue batches named it (tests: one indexing pass).
  public var forwardedPathCounts: [String: [String: Int]] { locked { s in s.forwardedPaths } }

  // MARK: The chain of one vault

  /// Runs `step` after every earlier step for `root` (one ordered chain per vault). The steps
  /// wait in a FIFO that one worker task drains, and a caller waits on a continuation: a backlog
  /// of thousands of steps is no chain of tasks awaiting tasks (whose priority escalation, when
  /// a higher-priority caller waits on the last one, recursed through every link and overflowed
  /// the stack). A continuation escalates nothing, so the worker runs at `drainPriority` whoever
  /// started it: a user's step queued behind a background caller's backlog is not run at
  /// background priority.
  private func chain<T: Sendable>(_ root: String, _ step: @escaping @Sendable () async -> T) async -> T {
    await withCheckedContinuation { (continuation: CheckedContinuation<T, Never>) in
      locked { s in enqueueLocked(root, into: &s) { continuation.resume(returning: await step()) } }
    }
  }

  /// Appends `step` to `root`'s chain, starting its worker when none is draining it. The caller
  /// holds `lock`, so whatever it took under the same lock is on the chain before anyone can look.
  private func enqueueLocked(_ root: String, into state: inout State, _ step: @escaping @Sendable () async -> Void) {
    // Not `chainSteps[root, default:]`: a class's method reads that subscript's getter, which
    // never stores the default, so the step would go into a FIFO nobody drains.
    if state.chainSteps[root] == nil { state.chainSteps[root] = StepFIFO() }
    state.chainSteps[root]?.append(step)
    if state.chainRunning.insert(root).inserted { Task(priority: Self.drainPriority) { await self.drainChain(root) } }
  }

  /// The chain worker's priority: its steps are the index updates the user sees (UI-visible reads
  /// wait on them), so it never inherits a background caller's priority.
  static let drainPriority: TaskPriority = .userInitiated

  /// Takes `root`'s steps one at a time, in order, each in O(1) under `lock` (the FIFO is a
  /// reference: nothing copies it).
  private func drainChain(_ root: String) async {
    while let step = locked({ s -> (@Sendable () async -> Void)? in
      guard let steps = s.chainSteps[root], let first = steps.popFirst() else {
        if let steps = s.chainSteps.removeValue(forKey: root) { s.retiredChainWork.add(steps.work) }
        s.chainRunning.remove(root)
        return nil
      }
      return first
    }) {
      await step()
    }
  }

  /// Tests: how many steps wait on `root`'s chain (the running one excluded).
  // periphery:ignore - read only by tests
  func chainWaitingCount(_ root: String) -> Int { locked { s in s.chainSteps[root]?.count ?? 0 } }

  /// Tests: every chain's steps taken and elements moved so far.
  // periphery:ignore - read only by tests
  var chainWork: StepFIFOWork {
    locked { s in s.chainSteps.values.reduce(into: s.retiredChainWork) { $0.add($1.work) } }
  }

  /// Every step queued for `root` so far has run.
  private func waitForChain(_ root: String) async {
    guard locked({ s in s.chainRunning.contains(root) }) else { return }
    await chain(root) {}
  }

  /// Indexes the writes queued for `root` so far, as one step of its chain. Taking them off
  /// `queued` and putting their step on the chain is one critical section: `indexed` (which
  /// flushes, then waits for the chain) never finds them in neither place, so it can't return
  /// before a write the queue already reported is read.
  private func flush(_ root: String) async {
    let (claimed, hook) = locked { s -> (Bool, (@Sendable (String) async -> Void)?) in
      guard let changes = s.queued.removeValue(forKey: root), !changes.isEmpty else { return (false, nil) }
      enqueueLocked(root, into: &s) { await self.forward(changes, root: root) }
      return (true, s.flushClaimedHook)
    }
    guard claimed else { return }
    await hook?(root)
    await waitForChain(root)
  }

  /// The queued writes' batch (a step of the vault's chain).
  private func forward(_ changes: [(path: String, status: String)], root: String) async {
    // The vault's own identity changed (an unstamped vault given its durable id, a copy the
    // owner refused given its own): it is indexed under the new one, the old id retired.
    if changes.contains(where: { $0.path == Self.settingsPath }) {
      let current = self.locked { s in s.vaults[root] }
      let heldId: String?
      switch current {
      case .open(let vaultId)?, .refused(let vaultId, _)?: heldId = vaultId
      default: heldId = nil
      }
      if let heldId, heldId != self.vaultKey(root) {
        self.locked { s in _ = s.vaults.removeValue(forKey: root) }
      }
    }
    guard case .open(let vaultId)? = await self.ensureVault(root) else { return }
    self.locked { s in
      var counts = s.forwardedPaths[vaultId] ?? [:]
      for change in changes { counts[change.path, default: 0] += 1 }
      s.forwardedPaths[vaultId] = counts
    }
    do {
      let list = changes.map { VaultIndexChange(path: $0.path, status: $0.status) }
      self.noteWrite(root, try await self.service().apply(vaultId: vaultId, root: root, changes: list, source: .queue), read: list.map(\.path))
    } catch {
      Self.logger.warn("native.device_index.forward_failed", .safe(["message": .string(String(describing: error))]))
    }
  }

  /// The vault's state, opening it (and catching it up) first when the engine does not hold it yet. On the vault's chain.
  private func ensureVault(_ root: String) async -> VaultState? {
    guard environment.isVaultRoot(root) else { return nil }
    let (known, opening) = locked { s in (s.vaults[root], s.openings[root]) }
    if let known { return known }
    if let opening { return await opening.value }
    let vaultId = vaultKey(root)
    let ready = Task { () -> VaultState in
      do {
        return try await self.openVault(root: root, vaultId: vaultId)
      } catch {
        Self.logger.error("native.device_index.open_vault_failed", .safe(["message": .string(String(describing: error))]))
        return .failed(vaultId: vaultId, message: String(describing: error))
      }
    }
    locked { s in s.openings[root] = ready }
    let state = await ready.value
    locked { s in
      s.openings.removeValue(forKey: root)
      if case .failed = state {
        // A failed open is tried again on the vault's next change.
        s.vaults.removeValue(forKey: root)
      } else {
        s.vaults[root] = state
      }
    }
    return state
  }

  private func openVault(root: String, vaultId: String) async throws -> VaultState {
    locked { s in _ = s.rebuiltOnOpen.remove(root) }
    let opened = try await service().openVault(vaultId: vaultId, root: root)
    switch opened {
    case .rootConflict(_, _, let existingRoot, _):
      Self.logger.warn("native.device_index.vault_root_conflict", .safe(["vaultId": .string(vaultId)]))
      return .refused(vaultId: vaultId, existingRoot: existingRoot)
    case .opened(_, _, let indexedCommit, let movedFrom, _, _):
      if movedFrom != nil { Self.logger.info("native.device_index.vault_moved", .safe(["vaultId": .string(vaultId)])) }
      locked { s in s.indexedCommits[root] = indexedCommit }
      if try await catchUp(root: root, vaultId: vaultId, since: indexedCommit) {
        locked { s in _ = s.rebuiltOnOpen.insert(root) }
      }
      return .open(vaultId: vaultId)
    }
  }

  /// Brings the vault up to HEAD from the commit it is indexed up to: the paths committed between
  /// them as one batch that records HEAD, or a full rebuild when the index records no commit the
  /// repository knows. `alreadyIndexed`: paths the batch just before read (a sync's report), not
  /// read again. `pending` paths the queue already reported are its uncommitted writes: its
  /// batch reads them, so this one does not, and they stay read for the commit that later stages
  /// them (S21d: a window write between a sync report and this catch-up is read once, not by
  /// the catch-up and again by that commit). A pending path the queue never reported landed
  /// before the observer: it is read once here, as the queue batch would have, and not named in
  /// the catch-up apply, so recording HEAD does not forget that read and the commit does not
  /// read it again (S21i).
  /// Returns whether it rebuilt the vault.
  @discardableResult
  private func catchUp(root: String, vaultId: String, since: String?, alreadyIndexed: Set<String> = []) async throws -> Bool {
    let diff = try await environment.changesSince(root, since)
    let builtBefore = locked { s in s.builtOnce.contains(root) }
    if let changes = diff.changes {
      let pending = Set(diff.pending)
      let reported = locked { s in s.reportedByQueue[root] ?? [] }
      let missed = changes.filter { pending.contains($0.path) && !reported.contains($0.path) && !alreadyIndexed.contains($0.path) }
      if !missed.isEmpty {
        // A queue apply, not the catch-up apply: the catch-up apply forgets every path it names
        // when it records HEAD, and the commit would then read this write again.
        let read = missed.map(\.path)
        noteWrite(root, try await service().apply(vaultId: vaultId, root: root, changes: missed, source: .queue), read: read)
        locked { s in
          var known = s.reportedByQueue[root] ?? []
          known.formUnion(read)
          s.reportedByQueue[root] = known
        }
      }
      // A committed path the queue reported since HEAD was recorded was read by its queue batch
      // (a snapshot commit staged a window write before this diff): covered, not read again.
      let unread = changes.filter { !alreadyIndexed.contains($0.path) && !pending.contains($0.path) && !reported.contains($0.path) }
      let covered = changes.filter { (alreadyIndexed.contains($0.path) || reported.contains($0.path)) && !pending.contains($0.path) }.map(\.path)
      if !unread.isEmpty || !covered.isEmpty || (diff.head != nil && diff.head != since) || !builtBefore {
        let result = try await service().apply(vaultId: vaultId, root: root, changes: unread, head: diff.head, source: .catchUp, covered: covered)
        noteWrite(root, result, read: unread.map(\.path))
        if diff.head != nil, result.indexedCommit == diff.head { keepReportedPending(root, pending: diff.pending) }
      }
    } else {
      noteWrite(root, try await service().rebuild(vaultId: vaultId, root: root, head: diff.head))
      locked { s in _ = s.builtOnce.insert(root) }
      return true
    }
    locked { s in _ = s.builtOnce.insert(root) }
    return false
  }

  /// HEAD is recorded: a path the queue reported is covered for the catch-up only while it is
  /// uncommitted (`pending`) or the commit that holds it is not recorded yet. Later changes to
  /// a committed path (a merge) come through a sync or a catch-up and are read.
  private func keepReportedPending(_ root: String, pending: [String]) {
    locked { s in
      if let reported = s.reportedByQueue[root] { s.reportedByQueue[root] = reported.intersection(pending) }
    }
  }

  /// `read`: the vault-relative paths the batch read (nil for a rebuild, which read every file).
  private func noteWrite(_ root: String, _ result: IndexWriteResult, read: [String]? = nil) {
    let readErrorEvent: VaultReadErrorsEvent? = locked { s in
      s.indexedCommits[root] = result.indexedCommit
      // A batch that changed nothing (a save's commit, which reads no path the queue's batch did
      // not) leaves the vault at the version of the last batch that did: keep reporting that
      // batch, so a scene waiting for its save still waits for that version's broadcast.
      let previous = s.lastIndexed[root]
      let keepsVersion = result.changed.isEmpty && previous?.vaultId == result.vaultId && previous?.indexVersion == result.indexVersion
      if !keepsVersion {
        s.lastIndexed[root] = Indexed(vaultId: result.vaultId, indexVersion: result.indexVersion, changed: result.changed.count)
      }
      let before = s.readErrors[root] ?? [:]
      var errors = read == nil ? [:] : before
      for path in read ?? [] { errors.removeValue(forKey: path) }
      let prefix = root.hasSuffix("/") ? root : root + "/"
      var batchErrors: [DeviceIndexReadError] = []
      for error in result.errors {
        let path = error.path.hasPrefix(prefix) ? String(error.path.dropFirst(prefix.count)) : error.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        errors[path] = error.message
        batchErrors.append(DeviceIndexReadError(path: path, message: error.message))
      }
      s.readErrors[root] = errors
      // Only a batch that adds an error or clears one says anything.
      let clearedSome = before.keys.contains { errors[$0] == nil }
      guard !batchErrors.isEmpty || clearedSome else { return nil }
      return VaultReadErrorsEvent(root: root, readPaths: read, errors: batchErrors)
    }
    if let readErrorEvent { readErrorEvents.publish(readErrorEvent) }
  }

  /// The older version's file named these vaults: build each in the new file (or say it can't).
  private func rebuildPendingVaults(_ pending: [(vaultId: String, root: String)]) async {
    for vault in pending {
      let root = Self.canonical(vault.root)
      let state = environment.isVaultRoot(root) ? await chain(root) { await self.ensureVault(root) } : nil
      if case .open(let vaultId)? = state, vaultId == vault.vaultId { continue }
      (SurfacedMobileFailure.optional("mobile.device_index_owner.service", { try service() }))?.skipVault(vault.vaultId)
    }
  }

  /// The key the vault at `root` is indexed under (its stamped id, else its path id: the TS rule).
  private func vaultKey(_ root: String) -> String {
    probe.sync { (SurfacedMobileFailure.optional("mobile.device_index_owner.vault_key", { try keyContext().vaultKey(root: root).get() })) ?? root }
  }

  /// The canonical vault root (symlinks resolved, `/private/var/...`), as the write queue keys it.
  public static func canonical(_ root: String) -> String {
    VaultWriteQueue.canonicalKey(URL(fileURLWithPath: root, isDirectory: true))
  }
}

/// What a `StepFIFO` did: the steps taken off it and the elements its compaction moved.
struct StepFIFOWork: Equatable, Sendable {
  var popped = 0
  var moved = 0
  mutating func add(_ other: StepFIFOWork) {
    popped += other.popped
    moved += other.moved
  }
}

/// A first-in first-out queue whose pop is O(1) amortized: the head moves along the buffer
/// (a popped slot is cleared at once, so a step's captures go when it is taken), and the popped
/// prefix is dropped only once it is at least half the buffer, so compaction moves at most one
/// element per element popped. A reference type: a holder never copies the buffer. Not
/// thread-safe; its owner guards it.
final class StepFIFO<Element> {
  private var buffer: [Element?] = []
  private var head = 0
  private(set) var work = StepFIFOWork()

  // periphery:ignore - read only by tests
  var count: Int { buffer.count - head }
  // periphery:ignore - read only by tests
  var isEmpty: Bool { head == buffer.count }

  func append(_ element: Element) { buffer.append(element) }

  func popFirst() -> Element? {
    guard head < buffer.count else { return nil }
    let first = buffer[head]
    buffer[head] = nil
    head += 1
    work.popped += 1
    if head == buffer.count {
      buffer.removeAll(keepingCapacity: true)
      head = 0
    } else if head >= 32, head * 2 >= buffer.count {
      work.moved += buffer.count - head
      buffer.removeFirst(head)
      head = 0
    }
    return first
  }
}
