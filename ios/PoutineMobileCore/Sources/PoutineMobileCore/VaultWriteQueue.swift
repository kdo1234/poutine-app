import Foundation
import PoutineCapture
import PoutineFileProtection
import PoutineGitCore
import PoutineSyncCore
import Synchronization

// STORE-9 on iOS: one write queue per vault root is the only path for vault file writes.
// The web view's writes (PoutineVault), the paper editors and their sidecars, quick capture,
// the save commits, LAN sync and conflict resolution, restore and vault bootstrap
// all run as jobs of the vault's queue, one at a time, in the order they were asked for.
// Commit-class and exclusive jobs also hold the in-process repo write lock (SYNC-3), always
// taken inside the queue (queue first, then lock), so a commit never runs beside a file write
// and never includes a write asked for after it. File jobs add the paths they touch to the
// pending set, which an auto commit takes when the queue goes idle. The rules are the shared
// contract shared/contracts/vault-write-queue/protocol.json (with the Mac queue, RULE-1); its
// cases.json runs against this queue in VaultWriteQueueContractTests.
//
// A lock-guarded FIFO rather than a Swift actor: an actor re-enters at every await, so it
// would need this gate anyway, a caller on a serial queue must be able to take its place
// synchronously (`enqueue`), and the queue runs a caller's non-Sendable body in the caller's
// task (RepoWriteLocking.withLock, which LanSyncEngine and SyncCoordinator take).

/// The commit-class jobs (protocol.json R4–R6).
public enum VaultCommitKind: String, Equatable, Sendable {
  /// The listed paths, or every dirty path.
  case commit
  /// Every dirty path.
  case snapshot
  /// The close / background flush: the pending set, after every job asked for before it.
  case drain
  /// Submitted by the queue itself when it is idle with paths pending.
  case auto
}

/// What a job does. File jobs change vault files and report them to the web view;
/// commit-class and exclusive jobs hold the repo write lock and write through git or their
/// own owner.
public enum VaultWriteJobKind: Equatable, Sendable {
  case write
  case writeBinary
  case append
  case delete
  case move
  case batch
  case commit(VaultCommitKind)
  case exclusive(VaultExclusiveJobReason)

  var holdsRepoWriteLock: Bool {
    switch self {
    case .commit, .exclusive: true
    default: false
    }
  }
}

/// Why a job needs the whole vault: it writes files outside the file-job API (libgit2's
/// checkout and merge, a restore's folder swap, vault bootstrap).
public enum VaultExclusiveJobReason: String, Equatable, Sendable {
  /// A LAN or Bluetooth sync: its exchange, import, merge and fast-forward (iOS: in the app
  /// process, so file jobs wait for it; protocol.json `sync`).
  case sync
  /// A conflict resolution (it rewrites the object and commits).
  case conflictResolution
  /// A backup restore, or recovery of one a kill interrupted. Empties the pending set.
  case restore
  /// Vault bootstrap: create the vault's directories and marker while nothing else writes.
  case bootstrap
}

/// Who asked for a file job; the web view's reindex decision comes from it. The values are
/// the renderer's `VaultChangeSource` names (src/domain/types.ts).
public enum VaultWriteSource: String, Equatable, Sendable {
  /// The web view's own write through the PoutineVault plugin (already indexed by it).
  case localNative = "local-native"
  /// A native writer the web view did not see: the paper editors, quick capture.
  case external
  /// A file restored from git history (PoutineGit.restoreFileVersion).
  case git
}

/// A conditional write's expectation of the file on disk (the vault save boundary).
public enum VaultWritePrecondition: Equatable, Sendable {
  /// Write unconditionally.
  case none
  /// The file must still hold the text whose `VaultContentRevision` this is.
  case revision(String)
  /// Create only: the file must not exist yet.
  case createOnly
}

/// The result of a write: written (with the written text's revision), or refused because
/// the file was not as expected (nothing written, nothing pending).
public enum VaultWriteOutcome: Equatable, Sendable {
  case written(revision: String?)
  /// The file changed (or vanished: nil) since the expected revision was read.
  case changed(currentRevision: String?)
  /// A create-only write found the file already there.
  case exists(currentRevision: String)

  public var isWritten: Bool {
    if case .written = self { return true }
    return false
  }
}

/// A batch: every op applied, or the first op whose precondition failed (nothing written).
public enum VaultBatchResult: Equatable, Sendable {
  case applied([VaultWriteOutcome])
  case refused(failedOp: Int, VaultWriteOutcome)
}

/// One file a job changed.
public struct VaultFileChange: Equatable, Sendable {
  public enum Event: String, Equatable, Sendable {
    case change
    case unlink
  }

  public var relativePath: String
  public var event: Event
  /// SHA-256 of the written bytes (for a change), nil for an unlink.
  public var contentHash: String?

  public init(relativePath: String, event: Event, contentHash: String? = nil) {
    self.relativePath = relativePath
    self.event = event
    self.contentHash = contentHash
  }
}

/// What the web view is told after a file job (PoutineVault `vaultFilesChanged`), so it
/// reindexes from the files (STORE-2).
public struct VaultFilesChangedEvent: Equatable, Sendable {
  public var root: String
  public var source: VaultWriteSource
  /// The job's place in its queue (increasing per vault).
  public var jobId: Int
  public var changes: [VaultFileChange]
}

/// What a commit-class job asks the committer for.
/// A commit a queue job made: `head` on top of `parent` (nil: the first commit).
public struct VaultCommittedEvent: Equatable, Sendable {
  public var root: String
  public var parent: String?
  public var head: String
}

public struct VaultCommitRequest: Equatable, Sendable {
  public var kind: VaultCommitKind
  /// The paths to commit; nil = every dirty path.
  public var paths: [String]?
  /// The submitter's name for the job (nil for an auto commit); for diagnostics and tests.
  public var label: String?
}

/// Does a commit's git work (under the repo write lock); answers whether it recorded one.
public typealias VaultCommitter = @Sendable (VaultCommitRequest) async throws -> Bool

/// When the queue submits its auto commit (protocol.json R4).
public enum VaultAutoCommit: Equatable, Sendable {
  /// After `delay` of idleness (any submission restarts it), or as soon as a job finishes
  /// once the oldest pending path has waited `maxDelay`.
  case timer(delay: TimeInterval, maxDelay: TimeInterval)
  /// Only when `settleAutoCommit()` is called (the contract runner's settle step).
  case manual

