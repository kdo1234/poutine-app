import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore

// Swift runner of shared/contracts/vault-write-queue/cases.json (STORE-9, SYNC-3, RULE-1),
// the vectors the Mac queue (electron/vaultWriteQueue.ts) runs too; protocol.json's
// `caseFormat` documents every field. Cases that name other platforms only are skipped.
// Also runs shared/contracts/content-revision/cases.json against VaultContentRevision.

private let sharedContracts = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts")

private struct Op: Decodable {
  var type: String
  var path: String?
  var content: String?
  var expectedRevisionOf: String?
  var createOnly: Bool?
  var from: String?
  var to: String?
}

private struct Job: Decodable {
  var id: String
  var type: String
  var path: String?
  var content: String?
  var expectedRevisionOf: String?
  var createOnly: Bool?
  var from: String?
  var to: String?
  var ops: [Op]?
  var paths: Paths?
  var writes: [String: String?]?
  var files: [String: String]?
  var blocked: Bool?
  var fail: Bool?
}

/// `paths`: 'all' or a list.
private enum Paths: Decodable {
  case all
  case list([String])

  init(from decoder: Decoder) throws {
    let container = try decoder.singleValueContainer()
    if let list = try? container.decode([String].self) { self = .list(list) } else { self = .all }
  }
}

private struct Step: Decodable {
  var submit: Job?
  var release: String?
  var settle: Bool?
}

private struct ExpectedResult: Decodable, CustomStringConvertible {
  var ok: Bool?
  var revisionOf: String?
  var committed: Bool?
  var reason: String?
  var currentRevisionOf: String??
  var error: Bool?

  var description: String { "ok \(ok.map(String.init) ?? "-") reason \(reason ?? "-") error \(error.map(String.init) ?? "-")" }
}

private struct ExpectedCommit: Decodable, Equatable {
  var job: String
  var files: [String: String?]
}

private struct ExpectedChange: Decodable, Equatable {
  var job: String
  var path: String
  var event: String
}

private struct Expect: Decodable {
  var order: [String]
  var commits: [ExpectedCommit]
  var results: [String: ExpectedResult]
  var files: [String: String]
  /// The symlinks on disk at the end, path to link text (nil = none).
  var links: [String: String]?
  var pending: [String]?
  var changes: [ExpectedChange]?
  var health: ExpectedHealth?
}

private struct ExpectedHealth: Decodable { var state: String }

/// The commit health's `state`, as the vectors and the web layer name it.
private func healthState(_ health: VaultCommitHealth) -> String {
  switch health {
  case .ok: "ok"
  case .retrying: "retrying"
  case .failed: "failed"
  }
}

private struct ContractCase: Decodable {
  var name: String
  var platforms: [String]?
  var files: [String: String]
  /// Crash residue: on disk, never committed, not pending.
  var dirty: [String: String]?
  /// Symlinks on disk at the start, never committed: path to link text.
  var links: [String: String]?
  var steps: [Step]
  var expect: Expect
}

private func queueCases() throws -> [ContractCase] {
  struct File: Decodable { var cases: [ContractCase] }
  let data = try Data(contentsOf: sharedContracts.appendingPathComponent("vault-write-queue/cases.json"))
  return try JSONDecoder().decode(File.self, from: data).cases.filter { $0.platforms?.contains("ios") ?? true }
}

/// What a job returned, in the contract's terms.
private struct ActualResult: CustomStringConvertible {
  var ok: Bool?
  var revision: String?
  var committed: Bool?
  var reason: String?
  var currentRevision: String?
  var error = false

  var description: String { error ? "error" : "ok \(ok.map(String.init) ?? "-") reason \(reason ?? "-") committed \(committed.map(String.init) ?? "-")" }

  func matches(_ expected: ExpectedResult) -> Bool {
    if expected.error == true { return error }
    if error { return false }
    if let ok = expected.ok, ok != self.ok { return false }
    if let text = expected.revisionOf, revision != VaultContentRevision.of(text) { return false }
    if let committed = expected.committed, committed != self.committed { return false }
    if let reason = expected.reason, reason != self.reason { return false }
    if let current = expected.currentRevisionOf, currentRevision != current.map(VaultContentRevision.of) { return false }
    return true
  }

  init(_ outcome: VaultWriteOutcome) {
    switch outcome {
    case .written(let revision):
      ok = true
      self.revision = revision
    case .changed(let current):
      ok = false
      reason = "changed"
      currentRevision = current
    case .exists(let current):
      ok = false
      reason = "exists"
      currentRevision = current
    }
  }

  init(ok: Bool, committed: Bool? = nil) {
    self.ok = ok
    self.committed = committed
  }

