import Foundation
import Synchronization
import PoutineJSHost

/// One owner thread: a serial queue and the JavaScriptCore context only it enters.
final class IndexEngineWorker: Sendable {
  let queue: DispatchQueue
  let context: IndexEngineContext

  init(label: String, role: IndexEngineContext.Role, qos: DispatchQoS, runtime: JSBundleRuntimeFactory) {
    queue = DispatchQueue(label: label, qos: qos)
    context = IndexEngineContext(role: role, name: label, runtime: runtime)
  }
}

/// The device index's dispatcher on iOS (the desktop's is electron/indexService/dispatcher.ts):
/// every read and write of the index file goes through it.
///
/// - Reads: one request per read-model operation, queued in arrival order and run on the first
///   idle reader (each with its own connection and context), so a slow search never holds up a
///   list page. A request with a `supersedes` key cancels the same client's older request with
///   that key (queued: never runs; running: its answer is dropped); a client can cancel by id,
///   and a closed client's (web view's) reads go.
/// - Writes: serialized, in submission order, on the one writer thread.
/// - Checkpoints: owned here. Automatic checkpoints are off on the writer (under a continuous
///   read load they never reset the WAL); when a batch leaves more than `walFrameLimit` frames,
///   the dispatcher holds new reads, lets the running ones finish, runs
///   `wal_checkpoint(TRUNCATE)` with no reader in the file, and lets the held reads go. The same
///   drain switches the readers to a new file (the versioned rebuild).
final class IndexDispatcher: Sendable {
  struct Stats: Equatable, Sendable {
    var reads = 0
    var readsCancelled = 0
    var checkpoints = 0
    var checkpointsBusy = 0
    var maxWalFrames = 0
    var lastWalFrames = 0
    var heldReadsMax = 0
    var readsTimedOut = 0
  }

  private final class PendingRead: Sendable {
    let client: String
    let id: Int
    let op: String
    let argsJson: String
    let scopeJson: String
    let supersedes: String?
    let completion: @Sendable (String) -> Void
    private let settled = Mutex(false)

    init(client: String, id: Int, op: String, argsJson: String, scopeJson: String, supersedes: String?, completion: @escaping @Sendable (String) -> Void) {
      self.client = client
      self.id = id
      self.op = op
      self.argsJson = argsJson
      self.scopeJson = scopeJson
      self.supersedes = supersedes
      self.completion = completion
    }

    var isSettled: Bool { settled.withLock { $0 } }

    /// Marks the read settled. True when this call is the first, so the completion is still owed.
    func markSettled() -> Bool {
      settled.withLock { settled in
        let first = !settled
        settled = true
        return first
      }
    }
  }

  static let cancelledOutcome = #"{"ok":false,"reason":"cancelled"}"#
  static let closedOutcome = #"{"ok":false,"reason":"closed"}"#

  let writer: IndexEngineWorker
  let readers: [IndexEngineWorker]
  private let walFrameLimit: Int
  /// A read's budget (seconds): SQLite's progress handler interrupts it there (`timeout`).
  private let readBudget: TimeInterval
  private let log: @Sendable (String, [String: String]) -> Void

  /// Queues, the drain and counters. Every read and write of them holds `state`.
  private struct State: Sendable {
    var idle: [IndexEngineWorker]
    var queue: [PendingRead] = []
    var running: [ObjectIdentifier: PendingRead] = [:]
    var holding = 0
    var drainWaiters: [DispatchSemaphore] = []
    var checkpointQueued = false
    var closed = false
    var counters = Stats()
  }

  private let state: Mutex<State>