  /// protocol.json `autoCommit`.
  public static let standard = VaultAutoCommit.timer(delay: 0.05, maxDelay: 2)
}

public enum VaultWriteQueueError: Error, Equatable, LocalizedError {
  /// A conditional write could not read the file it must compare (READ-2: unknown, so no write).
  case unreadableFile(String)
  /// A move whose source does not exist.
  case missingSource(String)
  /// A batch op threw and the ops before it could not all be undone (R11): the op's error and
  /// the paths that keep what the batch wrote.
  case batchNotUndone(String, paths: [String])
  /// A plugin batch op that is not one of the three shapes the renderer may send (SEC-1).
  case invalidBatchOp

  public var errorDescription: String? {
    switch self {
    case .unreadableFile(let path): "The file \(path) exists but can't be read, so it was not overwritten."
    case .missingSource(let path): "There is no file at \(path) to move."
    case .batchNotUndone(let message, let paths): "\(message) The job's writes to \(paths.joined(separator: ", ")) could not be undone."
    case .invalidBatchOp: "A vault batch op has the wrong shape."
    }
  }
}

/// A move of a missing source carries Cocoa's no-such-file error as its underlying error, so
/// `VaultMissingFile` (READ-2) reports it as ENOENT like a missing read does, in any language.
extension VaultWriteQueueError: CustomNSError {
  public var errorUserInfo: [String: Any] {
    switch self {
    case .missingSource(let path): [NSUnderlyingErrorKey: CocoaError(.fileNoSuchFile, userInfo: [NSFilePathErrorKey: path])]
    case .unreadableFile, .batchNotUndone, .invalidBatchOp: [:]
    }
  }
}

/// One operation of a `batch` job.
public enum VaultBatchOperation: Equatable, Sendable {
  case write(path: String, text: String, precondition: VaultWritePrecondition = .none)
  case writeBinary(path: String, data: Data)
  /// `expectedRevision`: the revision the file must still have to be deleted (a delete decided from its content).
  case delete(path: String, expectedRevision: String? = nil)
  case move(from: String, to: String)
}

public final class VaultWriteQueue: Sendable {
  /// The vault root (as given when the queue was first made).
  public let root: URL
  /// The canonical path the queue is keyed by (symlinks resolved, like `/private/var`).
  public let key: String

  private struct State: Sendable {
    var issuedTickets = 0
    var servingTicket = 0
    var waiters: [Int: CheckedContinuation<Void, Never>] = [:]
    var running: VaultWriteJobKind?
    var nextJobId = 0
    // Pending set (R3–R8): committable paths touched since they were last committed. Only the
    // queue's own jobs add to it: nothing outside the queue is noticed (STORE-9, retired R9).
    var pending: [String: Date] = [:]
    var retryBlocked = false
    var exclusiveRunning = false
    var autoQueued = false
    var submissions = 0
    var committer: VaultCommitter?
    var autoCommit: VaultAutoCommit = .standard
    // SD3: the failures in a row, the kind that failed last, the health, and the backoff retry
    // (`retryWaiting` while one is scheduled; `retryGeneration` cancels a sleeping one).
    var failures = 0
    var failedKind: VaultCommitKind = .auto
    var health: VaultCommitHealth = .ok
    var retryWaiting = false
    var retryGeneration = 0
    /// IN10: why this vault is read-only (saved by another Poutine version); nil when writable.
    var writeRefusal: String?
  }

  private let state = Mutex(State())

  private func locked<T>(_ body: (inout State) throws -> T) rethrows -> T {
    try state.withLock { try body(&$0) }
  }

  /// The queues the current task runs a job of: a job's body may ask its own queue for
  /// more work (a sync committing local changes), which then runs inline instead of
  /// waiting for itself. Inherited by child tasks.
  @TaskLocal static var heldKeys: Set<String> = []

  private init(root: URL, key: String) {
    self.root = root
    self.key = key
    // The vault's single writer in this process starts: what a killed write left staged goes.
    VaultStagedWrite.sweep(root: root)
  }

  // MARK: One queue per vault

  private static let queues = Mutex<[String: VaultWriteQueue]>([:])

  /// The vault's queue; every caller naming the same folder (any spelling) gets the same one.
  public static func forVault(_ root: URL) -> VaultWriteQueue {
    let key = canonicalKey(root)
    return queues.withLock { queues in
      if let queue = queues[key] { return queue }
      let queue = VaultWriteQueue(root: root.standardizedFileURL, key: key)
      queues[key] = queue
      return queue
    }
  }

  public static func forVault(path: String) -> VaultWriteQueue {
    forVault(URL(fileURLWithPath: path, isDirectory: true))
  }

  /// `realpath` of the deepest existing ancestor plus the missing tail, so a vault keyed
  /// before its folder existed and after (`/var` vs `/private/var`) is one queue.
  static func canonicalKey(_ url: URL) -> String {
    var existing = url.standardizedFileURL.path
    var missing: [String] = []
    while !FileManager.default.fileExists(atPath: existing), existing != "/" {
      missing.insert((existing as NSString).lastPathComponent, at: 0)
      existing = (existing as NSString).deletingLastPathComponent
    }
    var resolved = existing
    if let real = realpath(existing, nil) {
      resolved = String(cString: real)
      free(real)
    }
    for component in missing { resolved = (resolved as NSString).appendingPathComponent(component) }
    return resolved.count > 1 && resolved.hasSuffix("/") ? String(resolved.dropLast()) : resolved
  }

  /// Every queue made so far (the background drain).
  private static var allQueues: [VaultWriteQueue] {
    queues.withLock { Array($0.values) }
  }

  // MARK: Committing

  /// The git work of this vault's commit-class jobs and its auto commit. Without one, file
  /// jobs still run and record pending paths, and only explicit `commit(_:)` bodies commit.
  public func setCommitter(_ committer: VaultCommitter?, autoCommit: VaultAutoCommit = .standard) {
    locked { s in
      s.committer = committer
      s.autoCommit = autoCommit
    }
    scheduleAutoCommitIfDue()
  }

  /// Paths written since they were last committed, sorted.
  public var pendingPaths: [String] {
    locked { $0.pending.keys.sorted() }
  }

  private func addPending(_ paths: [String]) {
    let committable = paths.filter(Self.isCommittable)
    guard !committable.isEmpty else { return }
    let now = Date()
    locked { s in
      guard !s.exclusiveRunning else { return }
      for path in committable where s.pending[path] == nil { s.pending[path] = now }
      s.retryBlocked = false
    }
  }

