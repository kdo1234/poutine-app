import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineGitCore
@testable import PoutineSyncCore

/// Multi-device soak finding (scripts/sync-soak.mjs): a sync that stops on an unresolved
/// field conflict leaves the peer's imported branch pending and its CLEAN deltas
/// materialized in the working tree (so a later resolution commit keeps them). The next
/// sync — with anyone, before the user resolves — starts with `commitLocalChanges`,
/// which used to sweep those remote files into a plain single-parent "save" commit
/// authored by THIS device. That re-authored the peer's work as local edits and dropped
/// the merge lineage, so the peer's very next edit of its OWN file (nobody else touched
/// it) conflicted, pinned the stale copy, and the vaults never converged.
@Suite(.serialized) struct PendingConflictSweepSuite {
  init() {
    TestJSRuntime.install()
  }

  private let task = "objects/task_1.toml"
  private let owned = "objects/owned_by_b.toml"
  private let clash = "objects/clash.toml"

  private func toml(title: String) -> String { "title = \"\(title)\"\nstatus = \"open\"\n" }

  private func fixture() async throws -> Fixture {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pending-sweep-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile(task, toml(title: "base"))
    let seed = try await runLanSync(active: a, passive: b, tmp: tmp)
    #expect(seed.status == .complete, "seed sync: \(seed.message ?? "nil")")
    return (tmp, a, b)
  }

  @Test func syncingAgainBeforeResolvingDoesNotReauthorThePeersOtherChanges() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    // A genuine same-field conflict, plus a file only B ever writes.
    fx.a.repo.writeFile(task, toml(title: "from A"))
    fx.b.repo.writeFile(task, toml(title: "from B"))
    fx.b.repo.writeFile(owned, toml(title: "v1"))
    let first = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(first.status == .conflict)
    #expect(fx.a.repo.fileContents(owned) == toml(title: "v1"), "B's clean add is materialized for the resolution commit")
    #expect(fx.a.repo.stagedPaths.isEmpty, "the pending merge must not stage the peer's files: \(fx.a.repo.stagedPaths)")

