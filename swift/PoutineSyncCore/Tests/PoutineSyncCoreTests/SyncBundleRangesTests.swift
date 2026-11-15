import Foundation
import Synchronization
import Testing
@testable import PoutineSyncCore

/// A history whose bundles hold `bytes` per commit of their range (the commits after the plan's
/// base, in `oldestFirst` order) that the bundle's head is or holds, with explicit ancestry, and
/// the commits the receiver holds; it records every plan it bundled.
private final class SizedHistory: Sendable {
  let oldestFirst: [String]
  let bytes: [String: Int]
  /// commit -> the commits it descends from.
  let ancestors: [String: Set<String>]
  let receiverHolds: Set<String>
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent("bundle-ranges-\(UUID().uuidString)", isDirectory: true)
  private let bundledPlans = Mutex<[SyncBundlePlan]>([])
  var bundled: [SyncBundlePlan] { bundledPlans.withLock { $0 } }

  /// A linear history `base <- c1 <- c2 …` unless `ancestors` says otherwise.
  init(_ sizes: [(commit: String, bytes: Int)], base: String = "base", ancestors: [String: Set<String>]? = nil, receiverHolds: Set<String> = []) {
    self.receiverHolds = receiverHolds
    oldestFirst = sizes.map(\.commit)
    bytes = Dictionary(uniqueKeysWithValues: sizes.map { ($0.commit, $0.bytes) })
    self.ancestors = ancestors ?? Dictionary(uniqueKeysWithValues: sizes.enumerated().map { index, entry in
      (entry.commit, Set([base] + sizes[..<index].map(\.commit)))
    })
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  func plan(base: String = "base") -> SyncBundlePlan {
    let after = oldestFirst.firstIndex(of: base).map { Array(oldestFirst[($0 + 1)...]) } ?? oldestFirst
    return SyncBundlePlan(branch: "main", baseCommit: base, headCommit: oldestFirst.last ?? "", commits: after.reversed())
  }

  /// `live`: the branch as the range is read, when it moved since the plan's head was checked.
  func fitting(_ plan: SyncBundlePlan, tracked: String?, cap: Int, live: [String]? = nil) async throws -> SyncServedBundle {
    try await SyncBundleRanges.fittingBundle(
      plan: plan, maxBundleBytes: cap, descendingFrom: tracked,
      oldestFirst: { live ?? plan.commits.reversed() },
      isAncestor: { ancestor, commit in self.ancestors[commit]?.contains(ancestor) ?? false },
      lackedByReceiver: { head in self.reachable(head, hiding: Array(self.receiverHolds)) },
      bundleHolds: { head in self.reachable(head, hiding: [plan.baseCommit].compactMap { $0 }) },
      create: { prefix in
        self.bundledPlans.withLock { $0.append(prefix) }
        let held = self.ancestors[prefix.headCommit] ?? []
        let total = prefix.commits.reduce(0) { $0 + ($1 == prefix.headCommit || held.contains($1) ? self.bytes[$1] ?? 0 : 0) }
        let url = self.directory.appendingPathComponent("\(UUID().uuidString).bundle")
        try Data(count: total).write(to: url)
        return url
      }
    )
  }

  /// The commits `head` reaches that no `hiding` commit reaches.
  func reachable(_ head: String, hiding: [String]) -> Set<String> {
    let hidden = Set(hiding).union(hiding.flatMap { ancestors[$0] ?? [] })
    return Set([head] + (ancestors[head] ?? [])).subtracting(hidden)
  }

  func leftoverBundles() -> [String] { (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? [] }
}

@Suite("Sync bundles split into commit ranges (SY5)")
struct SyncBundleRangesTests {
  /// 10 KiB of bundle fits.
  private let cap = 10 * 1024 + SyncBundleLimits.envelopeOverheadBytes

  @Test func aBundleThatFitsIsServedWhole() async throws {
    let history = SizedHistory([("c1", 3_000), ("c2", 3_000)])
    let served = try await history.fitting(history.plan(), tracked: "base", cap: cap)
    #expect(served.plan == history.plan())
    #expect(history.bundled.count == 1)
  }

  @Test func anOversizedSyncGoesAsRangesThatEachFitAndMoveTheReceiverForward() async throws {
    let history = SizedHistory([("c1", 4_000), ("c2", 4_000), ("c3", 4_000), ("c4", 4_000), ("c5", 4_000)])
    var request = history.plan()
    var tracked: String? = "base"
    var heads: [String] = []
    while true {
      let served = try await history.fitting(request, tracked: tracked, cap: cap)
      #expect(request.isAnswered(byBranch: served.plan.branch, baseCommit: served.plan.baseCommit, headCommit: served.plan.headCommit))
      #expect(((try FileManager.default.attributesOfItem(atPath: served.url.path))[.size] as? NSNumber)?.intValue ?? .max <= 10 * 1024)
      try FileManager.default.removeItem(at: served.url)
      heads.append(served.plan.headCommit)
      if served.plan.headCommit == request.headCommit { break }
      tracked = served.plan.headCommit
      request = history.plan(base: served.plan.headCommit)
    }
    #expect(heads == ["c2", "c4", "c5"])
    #expect(history.leftoverBundles().isEmpty)
  }

  /// ERASE-LAN-2 scenario: a first sync (the receiver tracks nothing for the sender) of a vault whose
  /// history is mostly a third device's commits merged on a second parent, bigger than the cap. Every
  /// commit the receiver lacks is a cut when nothing is tracked, so the merged history splits and the
  /// sync is not refused as too large.
  @Test func aFirstSyncOfMostlyMergedHistoryOfAnotherDeviceSplitsIntoRanges() async throws {
    let history = SizedHistory(
      [("o1", 6_000), ("o2", 6_000), ("o3", 6_000), ("l1", 1_000), ("m", 1_000)],
      ancestors: ["o1": [], "o2": ["o1"], "o3": ["o1", "o2"], "l1": [], "m": ["o1", "o2", "o3", "l1"]]
    )
    let plan = SyncBundlePlan(branch: "main", baseCommit: nil, headCommit: "m", commits: ["m", "l1", "o3", "o2", "o1"])
    let served = try await history.fitting(plan, tracked: nil, cap: cap)
    #expect(served.plan.headCommit != "m")
    #expect(["o1", "o2", "o3", "l1"].contains(served.plan.headCommit))
    try FileManager.default.removeItem(at: served.url)
    #expect(history.leftoverBundles().isEmpty)
  }

  /// The receiver's own commits merged into the sender's history (p1, p2) never end a range:
  /// moving the receiver's ref for the sender there would be sideways.
  @Test func aRangeNeverEndsOnACommitThatDoesNotDescendFromWhatTheReceiverTracks() async throws {
    let history = SizedHistory(
      [("p1", 1_000), ("p2", 1_000), ("m1", 9_000), ("m2", 1_000)],
      ancestors: ["p1": [], "p2": ["p1"], "m1": ["t", "p1", "p2"], "m2": ["t", "p1", "p2", "m1"]]
    )
    let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "m2", commits: ["m2", "m1", "p2", "p1"])
    await #expect(throws: SyncBundleTooLarge(commit: "m1", bytes: 11_000, maxBytes: 10 * 1024)) {
      _ = try await history.fitting(plan, tracked: "t", cap: cap)
    }
    #expect(!history.bundled.contains { $0.headCommit == "p1" || $0.headCommit == "p2" })
    #expect(history.leftoverBundles().isEmpty)
  }