  init(error: Bool) {
    self.error = error
  }
}

private struct ContractFailure: Error {}

/// One case's world: the vault on disk, the last committed tree, what started when, the
/// commits, the change reports and the jobs blocked until a `release` step.
private final class CaseRun: Sendable {
  let root: URL

  private struct State {
    var started: [String] = []
    var current = ""
    var autoCount = 0
    var recordedCommits: [ExpectedCommit] = []
    var recordedChanges: [ExpectedChange] = []
    var committedTree: [String: String]
    var gates: [String: CheckedContinuation<Void, Never>] = [:]
    var released: Set<String> = []
    var blocked: Set<String> = []
    var failing: Set<String> = []
  }
  private let state: Mutex<State>
  init(root: URL, committedTree: [String: String]) {
    self.root = root
    state = Mutex(State(committedTree: committedTree))
  }

  var order: [String] { state.withLock { s in s.started } }
  var commits: [ExpectedCommit] { state.withLock { s in s.recordedCommits } }
  var changes: [ExpectedChange] { state.withLock { s in s.recordedChanges } }
  var someJobBlocked: Bool { state.withLock { s in !s.gates.isEmpty } }

  func mark(_ id: String, blocked isBlocked: Bool?, fails: Bool?) {
    state.withLock { s in
      if isBlocked == true { s.blocked.insert(id) }
      if fails == true { s.failing.insert(id) }
    }
  }

  func start(_ id: String) {
    state.withLock { s in
      s.started.append(id)
      s.current = id
    }
  }

  /// A job's work: waits for its release step when blocked, throws when it must fail.
  func work(_ id: String) async throws {
    if state.withLock({ s in s.blocked.contains(id) }) {
      await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        let resumeNow = state.withLock { s -> Bool in
          if s.released.contains(id) { return true }
          s.gates[id] = continuation
          return false
        }
        if resumeNow { continuation.resume() }
      }
    }
    if state.withLock({ s in s.failing.contains(id) }) { throw ContractFailure() }
  }

  func release(_ id: String) {
    let gate = state.withLock { s -> CheckedContinuation<Void, Never>? in
      s.released.insert(id)
      return s.gates.removeValue(forKey: id)
    }
    gate?.resume()
  }

  func report(_ event: VaultFilesChangedEvent) {
    state.withLock { s in
      s.recordedChanges += event.changes.map { ExpectedChange(job: s.current, path: $0.relativePath, event: $0.event.rawValue) }
    }
  }

  /// The committer: records a commit of `paths` (nil = every dirty path) named after the job.
  func commit(_ request: VaultCommitRequest) async throws -> Bool {
    let name: String = state.withLock { s in
      if request.kind == .auto { s.autoCount += 1 }
      return request.kind == .auto ? "auto#\(s.autoCount)" : (request.label ?? "?")
    }
    start(name)
    try await work(name)
    return record(name, paths: request.paths)
  }

  @discardableResult
  func record(_ job: String, paths: [String]?) -> Bool {
    let tree = workingTree(root)
    return state.withLock { s in
      let scope = paths ?? Array(Set(tree.keys).union(s.committedTree.keys))
      var files: [String: String?] = [:]
      for path in scope where tree[path] != s.committedTree[path] {
        files[path] = tree[path]
        s.committedTree[path] = tree[path]
      }
      guard !files.isEmpty else { return false }
      s.recordedCommits.append(ExpectedCommit(job: job, files: files))
      return true
    }
  }

  func replaceCommittedTree(_ tree: [String: String]) {
    state.withLock { s in s.committedTree = tree }
  }
}

/// Every file under the vault except `.git` and `.poutine`, as text.
private func workingTree(_ root: URL) -> [String: String] {
  var tree: [String: String] = [:]
  let base = root.resolvingSymlinksInPath().path + "/"
  guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey]) else { return tree }
  for case let url as URL in enumerator {
    let path = url.resolvingSymlinksInPath().path
    guard path.hasPrefix(base) else { continue }
    let relative = String(path.dropFirst(base.count))
    if relative == ".git" || relative == ".poutine" {
      enumerator.skipDescendants()
      continue
    }
    guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
    tree[relative] = (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) }
  }
  return tree
}

/// Every symlink under the vault, path to link text; `workingTree` lists regular files only.
private func symlinks(_ root: URL) -> [String: String] {
  var links: [String: String] = [:]
  let base = root.resolvingSymlinksInPath().path + "/"
  guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isSymbolicLinkKey]) else { return links }
  for case let url as URL in enumerator where (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true {
    let path = url.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent(url.lastPathComponent).path
    guard path.hasPrefix(base) else { continue }
    links[String(path.dropFirst(base.count))] = try? FileManager.default.destinationOfSymbolicLink(atPath: url.path)
  }
  return links
}