  /// Git-excluded runtime state (`.poutine/`) never joins the pending set.
  static func isCommittable(_ relativePath: String) -> Bool {
    let path = VaultWriteSession.normalized(relativePath)
    return !path.isEmpty && path != ".poutine" && !path.hasPrefix(".poutine/") && MobileRuntimeInternalPaths.reportsVaultChange(path)
  }

  /// Fires the auto-commit timer (`.manual` mode, the contract's settle step): submits the
  /// backoff retry of a failed commit when one waits, else the auto commit when paths are
  /// pending and the last commit did not fail since.
  @discardableResult
  public func settleAutoCommit() -> Task<Bool, Error>? {
    if locked({ $0.retryWaiting }) { return submitRetry() }
    let due = locked { s -> Bool in
      guard s.committer != nil, !s.pending.isEmpty, !s.retryBlocked, !s.autoQueued else { return false }
      s.autoQueued = true
      return true
    }
    return due ? enqueueCommit(.auto) : nil
  }

  /// R4 in `.timer` mode, after every job and every new pending path.
  private func scheduleAutoCommitIfDue() {
    let decision = locked { s -> (now: Bool, after: TimeInterval?, generation: Int) in
      guard case .timer(let delay, let maxDelay) = s.autoCommit, s.committer != nil, !s.pending.isEmpty, !s.retryBlocked, !s.autoQueued, !s.retryWaiting
      else { return (false, nil, 0) }
      let oldest = s.pending.values.min() ?? Date()
      if Date().timeIntervalSince(oldest) >= maxDelay {
        s.autoQueued = true
        return (true, nil, 0)
      }
      return (false, s.issuedTickets == s.servingTicket ? delay : nil, s.submissions)
    }
    if decision.now {
      enqueueCommit(.auto)
    } else if let delay = decision.after {
      // isolation: the auto-commit delay must not keep the caller's actor or a repo lock.
      Task.detached { [weak self] in
        try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
        guard let self else { return }
        let fire = self.locked { s -> Bool in
          guard s.submissions == decision.generation, s.issuedTickets == s.servingTicket,
                s.committer != nil, !s.pending.isEmpty, !s.retryBlocked, !s.autoQueued, !s.retryWaiting
          else { return false }
          s.autoQueued = true
          return true
        }
        if fire { self.enqueueCommit(.auto) }
      }
    }
  }

  /// The background / quit flush (R6): a drain job on every vault with paths pending.
  public static func drainAll() async {
    let drains = allQueues.filter { queue in queue.locked { $0.committer != nil && !$0.pending.isEmpty } }
      .map { $0.enqueueCommit(.drain) }
    for drain in drains {
      if Task.isCancelled { return }
      _ = await SurfacedMobileFailure.optional("mobile.vault_write_queue.call", { try await drain.value })
    }
  }

  // MARK: Change events

  /// Everyone told about the queues' file changes, commit health, commits and restores.
  private struct Observers {
    var changes: [UUID: @Sendable (VaultFilesChangedEvent) -> Void] = [:]
    var health: [UUID: @Sendable (String, VaultCommitHealth) -> Void] = [:]
    var commits: [UUID: @Sendable (VaultCommittedEvent) -> Void] = [:]
    var restores: [UUID: @Sendable (String) -> Void] = [:]
  }

  private static let observers = Mutex(Observers())

  /// Called after every file job that changed a file, in job order, before the next job
  /// starts (the PoutineVault plugin forwards them to the web view).
  @discardableResult
  public static func addChangeObserver(_ observer: @escaping @Sendable (VaultFilesChangedEvent) -> Void) -> UUID {
    let id = UUID()
    observers.withLock { $0.changes[id] = observer }
    return id
  }

  public static func removeChangeObserver(_ id: UUID) {
    _ = observers.withLock { $0.changes.removeValue(forKey: id) }
  }

  private static func emit(_ event: VaultFilesChangedEvent) {
    let current = observers.withLock { Array($0.changes.values) }
    for observer in current { observer(event) }
  }

  // MARK: Commit events

  /// Called with a vault's root and its commit health whenever it changes or a commit fails
  /// (the PoutineGit plugin forwards it to the web view's notice, SD3).
  @discardableResult
  public static func addCommitHealthObserver(_ observer: @escaping @Sendable (String, VaultCommitHealth) -> Void) -> UUID {
    let id = UUID()
    observers.withLock { $0.health[id] = observer }
    return id
  }

  public static func removeCommitHealthObserver(_ id: UUID) {
    _ = observers.withLock { $0.health.removeValue(forKey: id) }
  }

  private static func emitHealth(root: String, _ health: VaultCommitHealth) {
    let current = observers.withLock { Array($0.health.values) }
    for observer in current { observer(root, health) }
  }

  /// Called after a restore job replaced a vault's history (with the vault's root): the
  /// device index catches it up again from the commit it records, or rebuilds it.
  @discardableResult
  public static func addRestoreObserver(_ observer: @escaping @Sendable (String) -> Void) -> UUID {
    let id = UUID()
    observers.withLock { $0.restores[id] = observer }
    return id
  }

  public static func removeRestoreObserver(_ id: UUID) {
    _ = observers.withLock { $0.restores.removeValue(forKey: id) }
  }

  /// Called after every commit a job of a queue made (the device index records the commit the
  /// vault is indexed up to, STORE-11), in the job, after its git work.
  @discardableResult
  public static func addCommitObserver(_ observer: @escaping @Sendable (VaultCommittedEvent) -> Void) -> UUID {
    let id = UUID()
    observers.withLock { $0.commits[id] = observer }
    return id
  }

  public static func removeCommitObserver(_ id: UUID) {
    _ = observers.withLock { $0.commits.removeValue(forKey: id) }
  }

  /// Runs a commit job's git work and reports the commit it made: `head` reads HEAD before and
  /// after; a new HEAD is reported with the one before it as its parent.
  public func reportingCommit<T>(head: () async -> String?, _ work: () async throws -> T) async rethrows -> T {
    let parent = await head()
    let result = try await work()
    if let after = await head(), after != parent {
      let event = VaultCommittedEvent(root: root.path, parent: parent, head: after)
      let current = Self.observers.withLock { Array($0.commits.values) }
      for observer in current { observer(event) }
    }
    return result
  }

