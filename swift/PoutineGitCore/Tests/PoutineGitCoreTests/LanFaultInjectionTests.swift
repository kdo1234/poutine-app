import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Crash / interrupt injection (sync-test-depth §5.3) on the production LAN
/// stack. For each fault point: the faulted sync aborts exactly there, the
/// test adds the residue a real crash would also leave (a stale `SyncLock`
/// from a dead owner, a truncated staged `.bundle`, a stale outgoing bundle),
/// then asserts the vault is intact (`git fsck`, no `MERGE_HEAD`) and that the
/// next un-faulted sync converges. Replaces the tautological iOS
/// `syncInterruptionTestPlanCoversEveryNonTerminalPhase`.
@Suite(.serialized) struct LanFaultInjectionSuite {
  enum Side: String, CaseIterable, Sendable { case active, passive }

  struct Case: Sendable, CustomStringConvertible {
    let point: SyncFaultPoint
    let side: Side
    var description: String { "\(point)@\(side)" }
  }

  static let coordinatorCases: [Case] = [SyncFaultPoint.afterImport, .afterMergeBeforeFinalize].flatMap { point in
    Side.allCases.map { Case(point: point, side: $0) }
  }

  private func fixture(_ prefix: String) -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    return (tmp, a, b)
  }

  /// What a crash leaves behind that a thrown fault cleans up: the lock file of
  /// a dead owner, a half-written staged bundle, a stale outgoing bundle.
  private func leaveCrashResidue(on peer: ConvergencePeer, tmp: URL) throws {
    let syncDir = peer.repo.repoPath.appendingPathComponent(".poutine/sync")
    try FileManager.default.createDirectory(at: syncDir.appendingPathComponent("outgoing-bundles"), withIntermediateDirectories: true)
    var record = SyncLockRecord(deviceId: peer.id)
    record.processId = 999_999
    record.acquiredAt = Date(timeIntervalSinceNow: -3600)
    record.heartbeatAt = Date(timeIntervalSinceNow: -3600)
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    try encoder.encode(record).write(to: syncDir.appendingPathComponent("lock.json"))
    try Data("# v2 git bundle\n".utf8).write(to: syncDir.appendingPathComponent("outgoing-bundles/stale.bundle"))
    let incoming = tmp.appendingPathComponent("\(peer.id)-in")
    try FileManager.default.createDirectory(at: incoming, withIntermediateDirectories: true)
    try Data("# v2 git bundle\n0123456789abcdef".utf8).write(to: incoming.appendingPathComponent("crashed.bundle"))
  }

  private func expectIntact(_ peer: ConvergencePeer, sourceLocation: SourceLocation = #_sourceLocation) {
    let fsck = runGit(["fsck", "--no-dangling", "--no-progress"], cwd: peer.repo.repoPath)
    #expect(fsck.status == 0, "\(peer.id) fsck: \(fsck.err)", sourceLocation: sourceLocation)
    #expect(!peer.repo.treeHash.isEmpty && !peer.repo.treeHash.contains("fatal"), "\(peer.id) main must resolve", sourceLocation: sourceLocation)
    #expect(!peer.repo.gitLeftovers.contains("MERGE_HEAD"), "\(peer.id) left MERGE_HEAD", sourceLocation: sourceLocation)
  }

  /// Where the sweep leaves git locks to the app (`GitIndexLockRecovery.sweepsLocks`), clears them
  /// as the app does before it starts a sync (electron/gitIndexLockRecovery.ts, tested there), so
  /// the sync still has to recover from the rest of the crash.
  private func clearLocksTheAppClears(_ peer: ConvergencePeer) throws {
    guard !GitIndexLockRecovery.sweepsLocks else { return }
    let git = peer.repo.repoPath.appendingPathComponent(".git")
    var locks = ["HEAD.lock", "packed-refs.lock", "index.lock"].map { git.appendingPathComponent($0) }
    if let refs = FileManager.default.enumerator(at: git.appendingPathComponent("refs"), includingPropertiesForKeys: nil) {
      for case let url as URL in refs where url.pathExtension == "lock" { locks.append(url) }
    }
    for lock in locks where FileManager.default.fileExists(atPath: lock.path) { try FileManager.default.removeItem(at: lock) }
  }

  private func expectRecovered(_ fx: (tmp: URL, a: ConvergencePeer, b: ConvergencePeer), sourceLocation: SourceLocation = #_sourceLocation) async throws {
    try clearLocksTheAppClears(fx.a)
    try clearLocksTheAppClears(fx.b)
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .complete, "recovery A→B: \(first.message ?? "nil")", sourceLocation: sourceLocation)
    let second = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(second.status == .complete, "recovery B→A: \(second.message ?? "nil")", sourceLocation: sourceLocation)
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents("a.txt") == "A\n", "\(peer.id) lacks A's edit", sourceLocation: sourceLocation)
      #expect(peer.repo.fileContents("b.txt") == "B\n", "\(peer.id) lacks B's edit", sourceLocation: sourceLocation)
      #expect(peer.repo.gitLeftovers.isEmpty, "\(peer.id) left \(peer.repo.gitLeftovers)", sourceLocation: sourceLocation)
      let lock = peer.repo.repoPath.appendingPathComponent(".poutine/sync/lock.json")
      #expect(!FileManager.default.fileExists(atPath: lock.path), "\(peer.id) still holds a sync lock", sourceLocation: sourceLocation)
    }
    #expect(fx.a.repo.treeHash == fx.b.repo.treeHash, "trees must converge", sourceLocation: sourceLocation)
    for dir in ["A-in", "B-in"] {
      let files = (try? FileManager.default.contentsOfDirectory(atPath: fx.tmp.appendingPathComponent(dir).path)) ?? []
      #expect(files.filter { $0.hasSuffix(".bundle") }.isEmpty, "\(dir) keeps staged bundles \(files)", sourceLocation: sourceLocation)
    }
  }

  @Test(arguments: coordinatorCases)
  func coordinatorFaultLeavesRepoIntactAndNextSyncConverges(_ faultCase: Case) async throws {
    let fx = fixture("fault-\(faultCase.point)")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.b.repo.writeFile("b.txt", "B\n")
    let injector = SyncFaultInjector(faultCase.point)
    var faults = LanSyncFaults()
    switch faultCase.side {
    case .active: faults.active = injector
    case .passive: faults.passive = injector
    }
    let faulted = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp, faults: faults)
    #expect(injector.fired == [faultCase.point], "the fault must actually fire")
    #expect(faulted.status == .error, "a faulted sync must report an error, got \(faulted.status)")

    let crashed = faultCase.side == .active ? fx.a : fx.b
    try leaveCrashResidue(on: crashed, tmp: fx.tmp)
    expectIntact(fx.a)
    expectIntact(fx.b)
    try await expectRecovered(fx)
  }

  // platform: darwin (config/swift-test-platforms.json)
  #if canImport(Network)
  /// The sender dies after chunk `n` of a multi-chunk bundle, in either
  /// direction (active pushing / passive serving the pull).
  @Test(arguments: [Side.active, .passive])
  func midBundleChunkFaultRecovers(_ sender: Side) async throws {
    let fx = fixture("fault-chunk-\(sender)")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let payload = (0 ..< 400).map { "line \($0) \(UUID().uuidString)" }.joined(separator: "\n")
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.a.repo.writeFile("big-a.txt", payload)
    fx.b.repo.writeFile("b.txt", "B\n")
    fx.b.repo.writeFile("big-b.txt", payload)
    let injector = SyncFaultInjector(.midBundleChunk(1))
    // The sender's crash closes the socket, so the receiver learns of it as an event.
    var faults = LanSyncFaults(configuration: .init(chunkSize: 1024, waitClock: .eventsOnly()))
    switch sender {
    case .active: faults.activeTransport = injector
    case .passive: faults.passiveTransport = injector
    }
    let faulted = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp, faults: faults)
    #expect(injector.fired == [.midBundleChunk(1)], "the bundle must span >1 chunk and the fault fire")
    #expect(faulted.status == .error, "an interrupted transfer must report an error, got \(faulted.status)")
    try leaveCrashResidue(on: sender == .active ? fx.a : fx.b, tmp: fx.tmp)
    expectIntact(fx.a)
    expectIntact(fx.b)
    try await expectRecovered(fx)
  }
  #endif

  /// A leftover `.git/index.lock` from a crashed writer must not wedge sync
  /// forever once the sync lock proves no Poutine writer is running.
  @Test func leftoverIndexLockDoesNotWedgeSync() async throws {
    let fx = fixture("fault-indexlock")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.b.repo.writeFile("b.txt", "B\n")
    try leaveCrashResidue(on: fx.b, tmp: fx.tmp)
    let indexLock = fx.b.repo.repoPath.appendingPathComponent(".git/index.lock")
    try Data().write(to: indexLock)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3600)], ofItemAtPath: indexLock.path)
    try await expectRecovered(fx)
  }

  /// Found by the LAN helper chaos campaign (HelperChaosE2ETests kill -9 seed
  /// 393065679): a kill -9 while importing left the pending-remote ref's `.lock`
  /// behind, and every later sync failed "Unable to update imported sync branch.
  /// failed to lock file …refs/poutine/pending-remotes/…lock" — forever. Under the
  /// writer lock, one older than the 2 s grace is stale.
  @Test func leftoverImportRefLockDoesNotWedgeSync() async throws {
    let fx = fixture("fault-reflock")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.b.repo.writeFile("b.txt", "B\n")
    try leaveCrashResidue(on: fx.b, tmp: fx.tmp)
    for side in [fx.a, fx.b] {
      let other = side.id == "A" ? "B" : "A"
      for ref in [GitRefPolicy.remoteTrackingBranch(deviceId: other, branch: "main"), "refs/poutine/pending-remotes/\(other)/main"] {
        let lock = side.repo.repoPath.appendingPathComponent(".git/\(ref).lock")
        try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("0000000000000000000000000000000000000000\n".utf8).write(to: lock)
        // Crash residue: older than the sweep's grace by the next sync (a fresh lock is a live writer's).
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -10)], ofItemAtPath: lock.path)
      }
    }
    try await expectRecovered(fx)
  }

  /// A kill -9 while libgit2 moved `main` (`git_reference_create`, a fast-forward or a
  /// commit) leaves `refs/heads/main.lock`; one while it wrote HEAD or packed refs leaves
  /// `HEAD.lock` / `packed-refs.lock`. Left in place every later commit and fast-forward failed
  /// "failed to lock file" forever (only refs/poutine and refs/remotes were swept), and an
  /// index.lock waited 120 s. Under the writer lock they are recovered at once (past a 2 s
  /// grace for a git CLI that holds one outside the writer lock for milliseconds).
  @Test func leftoverMainRefLockAndRecentIndexLockDoNotWedgeSync() async throws {
    let fx = fixture("fault-mainlock")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.b.repo.writeFile("b.txt", "B\n")
    let tenSecondsAgo = Date(timeIntervalSinceNow: -10)
    for side in [fx.a, fx.b] {
      for path in ["refs/heads/main.lock", "HEAD.lock", "packed-refs.lock", "index.lock"] {
        let lock = side.repo.repoPath.appendingPathComponent(".git/\(path)")
        try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("0000000000000000000000000000000000000000\n".utf8).write(to: lock)
        try FileManager.default.setAttributes([.modificationDate: tenSecondsAgo], ofItemAtPath: lock.path)
      }
    }
    try await expectRecovered(fx)
    for side in [fx.a, fx.b] {
      for path in ["refs/heads/main.lock", "HEAD.lock", "packed-refs.lock"] {
        #expect(!FileManager.default.fileExists(atPath: side.repo.repoPath.appendingPathComponent(".git/\(path)").path), "\(side.id) keeps \(path)")
      }
    }
  }

  /// The process walk scoped to this test run: who holds each path stays the machine-wide answer,
  /// but only this run's own gits count as ones that may work in the repository. A git of
  /// another run beside this one (a second `swift test`, the gate's parallel packages) whose
  /// working directory or arguments can't be read counts, rightly, as one that may work in
  /// any repository, so the sweep kept a lock these tests expect removed (ledger
  /// flake-gitcore-signal, side-by-side runs). On Linux the tests run in the toolchain wrapper's
  /// user namespace, which reads nothing of a process outside it, so the `git commit` running the
  /// commit hook counts too and kept every backdated lock.
  static let thisRunsProcessScan: GitIndexLockRecovery.ProcessScan = { paths, repo in
    guard var scan = GitIndexLockRecovery.macProcessScan(paths, repo) else { return nil }
    #if os(macOS) || os(Linux)
    scan.repoGits = scan.repoGits.filter { isDescendantOfThisProcess($0.pid) }
    #endif
    return scan
  }

  #if os(macOS) || os(Linux)
  /// Whether `pid` is this test process or one it started, through any depth of parents.
  /// An unreadable or gone process is not this run's.
  private static func isDescendantOfThisProcess(_ pid: pid_t) -> Bool {
    var current = pid
    for _ in 0 ..< 64 {
      if current == getpid() { return true }
      guard current > 1, let parent = parentProcess(current) else { return false }
      current = parent
    }
    return false
  }

  private static func parentProcess(_ pid: pid_t) -> pid_t? {
    #if os(macOS)
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return pid_t(info.pbi_ppid)
    #else
    // `/proc/<pid>/stat`: the parent is the second field after the parenthesised command name.
    guard let data = FileManager.default.contents(atPath: "/proc/\(pid)/stat") else { return nil }
    let line = String(decoding: data, as: UTF8.self)
    guard let close = line.lastIndex(of: ")") else { return nil }
    let fields = line[line.index(after: close)...].split(separator: " ")
    return fields.count > 1 ? pid_t(fields[1]) : nil
    #endif
  }
  #endif

  /// The writer-lock sweep leaves a lock a live git is holding (younger than the grace) alone.
  @Test func writerLockSweepLeavesAFreshLockAlone() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("fresh-reflock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let locks = ["refs/heads/main.lock", "refs/heads/team/x.lock", "HEAD.lock", "packed-refs.lock", "index.lock", "refs/poutine/pending-remotes/B/main.lock"]
    for path in locks {
      let lock = root.appendingPathComponent(".git/\(path)")
      try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data().write(to: lock)
    }
    #expect(GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root).isEmpty)
    let removed = GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, now: Date(timeIntervalSinceNow: 10), processScan: Self.thisRunsProcessScan)
    // (the enumerator may report /private/var for /var: compare what follows `.git/`)
    let relative = removed.compactMap { path in path.range(of: "/.git/").map { String(path[$0.upperBound...]) } }
    let sweeps = GitIndexLockRecovery.sweepsLocks
    #expect(Set(relative) == (sweeps ? Set(locks) : []))
    for path in locks { #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent(".git/\(path)").path) == !sweeps) }
  }

  /// SD4: which scans read a lock as abandoned (twin of electron/gitIndexLockRecovery.test.ts).
  @Test(arguments: [
    ("an unknown scan", nil as GitIndexLockRecovery.OpenFileScan?, false),
    ("a held lock", GitIndexLockRecovery.OpenFileScan(holders: ["l": [4242]], repoGits: []), false),
    ("a vault git that started before the write", GitIndexLockRecovery.OpenFileScan(holders: ["l": []], repoGits: [.init(pid: 1, startSeconds: 940)]), false),
    ("a vault git whose start is unknown", GitIndexLockRecovery.OpenFileScan(holders: ["l": []], repoGits: [.init(pid: 1, startSeconds: nil)]), false),
    ("only vault gits that started after the write", GitIndexLockRecovery.OpenFileScan(holders: ["l": []], repoGits: [.init(pid: 1, startSeconds: 1005)]), true),
    ("nobody", GitIndexLockRecovery.OpenFileScan(holders: ["l": []], repoGits: []), true),
  ])
  func writerLockSweepAbandonsOnlyALockNoLiveGitMayStillRename(name: String, scan: GitIndexLockRecovery.OpenFileScan?, abandoned: Bool) {
    #expect(GitIndexLockRecovery.isAbandoned("l", written: Date(timeIntervalSince1970: 1000), scan: scan) == abandoned, "\(name)")
  }

  /// SD4 on iOS: in the app's container every lock past the grace is this app's residue; in a
  /// shared folder (iCloud Drive, a File Provider) only one written while this app's writer
  /// that died holding the repo lock held it. Another device's git lock (synced in) is kept:
  /// deleting it would sync the deletion back under that git.
  @Test(arguments: [
    ("the app's container", GitIndexLockRecovery.SandboxWriters.appOnly, 900.0, true),
    ("a shared folder, no writer died", .shared(deadWriters: []), 1005, false),
    ("written while the dead writer held it", .shared(deadWriters: [DateInterval(start: Date(timeIntervalSince1970: 1000), end: Date(timeIntervalSince1970: 1010))]), 1005, true),
    ("written just before its start (whole seconds)", .shared(deadWriters: [DateInterval(start: Date(timeIntervalSince1970: 1000), end: Date(timeIntervalSince1970: 1010))]), 999, true),
    ("written after its last heartbeat", .shared(deadWriters: [DateInterval(start: Date(timeIntervalSince1970: 1000), end: Date(timeIntervalSince1970: 1010))]), 1013, false),
    ("written before it started", .shared(deadWriters: [DateInterval(start: Date(timeIntervalSince1970: 1000), end: Date(timeIntervalSince1970: 1010))]), 990, false),
  ] as [(String, GitIndexLockRecovery.SandboxWriters, TimeInterval, Bool)])
  func iosSweepRemovesOnlyALockThisAppsDeadWriterMayHaveLeft(name: String, writers: GitIndexLockRecovery.SandboxWriters, written: TimeInterval, removed: Bool) {
    #expect(writers.mayHaveLeft(written: Date(timeIntervalSince1970: written)) == removed, "\(name)")
  }

  @Test func iosSweepTellsTheAppsContainerFromASharedFolder() {
    let home = URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/APP", isDirectory: true)
    #expect(GitIndexLockRecovery.SandboxWriters.of(repoPath: home.appendingPathComponent("Documents/Vault"), appHome: home) == .appOnly)
    let icloud = URL(fileURLWithPath: "/private/var/mobile/Library/Mobile Documents/com~apple~CloudDocs/Vault-\(UUID().uuidString)")
    #expect(GitIndexLockRecovery.SandboxWriters.of(repoPath: icloud, appHome: home) == .shared(deadWriters: []))
  }

  private struct RepoGitCase: Decodable {
    var name: String
    var cwd: String?
    var commandLine: String?
    var works: Bool
  }

  // Not on Windows: the Swift process walk does not run there (Electron walks, and openFileHolders.test.ts reads these cases).
  #if !os(Windows)
  /// Swift half of shared/contracts/git-lock-sweep/repo-git-cases.json (TS: electron/openFileHolders.test.ts).
  @Test func writerLockSweepCountsAGitWorkingInTheVault() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("git-cwd-\(UUID().uuidString)").path
    defer { try? FileManager.default.removeItem(atPath: root) }
    for dir in ["vault/.git/worktrees/wt", "vault/.git/worktrees/wt-rel", "vault-2", "elsewhere", "wt", "wt-rel"] {
      try FileManager.default.createDirectory(atPath: "\(root)/\(dir)", withIntermediateDirectories: true)
    }
    let vault = "\(root)/vault"
    try "\(root)/wt/.git\n".write(toFile: "\(vault)/.git/worktrees/wt/gitdir", atomically: true, encoding: .utf8)
    try "../../../../wt-rel/.git\n".write(toFile: "\(vault)/.git/worktrees/wt-rel/gitdir", atomically: true, encoding: .utf8)
    try FileManager.default.createSymbolicLink(atPath: "\(root)/link", withDestinationPath: vault)
    let repo = try #require(GitIndexLockRecovery.repoIdentity(vault))
    #expect(repo.roots.count == 3)
    let cases = try MergeContractTests.contract("git-lock-sweep/repo-git-cases.json", as: RepoGitCase.self)
    #expect(cases.count >= 19)
    for entry in cases {
      let line = entry.commandLine.map { Data($0.replacingOccurrences(of: "<vault>", with: vault).replacingOccurrences(of: "<root>", with: root).utf8) }
      #expect(GitIndexLockRecovery.mayWorkInRepo(cwd: entry.cwd.map { "\(root)/\($0)" }, commandLine: line, repo: repo) == entry.works, "\(entry.name)")
    }
  }
  #endif

  /// SD4: a lock another git on the Mac keeps open (a large `git add`, `gc`) past the grace is
  /// kept; once that process lets go, the sweep removes it.
  #if os(macOS)
  @Test func writerLockSweepKeepsALockAProcessHoldsOpen() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("held-indexlock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let lock = root.appendingPathComponent(".git/index.lock")
    try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data().write(to: lock)
    let handle = try FileHandle(forUpdating: lock)
    #expect(GitIndexLockRecovery.scanProcesses(paths: [lock.path], repo: root.path)?.holders[lock.path]?.contains(getpid()) == true)
    #expect(GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, now: Date(timeIntervalSinceNow: 10), processScan: Self.thisRunsProcessScan).isEmpty)
    #expect(FileManager.default.fileExists(atPath: lock.path))
    try handle.close()
    #expect(GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, now: Date(timeIntervalSinceNow: 10), processScan: Self.thisRunsProcessScan).count == 1)
    #expect(!FileManager.default.fileExists(atPath: lock.path))
  }

  /// SD4: a git anywhere on the Mac that exits while the sweep walks the processes (a short
  /// `git --version`; the gate's parallel tests run hundreds) is gone, not a git that may still
  /// rename the lock. Counted as one, it kept an abandoned lock in about one sweep in ten.
  @Test func writerLockSweepIgnoresAGitThatExitedDuringTheWalk() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("exiting-git-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let lock = root.appendingPathComponent(".git/index.lock")
    try FileManager.default.createDirectory(at: lock.deletingLastPathComponent(), withIntermediateDirectories: true)
    let stop = Date(timeIntervalSinceNow: 2)
    let shortGits = Task.detached {
      while Date() < stop {
        let git = Process()
        let gitProgram = testProgram("git", ["--version"])
        git.executableURL = gitProgram.url
        git.arguments = gitProgram.arguments
        git.standardOutput = FileHandle.nullDevice
        try? git.run()
        git.waitUntilExit()
      }
    }
    var kept = 0
    while Date() < stop {
      try Data().write(to: lock)
      try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -10)], ofItemAtPath: lock.path)
      if GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, processScan: Self.thisRunsProcessScan).isEmpty { kept += 1 }
    }
    await shortGits.value
    #expect(kept == 0)
  }

  /// A `git update-ref --stdin` transaction writes the branch lock at `prepare`, closes it and
  /// renames it only at `commit`: past the grace no process has it open, yet a live git will
  /// still rename it. Sweeping it lets the next commit write its own lock under that git's
  /// rename: a lost commit. Kept, from the vault and from a git naming the vault elsewhere.
  @Test(arguments: [true, false]) func writerLockSweepKeepsALockALiveGitClosedButHasNotRenamed(fromVault: Bool) throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("pending-reflock-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    runGit(["init", "-q", "--initial-branch=main"], cwd: root)
    try Data("a\n".utf8).write(to: root.appendingPathComponent("a.md"))
    runGit(["add", "a.md"], cwd: root)
    runGit(["commit", "-q", "-m", "first"], cwd: root)
    let first = runGit(["rev-parse", "HEAD"], cwd: root).out
    runGit(["commit", "-q", "--allow-empty", "-m", "second"], cwd: root)
    let second = runGit(["rev-parse", "HEAD"], cwd: root).out
    runGit(["update-ref", "refs/heads/main", first], cwd: root)

    let transaction = Process()
    let transactionProgram = testProgram("git", fromVault ? ["update-ref", "--stdin"] : ["--git-dir", root.appendingPathComponent(".git").path, "update-ref", "--stdin"])
    transaction.executableURL = transactionProgram.url
    transaction.arguments = transactionProgram.arguments
    transaction.currentDirectoryURL = fromVault ? root : FileManager.default.temporaryDirectory
    let input = Pipe(), output = Pipe()
    transaction.standardInput = input
    transaction.standardOutput = output
    try transaction.run()
    defer { if transaction.isRunning { transaction.terminate() } }
    input.fileHandleForWriting.write(Data("start\nupdate refs/heads/main \(second) \(first)\nprepare\n".utf8))
    var replies = ""
    while !replies.contains("prepare: ok") {
      let chunk = output.fileHandleForReading.availableData
      if chunk.isEmpty { break }
      replies += String(decoding: chunk, as: UTF8.self)
    }
    let lock = root.appendingPathComponent(".git/refs/heads/main.lock")
    #expect(FileManager.default.fileExists(atPath: lock.path))

    #expect(GitIndexLockRecovery.removeAbandonedWriterLocks(repoPath: root, now: Date(timeIntervalSinceNow: 10)).isEmpty)
    input.fileHandleForWriting.write(Data("commit\n".utf8))
    try input.fileHandleForWriting.close()
    transaction.waitUntilExit()
    #expect(transaction.terminationStatus == 0)
    #expect(runGit(["rev-parse", "main"], cwd: root).out == second)
  }
  #endif

  /// A truncated bundle handed to the production import fails cleanly and
  /// leaves the repository untouched.
  @Test func truncatedBundleImportFailsCleanly() async throws {
    let fx = fixture("fault-truncated")
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile("a.txt", "A\n")
    fx.b.repo.writeFile("b.txt", "B\n")
    try await fx.a.repo.commitLocalChanges(deviceId: "A")
    let plan = try await fx.a.repo.commits(remoteNeeds: "main", remoteHeads: SyncHeadSummary(repoId: "vault", deviceId: "B", heads: [:]))
    let bundle = try await fx.a.repo.createBundle(plan: plan)
    let full = try Data(contentsOf: bundle)
    let truncated = fx.tmp.appendingPathComponent("truncated.bundle")
    try full.prefix(full.count / 2).write(to: truncated)
    let before = fx.b.repo.treeHash
    let device = fx.a.paired
    await #expect(throws: (any Error).self) {
      _ = try await fx.b.repo.importBundle(truncated, from: device, expectedPlan: plan)
    }
    #expect(fx.b.repo.treeHash == before)
    expectIntact(fx.b)
    try await expectRecovered(fx)
  }
}