private func writeLinks(_ links: [String: String], under root: URL) throws {
  for (path, target) in links {
    let url = root.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try FileManager.default.createSymbolicLink(atPath: url.path, withDestinationPath: target)
  }
}

private func writeTree(_ files: [String: String?], under root: URL) throws {
  for (path, text) in files {
    let url = root.appendingPathComponent(path)
    if let text {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text.utf8).write(to: url)
    } else {
      try? FileManager.default.removeItem(at: url)
    }
  }
}

private func writePrecondition(createOnly: Bool?, expectedRevisionOf: String?) -> VaultWritePrecondition {
  if createOnly == true { return .createOnly }
  return expectedRevisionOf.map { .revision(VaultContentRevision.of($0)) } ?? .none
}

/// Asks for one job now (its place in the queue is taken before this returns).
private func submit(_ job: Job, queue: VaultWriteQueue, run: CaseRun) throws -> Task<ActualResult, Never> {
  let id = job.id
  run.mark(id, blocked: job.blocked, fails: job.fail)
  func fileJob(_ kind: VaultWriteJobKind, _ body: @escaping @Sendable (VaultWriteSession) throws -> ActualResult) -> Task<ActualResult, Never> {
    let task = queue.enqueue(kind, source: .localNative) { session -> ActualResult in
      run.start(id)
      try await run.work(id)
      return try body(session)
    }
    return Task { (try? await task.value) ?? ActualResult(error: true) }
  }
  switch job.type {
  case "write":
    let (path, text) = (job.path ?? "", job.content ?? "")
    let expected = writePrecondition(createOnly: job.createOnly, expectedRevisionOf: job.expectedRevisionOf)
    return fileJob(.write) { ActualResult(try $0.writeText(text, to: path, precondition: expected)) }
  case "writeBinary":
    let (path, data) = (job.path ?? "", Data((job.content ?? "").utf8))
    return fileJob(.writeBinary) { _ = try $0.write(data, to: path); return ActualResult(ok: true) }
  case "append":
    let (path, text) = (job.path ?? "", job.content ?? "")
    return fileJob(.append) { try $0.append(text, to: path); return ActualResult(ok: true) }
  case "delete":
    let path = job.path ?? ""
    return fileJob(.delete) { try $0.delete(path); return ActualResult(ok: true) }
  case "move":
    let (from, to) = (job.from ?? "", job.to ?? "")
    return fileJob(.move) { try $0.move(from: from, to: to); return ActualResult(ok: true) }
  case "batch":
    let operations: [VaultBatchOperation] = try (job.ops ?? []).map { op in
      switch op.type {
      case "write": .write(path: op.path ?? "", text: op.content ?? "", precondition: writePrecondition(createOnly: op.createOnly, expectedRevisionOf: op.expectedRevisionOf))
      case "writeBinary": .writeBinary(path: op.path ?? "", data: Data((op.content ?? "").utf8))
      case "delete": .delete(path: op.path ?? "", expectedRevision: op.expectedRevisionOf.map(VaultContentRevision.of))
      case "move": .move(from: op.from ?? "", to: op.to ?? "")
      default: throw ContractFailure()
      }
    }
    return fileJob(.batch) { session in
      switch try VaultBatchOperation.apply(operations, in: session) {
      case .applied: ActualResult(ok: true)
      case .refused(_, let outcome): ActualResult(outcome)
      }
    }
  case "commit", "snapshot", "drain":
    let kind = try #require(VaultCommitKind(rawValue: job.type))
    let paths: [String]? = if case .list(let list) = job.paths { list } else { nil }
    let task = queue.enqueueCommit(kind, paths: paths, label: id)
    return Task {
      do { return ActualResult(ok: true, committed: try await task.value) } catch { return ActualResult(error: true) }
    }
  case "sync", "restore":
    let reason: VaultExclusiveJobReason = job.type == "sync" ? .sync : .restore
    let (writes, restored, root) = (job.writes ?? [:], job.files, run.root)
    let task = queue.enqueueExclusive(reason) {
      run.start(id)
      try await run.work(id)
      if let restored {
        // The whole tree and its history are replaced: nothing to commit afterwards.
        for path in workingTree(root).keys where restored[path] == nil {
          try FileManager.default.removeItem(at: root.appendingPathComponent(path))
        }
        try writeTree(restored, under: root)
        run.replaceCommittedTree(restored)
      } else {
        // A sync section's writes: straight to disk, then committed.
        try writeTree(writes, under: root)
        run.record(id, paths: Array(writes.keys))
      }
    }
    return Task {
      do {
        try await task.value
        return ActualResult(ok: true)
      } catch {
        return ActualResult(error: true)
      }
    }
  default:
    throw ContractFailure()
  }
}