  // MARK: State (tests, diagnostics)

  /// The job running now, nil when the queue is idle.
  public var runningJob: VaultWriteJobKind? {
    locked { $0.running }
  }

  /// Jobs waiting behind the running one.
  public var waitingCount: Int {
    locked { max(0, $0.issuedTickets - $0.servingTicket - 1) }
  }

  /// No job running or waiting.
  public var isIdle: Bool {
    locked { $0.issuedTickets == $0.servingTicket }
  }

  // MARK: The gate

  /// Whether the current task already runs a job of this queue.
  private var heldByCurrentTask: Bool { Self.heldKeys.contains(key) }

  private func takeTicket() -> Int {
    locked { s in
      s.submissions += 1
      defer { s.issuedTickets += 1 }
      return s.issuedTickets
    }
  }

  private func waitForTurn(_ ticket: Int, kind: VaultWriteJobKind) async -> Int {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let resumeNow = locked { s -> Bool in
        if ticket == s.servingTicket { return true }
        s.waiters[ticket] = continuation
        return false
      }
      if resumeNow { continuation.resume() }
    }
    return locked { s in
      s.running = kind
      defer { s.nextJobId += 1 }
      return s.nextJobId
    }
  }

  private func finish() {
    let next = locked { s -> CheckedContinuation<Void, Never>? in
      s.running = nil
      s.servingTicket += 1
      return s.waiters.removeValue(forKey: s.servingTicket)
    }
    next?.resume()
    scheduleAutoCommitIfDue()
  }

  private func nestedJobId() -> Int {
    locked { s in
      defer { s.nextJobId += 1 }
      return s.nextJobId
    }
  }

  // MARK: File jobs

  /// A file job: `body` changes files through the session (contained, atomic, protected);
  /// the changes are reported to the web view and join the pending set when it returns. A
  /// job that throws reports what it changed before the failure; the next job runs either
  /// way. Inside a job of this queue (same task) it runs inline.
  @discardableResult
  public func perform<T>(
    _ kind: VaultWriteJobKind,
    source: VaultWriteSource,
    _ body: (VaultWriteSession) async throws -> T
  ) async throws -> T {
    precondition(!kind.holdsRepoWriteLock, "commit and exclusive jobs use commit / exclusive")
    if heldByCurrentTask {
      return try await runFileJob(jobId: nestedJobId(), source: source, body)
    }
    return try await runFile(ticket: takeTicket(), kind: kind, source: source, body)
  }

  /// `perform`, with the job's place in the queue taken now, synchronously, so callers on
  /// a serial queue keep their order whatever order the returned task starts in. Never
  /// await it from inside a job of the same queue.
  @discardableResult
  public func enqueue<T: Sendable>(
    _ kind: VaultWriteJobKind,
    source: VaultWriteSource,
    _ body: @escaping @Sendable (VaultWriteSession) async throws -> T
  ) -> Task<T, Error> {
    precondition(!kind.holdsRepoWriteLock, "commit and exclusive jobs use enqueueCommit / enqueueExclusive")
    let ticket = takeTicket()
    return Task { try await self.runFile(ticket: ticket, kind: kind, source: source, body) }
  }

  private func runFile<T>(ticket: Int, kind: VaultWriteJobKind, source: VaultWriteSource, _ body: (VaultWriteSession) async throws -> T) async throws -> T {
    let jobId = await waitForTurn(ticket, kind: kind)
    defer { finish() }
    return try await Self.$heldKeys.withValue(Self.heldKeys.union([key])) {
      try await runFileJob(jobId: jobId, source: source, body)
    }
  }

  private func runFileJob<T>(jobId: Int, source: VaultWriteSource, _ body: (VaultWriteSession) async throws -> T) async throws -> T {
    if let refusal = locked({ $0.writeRefusal }) { throw VaultReadOnlyError(message: refusal) }
    let session = VaultWriteSession(root: root)
    defer {
      if !session.changes.isEmpty {
        addPending(session.changes.map(\.relativePath))
        Self.emit(VaultFilesChangedEvent(root: root.path, source: source, jobId: jobId, changes: session.changes))
      }
    }
    return try await body(session)
  }

  /// IN10: a vault saved by another Poutine version opens read-only. With a reason every file
  /// job throws `VaultReadOnlyError`, so a commit has nothing to record, and a sync's merge is
  /// refused by `VaultFormatGate.checkMerge` before it changes anything. nil lifts it.
  public func refuseWrites(_ reason: String?) {
    locked { $0.writeRefusal = reason }
  }

  // MARK: Commit-class and exclusive jobs

  /// A commit job whose git work is `body` (it commits every dirty path): it runs alone,
  /// under the repo write lock, after every job asked for before it and before every job
  /// asked for after it, and empties the pending set when it succeeds. A failure keeps the
  /// paths pending and is retried with backoff (R8, `commitHealth`).
  public func commit<T>(_ body: () async throws -> T) async rethrows -> T {
    try await runLocked(ticket: heldByCurrentTask ? nil : takeTicket(), kind: .commit(.commit)) {
      do {
        let result = try await body()
        locked { $0.pending.removeAll() }
        commitSucceeded()
        return result
      } catch {
        commitFailed(.commit, error)
        throw error
      }
    }
  }

  /// A commit-class job through the vault's committer (`setCommitter`): `commit` of `paths`
  /// (nil = every dirty path), `snapshot`, `drain` or `auto`. Answers whether it committed.
  @discardableResult
  public func commit(_ kind: VaultCommitKind, paths: [String]? = nil, label: String? = nil) async throws -> Bool {
    try await runLocked(ticket: heldByCurrentTask ? nil : takeTicket(), kind: .commit(kind)) {
      try await self.runCommit(kind, paths: paths, label: label)
    }
  }

  /// `commit(_:paths:label:)` with its place taken now (see `enqueue`).
  @discardableResult
  public func enqueueCommit(_ kind: VaultCommitKind, paths: [String]? = nil, label: String? = nil) -> Task<Bool, Error> {
    let ticket = takeTicket()
    return Task { try await self.runLocked(ticket: ticket, kind: .commit(kind)) { try await self.runCommit(kind, paths: paths, label: label) } }
  }

  private func runCommit(_ kind: VaultCommitKind, paths: [String]?, label: String?) async throws -> Bool {
    let (request, committer) = locked { s -> (VaultCommitRequest, VaultCommitter?) in
      if kind == .auto { s.autoQueued = false }
      let scope: [String]? = switch kind {
      case .drain, .auto: s.pending.keys.sorted()
      case .snapshot: nil
      case .commit: paths.map { $0.map(VaultWriteSession.normalized) }
      }
      return (VaultCommitRequest(kind: kind, paths: scope, label: label), s.committer)
    }
    // An auto commit with nothing pending is not a job worth recording; a drain still asks
    // (its committer answers committed: false).
    if kind == .auto, request.paths?.isEmpty == true {
      commitSucceeded() // nothing is left unsaved
      return false
    }
    guard let committer else { return false }
    do {
      let committed = try await committer(request)
      locked { s in
        if let scope = request.paths {
          for path in scope { s.pending.removeValue(forKey: path) }
        } else {
          s.pending.removeAll()
        }
      }
      commitSucceeded()
      return committed
    } catch {
      commitFailed(kind, error)
      throw error
    }
  }

  // MARK: Commit health (SD3)

  /// Whether this vault's history is being saved.
  public var commitHealth: VaultCommitHealth {
    locked { $0.health }
  }

  /// The user's Retry: the failed commit runs again now, with the failure count reset.
  @discardableResult
  public func retryCommits() async -> VaultCommitHealth {
    locked { s in
      s.failures = 0
      s.retryBlocked = false
      s.retryGeneration += 1
      s.retryWaiting = true
    }
    _ = await SurfacedMobileFailure.flattened("mobile.vault_write_queue.submit_retry", { try await submitRetry()?.value })
    return commitHealth
  }

  /// The retry of a failed commit: a snapshot re-runs as a snapshot (its changes may not be
  /// pending), anything else as an auto commit of the pending set.
  @discardableResult
  private func submitRetry() -> Task<Bool, Error>? {
    let kind = locked { s -> VaultCommitKind? in
      guard s.retryWaiting else { return nil }
      s.retryWaiting = false
      s.retryGeneration += 1
      if s.failedKind == .snapshot { return .snapshot }
      s.autoQueued = true
      return .auto
    }
    return kind.map { enqueueCommit($0) }
  }

  /// A commit failed: its paths stay pending; retry with backoff, or give up as `failed`.
  private func commitFailed(_ kind: VaultCommitKind, _ error: Error) {
    let (next, generation, wait) = locked { s -> (VaultCommitHealth, Int, TimeInterval?) in
      s.retryBlocked = true
      s.failures += 1
      s.failedKind = kind
      s.health = VaultCommitHealth.afterFailure(s.failures, reason: VaultCommitHealth.failureReason(error), now: Date())
      s.retryGeneration += 1
      guard case .retrying(_, let nextAt, _) = s.health else {
        s.retryWaiting = false
        return (s.health, s.retryGeneration, nil)
      }
      s.retryWaiting = true
      guard case .timer = s.autoCommit else { return (s.health, s.retryGeneration, nil) }
      return (s.health, s.retryGeneration, max(0, nextAt.timeIntervalSinceNow))
    }
    Self.emitHealth(root: root.path, next)
    guard let wait else { return }
    // isolation: the retry delay must not keep the caller's actor or a repo lock.
    Task.detached { [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
      guard let self, self.locked({ $0.retryGeneration == generation }) else { return }
      self.submitRetry()
    }
  }

  private func commitSucceeded() {
    let changed = locked { s -> Bool in
      s.failures = 0
      s.retryWaiting = false
      s.retryGeneration += 1
      guard s.health != .ok else { return false }
      s.health = .ok
      return true
    }
    if changed { Self.emitHealth(root: root.path, .ok) }
  }

  /// An exclusive job: nothing else touches the vault while `body` runs (it holds the repo
  /// write lock too). Paths pending when it reaches the head of the queue are committed
  /// first; changes made while it runs don't join the pending set; a restore empties it (R7).
  public func exclusive<T>(_ reason: VaultExclusiveJobReason, _ body: () async throws -> T) async rethrows -> T {
    let nested = heldByCurrentTask
    return try await runLocked(ticket: nested ? nil : takeTicket(), kind: .exclusive(reason)) {
      if nested { return try await body() }
      return try await runExclusiveBody(reason, body)
    }
  }

  /// Vault bootstrap: an exclusive job whose changed paths join the pending set when it
  /// ends, so the queue's auto commit commits them (R7) and the web view's git catch-up
  /// reindexes them, instead of bootstrap committing itself before a committer is attached.
  public func bootstrap<T>(_ body: () async throws -> (T, changed: [String])) async throws -> T {
    let (value, changed) = try await exclusive(.bootstrap, body)
    addPending(changed)
    scheduleAutoCommitIfDue()
    return value
  }

  /// `exclusive` with its place taken now (see `enqueue`).
  @discardableResult
  public func enqueueExclusive<T: Sendable>(_ reason: VaultExclusiveJobReason, _ body: @escaping @Sendable () async throws -> T) -> Task<T, Error> {
    let ticket = takeTicket()
    return Task { try await self.runLocked(ticket: ticket, kind: .exclusive(reason)) { try await self.runExclusiveBody(reason, body) } }
  }

  private func runExclusiveBody<T>(_ reason: VaultExclusiveJobReason, _ body: () async throws -> T) async rethrows -> T {
    // Errors of the pre-commit stay with it (its paths stay pending); the job goes on.
    _ = await SurfacedMobileFailure.optional("mobile.vault_write_queue.run_commit", { try await runCommit(.auto, paths: nil, label: nil) })
    locked { $0.exclusiveRunning = true }
    defer {
      locked { s in
        s.exclusiveRunning = false
        if reason == .restore {
          s.pending.removeAll()
          s.retryBlocked = false
        }
      }
      if reason == .restore {
        let observers = Self.observers.withLock { Array($0.restores.values) }
        for observer in observers { observer(root.path) }
      }
    }
    return try await body()
  }

  /// `ticket` nil: the current task already runs a job of this queue, so run inline.
  private func runLocked<T>(ticket: Int?, kind: VaultWriteJobKind, _ body: () async throws -> T) async rethrows -> T {
    guard let ticket else {
      return try await InProcessRepoWriteLock(repoPath: key).withLock(body)
    }
    _ = await waitForTurn(ticket, kind: kind)
    defer { finish() }
    return try await Self.$heldKeys.withValue(Self.heldKeys.union([key])) {
      try await InProcessRepoWriteLock(repoPath: key).withLock(body)
    }
  }

  /// The queue as the repo write lock LanSyncEngine, SyncCoordinator's passive handlers and
  /// the conflict service take: each `withLock` is an exclusive job of this queue.
  public func repoWriteLock(_ reason: VaultExclusiveJobReason) -> VaultWriteQueueRepoLock {
    VaultWriteQueueRepoLock(queue: self, reason: reason)
  }

  // MARK: Convenience file jobs

  @discardableResult
  public func write(
    _ relativePath: String,
    text: String,
    precondition: VaultWritePrecondition = .none,
    source: VaultWriteSource
  ) async throws -> VaultWriteOutcome {
    try await perform(.write, source: source) { try $0.writeText(text, to: relativePath, precondition: precondition) }
  }

  public func writeBinary(_ relativePath: String, data: Data, source: VaultWriteSource) async throws {
    try await perform(.writeBinary, source: source) { _ = try $0.write(data, to: relativePath) }
  }

  public func append(_ relativePath: String, text: String, source: VaultWriteSource) async throws {
    try await perform(.append, source: source) { try $0.append(text, to: relativePath) }
  }

  public func delete(_ relativePath: String, source: VaultWriteSource) async throws {
    try await perform(.delete, source: source) { try $0.delete(relativePath) }
  }

  public func move(from: String, to: String, source: VaultWriteSource) async throws {
    try await perform(.move, source: source) { try $0.move(from: from, to: to) }
  }

  /// Several operations as one job (one change report); every precondition is checked
  /// before anything is written (R2).
  @discardableResult
  public func batch(_ operations: [VaultBatchOperation], source: VaultWriteSource) async throws -> VaultBatchResult {
    try await perform(.batch, source: source) { try VaultBatchOperation.apply(operations, in: $0) }
  }
}

