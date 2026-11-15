import Foundation
import PoutineSyncCore

/// A note-history erase between LAN peers (ERASE-LAN), the way `RemoteRelaySyncService
/// .adoptErasures` takes one from the remote. A device that erases or adopts an erase records it
/// (`HistoryPathRewrite.record`), and every bundle it sends names the recorded erases its head
/// holds. Every import runs `importHead` under the repository write lock (SYNC-3: the sync's
/// write section, the passive handler's lock) before any ref moves:
/// - An erase the peer's bundle names is verified first: what this device holds of that peer
///   (its tracked head, or the import a conflict holds pending), with the note erased, must be
///   history the incoming head holds, and so must the erase's own head. Only then are the
///   peer's tracked head, its held import and this device's `main` rewritten the same way, each
///   keeping its pre-rewrite pack (STORE-1). An erase that does not verify changes nothing, so
///   the sideways head is still refused (`BundledLibGit2RepositoryDriver.importBundle`).
/// - An erase this device took that the incoming head lacks (the peer has not taken it yet) is
///   rewritten into that head before it is merged, so the merge never brings the note back; the
///   peer takes the erase from this device's next bundle.
enum LanHistoryErasures {
  /// The head the import of `peerId`'s `incoming` (in the object store) takes.
  static func importHead(driver: BundledLibGit2RepositoryDriver, repoPath: URL, peerId: String, incoming: String, claimed: [RemoteHistoryErasure]) async throws -> String {
    try await adoptVerified(claimed, driver: driver, repoPath: repoPath, peer: PeerRefs(peerId), incoming: incoming)
    return try await eraseOwn(driver: driver, repoPath: repoPath, peerId: peerId, incoming: incoming).head
  }

  /// Whether a bundle of `head` may start from `base`, a head the peer holds: `base` is history
  /// `head` holds, or history from before an erase this device took whose head `head` holds.
  /// The bundle leaves out what `base` reaches, and names that erase for the peer to verify.
  static func isSyncBase(driver: BundledLibGit2RepositoryDriver, repoPath: URL, base: String, head: String) async throws -> Bool {
    if await holds(base, in: head, driver: driver, repoPath: repoPath) { return true }
    for erasure in try HistoryPathRewrite.erasures(repoPath: repoPath) where await holds(erasure.newHead, in: head, driver: driver, repoPath: repoPath) {
      if await holds(base, in: erasure.oldHead, driver: driver, repoPath: repoPath) { return true }
    }
    return false
  }