/// Runs the queue until it is idle or a job waits for its release step.
private func runUntilQuiet(_ queue: VaultWriteQueue, _ run: CaseRun) async throws {
  for _ in 0 ..< 2000 {
    if queue.isIdle || run.someJobBlocked {
      // Let a job that just finished hand over before deciding it is quiet.
      try await Task.sleep(nanoseconds: 2_000_000)
      if queue.isIdle || run.someJobBlocked { return }
    }
    try await Task.sleep(nanoseconds: 1_000_000)
  }
  Issue.record("the queue never went quiet")
}

private func settle(_ queue: VaultWriteQueue, _ run: CaseRun) async throws {
  if let auto = queue.settleAutoCommit() { _ = try? await auto.value }
  try await runUntilQuiet(queue, run)
}

@Test(arguments: try queueCases().map(\.name))
func vaultWriteQueueContract(_ name: String) async throws {
  let contractCase = try #require(try queueCases().first { $0.name == name })
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-queue-contract-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try writeTree(contractCase.files, under: root)
  try writeTree(contractCase.dirty ?? [:], under: root)
  try writeLinks(contractCase.links ?? [:], under: root)

  let queue = VaultWriteQueue.forVault(root)
  let run = CaseRun(root: root, committedTree: contractCase.files)
  queue.setCommitter({ try await run.commit($0) }, autoCommit: .manual)
  let observer = VaultWriteQueue.addChangeObserver { event in
    if event.root == queue.root.path { run.report(event) }
  }
  defer { VaultWriteQueue.removeChangeObserver(observer) }

  var tasks: [(id: String, task: Task<ActualResult, Never>)] = []
  for step in contractCase.steps {
    if let job = step.submit {
      tasks.append((job.id, try submit(job, queue: queue, run: run)))
      continue
    }
    try await runUntilQuiet(queue, run)
    if let id = step.release {
      run.release(id)
      try await runUntilQuiet(queue, run)
    }
    if step.settle == true { try await settle(queue, run) }
  }
  try await runUntilQuiet(queue, run)
  try await settle(queue, run)
  var results: [String: ActualResult] = [:]
  for (id, task) in tasks { results[id] = await task.value }

  #expect(run.order == contractCase.expect.order)
  #expect(run.commits == contractCase.expect.commits)
  for (id, expected) in contractCase.expect.results {
    let actual = try #require(results[id], "no job \(id)")
    #expect(actual.matches(expected), "job \(id): \(actual) vs \(expected)")
  }
  #expect(workingTree(root) == contractCase.expect.files)
  #expect(symlinks(root) == (contractCase.expect.links ?? [:]))
  #expect(queue.pendingPaths == (contractCase.expect.pending ?? []))
  if let changes = contractCase.expect.changes {
    #expect(run.changes == changes)
  }
  if let health = contractCase.expect.health {
    #expect(healthState(queue.commitHealth) == health.state)
  }
  #expect(queue.isIdle)
}

@Test func swiftContentRevisionRunsTheSharedVectors() throws {
  struct Vector: Decodable {
    var name: String
    var text: String
    var revision: String
  }
  struct File: Decodable { var cases: [Vector] }
  let url = sharedContracts.appendingPathComponent("content-revision/cases.json")
  let vectors = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).cases
  #expect(vectors.count >= 6)
  for vector in vectors {
    #expect(VaultContentRevision.of(vector.text) == vector.revision, "\(vector.name)")
  }
}

/// SD3: the retry bounds are the shared protocol's `commitRetry` (the Mac queue checks them too).
@Test func theCommitRetryBoundsAreTheSharedProtocols() throws {
  struct Protocol: Decodable {
    struct Retry: Decodable { var firstDelayMs: Double; var maxDelayMs: Double; var maxAttempts: Int }
    var commitRetry: Retry
  }
  let data = try Data(contentsOf: sharedContracts.appendingPathComponent("vault-write-queue/protocol.json"))
  let retry = try JSONDecoder().decode(Protocol.self, from: data).commitRetry
  #expect(VaultCommitHealth.firstRetryDelay * 1000 == retry.firstDelayMs)
  #expect(VaultCommitHealth.maxRetryDelay * 1000 == retry.maxDelayMs)
  #expect(VaultCommitHealth.maxAttempts == retry.maxAttempts)
}
