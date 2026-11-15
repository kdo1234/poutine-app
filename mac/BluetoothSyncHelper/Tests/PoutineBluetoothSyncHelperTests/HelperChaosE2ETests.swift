import Foundation
import PoutineChaosTestSupport
import XCTest

/// Chaos / fault injection on the LAN sync between two REAL helper processes
/// (docs/testing-strategy.md "Chaos and fault-injection tests"; the harness is
/// HelperProcessE2ETests'): a loopback TCP proxy on every path that drops,
/// delays, reorders, truncates, corrupts and partitions the connection; kill -9
/// of either helper at seeded points of sync rounds; SIGSTOP/SIGCONT (the Mac
/// sleeping mid-sync); commits made under clocks days apart. Each side edits its
/// own files every round; after the faults clear the two vaults converge to
/// exactly the last version of every file — nothing lost, duplicated or corrupted
/// — with clean git (no MERGE_HEAD, no index.lock, everything committed, fsck
/// clean), no conflicts, and no empty duplicate commits.
///
/// Seeds: fixed ones in `npm run swift:test`; `POUTINE_CHAOS_DEEP=1` adds
/// `POUTINE_CHAOS_SEEDS` (default 20) fresh ones per test (`npm run test:chaos`);
/// `POUTINE_CHAOS_SEED=<n>` replays one. Every failure names its seed.
final class HelperChaosE2ETests: XCTestCase {
  private var helpers: [HelperProcess] = []
  private var proxies: [ChaosTcpProxy] = []

  override func tearDown() {
    cleanUp()
    super.tearDown()
  }

  private func cleanUp() {
    for helper in helpers { helper.kill9() }
    for proxy in proxies { proxy.stop() }
    helpers = []
    proxies = []
  }

  // MARK: - Seeds

  struct Random {
    private var state: UInt64
    let seed: UInt64
    init(seed: UInt64) {
      self.seed = seed
      state = seed
    }

    mutating func next() -> UInt64 {
      state &+= 0x9E37_79B9_7F4A_7C15
      var z = state
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return z ^ (z >> 31)
    }

    mutating func unit() -> Double { Double(next() >> 11) / Double(1 << 53) }
    mutating func int(_ range: ClosedRange<Int>) -> Int { range.lowerBound + Int(next() % UInt64(range.count)) }
    mutating func chance(_ probability: Double) -> Bool { unit() < probability }
    mutating func pick<T>(_ values: [T]) -> T { values[int(0 ... values.count - 1)] }
  }

  private static var deep: Bool { ProcessInfo.processInfo.environment["POUTINE_CHAOS_DEEP"] == "1" }
  private static var keep: Bool { ProcessInfo.processInfo.environment["POUTINE_CHAOS_KEEP"] == "1" }

  private func removeUnlessKept(_ tmp: URL) {
    if !Self.keep { try? FileManager.default.removeItem(at: tmp) }
  }

  private static func seeds(_ fixed: [UInt64]) -> [UInt64] {
    let env = ProcessInfo.processInfo.environment
    if let replay = env["POUTINE_CHAOS_SEED"].flatMap(UInt64.init) { return [replay] }
    guard deep else { return fixed }
    let extra = env["POUTINE_CHAOS_SEEDS"].flatMap(Int.init) ?? 20
    return fixed + (0 ..< extra).map { _ in UInt64.random(in: 1 ... UInt64(UInt32.max)) }
  }

  // MARK: - Harness

  private let harness = HelperProcessE2ETests()

  private struct Pair {
    let tmp: URL
    let repoA: URL
    let repoB: URL
    var a: HelperProcess
    var b: HelperProcess
    var portA: Int
    var portB: Int
  }

  private func contents(_ repo: URL, _ path: String) -> String? {
    try? String(contentsOf: repo.appendingPathComponent(path), encoding: .utf8)
  }

  private func spawn(_ id: String, repo: URL, tmp: URL) throws -> HelperProcess {
    let helper = try harness.spawnForLatency(id, repo: repo, tmp: tmp)
    helpers.append(helper)
    return helper
  }

