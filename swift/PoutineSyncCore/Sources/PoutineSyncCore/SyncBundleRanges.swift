import Foundation

/// The size one sync bundle may have on the wire (SY5). Both transports (LAN and Bluetooth)
/// refuse a bigger one, so a sync whose commits don't fit is sent as commit ranges that each
/// fit (`SyncBundleProvider.createFittingBundle`), a push and a pull alike.
public enum SyncBundleLimits {
  /// The largest bundle a transport carries (its `maxBundleBytes` default).
  public static let maxBundleBytes = 64 * 1024 * 1024
  /// Room left under the cap for the envelope a transport adds to the bundle (the AEAD tag).
  public static let envelopeOverheadBytes = 1024

  /// The largest bundle file that still fits a transport whose cap is `maxBundleBytes`.
  public static func fittingBytes(under maxBundleBytes: Int) -> Int {
    max(1, maxBundleBytes - envelopeOverheadBytes)
  }
}

/// One commit is bigger on its own than a bundle may be, so no range can carry it.
public struct SyncBundleTooLarge: LocalizedError, Equatable, Sendable {
  public let commit: String
  public let bytes: Int
  public let maxBytes: Int

  public var errorDescription: String? {
    let size = { (value: Int) in ByteCountFormatter.string(fromByteCount: Int64(value), countStyle: .file) }
    return "One change (\(String(commit.prefix(12)))) is \(size(bytes)), more than the \(size(maxBytes)) a sync can carry at once, so it can't be synced. Split it into smaller changes (fewer or smaller files per commit)."
  }
}

/// A bundle file for a range of a plan, and the plan it carries.
public struct SyncServedBundle: Sendable {
  public let url: URL
  public let plan: SyncBundlePlan
}

extension SyncBundlePlan {
  /// Whether a bundle that carries `served` answers this request: the same branch from the same
  /// base, up to this plan's head or a commit before it (one range of a split, SY5). The next
  /// request continues from the served head.
  public func isAnswered(byBranch branch: String, baseCommit: String?, headCommit: String) -> Bool {
    branch == self.branch && baseCommit == self.baseCommit && !headCommit.isEmpty
  }
}