  /// LAN-PULL-LOCK: the plan's head was checked under the write lock, and the branch the range is
  /// read from moved since, here reset and committed again (y, off c3's history). A range is only
  /// ever cut from the checked head's own history, never at y.
  @Test func aRangeIsCutOnlyFromTheCheckedHeadsHistoryWhenTheBranchMovedSince() async throws {
    let history = SizedHistory(
      [("c1", 4_000), ("c2", 4_000), ("c3", 4_000), ("y", 0)],
      ancestors: ["c1": ["base"], "c2": ["base", "c1"], "c3": ["base", "c1", "c2"], "y": ["base", "c1", "c2"]]
    )
    let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "c3", commits: ["c3", "c2", "c1"])
    let served = try await history.fitting(plan, tracked: "base", cap: cap, live: ["c1", "c2", "y"])
    try FileManager.default.removeItem(at: served.url)
    #expect(served.plan.headCommit == "c2")
    #expect(!history.bundled.contains { $0.commits.contains("y") })
    #expect(history.leftoverBundles().isEmpty)
  }

  /// ERASE-LAN-2: the receiver's own commits as this device rewrote them after an erase (r1, r2)
  /// descend from what the receiver tracks, but they are history it holds, so they never end a
  /// range: the receiver's ref for the sender would move to its own line, and the sender's commits
  /// (s1 to s3) could then only follow in one range, with the merge.
  @Test func aRangeNeverEndsOnHistoryTheReceiverHolds() async throws {
    let history = SizedHistory(
      [("s1", 4_000), ("s2", 4_000), ("s3", 4_000), ("r1", 100), ("r2", 100), ("m", 100)],
      ancestors: ["s1": ["t"], "s2": ["t", "s1"], "s3": ["t", "s1", "s2"], "r1": ["t"], "r2": ["t", "r1"], "m": ["t", "s1", "s2", "s3", "r1", "r2"]],
      receiverHolds: ["t", "r1", "r2"]
    )
    let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "m", commits: ["m", "r2", "r1", "s3", "s2", "s1"])
    let served = try await history.fitting(plan, tracked: "t", cap: cap)
    try FileManager.default.removeItem(at: served.url)
    #expect(served.plan.headCommit == "s2")
    #expect(!history.bundled.contains { $0.headCommit == "r1" || $0.headCommit == "r2" })
    #expect(history.leftoverBundles().isEmpty)
  }

  /// L2381: two lines interleave in the range (a1, b1, a2), the cut is a2, and the bundle of a2
  /// holds a1 and a2 but not b1. The prefix plan names what the bundle holds, by ancestry.
  @Test func aRangesPrefixNamesOnlyTheCommitsTheCutHolds() async throws {
    let history = SizedHistory(
      [("a1", 4_000), ("b1", 4_000), ("a2", 4_000), ("m", 4_000)],
      ancestors: ["a1": ["base"], "b1": ["base"], "a2": ["base", "a1"], "m": ["base", "a1", "b1", "a2"]]
    )
    let plan = SyncBundlePlan(branch: "main", baseCommit: "base", headCommit: "m", commits: ["m", "a2", "b1", "a1"])
    let served = try await history.fitting(plan, tracked: "base", cap: cap)
    try FileManager.default.removeItem(at: served.url)
    #expect(served.plan.headCommit == "a2")
    #expect(served.plan.commits == ["a1", "a2"])
    #expect(history.leftoverBundles().isEmpty)
  }

  /// S27: a huge first sync builds a few trial bundles, not log2(n), and serves the same latest
  /// fitting cut a search of every cut would.
  @Test(arguments: [[100], [100, 900, 100, 2_000, 50], [3_000, 10, 10, 10]])
  func anOversizedSyncFindsItsCutWithFewTrialBundles(pattern: [Int]) async throws {
    let sizes = (0 ..< 2_000).map { (commit: "c\($0)", bytes: pattern[$0 % pattern.count]) }
    let history = SizedHistory(sizes)
    let served = try await history.fitting(history.plan(), tracked: nil, cap: cap)
    try FileManager.default.removeItem(at: served.url)
    var running = 0
    var expected = -1
    for (index, entry) in sizes.enumerated() {
      running += entry.bytes
      if running > 10 * 1024 { break }
      expected = index
    }
    #expect(served.plan.headCommit == sizes[expected].commit)
    // One whole bundle, then the trials: binary search over 1,999 cuts makes 11.
    #expect(history.bundled.count - 1 <= 6, "\(history.bundled.count - 1) trial bundles")
    #expect(history.leftoverBundles().isEmpty)
  }

  @Test func aSingleCommitOverTheCapIsRefusedWithAClearMessage() async throws {
    let history = SizedHistory([("c1", 12_000), ("c2", 100)])
    do {
      _ = try await history.fitting(history.plan(), tracked: "base", cap: cap)
      Issue.record("an over-cap commit was served")
    } catch let error as SyncBundleTooLarge {
      #expect(error == SyncBundleTooLarge(commit: "c1", bytes: 12_000, maxBytes: 10 * 1024))
      #expect(error.errorDescription?.contains("a sync can carry at once") == true)
      #expect(error.errorDescription?.contains("Split it into smaller changes") == true)
    }
    #expect(history.leftoverBundles().isEmpty)
  }
}