extension VaultBatchOperation {
  /// One op of `PoutineVault.fileBatch` (the renderer's delete operation): the shapes
  /// `vaultBatchOpsFromIpc` accepts on the Mac, nothing else (SEC-1).
  public static func fromPlugin(_ raw: [String: Any]) throws -> VaultBatchOperation {
    switch raw["type"] as? String {
    case "write":
      guard let path = raw["path"] as? String, let content = raw["content"] as? String else { break }
      return .write(path: path, text: content, precondition: raw["createOnly"] as? Bool == true ? .createOnly : .none)
    case "move":
      guard let from = raw["from"] as? String, let to = raw["to"] as? String else { break }
      return .move(from: from, to: to)
    case "delete":
      guard let path = raw["path"] as? String else { break }
      return .delete(path: path)
    default:
      break
    }
    throw VaultWriteQueueError.invalidBatchOp
  }
}

extension VaultBatchOperation {
  /// Checks every precondition (a write's, a delete's expected revision) against the files as
  /// they are, then (only when all hold) runs the operations in order. An operation that throws
  /// undoes the ones before it, last first, and the batch throws (R11).
  public static func apply(_ operations: [VaultBatchOperation], in session: VaultWriteSession) throws -> VaultBatchResult {
    for (index, operation) in operations.enumerated() {
      guard let (path, precondition) = operation.precondition else { continue }
      if let refused = VaultWriteSession.refusal(current: try session.readText(path), expected: precondition) {
        return .refused(failedOp: index, refused)
      }
    }
    let mark = session.changes.count
    var undo: [VaultBatchUndoStep] = []
    var outcomes: [VaultWriteOutcome] = []
    for operation in operations {
      let step = operations.count > 1 ? session.undoStep(for: operation) : nil
      let opMark = session.changes.count
      do {
        outcomes.append(try operation.run(in: session))
      } catch {
        // What the failing op recorded before it threw (a move whose file protection failed).
        try session.undo(undo, since: mark, partial: session.changes[opMark...].map(\.relativePath), after: error)
      }
      if let step { undo.append(step) }
    }
    return .applied(outcomes)
  }