public enum SyncBundleRanges {
  /// The bundle for `plan` when it fits `maxBundleBytes`, else the bundle up to the latest cut
  /// point that fits; the rest follows in the next bundle, from that cut. A cut point is a
  /// commit of the plan's range (`oldestFirst`) that descends from `descendingFrom` — the head the
  /// receiver already tracks for this sender (nil: none yet) — so every range moves the
  /// receiver's ref forward, never sideways. `isAncestor` is the repository's sync base: a cut
  /// after an erase holds that erase, from a head that held the receiver's copy, so the range
  /// names the erase and the receiver verifies it (ERASE-LAN-2); a cut before it does not count.
  /// History the receiver holds (not in `lackedByReceiver`: its own commits merged into the sender's,
  /// including this device's rewrite of them after an erase) is never a cut either: the
  /// receiver's ref for the sender would move to the receiver's own line, which no later commit of
  /// the sender's descends from but the merge, so no later range could start there (ERASE-LAN-2).
  /// Throws `SyncBundleTooLarge` when no cut fits. The caller owns (and deletes) the returned
  /// file; every trial bundle is deleted.
  public static func fittingBundle(
    plan: SyncBundlePlan,
    maxBundleBytes: Int,
    descendingFrom tracked: String?,
    oldestFirst: () async throws -> [String],
    isAncestor: (String, String) async throws -> Bool,
    lackedByReceiver: (String) async throws -> Set<String>,
    bundleHolds: (String) async throws -> Set<String>,
    create: (SyncBundlePlan) async throws -> URL
  ) async throws -> SyncServedBundle {
    let limit = SyncBundleLimits.fittingBytes(under: maxBundleBytes)
    let whole = try await create(plan)
    let wholeBytes = fileBytes(whole)
    if wholeBytes <= limit { return SyncServedBundle(url: whole, plan: plan) }
    try? FileManager.default.removeItem(at: whole) // best-effort: a bundle file the next sweep removes
    let range = try await history(of: plan.headCommit, in: try await oldestFirst(), isAncestor: isAncestor)
    var cuts: [Int] = []
    // One walk from the head that hides the receiver's heads: what the receiver does not hold.
    let lacked = try await lackedByReceiver(plan.headCommit)
    for (index, commit) in range.enumerated() where commit != plan.headCommit {
      if let tracked, !(try await isAncestor(tracked, commit)) { continue }
      if !lacked.contains(commit) { continue }
      cuts.append(index)
    }
    // The latest cut whose bundle fits. A bundle grows with its cut, so this searches the cut
    // points: a step guesses where the limit falls between the nearest sizes known (by commit
    // position), and every other step halves the interval. A large first sync builds a few
    // trial bundles instead of log2(n), and never more than about twice that (S27).
    var fitting: SyncServedBundle?
    var smallestTried: (commit: String, bytes: Int) = (plan.headCommit, wholeBytes)
    var low = 0
    var high = cuts.count - 1
    var below = (index: -1, bytes: 0)
    var above = (index: range.count - 1, bytes: wholeBytes)
    var bisect = false
    while low <= high {
      let middle = bisect ? (low + high) / 2 : interpolatedCut(cuts, low: low, high: high, below: below, above: above, limit: limit)
      bisect.toggle()
      let cut = cuts[middle]
      // The prefix names the commits its bundle holds (the cut's ancestry), not every commit before the cut.
      let held = try await bundleHolds(range[cut])
      let prefix = SyncBundlePlan(branch: plan.branch, baseCommit: plan.baseCommit, headCommit: range[cut], commits: range[...cut].filter { held.contains($0) }, historyRoots: plan.historyRoots)
      let url = try await create(prefix)
      let bytes = fileBytes(url)
      if middle == 0 { smallestTried = (range[cut], bytes) }
      if bytes <= limit {
        if let previous = fitting { try? FileManager.default.removeItem(at: previous.url) } // best-effort: a bundle file the next sweep removes
        fitting = SyncServedBundle(url: url, plan: prefix)
        below = (cut, bytes)
        low = middle + 1
      } else {
        try? FileManager.default.removeItem(at: url) // best-effort: a bundle file the next sweep removes
        above = (cut, bytes)
        high = middle - 1
      }
    }
    guard let fitting else {
      throw SyncBundleTooLarge(commit: smallestTried.commit, bytes: smallestTried.bytes, maxBytes: limit)
    }
    return fitting
  }

  /// What a pull request gets (LAN and Bluetooth responders): the bundle up to the requested
  /// head, or one range of it that moves the requester's ref for us forward from the base it
  /// asked from. A provider that is not a repository (a test stub) serves the whole plan.
  public static func servedBundle(_ plan: SyncBundlePlan, from provider: SyncBundleProvider, maxBundleBytes: Int, peerHeads: SyncHeadSummary) async throws -> SyncServedBundle {
    guard let repository = provider as? GitVaultRepository else {
      return SyncServedBundle(url: try await provider.createBundle(plan: plan), plan: plan)
    }
    return try await repository.createFittingBundle(plan: plan, maxBundleBytes: maxBundleBytes, descendingFrom: plan.baseCommit, peer: peerHeads)
  }

  /// The commits of `live` (oldest first) that are `head`'s own history: `live` is read from the
  /// branch as it is now, which may have moved since `head` was checked under the repo write lock
  /// (LAN-PULL-LOCK), so a range never ends past `head` nor at a commit off its history.
  static func history(of head: String, in live: [String], isAncestor: (String, String) async throws -> Bool) async throws -> [String] {
    if let end = live.firstIndex(of: head) { return Array(live[...end]) }
    var kept: [String] = []
    for commit in live where try await isAncestor(commit, head) { kept.append(commit) }
    return kept
  }