    // The user has not resolved yet; A syncs again (auto-sync does this constantly).
    let second = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(second.status == .conflict)
    #expect(!fx.a.repo.commitAuthorsTouching(owned).contains { $0.lowercased().hasPrefix("a@") },
            "A committed B's file as its own save: \(fx.a.repo.commitAuthorsTouching(owned))")

    // B — the only writer of that file — edits it. Only the real conflict may surface.
    fx.b.repo.writeFile(owned, toml(title: "v2"))
    let third = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(third.status == .conflict)
    #expect(third.conflicts.allSatisfy { $0.path == task }, "spurious conflicts: \(third.conflicts.map { "\($0.path)#\($0.field ?? "")" })")
    #expect(fx.a.repo.fileContents(owned) == toml(title: "v2"), "B's latest edit is what A holds")

    // Resolving (keep A's title) then syncing converges, with B's latest edit everywhere.
    try await fx.a.repo.commitResolvedMerge(from: "B", deviceId: "A")
    let resolved = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(resolved.status == .complete, "\(resolved.message ?? "nil") \(resolved.conflicts)")
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(fx.a.repo.treeHash == fx.b.repo.treeHash)
    #expect(fx.b.repo.fileContents(owned) == toml(title: "v2"))
    #expect(fx.b.repo.fileContents(task)?.contains("from A") == true)
  }

  /// PENDING-BACK: B plans a push of head M, then A's own sync with B takes B's newer head N
  /// and stops on a conflict, N pending. The late push of M (an ancestor of N) moved the pending
  /// ref back to M, and resolving finalized M: the tracked ref lost N, the history the user
  /// resolved against. The stale push leaves N pending; resolving finalizes N.
  @Test func aStalePushWhileAConflictIsPendingKeepsTheNewerHead() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.b.repo.writeFile(owned, toml(title: "v1"))
    try await fx.b.repo.commitLocalChanges(deviceId: fx.b.id)
    let plan = try await fx.b.repo.commits(remoteNeeds: GitRefPolicy.mainBranch, remoteHeads: try await fx.a.repo.readLocalRefs())
    let stale = try await fx.b.repo.createBundle(plan: plan)
    fx.a.repo.writeFile(task, toml(title: "from A"))
    fx.b.repo.writeFile(task, toml(title: "from B"))
    fx.b.repo.writeFile(owned, toml(title: "v2"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let pendingRef = GitRefPolicy.pendingRemoteTrackingBranch(deviceId: fx.b.id, branch: GitRefPolicy.mainBranch)
    let trackedRef = GitRefPolicy.remoteTrackingBranch(deviceId: fx.b.id, branch: GitRefPolicy.mainBranch)
    let head = { (ref: String, peer: ConvergencePeer) in runGit(["rev-parse", "--verify", "-q", ref], cwd: peer.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines) }
    let newer = head("refs/heads/\(GitRefPolicy.mainBranch)", fx.b)
    #expect(head(pendingRef, fx.a) == newer)
    #expect(try await fx.a.repo.isAncestor(plan.headCommit, of: newer) && plan.headCommit != newer)

    let manifest = BundleManifest(
      bundleId: "stale-push", repoId: "vault", fromDeviceId: fx.b.id, branch: plan.branch,
      baseCommit: plan.baseCommit, headCommit: plan.headCommit, byteLength: 0, chunkCount: 0, sha256: ""
    )
    let late = await SyncCoordinator.applyPassiveBundle(
      repository: fx.a.repo, draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
      state: PoutineSyncStatePersistence.load(repoPath: fx.a.repo.repoPath, repoId: "vault", deviceId: fx.a.id),
      bundleURL: stale, manifest: manifest, from: fx.b.paired
    )
    #expect(late.status == .conflict, "\(late.message ?? "nil")")
    #expect(head(pendingRef, fx.a) == newer, "the stale push moved the pending import back")

    try await fx.a.repo.commitResolvedMerge(from: "B", deviceId: "A")
    #expect(head(trackedRef, fx.a) == newer)
    #expect(try await fx.a.repo.isAncestor(newer, of: head("refs/heads/\(GitRefPolicy.mainBranch)", fx.a)))
    #expect(fx.a.repo.fileContents(owned) == toml(title: "v2"))
  }

  @Test func aLocalEditMadeWhileAConflictIsPendingStillSyncs() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    fx.a.repo.writeFile(task, toml(title: "from A"))
    fx.b.repo.writeFile(task, toml(title: "from B"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    // A new file on A, unrelated to the pending merge, must still be committed and sent.
    fx.a.repo.writeFile("objects/new_on_a.toml", toml(title: "fresh"))
    _ = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(fx.a.repo.commitAuthorsTouching("objects/new_on_a.toml").contains { $0.lowercased().hasPrefix("a@") },
            "A's own new file must be committed while the merge is pending")
    _ = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(fx.b.repo.fileContents("objects/new_on_a.toml") == toml(title: "fresh"))
  }

  private typealias Fixture = (tmp: URL, a: ConvergencePeer, b: ConvergencePeer)
  private var pendingRef: String { GitRefPolicy.pendingRemoteTrackingBranch(deviceId: "B", branch: GitRefPolicy.mainBranch) }
  private let mainRef = "refs/heads/\(GitRefPolicy.mainBranch)"

  private func refHead(_ ref: String, _ peer: ConvergencePeer) -> String {
    runGit(["rev-parse", "--verify", "-q", ref], cwd: peer.repo.repoPath).out.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// A real conflict parks B's head P on A (PENDING-FORK): A and B both change `clash`, B also
  /// changes `path` to `held`, and A's sync with B stops on `clash` with P pending and `path`
  /// held, unedited, at B's bytes. B then takes A's head, stops on the same conflict and resolves
  /// it on its side: B's resolution holds P and A's main, so B's
  /// next edit is a fast-forward for A (a peer resolving the same conflict pushes a descendant
  /// of P, never a fork of it). `entry` is added to A's inbox. Returns P.
  @discardableResult
  private func parkedConflict(_ fx: Fixture, path: String, held: Data, entry: ConflictInboxEntry?) async throws -> String {
    fx.a.repo.writeFile(clash, toml(title: "from A"))
    fx.b.repo.writeFile(clash, toml(title: "from B"))
    fx.b.repo.writeData(path, held)
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let parked = refHead(pendingRef, fx.a)
    #expect(parked == refHead(mainRef, fx.b), "A parks B's head")
    #expect(try PendingMergeFiles.recorded(repoPath: fx.a.repo.repoPath).contains(path))
    #expect(try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp).status == .conflict)
    try await fx.b.repo.commitResolvedMerge(from: fx.a.id, deviceId: fx.b.id)
    #expect(try await fx.b.repo.isAncestor(parked, of: refHead(mainRef, fx.b)), "B's resolution holds the parked head")
    #expect(try await fx.b.repo.isAncestor(refHead(mainRef, fx.a), of: refHead(mainRef, fx.b)), "B's resolution holds A's main")
    if let entry { try await ConflictInboxManager(repoPath: fx.a.repo.repoPath).add(entry) }
    return parked
  }

  /// B commits `text` as `task`, then A syncs with B: it stops on a conflict.
  private func syncAfterBEdits(_ fx: Fixture, to text: String) async throws -> SyncResult {
    fx.b.repo.writeFile(task, text)
    try await fx.b.repo.commitLocalChanges(deviceId: "B")
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .conflict, "\(result.message ?? "nil")")
    return result
  }

  /// S4: a whole-file entry with no conflict copy, or a held file with no entry, is reported
  /// with both sides (the held bytes, B's blob), so either side can be kept without a re-sync.
  @Test(arguments: [true, false])
  func aFastForwardBlockedByAHeldWholeFileReportsBothSides(withEntry: Bool) async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let entry = ConflictInboxEntry(id: "B:\(task)", objectPath: task, objectType: "task", device: "B")
    let held = toml(title: "held local")
    try await parkedConflict(fx, path: task, held: Data(held.utf8), entry: withEntry ? entry : nil)
    let remote = toml(title: "from B ff")
    let result = try await syncAfterBEdits(fx, to: remote)

    let record = try #require(result.conflicts.first { $0.path == task })
    #expect(record.field == nil)
    #expect(record.localSide == ConflictSide.reading(Data(held.utf8)).side)
    #expect(record.remoteSide == ConflictSide.reading(Data(remote.utf8)).side)
    #expect(record.localValue == held && record.remoteValue == remote)
    let inbox = ConflictInboxManager(repoPath: fx.a.repo.repoPath)
    let listed = try #require(try await inbox.list().first { $0.objectPath == task })
    #expect(await !inbox.needsResync(listed))
    try await inbox.promote(id: listed.id)
    #expect(fx.a.repo.fileContents(task) == remote, "keep remote writes B's version")
  }

  /// S19: a held binary file that blocks a fast-forward keeps both sides' raw bytes (not a
  /// side-less placeholder). Keeping the remote writes those bytes back.
  @Test func fastForwardBlockedByAHeldBinaryFileKeepsBothSidesBytes() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let path = "attachments/photo.bin"
    fx.a.repo.writeData(path, Data((0 ..< 64).map { UInt8($0) }))
    let seeded = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(seeded.status == .complete, "seed binary: \(seeded.message ?? "nil")")

    let held = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01, 0x02])
    try await parkedConflict(fx, path: path, held: held, entry: nil)
    let remote = Data([0x89, 0x50, 0x4E, 0x47, 0x00, 0xFF, 0xFE])
    fx.b.repo.writeData(path, remote)
    try await fx.b.repo.commitLocalChanges(deviceId: "B")
    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .conflict, "\(result.message ?? "nil")")

    let record = try #require(result.conflicts.first { $0.path == path })
    #expect(record.field == nil)
    #expect(record.localValue == nil && record.remoteValue == nil)
    let localSide = try #require(record.localSide)
    let remoteSide = try #require(record.remoteSide)
    #expect(localSide.binary && localSide.bytes == held && localSide.blobOid == ConflictSide.blobOid(of: held))
    #expect(remoteSide.binary && remoteSide.bytes == remote && remoteSide.blobOid == ConflictSide.blobOid(of: remote))
    let inbox = ConflictInboxManager(repoPath: fx.a.repo.repoPath)
    let listed = try #require(try await inbox.list().first { $0.objectPath == path })
    #expect(await !inbox.needsResync(listed))
    try await inbox.promote(id: listed.id)
    #expect(fx.a.repo.fileBytes(path) == remote, "keep remote writes B's bytes")
  }

  @Test func fastForwardThatTouchesAPendingMergeFileStaysAConflict() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let inboxId = "B:\(task)#title"
    let held = toml(title: "held local")
    try await parkedConflict(fx, path: task, held: Data(held.utf8), entry: ConflictInboxEntry(
      id: inboxId, objectPath: task, objectType: "task", device: "B", pendingFields: ["title"]))
    let inbox = ConflictInboxManager(repoPath: fx.a.repo.repoPath)

    _ = try await syncAfterBEdits(fx, to: toml(title: "from B ff"))

    #expect(fx.a.repo.fileContents(task) == held)
    #expect(try await inbox.list().contains { $0.id == inboxId })
    #expect(try PendingMergeFiles.recorded(repoPath: fx.a.repo.repoPath).contains(task))
    #expect(runGit(["merge-base", "--is-ancestor", refHead(mainRef, fx.b), "HEAD"], cwd: fx.a.repo.repoPath).status != 0,
            "main fast-forwarded onto the peer")
  }

  /// PENDING-FORK, a restore from an older backup: an in-place restore is a forward commit on
  /// the restoring device's head (SY6), so the head B pushes after it holds the head A parked.
  /// (A fresh restore is a history that shares no commit: UnrelatedHistoryTests.)
  @Test func aRestoreFromAnOlderBackupIsACommitOnTopOfTheParkedHead() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let backup = fx.tmp.appendingPathComponent("backup")
    try FileManager.default.createDirectory(at: backup, withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: fx.b.repo.repoPath.appendingPathComponent(".git"), to: backup.appendingPathComponent(".git"))
    fx.a.repo.writeFile(task, toml(title: "from A"))
    fx.b.repo.writeFile(task, toml(title: "from B"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let parked = refHead(pendingRef, fx.a)

    let restore = try await BundledLibGit2RepositoryDriver().commitRestoreForward(
      repoPath: fx.b.repo.repoPath, backupGitDir: backup.appendingPathComponent(".git"), branch: GitRefPolicy.mainBranch)
    #expect(restore.parent == parked)
    #expect(try await fx.b.repo.isAncestor(parked, of: restore.commit))
  }

  /// PENDING-FORK, a head the peer rolled back: B's main moves back past a head A already
  /// parked (`resetMain`: a resolution commit a later step rejected, read by A's pull, which
  /// takes no write lock on B, before the rollback), and B's next head forks from the parked
  /// one. A keeps the parked head and the sync stops; it never drops B's parked commits. A asks
  /// its user which to keep (FORK-CHOICE), naming both heads and summing up each side.
  private func forkedPush(_ fx: Fixture) async throws -> (parked: String, forked: String) {
    let seed = refHead(mainRef, fx.b)
    fx.a.repo.writeFile(task, toml(title: "from A"))
    fx.b.repo.writeFile(task, toml(title: "from B"))
    fx.b.repo.writeFile(owned, toml(title: "only in the parked head"))
    #expect(try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp).status == .conflict)
    let parked = refHead(pendingRef, fx.a)

    try await fx.b.repo.resetMain(to: seed)
    fx.b.repo.writeFile(rolledBack, toml(title: "after"))
    try await fx.b.repo.commitLocalChanges(deviceId: fx.b.id)
    let forked = refHead(mainRef, fx.b)
    #expect(try await !fx.b.repo.isAncestor(parked, of: forked))

    let result = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(result.status == .error, "\(result.status) \(result.message ?? "nil")")
    #expect(refHead(pendingRef, fx.a) == parked, "the forked push replaced the parked head")
    let asked = try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath)
    #expect(asked.map(\.cause) == [.forked])
    #expect(asked.map(\.localHead) == [parked])
    #expect(asked.map(\.incomingHead) == [forked])
    #expect(asked.first?.localSide == HistorySideSummary(commits: 1, fileCount: 2, files: [owned, task]))
    #expect(asked.first?.incomingSide == HistorySideSummary(commits: 1, fileCount: 1, files: [rolledBack]))
    #expect(refHead(UnrelatedHistories.incomingRef(device: "B"), fx.a) == forked, "the refused head is kept until the user answers")
    return (parked, forked)
  }

  private let rolledBack = "objects/after_rollback.toml"

  @Test func aForkedPushNeverDropsTheParkedHead() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    try await fx.a.repo.commitResolvedMerge(from: "B", deviceId: "A")
    #expect(try await fx.a.repo.isAncestor(parked, of: refHead(mainRef, fx.a)))
    #expect(fx.a.repo.fileContents(owned) == toml(title: "only in the parked head"))
    // Resolving the conflict answers the question: the parked head is kept, the forked one too.
    #expect(try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath).map(\.declined) == [true])
    #expect(try await keptHeads(fx.a) == [forked])
  }

  /// FORK-CHOICE, "Keep this device's": the parked head stays pending for the conflict and the
  /// forked head is kept under a ref. Once the user resolves, B takes A's resolution, and both
  /// devices end on one head that holds the parked commits and B's commit after the rollback.
  @Test func keepingTheParkedHeadEndsWithBothDevicesHoldingIt() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    try await ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo).resolveUnrelatedHistory(id: "B", decision: .keepLocal, deviceId: "A")
    #expect(refHead(pendingRef, fx.a) == parked)
    #expect(try await keptHeads(fx.a) == [forked])
    #expect(refHead(UnrelatedHistories.incomingRef(device: "B"), fx.a).isEmpty)
    // The forked head is no longer refused: it brings nothing, and the conflict stays.
    let again = try await runLanSync(active: fx.b, passive: fx.a, tmp: fx.tmp)
    #expect(refHead(pendingRef, fx.a) == parked, "\(again.status) \(again.message ?? "nil")")
    #expect(again.message?.contains("unresolved conflict") == true, "the forked head is no refusal once the parked head is kept: \(again.message ?? "nil")")
    #expect(refHead(UnrelatedHistories.incomingRef(device: "B"), fx.a).isEmpty, "the kept answer is not asked again")
    #expect(try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath).map(\.declined) == [true])

    try await fx.a.repo.commitResolvedMerge(from: "B", deviceId: "A")
    for (active, passive) in [(fx.a, fx.b), (fx.b, fx.a), (fx.a, fx.b)] {
      let round = try await runLanSync(active: active, passive: passive, tmp: fx.tmp)
      #expect(round.status == .complete, "\(active.id) -> \(passive.id): \(round.message ?? "nil")")
    }
    let head = refHead(mainRef, fx.a)
    #expect(refHead(mainRef, fx.b) == head, "both devices end on one head")
    #expect(try await fx.a.repo.isAncestor(parked, of: head))
    #expect(try await fx.a.repo.isAncestor(forked, of: head))
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents(owned) == toml(title: "only in the parked head"), "\(peer.id)")
      #expect(peer.repo.fileContents(rolledBack) == toml(title: "after"), "\(peer.id)")
    }
    #expect(try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath).isEmpty, "B took the parked head: nothing is left to ask")
  }

  /// FORK-CHOICE-2, "Ask Again" on a kept forked question (the re-ask path of a declined
  /// unrelated history): it is listed to ask again while the conflict holds the parked head, the
  /// next sync with B asks again about B's forked head, and taking it then ends as taking it at
  /// first does (the head kept by the first answer stays under its ref too).
  @Test func askingAgainAboutAKeptForkAsksOnTheNextSync() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    try await service.resolveUnrelatedHistory(id: "B", decision: .keepLocal, deviceId: "A")
    #expect(try await service.listUnrelatedHistories().map(\.declined) == [true], "a kept fork can be asked again")
    try await service.resolveUnrelatedHistory(id: "B", decision: .askAgain, deviceId: "A")
    #expect(try await service.listUnrelatedHistories().isEmpty)

    let asked = try await runLanSync(active: fx.a, passive: fx.b, tmp: fx.tmp)
    #expect(asked.status == .error, "\(asked.status) \(asked.message ?? "nil")")
    let again = try await service.listUnrelatedHistories()
    #expect(again.map(\.declined) == [false])
    #expect(again.map(\.incomingHead) == [forked])
    #expect(refHead(pendingRef, fx.a) == parked)
    #expect(refHead(UnrelatedHistories.incomingRef(device: "B"), fx.a) == forked)
    try await service.resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    try await expectTookThePeersHistory(fx, parked: parked, forked: forked, alsoKept: [forked])
  }

  /// Once the conflict a kept fork held is resolved, there is nothing to ask again: the question
  /// is not listed and Ask Again is refused, while the record still makes B's forked head no change.
  @Test func aKeptForkWhoseConflictIsResolvedIsNotAskedAgain() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    _ = try await forkedPush(fx)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)
    try await service.resolveUnrelatedHistory(id: "B", decision: .keepLocal, deviceId: "A")
    try await fx.a.repo.commitResolvedMerge(from: "B", deviceId: "A")
    #expect(try await service.listUnrelatedHistories().isEmpty)
    await #expect(throws: UnrelatedHistoriesError.unknownQuestion("B")) {
      try await service.resolveUnrelatedHistory(id: "B", decision: .askAgain, deviceId: "A")
    }
    #expect(try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath).map(\.declined) == [true])
  }

  /// FORK-CHOICE, "Use B's": the parked head leaves the conflict (kept under a ref), its merge
  /// output leaves A's working tree and its conflicts settle; the next sync merges B's new head,
  /// and both devices end on one head that holds it and not the parked commits.
  @Test func takingThePeersNewHistoryEndsWithBothDevicesOnIt() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    #expect(fx.a.repo.fileContents(owned) != nil, "the parked head's merge output is in A's working tree")
    try await ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo).resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    try await expectTookThePeersHistory(fx, parked: parked, forked: forked)
  }

  private struct KilledDuringTheTake: Error {}

  /// FORK-CHOICE-2: "Use B's" killed just after any of its steps (PendingForkTake) leaves a state
  /// the next launch finishes: the next save (where every sync starts too) completes the answer,
  /// it ends as the uninterrupted one ends, and the parked commits are never only in the pending
  /// ref once it is gone.
  @Test(arguments: BundledLibGit2RepositoryDriver.ForkTakeStep.allCases)
  func takingThePeersNewHistoryFinishesAfterAKill(at step: BundledLibGit2RepositoryDriver.ForkTakeStep) async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    try await answerKilled(fx, at: step)
    let kept = try await keptHeads(fx.a)
    #expect(refHead(pendingRef, fx.a) == parked || kept == [parked], "\(step): the parked head is held by a ref")
    #expect(FileManager.default.fileExists(atPath: fx.a.repo.repoPath.appendingPathComponent(PendingForkTake.relativePath).path), "\(step)")

    try await fx.a.repo.commitLocalChanges(deviceId: "A")
    #expect(!FileManager.default.fileExists(atPath: fx.a.repo.repoPath.appendingPathComponent(PendingForkTake.relativePath).path), "\(step)")
    try await expectTookThePeersHistory(fx, parked: parked, forked: forked)
  }

  /// Answering again after the kill: while the question stands (the notice shows it again after
  /// the restart) "Use B's" finishes the answer already given, and ends as the uninterrupted one
  /// ends. Once the kill came after the question settled there is nothing to answer, and the next
  /// save finishes the rest.
  @Test(arguments: BundledLibGit2RepositoryDriver.ForkTakeStep.allCases)
  func answeringAgainAfterAKillFinishesTheTake(at step: BundledLibGit2RepositoryDriver.ForkTakeStep) async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    try await answerKilled(fx, at: step)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)

    if step == .questionSettled || step == .conflictsSettled {
      #expect(try await service.listUnrelatedHistories().isEmpty, "\(step)")
      await #expect(throws: UnrelatedHistoriesError.self) { try await service.resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A") }
      try await fx.a.repo.commitLocalChanges(deviceId: "A")
    } else {
      #expect(try await service.listUnrelatedHistories().map(\.id) == ["B"], "\(step)")
      try await service.resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    }
    #expect(!FileManager.default.fileExists(atPath: fx.a.repo.repoPath.appendingPathComponent(PendingForkTake.relativePath).path), "\(step)")
    try await expectTookThePeersHistory(fx, parked: parked, forked: forked)
  }

  /// "Keep Held Changes" after the kill cannot undo the answer already given: it finishes the
  /// take and says so, rather than keeping a parked head half gone from the conflict.
  @Test func keepingAfterAKilledTakeFinishesTheTakeAndSaysSo() async throws {
    let fx = try await fixture()
    defer { try? FileManager.default.removeItem(at: fx.tmp) }
    let (parked, forked) = try await forkedPush(fx)
    try await answerKilled(fx, at: .restored)
    let service = ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: fx.a.repo)

    await #expect(throws: LibGit2RepositoryError.self) { try await service.resolveUnrelatedHistory(id: "B", decision: .keepLocal, deviceId: "A") }

    #expect(!FileManager.default.fileExists(atPath: fx.a.repo.repoPath.appendingPathComponent(PendingForkTake.relativePath).path))
    try await expectTookThePeersHistory(fx, parked: parked, forked: forked)
  }

  /// "Use B's" on A, stopped just after `step` as a kill stops it.
  private func answerKilled(_ fx: Fixture, at step: BundledLibGit2RepositoryDriver.ForkTakeStep) async throws {
    let killed = LibGit2VaultRepository(
      repoPath: fx.a.repo.repoPath, repoId: "vault", deviceId: "A", deviceName: "A",
      driver: BundledLibGit2RepositoryDriver(branchMoveHook: { if $0 == .forkTake(step) { throw KilledDuringTheTake() } }),
      conflictResolver: StructuredPoutineGitConflictResolver()
    )
    await #expect(throws: KilledDuringTheTake.self) {
      try await ConflictResolutionService(repoPath: fx.a.repo.repoPath, repository: killed).resolveUnrelatedHistory(id: "B", decision: .keepIncoming, deviceId: "A")
    }
  }

  /// A's state once it took B's new head over the parked one, and both devices' after two syncs.
  private func expectTookThePeersHistory(_ fx: Fixture, parked: String, forked: String, alsoKept: [String] = []) async throws {
    #expect(refHead(pendingRef, fx.a).isEmpty)
    #expect(try await keptHeads(fx.a) == ([parked] + alsoKept).sorted(), "the parked head's commits stay under a ref")
    #expect(fx.a.repo.fileContents(owned) == nil, "the parked head's merge output left the working tree")
    #expect(fx.a.repo.fileContents(task) == toml(title: "from A"))
    #expect(try PendingMergeFiles.recorded(repoPath: fx.a.repo.repoPath).isEmpty, "no file is held for the dropped merge")
    #expect(try await ConflictInboxManager(repoPath: fx.a.repo.repoPath).list().filter { $0.id.hasPrefix("B:") }.isEmpty)
    #expect(try UnrelatedHistories.list(repoPath: fx.a.repo.repoPath).isEmpty)

    for (active, passive) in [(fx.a, fx.b), (fx.b, fx.a)] {
      let round = try await runLanSync(active: active, passive: passive, tmp: fx.tmp)
      #expect(round.status == .complete, "\(active.id) -> \(passive.id): \(round.message ?? "nil")")
    }
    let head = refHead(mainRef, fx.a)
    #expect(refHead(mainRef, fx.b) == head, "both devices end on one head")
    #expect(try await fx.a.repo.isAncestor(forked, of: head))
    #expect(try await !fx.a.repo.isAncestor(parked, of: head))
    for peer in [fx.a, fx.b] {
      #expect(peer.repo.fileContents(owned) == nil, "\(peer.id)")
      #expect(peer.repo.fileContents(rolledBack) == toml(title: "after"), "\(peer.id)")
      #expect(peer.repo.fileContents(task) == toml(title: "from A"), "\(peer.id)")
    }
  }

  private func keptHeads(_ peer: ConvergencePeer) async throws -> [String] {
    try await BundledLibGit2RepositoryDriver().listRefs(repoPath: peer.repo.repoPath, prefix: "refs/poutine/kept-history/").values.sorted()
  }
}