  private func respawn(_ helper: HelperProcess, repo: URL, tmp: URL) throws -> (HelperProcess, Int) {
    helper.kill9()
    helpers.removeAll { $0 === helper }
    let fresh = try spawn(helper.deviceId, repo: repo, tmp: tmp)
    return (fresh, try harness.startTransportForLatency(fresh))
  }

  private func makePair(_ name: String) throws -> Pair {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("helper-chaos-\(name)-\(UUID().uuidString)")
    let (repoA, repoB) = try harness.makeVaultsForLatency(under: tmp)
    let a = try spawn("helper-a", repo: repoA, tmp: tmp)
    let b = try spawn("helper-b", repo: repoB, tmp: tmp)
    let portA = try harness.startTransportForLatency(a)
    let portB = try harness.startTransportForLatency(b)
    try harness.pairForLatency(advertiser: a, advertiserPort: portA, responder: b)
    return Pair(tmp: tmp, repoA: repoA, repoB: repoB, a: a, b: b, portA: portA, portB: portB)
  }

  /// Sends `sync` and waits for its outcome; nil when none came in `timeout` (a hung round).
  @discardableResult
  private func syncOnce(_ from: HelperProcess, to peer: String, timeout: TimeInterval) -> String? {
    guard from.isRunning else { return nil }
    let id = from.send(["command": "sync", "deviceId": peer])
    return (try? from.waitFor("sync result", timeout: timeout) { $0.commandId == id && ($0.kind == "sync_complete" || $0.kind == "error") })?.kind
  }

  private func git(_ repo: URL, _ args: [String]) -> String { harness.gitForLatency(args, in: repo) }

  /// Writes a file the way the app does: sometimes committed at once (autocommit), sometimes left for the sync.
  /// The write and the commit are two jobs of the vault's write queue (`queue`, the helper that syncs
  /// `repo`), as the desktop's are: neither runs inside the helper's write section (STORE-9).
  /// Like the desktop's snapshot (electron/pendingMergeHold.ts), the autocommit waits while a killed
  /// helper's branch move has not checked out its tree (PendingCheckout): the next sync finishes it.
  private func write(_ text: String, _ path: String, in repo: URL, queue: HelperProcess, commit: Bool, date: Date? = nil) throws {
    try queue.writeSection { try text.write(to: repo.appendingPathComponent(path), atomically: true, encoding: .utf8) }
    guard commit else { return }
    queue.writeSection { autocommit(path, in: repo, date: date) }
  }

