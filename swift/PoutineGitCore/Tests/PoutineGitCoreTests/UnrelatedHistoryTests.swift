import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// SY6, option A: a Fresh restore keeps the vault id and starts a new history. Two peers
/// over loopback LAN: neither merges the other's history (they share no commit), sync pauses
/// with the reason, each device records one question, and once one user takes the other side
/// the next sync completes and the other device's question goes.
@Suite(.serialized) struct UnrelatedHistorySuite {
  /// What the iOS and Mac fresh restores do to `peer`: a new repository whose one commit holds
  /// the current files, its trailer naming the replaced history's roots.
  private func freshRestore(_ peer: ConvergencePeer, files: [String: String]) async throws {
    let roots = try await BundledLibGit2RepositoryDriver().rootCommits(repoPath: peer.repo.repoPath)
    try startOver(peer, files: files, message: FreshRestoreHistory.commitMessage(replacing: roots))
  }

  /// `peer`'s .git deleted and made again: one new commit of the current files (and `files`).
  /// The vault's own state under .poutine/ stays, as it does on a device.
  private func startOver(_ peer: ConvergencePeer, files: [String: String], message: String = "Started over") throws {
    try FileManager.default.removeItem(at: peer.repo.repoPath.appendingPathComponent(".git"))
    for (path, text) in files { peer.repo.writeFile(path, text) }
    runGit(["init", "-q", "-b", GitRefPolicy.mainBranch], cwd: peer.repo.repoPath)
    runGit(["add", "-A"], cwd: peer.repo.repoPath)
    runGit(["commit", "-q", "-m", message], cwd: peer.repo.repoPath)
  }