  init(writer: IndexEngineWorker, readers: [IndexEngineWorker], walFrameLimit: Int, readBudget: TimeInterval = 15, log: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in }) {
    self.writer = writer
    self.readers = readers
    self.walFrameLimit = walFrameLimit
    self.readBudget = readBudget
    self.log = log
    state = Mutex(State(idle: readers))
  }

  var stats: Stats { state.withLock { $0.counters } }

  // MARK: Reads

  /// Queues one read; `completion` gets its outcome JSON exactly once (on a reader's queue).
  func read(client: String, id: Int, op: String, argsJson: String, scopeJson: String, supersedes: String?, completion: @escaping @Sendable (String) -> Void) {
    let (accepted, cancelled) = state.withLock { state -> (Bool, [PendingRead]) in
      if state.closed { return (false, []) }
      let cancelled = supersedes.map { key in Self.takeWhere({ $0.client == client && $0.supersedes == key }, state: &state) } ?? []
      state.queue.append(PendingRead(client: client, id: id, op: op, argsJson: argsJson, scopeJson: scopeJson, supersedes: supersedes, completion: completion))
      if state.holding > 0 { state.counters.heldReadsMax = max(state.counters.heldReadsMax, state.queue.count) }
      return (true, cancelled)
    }
    for pending in cancelled { pending.completion(Self.cancelledOutcome) }
    guard accepted else {
      completion(Self.closedOutcome)
      return
    }
    pump()
  }

  func cancel(client: String, id: Int) {
    let cancelled = state.withLock { state in Self.takeWhere({ $0.client == client && $0.id == id }, state: &state) }
    for pending in cancelled { pending.completion(Self.cancelledOutcome) }
  }

  /// A client went away (its web view closed or reloaded): its reads are cancelled.
  func cancelClient(_ client: String) {
    let cancelled = state.withLock { state in Self.takeWhere({ $0.client == client }, state: &state) }
    for pending in cancelled { pending.completion(Self.cancelledOutcome) }
  }

  /// Removes matching queued reads and marks matching running ones settled (their answer is
  /// dropped); returns those whose completion is still owed a cancelled outcome. Under `state`.
  private static func takeWhere(_ match: (PendingRead) -> Bool, state: inout State) -> [PendingRead] {
    var taken: [PendingRead] = []
    state.queue.removeAll { pending in
      guard match(pending) else { return false }
      taken.append(pending)
      return true
    }
    // A running read can't be interrupted; its answer is dropped when it arrives.
    for pending in state.running.values where match(pending) && !pending.isSettled { taken.append(pending) }
    for pending in taken { _ = pending.markSettled() }
    state.counters.readsCancelled += taken.count
    return taken
  }

  private func pump() {
    while true {
      let next = state.withLock { state -> (PendingRead, IndexEngineWorker)? in
        guard state.holding == 0, !state.idle.isEmpty, !state.queue.isEmpty else { return nil }
        let pending = state.queue.removeFirst()
        let reader = state.idle.removeFirst()
        state.running[ObjectIdentifier(pending)] = pending
        state.counters.reads += 1
        return (pending, reader)
      }
      guard let (pending, reader) = next else { return }
      reader.queue.async { [self] in
        var outcome: String
        let started = DispatchTime.now()
        let deadline = started + readBudget
        switch reader.context.read(op: pending.op, argsJson: pending.argsJson, scopeJson: pending.scopeJson, deadline: deadline) {
        case .success(let text): outcome = text
        case .failure: outcome = Self.failureOutcome(reason: "read-failed")
        }
        // Interrupted at its budget (a runaway query): the read answers `timeout`.
        if DispatchTime.now() >= deadline, !outcome.hasPrefix("{\"ok\":true") {
          outcome = Self.failureOutcome(reason: "timeout")
          state.withLock { $0.counters.readsTimedOut += 1 }
        }
        let (deliver, waiters) = state.withLock { state -> (Bool, [DispatchSemaphore]) in
          state.running.removeValue(forKey: ObjectIdentifier(pending))
          state.idle.append(reader)
          let deliver = pending.markSettled()
          guard state.running.isEmpty, !state.drainWaiters.isEmpty else { return (deliver, []) }
          let waiters = state.drainWaiters
          state.drainWaiters = []
          return (deliver, waiters)
        }
        if deliver { pending.completion(outcome) }
        for waiter in waiters { waiter.signal() }
        pump()
      }
    }
  }

  static func failureOutcome(reason: String) -> String {
    var out = "{\"ok\":false,\"reason\":"
    SQLiteJSON.appendString(reason, to: &out)
    out += "}"
    return out
  }

  /// On the writer's queue: holds new reads and blocks until no read runs.
  private func drainReads() {
    let waiter = state.withLock { state -> DispatchSemaphore? in
      state.holding += 1
      guard !state.running.isEmpty else { return nil }
      let semaphore = DispatchSemaphore(value: 0)
      state.drainWaiters.append(semaphore)
      return semaphore
    }
    waiter?.wait()
  }

  private func releaseReads() {
    state.withLock { $0.holding -= 1 }
    pump()
  }

  // MARK: Writes

  /// Runs one writer command after every command submitted before it; `completion` gets its
  /// `WorkerReply` JSON (on the writer's queue). A reply carrying `walFrames` past the limit
  /// schedules a checkpoint.
  func write(_ requestJson: String, completion: @escaping @Sendable (Result<String, IndexEngineError>) -> Void) {
    writer.queue.async { [self] in
      let result = writer.context.write(requestJson).mapError { IndexEngineError(code: "failed", message: $0.message) }
      if case .success(let reply) = result, let frames = Self.walFrames(reply) { noteWalFrames(frames) }
      completion(result)
    }
  }

  /// `walFrames` of a write reply, read without decoding the whole reply.
  private static func walFrames(_ reply: String) -> Int? {
    guard let range = reply.range(of: "\"walFrames\":") else { return nil }
    let digits = reply[range.upperBound...].prefix { $0.isNumber }
    return Int(digits)
  }

  private func noteWalFrames(_ frames: Int) {
    let due = state.withLock { state -> Bool in
      state.counters.lastWalFrames = frames
      state.counters.maxWalFrames = max(state.counters.maxWalFrames, frames)
      guard frames > walFrameLimit, !state.checkpointQueued else { return false }
      state.checkpointQueued = true
      return true
    }
    guard due else { return }
    checkpoint { [self] result in
      state.withLock { $0.checkpointQueued = false }
      if case .failure(let error) = result { log("native.device_index.checkpoint_failed", ["message": error.message]) }
    }
  }

  /// Drains the readers and truncates the WAL (after the writes already submitted).
  func checkpoint(completion: @escaping @Sendable (Result<IndexCheckpointResult, IndexEngineError>) -> Void) {
    writer.queue.async { [self] in
      drainReads()
      defer { releaseReads() }
      let reply = writer.context.write("{\"jobId\":0,\"command\":{\"type\":\"checkpoint\",\"mode\":\"TRUNCATE\"}}")
      let result = reply.mapError { IndexEngineError(code: "failed", message: $0.message) }.flatMap { text -> Result<IndexCheckpointResult, IndexEngineError> in
        do {
          guard let value = try WorkerReplyDecoder.decode(IndexCheckpointResult.self, from: text) else { return .failure(IndexEngineError(code: "failed", message: "No checkpoint answer.")) }
          return .success(value)
        } catch let error as IndexEngineError {
          return .failure(error)
        } catch {
          return .failure(IndexEngineError(code: "failed", message: String(describing: error)))
        }
      }
      state.withLock { state in
        state.counters.checkpoints += 1
        if case .success(let value) = result {
          if value.busy { state.counters.checkpointsBusy += 1 }
          state.counters.lastWalFrames = value.busy ? value.log : 0
        }
      }
      completion(result)
    }
  }

  /// Re-opens every reader on `path` once no read runs (the versioned rebuild's switch).
  func switchReaders(to path: String, completion: @escaping @Sendable (Result<Void, IndexEngineError>) -> Void) {
    writer.queue.async { [self] in
      drainReads()
      defer { releaseReads() }
      var failure: IndexEngineError?
      for reader in readers {
        reader.queue.sync {
          let reply = reader.context.reader("{\"type\":\"open\",\"jobId\":0,\"path\":\(Self.jsonString(path))}")
          switch reply {
          case .success(let text):
            do { try WorkerReplyDecoder.check(text) } catch { failure = IndexEngineError(code: "failed", message: String(describing: error)) }
          case .failure(let error):
            failure = IndexEngineError(code: "failed", message: error.message)
          }
        }
      }
      completion(failure.map { .failure($0) } ?? .success(()))
    }
  }

  /// Every write submitted so far has finished.
  func writesIdle(completion: @escaping @Sendable () -> Void) {
    writer.queue.async { completion() }
  }

  func close() {
    let cancelled = state.withLock { state -> [PendingRead] in
      state.closed = true
      return Self.takeWhere({ _ in true }, state: &state)
    }
    for pending in cancelled { pending.completion(Self.cancelledOutcome) }
  }

  static func jsonString(_ text: String) -> String {
    var out = ""
    SQLiteJSON.appendString(text, to: &out)
    return out
  }
}