  private func autocommit(_ path: String, in repo: URL, date: Date?) {
    guard !FileManager.default.fileExists(atPath: repo.appendingPathComponent(".poutine/sync/checkout-pending.json").path) else { return }
    if let date {
      let stamp = "\(Int(date.timeIntervalSince1970)) +0000"
      git(repo, ["-c", "user.name=Skewed", "-c", "user.email=skew@poutine.app", "add", "-A"])
      runGit(repo, ["commit", "-q", "-m", "edit \(path)"], env: ["GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp])
    } else {
      git(repo, ["add", "-A"])
      git(repo, ["commit", "-q", "-m", "edit \(path)"])
    }
  }

  private func runGit(_ repo: URL, _ args: [String], env extra: [String: String]) {
    let environment = ProcessInfo.processInfo.environment.merging(extra) { _, new in new }
    _ = runTestProcess(["git", "-c", "user.name=Skewed", "-c", "user.email=skew@poutine.app"] + args, in: repo, environment: environment)
  }

  private func edit(_ random: inout Random, round: Int, side: String, repo: URL, queue: HelperProcess, expected: inout [String: String], date: Date? = nil) throws {
    let count = random.int(1 ... 3)
    for _ in 0 ..< count {
      let path = "\(side)-\(random.int(0 ... 3)).md"
      let big = random.chance(0.1)
      let text = big
        ? (0 ..< 20000).map { "line \($0) \(side) round \(round) \(random.next())" }.joined(separator: "\n") + "\n"
        : "\(side) round \(round) edit \(random.next())\n"
      try write(text, path, in: repo, queue: queue, commit: random.chance(0.5), date: date)
      expected[path] = text
    }
  }

  private func converged(_ pair: Pair, _ expected: [String: String]) -> Bool {
    expected.allSatisfy { contents(pair.repoA, $0.key) == $0.value && contents(pair.repoB, $0.key) == $0.value }
      && git(pair.repoA, ["rev-parse", "main^{tree}"]) == git(pair.repoB, ["rev-parse", "main^{tree}"])
      && git(pair.repoA, ["status", "--porcelain", "--untracked-files=no"]).isEmpty
      && git(pair.repoB, ["status", "--porcelain", "--untracked-files=no"]).isEmpty
  }

  /// The fault lands after `count` more events of `helper`, not after a delay, so a seed lands it at
  /// the same point of a sync on a loaded machine. A helper that goes quiet ends the wait.
  private func letEventsPass(_ count: Int, on helper: HelperProcess) {
    for index in 0 ..< count {
      guard (try? helper.waitFor("event \(index)", timeout: 1.5) { _ in true }) != nil else { return }
    }
  }

  /// Faults cleared: keep syncing until both vaults hold exactly `expected`.
  private func assertConverges(_ pair: Pair, _ expected: [String: String], context: String, file: StaticString = #filePath, line: UInt = #line) {
    let deadline = Date().addingTimeInterval(90)
    var turn = 0
    while Date() < deadline, !converged(pair, expected) {
      let (from, to) = turn % 2 == 0 ? (pair.a, pair.b) : (pair.b, pair.a)
      syncOnce(from, to: to.deviceId, timeout: 20)
      turn += 1
    }
    guard converged(pair, expected) else {
      let missing = expected.keys.filter { contents(pair.repoA, $0) != expected[$0] || contents(pair.repoB, $0) != expected[$0] }.sorted()
      XCTFail("[chaos] \(context): no convergence after the faults cleared; differing: \(missing) (vaults: \(pair.tmp.path)\(Self.keep ? "" : ", deleted; POUTINE_CHAOS_KEEP=1 keeps them"))\nA:\n\(pair.a.transcript(last: 25))\nB:\n\(pair.b.transcript(last: 25))", file: file, line: line)
      return
    }
    for repo in [pair.repoA, pair.repoB] {
      let name = repo.lastPathComponent
      for leftover in ["MERGE_HEAD", "index.lock"] {
        XCTAssertFalse(FileManager.default.fileExists(atPath: repo.appendingPathComponent(".git/\(leftover)").path), "[chaos] \(context): \(name) left .git/\(leftover)", file: file, line: line)
      }
      XCTAssertFalse(git(repo, ["fsck", "--no-dangling"]).lowercased().contains("error"), "[chaos] \(context): \(name) fsck", file: file, line: line)
      // Nothing but the seed and the written files is tracked (no conflict copies, no torn bundles).
      let tracked = Set(git(repo, ["ls-files"]).split(separator: "\n").map(String.init))
      XCTAssertEqual(tracked, Set(expected.keys).union([".gitignore", "seed.md", "settings/settings.yaml"]), "[chaos] \(context): \(name) tracked files", file: file, line: line)
      // No empty duplicate commits (the same change committed twice).
      for commit in git(repo, ["rev-list", "--no-merges", "main"]).split(separator: "\n").map(String.init) {
        let parents = git(repo, ["rev-list", "--parents", "-n", "1", commit]).split(separator: " ")
        guard parents.count == 2 else { continue }
        XCTAssertFalse(git(repo, ["diff-tree", "--no-commit-id", "-r", "--name-only", String(parents[1]), commit]).isEmpty, "[chaos] \(context): \(name) has an empty commit \(commit)", file: file, line: line)
      }
    }
    for helper in [pair.a, pair.b] {
      let listId = helper.send(["command": "list_conflicts"])
      let listed = try? helper.waitFor("list_conflicts", timeout: 10) { $0.commandId == listId }
      XCTAssertEqual((listed?.raw["conflictEntries"] as? [Any])?.count ?? 0, 0, "[chaos] \(context): \(helper.deviceId) has conflicts", file: file, line: line)
    }
  }

  private static let faultProfiles: [(String, ChaosTcpProxy.Faults)] = [
    ("clean", .none),
    ("slow", ChaosTcpProxy.Faults(delayMs: 5 ... 120)),
    ("flaky", ChaosTcpProxy.Faults(delayMs: 0 ... 20, dropChance: 0.03, truncateChance: 0.03)),
    ("corrupting", ChaosTcpProxy.Faults(corruptChance: 0.05)),
    ("reordering", ChaosTcpProxy.Faults(reorderChance: 0.1)),
    ("partitioned", ChaosTcpProxy.Faults(partitioned: true)),
  ]

  // MARK: - Network faults

  func testLanSyncConvergesThroughADroppingDelayingReorderingTruncatingPartitionedNetwork() throws {
    for seed in Self.seeds([1]) {
      defer { cleanUp() }
      var random = Random(seed: seed)
      let pair = try makePair("network")
      defer { removeUnlessKept(pair.tmp) }
      let toB = try ChaosTcpProxy(targetPort: pair.portB, seed: seed)
      let toA = try ChaosTcpProxy(targetPort: pair.portA, seed: seed &+ 1)
      proxies += [toA, toB]
      try harness.connectForLatency(pair.a, to: pair.b, port: toB.port)
      try harness.connectForLatency(pair.b, to: pair.a, port: toA.port)
      var expected: [String: String] = [:]
      var log: [String] = []
      for round in 0 ..< random.int(Self.deep ? 5 ... 10 : 3 ... 4) {
        if random.chance(0.8) { try edit(&random, round: round, side: "a", repo: pair.repoA, queue: pair.a, expected: &expected) }
        if random.chance(0.8) { try edit(&random, round: round, side: "b", repo: pair.repoB, queue: pair.b, expected: &expected) }
        let (nameB, faultsB) = random.pick(Self.faultProfiles)
        let (nameA, faultsA) = random.pick(Self.faultProfiles)
        toB.set(faultsB)
        toA.set(faultsA)
        log.append("round \(round): →B \(nameB), →A \(nameA)")
        let fromA = random.chance(0.5)
        syncOnce(fromA ? pair.a : pair.b, to: fromA ? pair.b.deviceId : pair.a.deviceId, timeout: 20)
        if random.chance(0.3) {
          toA.heal()
          toB.heal()
          log.append("healed")
        }
      }
      toA.heal()
      toB.heal()
      let context = "helper.network seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): \(log.joined(separator: "; ")); faults injected →B \(toB.stats), →A \(toA.stats)"
      assertConverges(pair, expected, context: context)
    }
  }

  // MARK: - kill -9

  func testKill9OfEitherHelperAtRandomPointsOfSyncRoundsLosesAndDuplicatesNothing() throws {
    for seed in Self.seeds([3]) {
      defer { cleanUp() }
      var random = Random(seed: seed)
      var pair = try makePair("kill9")
      defer { removeUnlessKept(pair.tmp) }
      try harness.connectForLatency(pair.a, to: pair.b, port: pair.portB)
      try harness.connectForLatency(pair.b, to: pair.a, port: pair.portA)
      var expected: [String: String] = [:]
      var log: [String] = []
      for round in 0 ..< random.int(Self.deep ? 5 ... 10 : 3 ... 4) {
        if random.chance(0.8) { try edit(&random, round: round, side: "a", repo: pair.repoA, queue: pair.a, expected: &expected) }
        if random.chance(0.8) { try edit(&random, round: round, side: "b", repo: pair.repoB, queue: pair.b, expected: &expected) }
        let fromA = random.chance(0.5)
        let (from, to) = fromA ? (pair.a, pair.b) : (pair.b, pair.a)
        from.send(["command": "sync", "deviceId": to.deviceId])
        let victim = random.pick(["a", "b", "both"])
        let atProgress = random.chance(0.5)
        if atProgress {
          let status = random.pick(["exchanging_heads", "sending", "receiving", "importing", "merging", "committing"])
          _ = try? (victim == "b" ? pair.b : pair.a).waitFor("\(status)", timeout: 5) { $0.kind == "progress" && $0.status == status }
        } else {
          letEventsPass(random.int(0 ... 6), on: victim == "b" ? pair.b : pair.a)
        }
        log.append("round \(round): sync from \(fromA ? "a" : "b"), kill -9 \(victim) \(atProgress ? "at a progress event" : "after some events")")
        if victim != "b" { (pair.a, pair.portA) = try respawn(pair.a, repo: pair.repoA, tmp: pair.tmp) }
        if victim != "a" { (pair.b, pair.portB) = try respawn(pair.b, repo: pair.repoB, tmp: pair.tmp) }
        try harness.connectForLatency(pair.a, to: pair.b, port: pair.portB)
        try harness.connectForLatency(pair.b, to: pair.a, port: pair.portA)
      }
      let context = "helper.kill9 seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): \(log.joined(separator: "; "))"
      assertConverges(pair, expected, context: context)
    }
  }

  // MARK: - Sleep / wake

  func testAHelperThatSleepsMidSyncWakesAndConverges() throws {
    for seed in Self.seeds([5]) {
      defer { cleanUp() }
      var random = Random(seed: seed)
      let pair = try makePair("sleep")
      defer { removeUnlessKept(pair.tmp) }
      try harness.connectForLatency(pair.a, to: pair.b, port: pair.portB)
      try harness.connectForLatency(pair.b, to: pair.a, port: pair.portA)
      var expected: [String: String] = [:]
      var log: [String] = []
      for round in 0 ..< random.int(Self.deep ? 4 ... 8 : 2 ... 3) {
        try edit(&random, round: round, side: "a", repo: pair.repoA, queue: pair.a, expected: &expected)
        try edit(&random, round: round, side: "b", repo: pair.repoB, queue: pair.b, expected: &expected)
        let sleeper = random.chance(0.5) ? pair.a : pair.b
        let other = sleeper === pair.a ? pair.b : pair.a
        let fromSleeper = random.chance(0.5)
        (fromSleeper ? sleeper : other).send(["command": "sync", "deviceId": (fromSleeper ? other : sleeper).deviceId])
        letEventsPass(random.int(0 ... 3), on: fromSleeper ? sleeper : other)
        sleeper.suspend()
        let asleep = Double(random.int(500 ... 6000)) / 1000
        // Meanwhile the awake side keeps trying.
        if random.chance(0.5) {
          syncOnce(other, to: sleeper.deviceId, timeout: asleep)
        } else {
          _ = try? other.waitFor("the awake side notices the silence", timeout: asleep) { $0.kind == "sync_peer_disconnected" }
        }
        sleeper.resume()
        log.append("round \(round): \(sleeper.deviceId) asleep \(asleep) s mid-sync")
      }
      assertConverges(pair, expected, context: "helper.sleep seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): \(log.joined(separator: "; "))")
    }
  }

  // MARK: - Clock skew

  func testCommitsMadeUnderClocksDaysApartConverge() throws {
    for seed in Self.seeds([6]) {
      defer { cleanUp() }
      var random = Random(seed: seed)
      let pair = try makePair("skew")
      defer { removeUnlessKept(pair.tmp) }
      try harness.connectForLatency(pair.a, to: pair.b, port: pair.portB)
      try harness.connectForLatency(pair.b, to: pair.a, port: pair.portA)
      let day: TimeInterval = 86400
      let skewA = Double(random.int(-400 ... 400)) * day / 10
      let skewB = Double(random.int(-400 ... 400)) * day / 10
      var expected: [String: String] = [:]
      for round in 0 ..< random.int(Self.deep ? 4 ... 8 : 3 ... 4) {
        try edit(&random, round: round, side: "a", repo: pair.repoA, queue: pair.a, expected: &expected, date: Date().addingTimeInterval(skewA + Double(round) * 60))
        try edit(&random, round: round, side: "b", repo: pair.repoB, queue: pair.b, expected: &expected, date: Date().addingTimeInterval(skewB + Double(round) * 60))
        let fromA = random.chance(0.5)
        syncOnce(fromA ? pair.a : pair.b, to: fromA ? pair.b.deviceId : pair.a.deviceId, timeout: 20)
      }
      assertConverges(pair, expected, context: "helper.skew seed \(seed) (replay: POUTINE_CHAOS_SEED=\(seed)): A \(skewA / day) d, B \(skewB / day) d")
    }
  }
}