  /// A's vault and C, a new device with its own history (its own `c.txt`): they share no commit
  /// (two `.initialized` repositories start from the same root commit, so C's is made anew).
  private func vaultAndNewDevice(_ tmp: URL) throws -> (a: ConvergencePeer, c: ConvergencePeer) {
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let c = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("c"), repoId: "vault", deviceId: "C"), id: "C")
    a.repo.writeFile("a.txt", "the vault\n")
    try startOver(c, files: ["c.txt": "the new device\n"], message: "A new device's vault")
    return (a, c)
  }

  private func peers(_ tmp: URL) -> (a: ConvergencePeer, b: ConvergencePeer) {
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A", name: "Kitchen Mac")
    return (a, ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B", name: "Travel iPad"))
  }

  /// The refs that could hold `peer`'s history on `device`: main, the ref it tracks the peer at,
  /// the peer's pending branch and its unrelated-history ref.
  private func held(_ device: ConvergencePeer, of peer: ConvergencePeer) async throws -> (main: String?, tracked: String?, pending: String?, unrelated: String?) {
    let names = (
      main: GitRefPolicy.mainBranch, tracked: GitRefPolicy.remoteTrackingBranch(deviceId: peer.id, branch: GitRefPolicy.mainBranch),
      pending: GitRefPolicy.pendingRemoteTrackingBranch(deviceId: peer.id, branch: GitRefPolicy.mainBranch), unrelated: UnrelatedHistories.incomingRef(device: peer.id)
    )
    let refs = try await BundledLibGit2RepositoryDriver().refs(repoPath: device.repo.repoPath, names: [names.main, names.tracked, names.pending, names.unrelated])
    return (refs[names.main], refs[names.tracked], refs[names.pending], refs[names.unrelated])
  }

  private func head(_ peer: ConvergencePeer) async throws -> String {
    try #require(try await peer.repo.readLocalRefs().heads[GitRefPolicy.mainBranch])
  }

  /// A and B synced once; then A edits and B's history is made again (`moreCommits` more commits
  /// on top of its first, each of `text`). A syncs with B: B refuses the base A tracks for it, A
  /// asks for B's whole history, holds it under B's unrelated-history ref only, and asks.
  private func aAsksAboutBsStartedOverHistory(_ tmp: URL, moreCommits: Int = 0, text: () -> String = { "more\n" }, faults: LanSyncFaults = LanSyncFaults()) async throws -> (a: ConvergencePeer, b: ConvergencePeer, trackedBefore: String?) {
    let (a, b) = peers(tmp)
    a.repo.writeFile("shared.txt", "synced once\n")
    let first = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(first.status == .complete, "\(first.message ?? "nil")")
    a.repo.writeFile("old.txt", "A's edit\n")
    try startOver(b, files: ["mine.txt": "B's new history\n"])
    for index in 0 ..< moreCommits {
      b.repo.writeFile("more\(index).txt", text())
      try await b.repo.commitLocalChanges(deviceId: b.id)
    }
    let trackedBefore = try await held(a, of: b).tracked

    let fromA = try await runLanSync(active: a, passive: b, tmp: tmp, faults: faults)
    #expect(fromA.status != .complete)
    #expect(fromA.message?.contains("Travel iPad's copy of this vault and this device's no longer share any history") == true, "\(fromA.message ?? "nil")")
    let asked = try UnrelatedHistories.list(repoPath: a.repo.repoPath)
    #expect(asked.map(\.id) == ["B"])
    #expect(asked.map(\.deviceName) == ["Travel iPad"])
    #expect(asked.map(\.cause) == [.startedOver])
    #expect(asked.map(\.declined) == [false])
    let refs = try await held(a, of: b)
    #expect(refs.unrelated == (try await head(b)))
    #expect(refs.tracked == trackedBefore, "the ref A tracks B at never moves sideways")
    #expect(refs.pending == nil)
    #expect(a.repo.fileContents("mine.txt") == nil)
    return (a, b, trackedBefore)
  }

  /// a history made again without a restore (its .git deleted and re-created) is
  /// refused too once that peer has synced this vault: neither device merges and both ask, each
  /// naming the other by the name its pairing gives it (32f: the device that kept the old history
  /// fetches the new one under its own ref). Once one user takes the other side, the next sync
  /// completes and the other device's question goes.
  @Test func aHistoryStartedOverByAPeerThatSyncedBeforeIsRefusedAndBothDevicesAskNamingThePeer() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("started-over-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b, _) = try await aAsksAboutBsStartedOverHistory(tmp)

    let fromB = try await runLanSync(active: b, passive: a, tmp: tmp)
    #expect(fromB.status != .complete)
    #expect(fromB.message?.contains("Kitchen Mac's copy of this vault and this device's no longer share any history") == true, "\(fromB.message ?? "nil")")
    #expect(b.repo.fileContents("old.txt") == nil)
    let asked = try UnrelatedHistories.list(repoPath: b.repo.repoPath)
    #expect(asked.map(\.id) == ["A"])
    #expect(asked.map(\.deviceName) == ["Kitchen Mac"])
    #expect(asked.map(\.cause) == [.startedOver])

    try await ConflictResolutionService(repoPath: b.repo.repoPath, repository: b.repo).resolveUnrelatedHistory(id: "A", decision: .keepIncoming, deviceId: "B")
    let resumed = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(resumed.status == .complete, "\(resumed.message ?? "nil")")
    #expect(b.repo.fileContents("old.txt") == "A's edit\n")
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    #expect(try await held(a, of: b).unrelated == nil)
  }

  /// 32f: the device that kept the old history may take the peer's new one: main moves to it, the
  /// peer is tracked from that head on, and the next syncs both ways complete.
  @Test func theDeviceThatKeptTheOldHistoryCanTakeThePeersNewOne() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("take-new-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b, _) = try await aAsksAboutBsStartedOverHistory(tmp)

    try await ConflictResolutionService(repoPath: a.repo.repoPath, repository: a.repo).resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    #expect(a.repo.fileContents("mine.txt") == "B's new history\n")
    #expect(a.repo.fileContents("old.txt") == nil)
    let refs = try await held(a, of: b)
    #expect(refs.tracked == (try await head(b)))
    #expect(refs.unrelated == nil)
    for (active, passive) in [(a, b), (b, a)] {
      let result = try await runLanSync(active: active, passive: passive, tmp: tmp)
      #expect(result.status == .complete, "\(active.id) -> \(passive.id): \(result.message ?? "nil")")
    }
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    #expect(try UnrelatedHistories.list(repoPath: b.repo.repoPath).isEmpty)
  }

  /// 32f: B's whole new history over the bundle cap comes in commit ranges, each under B's
  /// unrelated-history ref only, and A asks once the last is in.
  @Test func aPeersNewHistoryOverTheBundleCapIsFetchedInRangesUnderItsOwnRef() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("started-over-ranges-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    var faults = LanSyncFaults()
    faults.configuration = LanTcpSyncTransport.Configuration(maxBundleBytes: 10 * 1024, waitClock: .eventsOnly())
    // Four more commits of ~5 KB of incompressible text against a 10 KB cap.
    _ = try await aAsksAboutBsStartedOverHistory(tmp, moreCommits: 4, text: {
      Data((0 ..< 4_000).map { _ in UInt8.random(in: 0 ... 255) }).base64EncodedString() + "\n"
    }, faults: faults)
  }

  /// 32f: the main-branch guards are as they were. A bundle of B's new history imported as an
  /// ordinary pull is refused (it would move the ref A tracks B at sideways), and the unrelated
  /// import never touches main, that ref or B's pending branch.
  @Test func aSidewaysBundleIsRefusedForMainAndTheTrackedRefAndHeldOnlyUnderItsOwnRef() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("sideways-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b) = peers(tmp)
    a.repo.writeFile("shared.txt", "synced once\n")
    #expect(try await runLanSync(active: a, passive: b, tmp: tmp).status == .complete)
    try startOver(b, files: ["mine.txt": "B's new history\n"])
    let bHead = try await head(b)
    let plan = SyncBundlePlan(branch: GitRefPolicy.mainBranch, baseCommit: nil, headCommit: bHead, commits: [bHead])
    let before = try await held(a, of: b)

    let bundle = try await b.repo.createBundle(plan: plan)
    defer { try? FileManager.default.removeItem(at: bundle) }
    do {
      _ = try await a.repo.importBundle(bundle, from: b.paired, expectedPlan: plan)
      Issue.record("an unrelated bundle was imported as a pull")
    } catch {
      #expect("\(error)".contains("backward or sideways"), "\(error)")
    }
    let afterPull = try await held(a, of: b)
    #expect(afterPull.main == before.main)
    #expect(afterPull.tracked == before.tracked)
    #expect(afterPull.pending == nil)
    #expect(afterPull.unrelated == nil)

    await #expect(throws: (any Error).self) { _ = try await a.repo.importUnrelatedHistory(bundle, from: b.paired, expectedPlan: plan) }
    let afterUnrelated = try await held(a, of: b)
    #expect(afterUnrelated.main == before.main)
    #expect(afterUnrelated.tracked == before.tracked)
    #expect(afterUnrelated.pending == nil)
    #expect(afterUnrelated.unrelated == bHead)
  }

  /// 32f: a device that only ever served the peer's pulls synced this vault with it too, so the
  /// peer's history made again is asked about, not merged as a first join.
  @Test func aHistoryStartedOverByAPeerThatOnlyPulledFromThisDeviceIsAskedAbout() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("served-only-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b) = peers(tmp)
    b.repo.writeFile("b.txt", "B's note\n")
    try await b.repo.commitLocalChanges(deviceId: b.id)
    // A pulls B's note and has nothing to send: B only served a pull.
    let first = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(first.status == .complete, "\(first.message ?? "nil")")
    #expect(a.repo.fileContents("b.txt") == "B's note\n")
    #expect(PoutineSyncStatePersistence.load(repoPath: b.repo.repoPath, repoId: "vault", deviceId: b.id).pairedDevices["A"]?.lastSyncAt == nil)
    #expect(try ServedPulls.firstServed(peerId: "A", repoPath: b.repo.repoPath) != nil)

    try startOver(a, files: ["a-new.txt": "A's new history\n"])
    let fromB = try await runLanSync(active: b, passive: a, tmp: tmp)
    #expect(fromB.status != .complete)
    #expect(b.repo.fileContents("a-new.txt") == nil)
    let asked = try UnrelatedHistories.list(repoPath: b.repo.repoPath)
    #expect(asked.map(\.id) == ["A"])
    #expect(asked.map(\.cause) == [.startedOver])
  }

  /// 32f: "Keep this device's" keeps the question as declined and drops what held the peer's
  /// history, on the device that fetched it as an ordinary pull and on the one that fetched it
  /// under its own ref. A declined history seen again is refused without a question and nothing
  /// keeps it, and at the head declined it is not fetched at all (32g); asking again makes the
  /// next sync ask.
  @Test func keepingThisDevicesHistoryDropsThePeersAndCanBeAskedAgain() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ask-again-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b, _) = try await aAsksAboutBsStartedOverHistory(tmp)
    #expect(try await runLanSync(active: b, passive: a, tmp: tmp).status != .complete)
    #expect(try await held(b, of: a).pending != nil, "B fetched A's history as an ordinary pull")

    for (device, peer) in [(a, b), (b, a)] {
      try await ConflictResolutionService(repoPath: device.repo.repoPath, repository: device.repo).resolveUnrelatedHistory(id: peer.id, decision: .keepLocal, deviceId: device.id)
      #expect(try UnrelatedHistories.list(repoPath: device.repo.repoPath).map(\.declined) == [true])
      let refs = try await held(device, of: peer)
      #expect(refs.unrelated == nil, "\(device.id)")
      #expect(refs.pending == nil, "\(device.id)")
    }

    // 32g: the peer's head is the one declined, so it is refused before anything is asked for or
    // sent, both ways (B fetched A's as an ordinary pull): a chunk served would fire the fault.
    for (device, peer) in [(a, b), (b, a)] {
      let served = SyncFaultInjector(.midBundleChunk(0))
      let again = try await runLanSync(active: device, passive: peer, tmp: tmp, faults: LanSyncFaults(passiveTransport: served))
      #expect(again.status == .error)
      #expect(again.message?.contains("You kept this device's history, so sync with \(peer.name ?? peer.id) stays paused") == true, "\(again.message ?? "nil")")
      #expect(served.fired.isEmpty, "\(device.id) fetched the declined history again")
      #expect(try UnrelatedHistories.list(repoPath: device.repo.repoPath).map(\.declined) == [true])
      #expect(try await held(device, of: peer).unrelated == nil, "nothing keeps a declined history")
    }
    // A head that moved on is fetched once more, refused without a question as the same declined
    // history, and remembered: the sync after it fetches nothing.
    b.repo.writeFile("later.txt", "B's later edit\n")
    try await b.repo.commitLocalChanges(deviceId: b.id)
    let moved = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(moved.message?.contains("You kept this device's history") == true, "\(moved.message ?? "nil")")
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).map(\.incomingHead) == [try await head(b)])
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).map(\.declined) == [true])
    #expect(try await held(a, of: b).unrelated == nil)
    let served = SyncFaultInjector(.midBundleChunk(0))
    #expect(try await runLanSync(active: a, passive: b, tmp: tmp, faults: LanSyncFaults(passiveTransport: served)).status == .error)
    #expect(served.fired.isEmpty, "the moved head was fetched again")

    try await ConflictResolutionService(repoPath: a.repo.repoPath, repository: a.repo).resolveUnrelatedHistory(id: "B", decision: .askAgain, deviceId: "A")
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    #expect(try await runLanSync(active: a, passive: b, tmp: tmp).status != .complete)
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).map(\.declined) == [false])
    #expect(try await held(a, of: b).unrelated == (try await head(b)))
  }

  /// A device joining for the first time brings its own history, which shares no commit with
  /// the vault's: it merges as a join, both ways, and the next round has a common history.
  @Test func aDeviceJoiningForTheFirstTimeMergesItsOwnHistory() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("first-join-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, c) = try vaultAndNewDevice(tmp)

    for (active, passive) in [(c, a), (a, c)] {
      let result = try await runLanSync(active: active, passive: passive, tmp: tmp)
      #expect(result.status == .complete, "\(active.id) -> \(passive.id): \(result.message ?? "nil")")
    }
    #expect(a.repo.fileContents("c.txt") == "the new device\n")
    #expect(c.repo.fileContents("a.txt") == "the vault\n")
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    #expect(try UnrelatedHistories.list(repoPath: c.repo.repoPath).isEmpty)
  }

  /// Two first syncs that cross (hj1-run5): C pulled A's history but has not merged it when A
  /// pulls C's. The pull A served is no sync C made yet, so C's history is still a first join and
  /// merges, both ways (a peer that merged a served pull and then made its history again is
  /// still asked about: aHistoryStartedOverByAPeerThatOnlyPulledFromThisDeviceIsAskedAbout).
  @Test func aFirstJoinWhosePullIsNotMergedYetStillMergesWhenTheSyncsCross() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("crossed-join-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, c) = try vaultAndNewDevice(tmp)
    let pulled = try await runLanSync(active: c, passive: a, tmp: tmp, faults: LanSyncFaults(active: SyncFaultInjector(.afterImport)))
    #expect(pulled.status != .complete, "C stops before it merges A's history")
    #expect(try ServedPulls.firstServed(peerId: "C", repoPath: a.repo.repoPath)?.peerHead == (try await head(c)))

    let crossed = try await runLanSync(active: a, passive: c, tmp: tmp)
    #expect(crossed.status == .complete, "\(crossed.message ?? "nil")")
    #expect(a.repo.fileContents("c.txt") == "the new device\n")
    let back = try await runLanSync(active: c, passive: a, tmp: tmp)
    #expect(back.status == .complete, "\(back.message ?? "nil")")
    #expect(c.repo.fileContents("a.txt") == "the vault\n")
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    #expect(try UnrelatedHistories.list(repoPath: c.repo.repoPath).isEmpty)
  }

  @Test func aFreshRestoredHistoryNeverMergesWithTheOldOneAndEachDeviceAsksWhichToKeep() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("unrelated-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: tmp) }
    let (a, b) = peers(tmp)
    a.repo.writeFile("old.txt", "A's edit after the backup\n")
    try await freshRestore(b, files: ["restored.txt": "from the backup\n"])

    for (active, passive) in [(a, b), (b, a)] {
      let result = try await runLanSync(active: active, passive: passive, tmp: tmp)
      #expect(result.status != .complete, "\(active.id) -> \(passive.id)")
    }
    #expect(a.repo.fileContents("restored.txt") == nil)
    #expect(b.repo.fileContents("old.txt") == nil)
    let askedA = try UnrelatedHistories.list(repoPath: a.repo.repoPath)
    let askedB = try UnrelatedHistories.list(repoPath: b.repo.repoPath)
    #expect(askedA.map(\.id) == ["B"])
    #expect(askedA.map(\.deviceName) == ["Travel iPad"])
    #expect(askedA.map(\.cause) == [.restoredOnPeer])
    #expect(askedB.map(\.id) == ["A"])
    #expect(askedB.map(\.deviceName) == ["Kitchen Mac"])
    #expect(askedB.map(\.cause) == [.restoredHere])

    // A's user takes B's restored history.
    try await ConflictResolutionService(repoPath: a.repo.repoPath, repository: a.repo).resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    #expect(a.repo.fileContents("restored.txt") == "from the backup\n")
    #expect(a.repo.fileContents("old.txt") == nil)
    #expect(try UnrelatedHistories.list(repoPath: a.repo.repoPath).isEmpty)
    let kept = try await BundledLibGit2RepositoryDriver().listRefs(repoPath: a.repo.repoPath, prefix: "refs/poutine/kept-history/")
    #expect(kept.count == 1, "A's replaced head stays under a ref")

    a.repo.writeFile("after.txt", "after\n")
    let resumed = try await runLanSync(active: b, passive: a, tmp: tmp)
    #expect(resumed.status == .complete, "\(resumed.message ?? "nil")")
    #expect(b.repo.fileContents("after.txt") == "after\n")
    #expect(try UnrelatedHistories.list(repoPath: b.repo.repoPath).isEmpty)
  }

  /// A brand-new device's own history shares no commit with the vault's either: joining
  /// (VaultJoinRule) still merges it, before and after a fresh restore elsewhere. The same
  /// unrelated history from a peer that synced before is refused.
  /// Keep, Ask Again and take can all land in one second: each keeps its head under its own ref (STORE-1).
  @Test func keptRefsOfOneDeviceInOneSecondAreDistinct() {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let refs = (0..<20).map { _ in UnrelatedHistories.keptRef(device: "B", at: now) }
    #expect(Set(refs).count == refs.count, "\(refs.prefix(2))")
    #expect(refs.allSatisfy { $0.hasPrefix("refs/poutine/kept-history/B-1800000000-") })
  }

  @Test func aJoiningDevicesOwnHistoryIsNoRestoreAndStillMerges() {
    let restore = ["r": Set(["old-root"])]
    for synced in [false, true] {
      let unrelated: UnrelatedHistoryCause? = synced ? .startedOver : nil
      #expect(UnrelatedHistoryRule.cause(local: ["old-root": []], incoming: ["new-device": []], peerSyncedBefore: synced) == unrelated)
      #expect(UnrelatedHistoryRule.cause(local: restore, incoming: ["new-device": []], peerSyncedBefore: synced) == unrelated)
      #expect(UnrelatedHistoryRule.cause(local: restore, incoming: ["old-root": [], "joined": []], peerSyncedBefore: synced) == .restoredHere)
      #expect(UnrelatedHistoryRule.cause(local: ["old-root": []], incoming: restore, peerSyncedBefore: synced) == .restoredOnPeer)
    }
    #expect(FreshRestoreHistory.replacedRoots(inMessage: FreshRestoreHistory.commitMessage(replacing: ["b", "a", "b"])) == ["a", "b"])
  }
}
