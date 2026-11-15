import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineGitCore
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// ERASE-LAN: A and B pair over LAN; B erases a note from the vault's history (through its
/// remote; A has none). The next LAN sync either way takes the erase: the note stays gone from
/// both working trees and both histories, both devices keep each other's changes, and no head is
/// refused as a fork. A sideways head without an erase it can verify stays refused.
@Suite(.serialized) struct LanHistoryEraseSuite {
  init() { TestJSRuntime.install() }

  private static let secret = "note/secret.md"

  private struct Paired {
    let tmp: URL
    let a: ConvergencePeer
    let b: ConvergencePeer
  }

  /// A and B share a vault with `secret` in it and have synced over LAN, so each tracks the
  /// other's head (unless `lanSynced` is false: a first sync is still to come). B erased `secret`
  /// through its remote; A then saved a change of its own.
  private func paired(_ name: String, lanSynced: Bool = true) async throws -> Paired {
    let pair = try await synced(name, lanSynced: lanSynced)
    try await erase(pair)
    pair.a.repo.writeFile("after-erase.txt", "A after\n")
    try await pair.a.repo.commitLocalChanges(deviceId: "A")
    return pair
  }

  /// B syncs with its remote and erases `secret` through it.
  private func erase(_ pair: Paired) async throws {
    let relay = pair.tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let relayB = RemoteRelaySyncService(repoPath: pair.b.repo.repoPath, repoId: "vault", deviceId: "B", writeLock: NoopRepoWriteLock())
    let seeded = await relayB.sync(remoteUrl: relay.path, credentials: nil)
    #expect(seeded.status == .complete, "\(seeded.message)")
    let erased = await relayB.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: Self.secret, previewOnly: false)
    #expect(erased.status == .complete, "\(erased.message)")
    #expect((erased.rewrittenCommits ?? 0) > 0, "the erase rewrote nothing: \(erased.message)")
    #expect(pair.b.repo.fileContents(Self.secret) == nil)
  }

  /// A and B share a vault with `secret` (and the notes of `extra`) in it and have synced over
  /// LAN once (unless `lanSynced` is false).
  private func synced(_ name: String, lanSynced: Bool = true, extra: [String] = []) async throws -> Paired {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("lan-erase-\(name)-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    a.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: vault_eraselan01\nname: Erase\n")
    a.repo.writeFile("note/keep.md", "kept\n")
    try await a.repo.commitLocalChanges(deviceId: "A")
    a.repo.writeFile(Self.secret, "secret text\n")
    for note in extra { a.repo.writeFile(note, "\(note) text\n") }
    try await a.repo.commitLocalChanges(deviceId: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("from-a.txt", "A\n")
    b.repo.writeFile("from-b.txt", "B\n")
    if lanSynced {
      let first = try await runLanSync(active: a, passive: b, tmp: tmp)
      #expect(first.status == .complete, "\(first.message ?? "nil")")
    }
    return Paired(tmp: tmp, a: a, b: b)
  }

  private func expectErasedAndConverged(_ pair: Paired, files extra: [(String, String)] = [("note/keep.md", "kept\n")]) {
    for peer in [pair.a, pair.b] {
      #expect(peer.repo.fileContents(Self.secret) == nil, "\(peer.id) still has \(Self.secret)")
      let touching = runGit(["log", GitRefPolicy.mainBranch, "--format=%H", "--", Self.secret], cwd: peer.repo.repoPath).out
      #expect(touching.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "\(Self.secret) is back in \(peer.id)'s history")
      for (file, text) in [("from-a.txt", "A\n"), ("from-b.txt", "B\n"), ("after-erase.txt", "A after\n")] + extra {
        #expect(peer.repo.fileContents(file) == text, "\(peer.id) lacks \(file)")
      }
      let pending = runGit(["for-each-ref", "--format=%(refname)", GitRefPolicy.pendingRemotesRefPrefix], cwd: peer.repo.repoPath).out
      #expect(pending.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "\(peer.id) holds an import pending: \(pending)")
      #expect(runGit(["fsck", "--no-dangling", "--no-progress"], cwd: peer.repo.repoPath).status == 0, "\(peer.id) fsck")
    }
    #expect(pair.a.repo.treeHash == pair.b.repo.treeHash, "trees must converge")
  }

  /// B, which erased, syncs with A first: B takes A's head with the note erased from it, and A
  /// takes B's erased history, verifying the erase B's bundle names.
  @Test func theErasingDevicesSyncCarriesTheEraseToItsPeer() async throws {
    let pair = try await paired("b-first")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let fromB = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp)
    #expect(fromB.status == .complete, "\(fromB.message ?? "nil")")
    let fromA = try await runLanSync(active: pair.a, passive: pair.b, tmp: pair.tmp)
    #expect(fromA.status == .complete, "\(fromA.message ?? "nil")")
    expectErasedAndConverged(pair)
  }

  /// A, which has not erased, syncs with B first: A verifies the erase on B's head and takes it,
  /// and B takes A's head, which now carries the erase as well.
  @Test func thePeersSyncTakesTheEraseFromTheErasingDevice() async throws {
    let pair = try await paired("a-first")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let fromA = try await runLanSync(active: pair.a, passive: pair.b, tmp: pair.tmp)
    #expect(fromA.status == .complete, "\(fromA.message ?? "nil")")
    let fromB = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp)
    #expect(fromB.status == .complete, "\(fromB.message ?? "nil")")
    expectErasedAndConverged(pair)
  }

  /// Recording an erase moves every kept erase's head to the head with the new note erased too, each
  /// head seeded by the rewrite of the one before it; they come out as a whole rewrite gives them.
  @Test func recordingAnEraseRewritesKeptHeadsAsAWholeRewriteDoes() async throws {
    let pair = try await synced("record-seed")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let repo = pair.b.repo.repoPath
    func head() -> String { runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: repo).out.trimmingCharacters(in: .whitespacesAndNewlines) }
    let first = head()
    try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: "note/keep.md", oldHead: first, newHead: first), repoPath: repo)
    pair.b.repo.writeFile("later.txt", "later\n")
    try await pair.b.repo.commitLocalChanges(deviceId: "B")
    let second = head()
    try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: "note/keep.md", oldHead: second, newHead: second), repoPath: repo)
    pair.b.repo.writeFile("later2.txt", "later\n")
    try await pair.b.repo.commitLocalChanges(deviceId: "B")
    let third = head()
    try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: Self.secret, oldHead: third, newHead: third), repoPath: repo)
    let kept = try HistoryPathRewrite.erasures(repoPath: repo)
    #expect(kept.count == 3)
    #expect(kept[0].newHead == (try HistoryPathRewrite.erasedHead(repoPath: repo, head: first, objectPaths: ["note/keep.md", Self.secret], seed: nil).head))
    #expect(kept[1].newHead == (try HistoryPathRewrite.erasedHead(repoPath: repo, head: second, objectPath: Self.secret)))
  }

  /// B's history is rolled back past the head A tracks for it, and B's bundle names an erase of
  /// `note/keep.md` that does not explain that move: A's copy of B's head with the note erased is
  /// not history B's head holds. A refuses the head as sideways and changes nothing.
  @Test func aSidewaysHeadWhoseEraseDoesNotVerifyStaysRefused() async throws {
    let pair = try await synced("forged")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let trackedRef = GitRefPolicy.remoteTrackingBranch(deviceId: "B", branch: GitRefPolicy.mainBranch)
    let tracked = runGit(["rev-parse", trackedRef], cwd: pair.a.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
    let mainBefore = runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: pair.a.repo.repoPath).out
    #expect(runGit(["reset", "-q", "--hard", "\(tracked)^"], cwd: pair.b.repo.repoPath).status == 0)
    pair.b.repo.writeFile("rolled-back.txt", "B\n")
    try await pair.b.repo.commitLocalChanges(deviceId: "B")
    let head = runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: pair.b.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
    try HistoryPathRewrite.record(RemoteHistoryErasure(notePath: "note/keep.md", oldHead: tracked, newHead: head), repoPath: pair.b.repo.repoPath)

    let fromA = try await runLanSync(active: pair.a, passive: pair.b, tmp: pair.tmp)
    #expect(fromA.status == .error)
    #expect(fromA.message?.contains("sideways") == true, "\(fromA.message ?? "nil")")
    let trackedAfter = runGit(["rev-parse", trackedRef], cwd: pair.a.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
    #expect(trackedAfter == tracked)
    #expect(runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: pair.a.repo.repoPath).out == mainBefore)
    #expect(pair.a.repo.fileContents("note/keep.md") == "kept\n")
  }

  /// ERASE-LAN-2: A and B never synced over LAN (no head of the other tracked or held) when B
  /// erased. Their first sync, either way, takes the erase: A verifies it from the erase's old
  /// head, which A holds, so the merge of A's copy does not bring the note back.
  @Test(arguments: [false, true]) func aFirstSyncTakesTheErase(erasingDeviceFirst: Bool) async throws {
    let pair = try await paired("first-\(erasingDeviceFirst)", lanSynced: false)
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let (first, second) = erasingDeviceFirst ? (pair.b, pair.a) : (pair.a, pair.b)
    let one = try await runLanSync(active: first, passive: second, tmp: pair.tmp)
    #expect(one.status == .complete, "\(one.message ?? "nil")")
    let two = try await runLanSync(active: second, passive: first, tmp: pair.tmp)
    #expect(two.status == .complete, "\(two.message ?? "nil")")
    expectErasedAndConverged(pair)
  }

  /// ERASE-LAN-2: B's sync rewrites A's unerased head, so B tracks a commit A lacks, and B's
  /// push of that sync fails. B's next sync asks A from the head A holds and completes, carrying
  /// the erase to A, without A starting a sync.
  @Test func aFailedPushAfterTheRewriteHealsOnTheErasingDevicesNextSync() async throws {
    let pair = try await paired("push-fails")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    var faults = LanSyncFaults()
    faults.activeTransport = SyncFaultInjector(.midBundleChunk(0))
    let failed = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp, faults: faults)
    #expect(failed.status == .error, "\(failed.message ?? "nil")")
    #expect(pair.a.repo.fileContents(Self.secret) == "secret text\n", "A took nothing from the failed push")
    let healed = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp)
    #expect(healed.status == .complete, "\(healed.message ?? "nil")")
    expectErasedAndConverged(pair)
  }

  /// ERASE-LAN-2: a conflict on B holds A's head (with `secret`) pending when B erases. The erase
  /// rewrites that held import at once, keeping its pre-rewrite pack, so resolving the conflict
  /// before A's next import cannot bring the note back.
  @Test func anEraseRewritesTheImportsLanConflictsHold() async throws {
    let pair = try await synced("held")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    pair.a.repo.writeFile("note/keep.md", "kept by A\n")
    try await pair.a.repo.commitLocalChanges(deviceId: "A")
    pair.b.repo.writeFile("note/keep.md", "kept by B\n")
    let conflicted = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp)
    #expect(conflicted.status == .conflict, "\(conflicted.message ?? "nil")")
    let held = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "A", branch: GitRefPolicy.mainBranch)
    let heldBefore = runGit(["rev-parse", held], cwd: pair.b.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
    #expect(!heldBefore.isEmpty)
    try await erase(pair)
    let touching = runGit(["log", held, "--format=%H", "--", Self.secret], cwd: pair.b.repo.repoPath)
    #expect(touching.status == 0)
    #expect(touching.out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "the held import still holds \(Self.secret)")
    #expect(try LanHistoryErasures.erasedPeerHeads(repoPath: pair.b.repo.repoPath).contains { $0.peer == "A" && $0.original == heldBefore })
  }

  /// ERASE-LAN-2: A has not taken B's erase. B rewrites each head of A once: a head rewritten
  /// before is not read again, and A's next head reads only its own commits, coming out as the
  /// head a whole rewrite gives.
  @Test func aPeersHeadIsReadOnceForAnEraseItLacks() async throws {
    let pair = try await paired("walk")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let driver = BundledLibGit2RepositoryDriver()
    let repo = pair.b.repo.repoPath
    func fetchA() -> String {
      #expect(runGit(["fetch", "-q", pair.a.repo.repoPath.path, GitRefPolicy.mainBranch], cwd: repo).status == 0)
      return runGit(["rev-parse", "FETCH_HEAD"], cwd: repo).out.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    let first = fetchA()
    let whole = try await LanHistoryErasures.eraseOwn(driver: driver, repoPath: repo, peerId: "A", incoming: first)
    #expect(whole.head != first)
    #expect(whole.walked > 4, "the first head reads its history: \(whole.walked)")
    let again = try await LanHistoryErasures.eraseOwn(driver: driver, repoPath: repo, peerId: "A", incoming: first)
    #expect(again.head == whole.head)
    #expect(again.walked == 0)

    pair.a.repo.writeFile("later.txt", "later\n")
    try await pair.a.repo.commitLocalChanges(deviceId: "A")
    let second = fetchA()
    let next = try await LanHistoryErasures.eraseOwn(driver: driver, repoPath: repo, peerId: "A", incoming: second)
    #expect(next.walked == 2, "one new commit, read once for the note and once for the rewrite: \(next.walked)")
    #expect(next.head == (try HistoryPathRewrite.erasedHead(repoPath: repo, head: second, objectPath: Self.secret)))
    #expect(runGit(["merge-base", "--is-ancestor", whole.head, next.head], cwd: repo).status == 0)
  }

  /// ERASE-LAN-2 (SY5): over the bundle cap after B's erase, B pulls A's unerased head in ranges
  /// (each rewritten, and the next asked from the head A holds) and pushes its erased history in
  /// ranges whose cuts hold the erase, so A verifies it on the first range. B's copies of A's own
  /// commits, rewritten, never end a range: A's ref for B would move to A's own head, off B's
  /// line, and no later range of B's could start there. The order of the range depends on commit
  /// seconds: the saves carry one fixed old second, so the sync's merges are newer than them,
  /// the order of the package run that failed. Under the old rule this fails every time.
  @Test func rangesOverTheCapNeverCutAcrossAnErase() async throws {
    let pair = try await paired("ranges")
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    func noise() -> String { Data((0 ..< 4_000).map { _ in UInt8.random(in: 0 ... 255) }).base64EncodedString() + "\n" }
    var files: [(String, String)] = [("note/keep.md", "kept\n")]
    for (peer, name) in [(pair.b, "b"), (pair.a, "a")] {
      for index in 0 ..< 4 {
        let file = "\(name)\(index).txt"
        let text = noise()
        peer.repo.writeFile(file, text)
        files.append((file, text))
        // Saved at one fixed second long before the sync, whose merges are stamped now: the
        // merges are always newer than the saves, with no wait.
        runGit(["add", "-A"], cwd: peer.repo.repoPath)
        runGit(["commit", "-q", "-m", "save \(peer.id)"], cwd: peer.repo.repoPath,
               environment: ["GIT_COMMITTER_DATE": "1700000000 +0000", "GIT_AUTHOR_DATE": "1700000000 +0000"])
      }
    }
    var faults = LanSyncFaults()
    faults.configuration = LanTcpSyncTransport.Configuration(maxBundleBytes: 10 * 1024, waitClock: .eventsOnly())
    let result = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp, faults: faults)
    let refs = { (peer: ConvergencePeer) in runGit(["for-each-ref", "--format=%(refname):%(objectname:short)"], cwd: peer.repo.repoPath).out }
    #expect(result.status == .complete, "\(result.message ?? "nil") A refs: \(refs(pair.a)) B refs: \(refs(pair.b))")
    expectErasedAndConverged(pair, files: files)
  }

  /// ERASE-LAN-2: a first sync verifies an erase from the history both devices share: the peer
  /// must hold a commit of this device's own history with exactly the claimed note erased, which
  /// only an erase of that note from that history makes. Holding the erased version of a shared
  /// commit proves nothing about another note, and an erase head the peer lacks proves nothing:
  /// both claims change nothing. The real claim is taken.
  @Test func aFirstSyncTakesOnlyAnEraseItsPeerMadeOfThisDevicesHistory() async throws {
    let pair = try await synced("first-claims", lanSynced: false)
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    try await erase(pair)
    let repo = pair.a.repo.repoPath
    #expect(runGit(["fetch", "-q", pair.b.repo.repoPath.path, GitRefPolicy.mainBranch], cwd: repo).status == 0)
    let incoming = runGit(["rev-parse", "FETCH_HEAD"], cwd: repo).out.trimmingCharacters(in: .whitespacesAndNewlines)
    let real = try #require(try HistoryPathRewrite.erasures(repoPath: pair.b.repo.repoPath).last)
    let main = { runGit(["rev-parse", GitRefPolicy.mainBranch], cwd: repo).out.trimmingCharacters(in: .whitespacesAndNewlines) }
    let before = main()
    let driver = BundledLibGit2RepositoryDriver()
    for forged in [
      RemoteHistoryErasure(notePath: "note/keep.md", oldHead: real.oldHead, newHead: real.newHead),
      RemoteHistoryErasure(notePath: real.notePath, oldHead: real.oldHead, newHead: before),
    ] {
      _ = try await LanHistoryErasures.importHead(driver: driver, repoPath: repo, peerId: "B", incoming: incoming, claimed: [forged])
      #expect(main() == before, "the claim to have erased \(forged.notePath) at \(forged.newHead) rewrote A's history")
    }
    _ = try await LanHistoryErasures.importHead(driver: driver, repoPath: repo, peerId: "B", incoming: incoming, claimed: [real])
    #expect(main() != before)
    #expect(pair.a.repo.fileContents(Self.secret) == nil)
    #expect(pair.a.repo.fileContents("note/keep.md") == "kept\n")
  }

  /// erased-peer-heads.json keeps the newest `erasedPeerHeadsKept` records of each peer: a busy
  /// peer never evicts another peer's record, whose pull would then ask from a head it lacks.
  @Test func erasedPeerHeadsKeepTheirCapPerPeer() throws {
    let repo = FileManager.default.temporaryDirectory.appendingPathComponent("erased-peer-heads-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: repo) }
    try FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
    let kept = LanHistoryErasures.erasedPeerHeadsKept
    try LanHistoryErasures.remember(.init(peer: "B", original: "b0", erased: "b0-erased", notes: [Self.secret]), repoPath: repo)
    for index in 0 ... kept {
      try LanHistoryErasures.remember(.init(peer: "A", original: "a\(index)", erased: "a\(index)-erased", notes: [Self.secret]), repoPath: repo)
    }
    let records = try LanHistoryErasures.erasedPeerHeads(repoPath: repo)
    #expect(records.filter { $0.peer == "A" }.map(\.original) == (1 ... kept).map { "a\($0)" })
    #expect(try LanHistoryErasures.peerHead("b0-erased", peerId: "B", repoPath: repo) == "b0")
  }

  /// ERASE-LAN-2: B erases two notes, one after the other, before its next LAN sync with A
  /// (tracked or first). The second erase rewrote the first one's head, so its record moved to
  /// that rewrite: B's bundle names both, B still finds a base A holds, and A takes both.
  @Test(arguments: [true, false]) func twoErasesBeforeTheNextSyncAreBothTaken(lanSynced: Bool) async throws {
    let other = "note/other.md"
    let pair = try await synced("two", lanSynced: lanSynced, extra: [other])
    defer { try? FileManager.default.removeItem(at: pair.tmp) }
    let relay = pair.tmp.appendingPathComponent("relay.git")
    try RemoteGitRelayTransport.createLocalBareRepository(at: relay)
    let relayB = RemoteRelaySyncService(repoPath: pair.b.repo.repoPath, repoId: "vault", deviceId: "B", writeLock: NoopRepoWriteLock())
    #expect(await relayB.sync(remoteUrl: relay.path, credentials: nil).status == .complete)
    for note in [Self.secret, other] {
      let erased = await relayB.eraseRemoteNoteHistory(remoteUrl: relay.path, credentials: nil, objectPath: note, previewOnly: false)
      #expect(erased.status == .complete, "\(erased.message)")
    }
    pair.a.repo.writeFile("after-erase.txt", "A after\n")
    try await pair.a.repo.commitLocalChanges(deviceId: "A")
    let result = try await runLanSync(active: pair.b, passive: pair.a, tmp: pair.tmp)
    #expect(result.status == .complete, "\(result.message ?? "nil")")
    for peer in [pair.a, pair.b] {
      #expect(peer.repo.fileContents(other) == nil, "\(peer.id) still has \(other)")
      let touching = runGit(["log", GitRefPolicy.mainBranch, "--format=%H", "--", other], cwd: peer.repo.repoPath).out
      #expect(touching.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, "\(other) is back in \(peer.id)'s history")
    }
    expectErasedAndConverged(pair)
  }
}