  private struct PeerRefs {
    let key: String
    let tracked: String
    let pending: String
    init(_ peerId: String) {
      key = GitRefPolicy.sanitizedRefComponent(peerId)
      tracked = GitRefPolicy.remoteTrackingBranch(deviceId: peerId, branch: GitRefPolicy.mainBranch)
      pending = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: peerId, branch: GitRefPolicy.mainBranch)
    }
  }

  /// `commit` is `head` or history it holds; false for a commit this repository lacks.
  private static func holds(_ commit: String, in head: String, driver: BundledLibGit2RepositoryDriver, repoPath: URL) async -> Bool {
    if commit == head { return true }
    return (await SurfacedSyncFailure.optional("git.lan_history_erasures.ancestor_50", { try await driver.isAncestor(repoPath: repoPath, ancestor: commit, descendant: head) })) == true
  }

  private static func adoptVerified(_ claimed: [RemoteHistoryErasure], driver: BundledLibGit2RepositoryDriver, repoPath: URL, peer: PeerRefs, incoming: String) async throws {
    guard !claimed.isEmpty else { return }
    let refs = try await driver.refs(repoPath: repoPath, names: [peer.tracked, peer.pending])
    var verified: [RemoteHistoryErasure] = []
    if let known = refs[peer.tracked] ?? refs[peer.pending] {
      guard await !holds(known, in: incoming, driver: driver, repoPath: repoPath) else { return }
      verified = try await verifiedErasures(claimed, from: known, incoming: incoming, driver: driver, repoPath: repoPath)
    } else if let main = try await driver.refs(repoPath: repoPath, names: [GitRefPolicy.mainBranch])[GitRefPolicy.mainBranch] {
      verified = try await firstSyncErasures(claimed, main: main, incoming: incoming, driver: driver, repoPath: repoPath)
    }
    for erasure in verified {
      try await rewritePeerRefs(peer, erasures: [erasure], driver: driver, repoPath: repoPath)
      guard let main = try await driver.refs(repoPath: repoPath, names: [GitRefPolicy.mainBranch])[GitRefPolicy.mainBranch],
            await !holds(erasure.newHead, in: main, driver: driver, repoPath: repoPath) else { continue }
      let outcome = try await HistoryPathRewrite.rewrite(
        driver: driver, repoPath: repoPath, branch: GitRefPolicy.mainBranch, objectPath: erasure.notePath, previewOnly: false
      )
      if outcome.changed {
        try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: outcome.notePath, oldHead: outcome.oldHead, newHead: outcome.newHead), repoPath: repoPath)
      }
    }
  }

  /// A first sync (no head of the peer tracked or held, ERASE-LAN-2) has no head of the peer to
  /// verify an erase from, so the history this device shares with it stands in: the erases count
  /// when each one's own head is history `incoming` holds, and a commit of `main` that `incoming`
  /// lacks, with all their notes erased, is history `incoming` holds (the peer has that commit
  /// only as erased). That commit only an erase of exactly those notes from this device's own
  /// history makes, so a claim of another note, or of one more, verifies nothing. The merge of
  /// the peer's history then cannot bring a note back from this device's copy.
  private static func firstSyncErasures(_ claimed: [RemoteHistoryErasure], main: String, incoming: String, driver: BundledLibGit2RepositoryDriver, repoPath: URL) async throws -> [RemoteHistoryErasure] {
    var candidates: [RemoteHistoryErasure] = []
    for erasure in claimed where (SurfacedSyncFailure.optional("git.lan_history_erasures.call_85", { try HistoryPathRewrite.requireNotePath(erasure.notePath) })) != nil {
      guard await holds(erasure.newHead, in: incoming, driver: driver, repoPath: repoPath) else { return [] }
      candidates.append(erasure)
    }
    guard !candidates.isEmpty else { return [] }
    let mine = try await driver.revList(repoPath: repoPath, from: incoming, to: main)
    let erased = try HistoryPathRewrite.erasedCommits(repoPath: repoPath, head: main, objectPaths: candidates.map(\.notePath))
    for commit in mine {
      guard let replacement = erased[commit], replacement != commit else { continue }
      if await holds(replacement, in: incoming, driver: driver, repoPath: repoPath) { return candidates }
    }
    return []
  }

  /// The erases of `claimed` that explain `incoming` from `known`, a head of the peer this device
  /// holds: `known` with them erased must be history `incoming` holds, and so must each erase's
  /// own head; none when it is not.
  private static func verifiedErasures(_ claimed: [RemoteHistoryErasure], from known: String, incoming: String, driver: BundledLibGit2RepositoryDriver, repoPath: URL) async throws -> [RemoteHistoryErasure] {
    var erased = known
    var verified: [RemoteHistoryErasure] = []
    for erasure in claimed where (SurfacedSyncFailure.optional("git.lan_history_erasures.call_105", { try HistoryPathRewrite.requireNotePath(erasure.notePath) })) != nil {
      guard await holds(erasure.newHead, in: incoming, driver: driver, repoPath: repoPath),
            await !holds(erasure.newHead, in: erased, driver: driver, repoPath: repoPath) else { continue }
      let next = try HistoryPathRewrite.erasedHead(repoPath: repoPath, head: erased, objectPath: erasure.notePath)
      guard next != erased else { continue }
      erased = next
      verified.append(erasure)
    }
    guard !verified.isEmpty, await holds(erased, in: incoming, driver: driver, repoPath: repoPath) else { return [] }
    return verified
  }

  /// `incoming` with the erases this device took that it lacks rewritten into it, and how many
  /// commits that read. Only the notes the commits it brings hold count: a note made again after
  /// the erase, in history this device already holds, stays. Each rewrite is recorded
  /// (`ErasedPeerHead`), so the next head of that peer reads only the commits after the last one
  /// rewritten, and a head rewritten before is not read again (ERASE-LAN-2).
  static func eraseOwn(driver: BundledLibGit2RepositoryDriver, repoPath: URL, peerId: String, incoming: String) async throws -> (head: String, walked: Int) {
    let own = try HistoryPathRewrite.erasures(repoPath: repoPath)
    guard !own.isEmpty,
          let main = try await driver.refs(repoPath: repoPath, names: [GitRefPolicy.mainBranch])[GitRefPolicy.mainBranch] else { return (incoming, 0) }
    var lacking: [RemoteHistoryErasure] = []
    for erasure in own where await !holds(erasure.newHead, in: incoming, driver: driver, repoPath: repoPath) { lacking.append(erasure) }
    guard !lacking.isEmpty else { return (incoming, 0) }
    let peer = PeerRefs(peerId)
    let records = try erasedPeerHeads(repoPath: repoPath).filter { $0.peer == peer.key }
    if let done = records.last(where: { $0.original == incoming }) { return (done.erased, 0) }
    // The newest head of the peer rewritten before that `incoming` holds.
    var seed: ErasedPeerHead?
    for record in records where await holds(record.original, in: incoming, driver: driver, repoPath: repoPath) {
      if let current = seed, await !holds(current.original, in: record.original, driver: driver, repoPath: repoPath) { continue }
      seed = record
    }
    let brought = try HistoryPathRewrite.notesHeld(repoPath: repoPath, head: incoming, hiding: [main] + (seed.map { [$0.original] } ?? []), objectPaths: lacking.map(\.notePath))
    let notes = brought.notes.union(seed?.notes ?? []).sorted()
    guard !notes.isEmpty else { return (incoming, brought.walked) }
    let reuse = seed.flatMap { $0.notes == notes ? ($0.original, $0.erased) : nil }
    let erased = try HistoryPathRewrite.erasedHead(repoPath: repoPath, head: incoming, objectPaths: notes, seed: reuse)
    guard erased.head != incoming else { return (incoming, brought.walked + erased.walked) }
    try await HistoryPathRewrite.keepPreRewritePack(driver: driver, repoPath: repoPath, head: incoming)
    try remember(ErasedPeerHead(peer: peer.key, original: incoming, erased: erased.head, notes: notes), repoPath: repoPath)
    try await rewritePeerRefs(peer, erasures: lacking.filter { notes.contains($0.notePath) }, remember: notes, driver: driver, repoPath: repoPath)
    return (erased.head, brought.walked + erased.walked)
  }

  /// A head of a peer that this device rewrote with its own erases (`eraseOwn`, or the erase
  /// itself for a held import): a commit the peer does not hold. Device-local, the latest
  /// `erasedPeerHeadsKept` of each peer, so a busy peer never evicts another's. A pull from the peer asks from `original` (`peerHead`), and the next
  /// rewrite of a head of that peer starts from it.
  struct ErasedPeerHead: Codable, Equatable {
    var peer: String
    var original: String
    var erased: String
    var notes: [String]
  }

  static let erasedPeerHeadsPath = ".poutine/sync/erased-peer-heads.json"
  static let erasedPeerHeadsKept = 64

  static func erasedPeerHeads(repoPath: URL) throws -> [ErasedPeerHead] {
    try HistoryPathRewrite.sidecarList(erasedPeerHeadsPath, repoPath: repoPath)
  }

  static func remember(_ head: ErasedPeerHead, repoPath: URL) throws {
    let all = try erasedPeerHeads(repoPath: repoPath)
    let others = all.filter { $0.peer != head.peer }
    let peers = all.filter { $0.peer == head.peer && $0.erased != head.erased } + [head]
    try SyncSidecarFile.write(others + peers.suffix(erasedPeerHeadsKept), to: repoPath.appendingPathComponent(erasedPeerHeadsPath))
  }

  /// The head `peerId` holds for `head`, a head of it this device tracks: the head it rewrote
  /// with its own erases, where it did (ERASE-LAN-2). A pull asks from that head, which the peer
  /// has, instead of being refused until the peer takes the erase.
  static func peerHead(_ head: String, peerId: String, repoPath: URL) throws -> String {
    let key = GitRefPolicy.sanitizedRefComponent(peerId)
    return try erasedPeerHeads(repoPath: repoPath).last { $0.peer == key && $0.erased == head }?.original ?? head
  }

  /// Every import a LAN peer's conflict holds pending, rewritten with `erasure` the moment this
  /// device erases (ERASE-LAN-2): resolving that conflict before the peer's next import cannot
  /// bring the note back. Each keeps its pre-rewrite pack; called under the write lock.
  static func eraseHeldImports(_ erasure: RemoteHistoryErasure, driver: BundledLibGit2RepositoryDriver, repoPath: URL) async throws {
    let prefix = GitRefPolicy.pendingRemotesRefPrefix
    let suffix = "/\(GitRefPolicy.mainBranch)"
    for (ref, head) in try await driver.listRefs(repoPath: repoPath, prefix: prefix) where ref.hasSuffix(suffix) {
      guard let outcome = try await HistoryPathRewrite.rewriteParked(driver: driver, repoPath: repoPath, ref: ref, objectPath: erasure.notePath),
            outcome.changed else { continue }
      let peer = String(ref.dropFirst(prefix.count).dropLast(suffix.count))
      try remember(ErasedPeerHead(peer: peer, original: head, erased: outcome.newHead, notes: [outcome.notePath]), repoPath: repoPath)
    }
  }

  /// The peer's tracked head and held import, where they lack an erase of `erasures`, rewritten
  /// the same way. With `remember` (`eraseOwn`: the peer does not hold the rewritten head), a
  /// head rewritten before is left as it is, and each new one is recorded with the head it
  /// replaced, under those notes.
  private static func rewritePeerRefs(_ peer: PeerRefs, erasures: [RemoteHistoryErasure], remember notes: [String]? = nil, driver: BundledLibGit2RepositoryDriver, repoPath: URL) async throws {
    let refs = try await driver.refs(repoPath: repoPath, names: [peer.tracked, peer.pending])
    let rewrittenBefore = notes == nil ? [] : Set(try erasedPeerHeads(repoPath: repoPath).filter { $0.peer == peer.key }.map(\.erased))
    for name in [peer.tracked, peer.pending] {
      guard let head = refs[name], !rewrittenBefore.contains(head) else { continue }
      var current = head
      for erasure in erasures where await !holds(erasure.newHead, in: head, driver: driver, repoPath: repoPath) {
        let outcome = name == peer.tracked
          ? try await HistoryPathRewrite.rewriteRef(driver: driver, repoPath: repoPath, ref: name, objectPath: erasure.notePath)
          : try await HistoryPathRewrite.rewriteParked(driver: driver, repoPath: repoPath, ref: name, objectPath: erasure.notePath)
        if let outcome, outcome.changed { current = outcome.newHead }
      }
      if let notes, current != head {
        try remember(ErasedPeerHead(peer: peer.key, original: head, erased: current, notes: notes), repoPath: repoPath)
      }
    }
  }
}