  /// The cut (an index into `cuts`, within `low...high`) at the commit position where `limit`
  /// falls between the sizes known below and above it, by linear interpolation; the midpoint
  /// when the sizes say nothing (equal or out of order).
  static func interpolatedCut(_ cuts: [Int], low: Int, high: Int, below: (index: Int, bytes: Int), above: (index: Int, bytes: Int), limit: Int) -> Int {
    guard above.bytes > below.bytes, above.index > below.index else { return (low + high) / 2 }
    let position = Double(below.index) + Double(limit - below.bytes) * Double(above.index - below.index) / Double(above.bytes - below.bytes)
    let latest = cuts[low...high].lastIndex { Double($0) <= position } ?? low
    return min(max(latest, low), high)
  }

  /// A bundle file's size; one whose size can't be read is passed on as it is (the transport
  /// reads it and enforces its own cap).
  private static func fileBytes(_ url: URL) -> Int {
    ((SurfacedSyncFailure.optional("sync.sync_bundle_ranges.file_bytes_8333", absentIfMissing: true, { try FileManager.default.attributesOfItem(atPath: url.path) }))?[.size] as? NSNumber)?.intValue ?? 0
  }
}

extension GitVaultRepository {
  /// `SyncBundleRanges.fittingBundle` over this repository: the range is every commit after the
  /// plan's base (what a peer holding the base lacks), oldest first, and every bundle leaves out
  /// what the base and the peer's heads (`peer`) reach, so a range never carries the peer's own
  /// changes back. Not minimal by design (S27): a commit the peer holds that neither reaches (one
  /// it got from a third device and has not merged into a head it reported) is sent again. A head
  /// summary cannot name it without a have/want exchange; the cost is size only, and every range
  /// still fits the cap.
  public func createFittingBundle(plan: SyncBundlePlan, maxBundleBytes: Int, descendingFrom tracked: String?, peer: SyncHeadSummary) async throws -> SyncServedBundle {
    let peerHas = Array(peer.heads.values)
    // The receiver's history: the heads it reported, and its head as this device holds it (after
    // this device's erases, a rewrite the receiver lacks until it takes them).
    let ours = try await readLocalRefs().heads[GitRefPolicy.remoteTrackingBranch(deviceId: peer.deviceId, branch: plan.branch)]
    var receiverHeads: [String] = []
    for head in Set(peerHas + [ours].compactMap { $0 }) where try await objectExists(commit: head) { receiverHeads.append(head) }
    return try await SyncBundleRanges.fittingBundle(
      plan: plan,
      maxBundleBytes: maxBundleBytes,
      descendingFrom: tracked,
      oldestFirst: { Array(try await commitsAfter(plan.baseCommit, branch: plan.branch).reversed()) },
      isAncestor: { try await isSyncBase($0, of: $1) },
      lackedByReceiver: { Set(try await commits(reachableFrom: $0, hiding: receiverHeads)) },
      bundleHolds: { Set(try await commits(reachableFrom: $0, hiding: peerHas + [plan.baseCommit].compactMap { $0 })) },
      create: { try await createBundle(plan: $0, hiding: peerHas) }
    )
  }

  /// The plan a push sends. The head and its commits are read under the repo write lock, so never
  /// a head a writer is still moving (SYNC-3); the history's roots are walked after the lock is
  /// released, from that head's id, because the walk grows with the history (PULL-LOCK-2). A plan
  /// with no commits sends nothing and walks nothing.
  public func pushPlan(_ branch: String, remoteHeads: SyncHeadSummary, under writeLock: RepoWriteLocking) async throws -> SyncBundlePlan {
    var plan = try await writeLock.withLock { try await commits(remoteNeeds: branch, remoteHeads: remoteHeads) }
    if plan.hasCommits { plan.historyRoots = try await historyRoots(reachableFrom: plan.headCommit) }
    return plan
  }

  /// Every commit of `branch` after `base` (all of them for nil), newest first: the plan for a
  /// peer whose only head is `base`.
  public func commitsAfter(_ base: String?, branch: String) async throws -> [String] {
    try await commits(remoteNeeds: branch, remoteHeads: SyncHeadSummary(repoId: "", deviceId: "", heads: base.map { [GitRefPolicy.mainBranch: $0] } ?? [:])).commits
  }
}