  private var precondition: (String, VaultWritePrecondition)? {
    switch self {
    case .write(let path, _, let precondition) where precondition != .none: (path, precondition)
    case .delete(let path, let revision?): (path, .revision(revision))
    default: nil
    }
  }

  fileprivate func run(in session: VaultWriteSession) throws -> VaultWriteOutcome {
    switch self {
    case .write(let path, let text, _):
      return try session.writeText(text, to: path)
    case .writeBinary(let path, let data):
      return try session.write(data, to: path)
    case .delete(let path, _):
      try session.delete(path)
      return .written(revision: nil)
    case .move(let from, let to):
      try session.move(from: from, to: to)
      return .written(revision: nil)
    }
  }
}

/// How to put one batch op's paths back as they were before it ran (R11); `undo: nil` cannot (a folder or a symlink).
struct VaultBatchUndoStep {
  var paths: [String]
  var undo: VaultBatchOperation?
}

extension VaultWriteSession {
  /// Read before the op runs; nil when undoing it is nothing (a delete of a file that is not there).
  func undoStep(for operation: VaultBatchOperation) -> VaultBatchUndoStep? {
    let path: String
    switch operation {
    case .move(let from, let to): return VaultBatchUndoStep(paths: [from, to], undo: .move(from: to, to: from))
    case .write(let target, _, _), .writeBinary(let target, _), .delete(let target, _): path = target
    }
    guard let url = SurfacedMobileFailure.optional("mobile.vault_write_queue.url", { try url(for: path) }) else { return VaultBatchUndoStep(paths: [path], undo: nil) }
    // The item's own type, never its target's: a symlink (dangling or not) or a folder can't be
    // put back, so a deleted link never comes back as a plain copy of its target (SEC-1).
    guard let type = (SurfacedMobileFailure.optional("mobile.vault_write_queue.attributes_of_item", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: url.path) }))?[.type] as? FileAttributeType else {
      if case .delete = operation { return nil }
      return VaultBatchUndoStep(paths: [path], undo: .delete(path: path))
    }
    // Mapped, not copied: the batch holds no second copy of the file. The mapping outlives the
    // op's unlink or atomic rename, which leave the inode alive (R11).
    guard type == .typeRegular, let before = SurfacedMobileFailure.optional("mobile.vault_write_queue.data", absentIfMissing: true, { try Data(contentsOf: url, options: .alwaysMapped) }) else {
      return VaultBatchUndoStep(paths: [path], undo: nil)
    }
    return VaultBatchUndoStep(paths: [path], undo: .writeBinary(path: path, data: before))
  }

  /// R11: undoes the steps, last first, then throws the op's error. Nothing the batch did is
  /// reported. A path that can't be put back, or that the failing op changed (`partial`), keeps
  /// the batch's change and the error names it; then every path the batch touched is reported
  /// once, as it is on disk now, not as the ops' own events.
  func undo(_ steps: [VaultBatchUndoStep], since mark: Int, partial: [String], after error: Error) throws -> Never {
    var stuck = Set(partial)
    for step in steps.reversed() where (SurfacedMobileFailure.flattened("mobile.vault_write_queue.run", { try step.undo?.run(in: self) })) == nil {
      stuck.formUnion(step.paths.map(Self.normalized))
    }
    changes = Array(changes[..<mark])
    guard !stuck.isEmpty else { throw error }
    var touched: [String] = []
    for path in steps.flatMap({ $0.paths.map(Self.normalized) }) + partial where !touched.contains(path) {
      touched.append(path)
      record(diskChange(path))
    }
    throw VaultWriteQueueError.batchNotUndone(error.localizedDescription, paths: stuck.sorted())
  }

  /// A path's state on disk: absent, or something there (a file with its hash, or an item it
  /// can't resolve or read).
  private func diskChange(_ path: String) -> VaultFileChange {
    guard let url = SurfacedMobileFailure.optional("mobile.vault_write_queue.url_2", { try url(for: path) }) else { return VaultFileChange(relativePath: path, event: .change) }
    guard let type = (SurfacedMobileFailure.optional("mobile.vault_write_queue.attributes_of_item_2", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: url.path) }))?[.type] as? FileAttributeType else {
      return VaultFileChange(relativePath: path, event: .unlink)
    }
    let data = type == .typeRegular ? SurfacedMobileFailure.optional("mobile.vault_write_queue.data_2", absentIfMissing: true, { try Data(contentsOf: url, options: .alwaysMapped) }) : nil
    return VaultFileChange(relativePath: path, event: .change, contentHash: data.map(Self.sha256Hex))
  }
}

/// `RepoWriteLocking` (SYNC-3) backed by the vault's write queue: every git writer that
/// takes it runs as an exclusive job, so it never interleaves with a file write (STORE-9).
public struct VaultWriteQueueRepoLock: RepoWriteLocking {
  public let queue: VaultWriteQueue
  public let reason: VaultExclusiveJobReason

  public init(queue: VaultWriteQueue, reason: VaultExclusiveJobReason) {
    self.queue = queue
    self.reason = reason
  }

  public init(repoPath: URL, reason: VaultExclusiveJobReason) {
    self.init(queue: .forVault(repoPath), reason: reason)
  }

  public func withLock<T>(_ body: () async throws -> T) async rethrows -> T {
    try await queue.exclusive(reason, body)
  }
}

/// The file operations a job body may use. Every path is vault-relative and goes through
/// `VaultPathContainment` (SEC-1: no `..`, absolute path, `.git` or symlink escape); every
/// write is atomic (temporary file and rename) and carries the vault's Data Protection class.
public final class VaultWriteSession {
  public let root: URL
  public private(set) var changes: [VaultFileChange] = []
  /// The Data Protection a move gives the moved file; a test makes it throw.
  var applyProtection: (URL) throws -> Void = { try VaultFileProtection.apply(to: $0) }

  init(root: URL) {
    self.root = root
  }

  /// The contained URL of a vault-relative path; an absolute path is refused, never re-read as relative.
  public func url(for relativePath: String) throws -> URL {
    try VaultPathContainment.resolve(relativePath, in: root)
  }

  public func fileExists(_ relativePath: String) -> Bool {
    guard let url = SurfacedMobileFailure.optional("mobile.vault_write_queue.url_3", { try url(for: relativePath) }) else { return false }
    return FileManager.default.fileExists(atPath: url.path)
  }

  /// The file's text, nil when it does not exist; throws when it exists but can't be read.
  public func readText(_ relativePath: String) throws -> String? {
    let url = try url(for: relativePath)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do {
      return try String(contentsOf: url, encoding: .utf8)
    } catch {
      throw VaultWriteQueueError.unreadableFile(Self.normalized(relativePath))
    }
  }

  /// Writes bytes (a binary file: the outcome carries no revision).
  @discardableResult
  public func write(_ data: Data, to relativePath: String) throws -> VaultWriteOutcome {
    try write(data, to: relativePath, precondition: .none, text: nil)
  }

  /// Writes text; a precondition is checked against the file on disk first (R2) and the
  /// outcome carries the written text's revision (R3).
  @discardableResult
  public func writeText(_ text: String, to relativePath: String, precondition: VaultWritePrecondition = .none) throws -> VaultWriteOutcome {
    try write(Data(text.utf8), to: relativePath, precondition: precondition, text: text)
  }

  private func write(_ data: Data, to relativePath: String, precondition: VaultWritePrecondition, text: String?) throws -> VaultWriteOutcome {
    let path = Self.normalized(relativePath)
    let url = try url(for: path)
    if precondition != .none {
      let current = try readText(path)
      if let refused = Self.refusal(current: current, expected: precondition) { return refused }
    }
    try Self.writeAtomically(data, to: url, root: root)
    record(VaultFileChange(relativePath: path, event: .change, contentHash: Self.sha256Hex(data)))
    return .written(revision: text.map(VaultContentRevision.of))
  }

  /// Copies a file from outside the vault (an outbox attachment) into it.
  public func copy(from source: URL, to relativePath: String) throws {
    try write(Data(contentsOf: source), to: relativePath)
  }

  public func append(_ text: String, to relativePath: String) throws {
    let path = Self.normalized(relativePath)
    let url = try url(for: path)
    try Self.append(Data(text.utf8), to: url)
    record(VaultFileChange(relativePath: path, event: .change, contentHash: (SurfacedMobileFailure.optional("mobile.vault_write_queue.data_3", absentIfMissing: true, { try Data(contentsOf: url) })).map(Self.sha256Hex)))
  }

  /// Deletes a file or folder; deleting one that is not there is not an error.
  public func delete(_ relativePath: String) throws {
    let path = Self.normalized(relativePath)
    let url = try url(for: path)
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    try FileManager.default.removeItem(at: url)
    record(VaultFileChange(relativePath: path, event: .unlink))
  }

  public func move(from: String, to: String) throws {
    let fromPath = Self.normalized(from)
    let toPath = Self.normalized(to)
    let fromURL = try url(for: fromPath)
    let toURL = try url(for: toPath)
    guard FileManager.default.fileExists(atPath: fromURL.path) else { throw VaultWriteQueueError.missingSource(fromPath) }
    try Self.createParent(of: toURL)
    try FileManager.default.moveItem(at: fromURL, to: toURL)
    // Recorded before the protection: a move whose protection throws has still moved (R11).
    record(VaultFileChange(relativePath: fromPath, event: .unlink))
    record(VaultFileChange(relativePath: toPath, event: .change, contentHash: (SurfacedMobileFailure.optional("mobile.vault_write_queue.data_4", absentIfMissing: true, { try Data(contentsOf: toURL) })).map(Self.sha256Hex)))
    try applyProtection(toURL)
  }

  private func record(_ change: VaultFileChange) {
    // App-internal runtime files (diagnostics, the index) are never vault changes.
    guard MobileRuntimeInternalPaths.reportsVaultChange(change.relativePath) else { return }
    changes.append(change)
  }

  /// The refusal for a conditional write, nil when it may write (the rule of
  /// `checkVaultWritePrecondition` in src/services/vaultWritePrecondition.ts).
  static func refusal(current: String?, expected: VaultWritePrecondition) -> VaultWriteOutcome? {
    switch expected {
    case .none:
      return nil
    case .createOnly:
      return current.map { .exists(currentRevision: VaultContentRevision.of($0)) }
    case .revision(let revision):
      guard let current else { return .changed(currentRevision: nil) }
      let currentRevision = VaultContentRevision.of(current)
      return currentRevision == revision ? nil : .changed(currentRevision: currentRevision)
    }
  }

  /// The path as reported (no trailing slash); containment checks the path as given.
  static func normalized(_ relativePath: String) -> String {
    var path = relativePath
    while path.count > 1, path.hasSuffix("/") { path.removeLast() }
    return path
  }

  /// Appends one line record to a contained file (created when missing) with the vault's protection class.
  static func append(_ data: Data, to url: URL) throws {
    try createParent(of: url)
    // Appended in place, a new file created empty first (never Foundation's atomic write,
    // which stages a `.sb-*` sibling a kill leaves behind in the folder): like any append,
    // a kill can cut only the bytes being appended.
    if !FileManager.default.fileExists(atPath: url.path) {
      guard VaultFileAccess.createFile(atPath: url.path, contents: nil, attributes: VaultFileProtection.creationAttributes) else {
        throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path])
      }
    }
    let handle = try FileHandle(forUpdating: url)
    defer { try? handle.close() } // best-effort: closing a finished handle never fails the caller
    let end = try handle.seekToEnd()
    // A file cut off mid-line (an append a crash or a sync tore) gets a newline first, so this
    // record stays whole and the fragment stays in the file (L15).
    if end > 0 {
      try handle.seek(toOffset: end - 1)
      let last = try handle.read(upToCount: 1)
      if last != Data([0x0A]) { try handle.write(contentsOf: Data([0x0A])) }
    }
    try handle.write(contentsOf: data)
    try VaultFileProtection.apply(to: url)
  }

  private static func createParent(of url: URL) throws {
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(),
      withIntermediateDirectories: true,
      attributes: VaultFileProtection.creationAttributes
    )
  }

  /// Through the vault's staging folder (`VaultStagedWrite`): a kill mid-write leaves a
  /// staging file under `.poutine/staging/` (swept when the vault's queue starts), never a
  /// sibling in an object folder that a commit or sync would pick up.
  private static func writeAtomically(_ data: Data, to url: URL, root: URL) throws {
    try createParent(of: url)
    try VaultStagedWrite.write(data, to: url, root: root, protection: .protected)
  }

  static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// `contentRevision` from src/domain/contentRevision.ts: 64-bit FNV-1a over UTF-16 code
/// units plus the length, so the web view's expected revision compares with the file on
/// disk inside the write job. Pinned to the TypeScript twin by the revisions in
/// shared/contracts/vault-write-queue/cases.json (RULE-1).
public enum VaultContentRevision {
  public static func of(_ text: String) -> String {
    var h1: UInt32 = 0x811C_9DC5
    var h2: UInt32 = 0x0100_0193 ^ 0x5BD1_E995
    var length = 0
    for unit in text.utf16 {
      h1 = (h1 ^ UInt32(unit)) &* 16_777_619
      h2 = (h2 ^ UInt32(unit)) &* 2_246_822_519
      length += 1
    }
    return "\(String(length, radix: 36))-\(hex8(h1))\(hex8(h2))"
  }

  private static func hex8(_ value: UInt32) -> String {
    let hex = String(value, radix: 16)
    return String(repeating: "0", count: max(0, 8 - hex.count)) + hex
  }
}

/// A write into a vault that opened read-only (IN10): the banner's reason.
public struct VaultReadOnlyError: LocalizedError, Equatable, Sendable {
  public let message: String
  public var errorDescription: String? { message }
}

/// A vault made by an older Poutine (IN10): it does not open. The mount rejects with the
/// typed reason `older-format` (SE3).
public struct VaultOpenRefusedError: LocalizedError, Equatable, Sendable {
  public static let mountFailureReason = "older-format"
  public init() {}
  public var errorDescription: String? { VaultOpenFormat.refusedMessage }
}

/// The iOS vault-open format gate (IN10, D8): the plugin's mount calls `open` for every vault
/// (the primary too) before the web view reads it.
public enum MobileVaultFormatOpen {
  /// The read-only banner, or nil when the vault is writable (a vault without a marker gets this
  /// build's, as a queue write). Throws `VaultOpenRefusedError` for a vault of an older format.
  public static func open(root: URL, appVersion: String? = VaultFormatGate.appVersion) async throws -> String? {
    let state = VaultOpenFormat.of(repoPath: root, appVersion: appVersion)
    let queue = VaultWriteQueue.forVault(root)
    switch state {
    case .refused:
      queue.refuseWrites(VaultOpenFormat.refusedMessage)
      throw VaultOpenRefusedError()
    case .readOnly:
      queue.refuseWrites(state.message)
      return state.message
    case .writable(let stamp):
      queue.refuseWrites(nil)
      if stamp {
        try await queue.perform(.write, source: .external) { session in
          _ = try session.write(VaultOpenFormat.stampedMarkerData, to: PoutineVaultFormatMarker.relativePath)
        }
      }
      return nil
    }
  }
}
