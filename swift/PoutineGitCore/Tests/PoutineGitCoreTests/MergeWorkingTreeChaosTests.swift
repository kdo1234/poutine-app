import Foundation
#if os(Windows)
import WinSDK
#endif
import PoutineChaosTestSupport
import PoutineSyncCore
import Synchronization
import XCTest
@testable import PoutineGitCore

/// Found by the LAN helper chaos campaign (HelperChaosE2ETests, kill -9 seed 3):
/// the working tree can hold changes the sync's preflight commit never saw — a
/// file saved while the round was exchanging heads or transferring (the app
/// writes without the sync lock), or files staged by a commit a kill -9
/// interrupted. The merge's forced checkout must never throw them away.
final class MergeWorkingTreeChaosTests: XCTestCase {
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = DefaultPoutineGitConflictResolver()

  @discardableResult
  private func git(_ args: [String], in dir: URL) -> String {
    runTestProcess(["git", "-c", "user.name=T", "-c", "user.email=t@poutine.app"] + args, in: dir).out
  }

  private func write(_ text: String, _ path: String, in repo: URL) throws {
    try text.write(to: repo.appendingPathComponent(path), atomically: true, encoding: .utf8)
  }

  private func read(_ path: String, in repo: URL) -> String? {
    try? String(contentsOf: repo.appendingPathComponent(path), encoding: .utf8)
  }

  /// A with `local.md`, and a peer branch `imported` with the peer's changes (a new `peer.md`, an
  /// edit of `seed.md`); `diverged` adds a local commit first, and `conflicting` also a `peer.md`
  /// of A's own, so the merge stops on a conflict. `settings`: A's settings/settings.yaml and the
  /// peer's edit of it.
  private func fixture(diverged: Bool, conflicting: Bool = false, settings: (seed: String, peer: String)? = nil) throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("merge-worktree-\(UUID().uuidString)")
    let a = root.appendingPathComponent("a"), b = root.appendingPathComponent("b")
    try FileManager.default.createDirectory(at: a, withIntermediateDirectories: true)
    git(["init", "-q", "-b", "main"], in: a)
    try write("seed\n", "seed.md", in: a)
    try write("local v1\n", "local.md", in: a)
    if let settings {
      try FileManager.default.createDirectory(at: a.appendingPathComponent("settings"), withIntermediateDirectories: true)
      try write(settings.seed, VaultIdentity.settingsRelativePath, in: a)
    }
    git(["add", "-A"], in: a)
    git(["commit", "-q", "-m", "seed"], in: a)
    git(["clone", "-q", a.path, b.path], in: root)
    try write("from the peer\n", "peer.md", in: b)
    try write("seed, edited by the peer\n", "seed.md", in: b)
    if let settings { try write(settings.peer, VaultIdentity.settingsRelativePath, in: b) }
    git(["add", "-A"], in: b)
    git(["commit", "-q", "-m", "peer"], in: b)
    git(["fetch", "-q", b.path, "main:imported"], in: a)
    if diverged {
      try write("committed locally\n", "committed.md", in: a)
      if conflicting { try write("mine\n", "peer.md", in: a) }
      git(["add", "-A"], in: a)
      git(["commit", "-q", "-m", "local"], in: a)
    }
    return a
  }

  private func assertKeepsUncommittedWork(diverged: Bool, stageFirst: Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let a = try fixture(diverged: diverged)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    // Saved after the preflight commit (or staged by a commit a kill interrupted).
    try write("local v2 — saved during the sync\n", "local.md", in: a)
    try write("brand new, saved during the sync\n", "new.md", in: a)
    if stageFirst { git(["add", "-A"], in: a) }
    _ = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
    XCTAssertEqual(read("peer.md", in: a), "from the peer\n", "the merge applied", file: file, line: line)
    XCTAssertEqual(read("local.md", in: a), "local v2 — saved during the sync\n", "an uncommitted edit was overwritten", file: file, line: line)
    XCTAssertEqual(read("new.md", in: a), "brand new, saved during the sync\n", "an uncommitted new file was deleted", file: file, line: line)
  }

  func testAFastForwardKeepsEditsSavedDuringTheSync() async throws {
    try await assertKeepsUncommittedWork(diverged: false, stageFirst: false)
  }

  func testAFastForwardKeepsFilesStagedByAKilledCommit() async throws {
    try await assertKeepsUncommittedWork(diverged: false, stageFirst: true)
  }

  func testAMergeKeepsEditsSavedDuringTheSync() async throws {
    try await assertKeepsUncommittedWork(diverged: true, stageFirst: false)
  }

  func testAMergeKeepsFilesStagedByAKilledCommit() async throws {
    try await assertKeepsUncommittedWork(diverged: true, stageFirst: true)
  }

  /// HelperChaosE2ETests kill -9 seed 3, again: a note saved while the merge ran, after its
  /// check of the working tree, to a path only this device had changed. The merge keeps
  /// that path's bytes, but its forced checkout still covered every path the two heads
  /// disagree on and wrote HEAD's bytes back over the save; the next round then had
  /// nothing to commit, and the edit was lost on both devices.
  func testAMergeKeepsASaveThatLandsDuringItsCheckoutToAPathOnlyThisDeviceChanged() async throws {
    let a = try fixture(diverged: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let saved = "committed v2, saved during the merge\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .beforeCheckout { try saved.write(to: a.appendingPathComponent("committed.md"), atomically: true, encoding: .utf8) }
    })
    _ = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
    XCTAssertEqual(read("peer.md", in: a), "from the peer\n", "the merge applied")
    XCTAssertEqual(read("committed.md", in: a), saved, "the merge's checkout wrote HEAD's bytes over a save it does not change")
  }

  /// How a save in the checkout's window looks to the merge.
  enum SaveKind {
    /// A plain edit.
    case edit
    /// The same size and the same mtime, to the nanosecond, as the index entry: libgit2's SAFE
    /// check reads the index stat cache first and found the old head's bytes there.
    case sameStat
    /// The path was a held deletion (the cloud's, missing at the merge's check) and the save
    /// writes it back: the checkout wrote that path over whatever was there.
    case recreatesAHeldDeletion
  }

  #if os(Windows)
  /// Any time well before the index was written, so libgit2 trusts the entry's stat (not racy).
  /// A FILETIME counts 100 ns ticks from 1601.
  private static let indexStamp: UInt64 = (1_600_000_000 + 11_644_473_600) * 10_000_000 + 1_234_567

  private static func setModified(_ path: String, in repo: URL) {
    let file = repo.appendingPathComponent(path).path
    let handle = file.withCString(encodedAs: UTF16.self) {
      CreateFileW($0, DWORD(FILE_WRITE_ATTRIBUTES), DWORD(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE), nil, DWORD(OPEN_EXISTING), DWORD(FILE_ATTRIBUTE_NORMAL), nil)
    }
    XCTAssertNotEqual(handle, INVALID_HANDLE_VALUE)
    defer { _ = CloseHandle(handle) }
    var stamp = FILETIME(dwLowDateTime: DWORD(truncatingIfNeeded: indexStamp), dwHighDateTime: DWORD(truncatingIfNeeded: indexStamp >> 32))
    XCTAssertTrue(SetFileTime(handle, nil, &stamp, &stamp))
  }
  #else
  /// Any time well before the index was written, so libgit2 trusts the entry's stat (not racy).
  private static let indexStamp = timespec(tv_sec: 1_600_000_000, tv_nsec: 123_456_789)

  private static func setModified(_ path: String, in repo: URL) {
    var times = [Self.indexStamp, Self.indexStamp]
    XCTAssertEqual(utimensat(AT_FDCWD, repo.appendingPathComponent(path).path, &times, 0), 0)
  }
  #endif

  /// The same few ms, to a path the merge does change (the peer edited seed.md): the forced
  /// checkout wrote the peer's bytes over the save. The checkout writes only over the old
  /// head's bytes, so the save stays, the rest of the merge lands, and the next commit records
  /// the save as a local edit on top of the merge.
  private func assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: Bool, _ kind: SaveKind = .edit, file: StaticString = #filePath, line: UInt = #line) async throws {
    let a = try fixture(diverged: diverged)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    // As long as "seed\n", so .sameStat matches the index entry's size.
    let saved = kind == .sameStat ? "SAVE\n" : "seed, saved during the merge\n"
    if kind == .sameStat {
      Self.setModified("seed.md", in: a)
      git(["update-index", "--refresh"], in: a)
    }
    if kind == .recreatesAHeldDeletion { try FileManager.default.removeItem(at: a.appendingPathComponent("seed.md")) }
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      guard step == .beforeCheckout else { return }
      try saved.write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8)
      if kind == .sameStat { Self.setModified("seed.md", in: a) }
    })
    let held: Set<String> = kind == .recreatesAHeldDeletion ? ["seed.md"] : []
    _ = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [], heldDeletions: held)
    XCTAssertEqual(read("peer.md", in: a), "from the peer\n", "the merge applied", file: file, line: line)
    XCTAssertEqual(read("seed.md", in: a), saved, "the merge's checkout wrote the peer's bytes over a save made during it", file: file, line: line)
    XCTAssertEqual(git(["show", "main:seed.md"], in: a), "seed, edited by the peer", "the merge result has the peer's edit", file: file, line: line)
    XCTAssertFalse(FileManager.default.fileExists(atPath: a.appendingPathComponent(PendingCheckout.relativePath).path), file: file, line: line)
    try await LibGit2VaultRepository(repoPath: a, repoId: "repo", deviceId: "dev", driver: driver).commitLocalChanges(deviceId: "dev")
    XCTAssertEqual(git(["show", "main:seed.md"], in: a), saved.trimmingCharacters(in: .newlines), "the next commit records the save", file: file, line: line)
    XCTAssertEqual(git(["show", "main:peer.md"], in: a), "from the peer", file: file, line: line)
  }

  func testAFastForwardKeepsASaveThatLandsDuringItsCheckoutToAPathItChanges() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: false)
  }

  func testAMergeKeepsASaveThatLandsDuringItsCheckoutToAPathItChanges() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: true)
  }

  func testAFastForwardKeepsASaveTheIndexStatCacheCannotSee() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: false, .sameStat)
  }

  func testAMergeKeepsASaveTheIndexStatCacheCannotSee() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: true, .sameStat)
  }

  func testAFastForwardKeepsASaveThatWritesBackAHeldDeletionDuringItsCheckout() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: false, .recreatesAHeldDeletion)
  }

  func testAMergeKeepsASaveThatWritesBackAHeldDeletionDuringItsCheckout() async throws {
    try await assertKeepsASaveThatLandsDuringTheCheckoutToAPathTheMergeChanges(diverged: true, .recreatesAHeldDeletion)
  }

  /// VAULT-ID-WINDOW (FLAKE-AE): libgit2 writes a checked-out file in place (O_TRUNC, then the
  /// blob), so a reader saw settings/settings.yaml absent or empty while a sync wrote it, and a
  /// handshake then read no vault id. A file in both trees reads, at every moment of the
  /// checkout, as one of its two versions whole (here by size: they differ, and a torn file has
  /// neither). Large, so libgit2's in-place write lasts long enough to be seen.
  private func assertAReaderSeesOnlyWholeFilesDuringTheCheckout(diverged: Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let seed = "format: poutine.settings.v1\nvaultId: vault_window000001\n" + String(repeating: "note: kept by the seed\n", count: 200_000)
    let peer = "format: poutine.settings.v1\nvaultId: vault_window000001\n" + String(repeating: "note: written by the peer\n", count: 240_000)
    let a = try fixture(diverged: diverged, settings: (seed, peer))
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let poll = WholeFilePoll(path: a.appendingPathComponent(VaultIdentity.settingsRelativePath).path, sizes: [seed.utf8.count, peer.utf8.count])
    _ = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
    let (reads, torn) = poll.finish()
    XCTAssertEqual(read(VaultIdentity.settingsRelativePath, in: a), peer, "the merge applied", file: file, line: line)
    XCTAssertGreaterThan(reads, 0, file: file, line: line)
    XCTAssertEqual(torn, 0, "a reader saw settings.yaml absent or part-written during the checkout", file: file, line: line)
  }

  func testAFastForwardWritesEachFileWhole() async throws {
    try await assertAReaderSeesOnlyWholeFilesDuringTheCheckout(diverged: false)
  }

  func testAMergeWritesEachFileWhole() async throws {
    try await assertAReaderSeesOnlyWholeFilesDuringTheCheckout(diverged: true)
  }

  /// A merge that stops on a conflict (both added peer.md) first writes the peer's clean
  /// changes into the working tree. A save in the few ms before that write, to a path it
  /// changes, stays, and is not held as the merge's output.
  func testAConflictedMergeKeepsASaveThatLandsBeforeItWritesItsCleanChanges() async throws {
    let a = try fixture(diverged: true, conflicting: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let saved = "seed, saved during the merge\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .beforeMergeOutput { try saved.write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8) }
    })
    let result = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
    guard case .conflicts(let conflicts) = result else { return XCTFail("peer.md is a conflict") }
    XCTAssertEqual(Set(conflicts.map(\.path)), ["peer.md"])
    XCTAssertEqual(read("seed.md", in: a), saved, "the merge wrote the peer's bytes over a save made during it")
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), ["peer.md"], "only the conflict is the merge's output")
  }

  /// A merge that stopped on a conflict left the peer's seed.md as its output, and the next
  /// round merges again: that path, dirty at the check, is written again. A save to it in the
  /// few ms before that write is the user's edit of the output: it stays and is not held.
  func testAConflictedMergeKeepsASaveToItsEarlierOutputThatLandsBeforeItWritesItAgain() async throws {
    let a = try fixture(diverged: true, conflicting: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    guard case .conflicts = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: []) else {
      return XCTFail("peer.md is a conflict")
    }
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), ["peer.md", "seed.md"])
    let saved = "seed, saved over the merge's output\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .beforeMergeOutput { try saved.write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8) }
    })
    guard case .conflicts = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: []) else {
      return XCTFail("peer.md is still a conflict")
    }
    XCTAssertEqual(read("seed.md", in: a), saved, "the merge wrote its output again over a save made during it")
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), ["peer.md"], "the save is a local edit")
  }

  /// Saves while the resolver runs, after the merge wrote its clean changes: to committed.md,
  /// which only this device changed (the merge kept its bytes), to seed.md, which the merge
  /// wrote, and to peer.md, the conflict, which the resolver may write first. The merge
  /// digested what the resolver left after it returned, so the next commit left a save to
  /// peer.md out as the resolver's output.
  private func assertAConflictedMergeHoldsOnlyWhatItWrote(resolverWrites: Bool, userSaves: Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let a = try fixture(diverged: true, conflicting: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let resolver = SavingResolver(repo: a, writes: resolverWrites, saves: userSaves)
    guard case .conflicts = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: []) else {
      return XCTFail("peer.md is a conflict", file: file, line: line)
    }
    let peer = userSaves ? SavingResolver.saved : resolverWrites ? SavingResolver.partial : "mine\n"
    XCTAssertEqual(read("peer.md", in: a), peer, file: file, line: line)
    XCTAssertEqual(try PendingMergeFiles.recorded(repoPath: a), ["peer.md", "seed.md"], "a path the merge kept as this device's bytes holds no merge output", file: file, line: line)
    let held: Set<String> = userSaves ? [] : ["peer.md"]
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), held, "only the merge's own bytes are its output; a save during it is a local edit", file: file, line: line)
  }

  func testAConflictedMergeHoldsASaveToAConflictDuringItsResolverAsALocalEdit() async throws {
    try await assertAConflictedMergeHoldsOnlyWhatItWrote(resolverWrites: false, userSaves: true)
  }

  func testAConflictedMergeHoldsASaveOverItsResolversOutputAsALocalEdit() async throws {
    try await assertAConflictedMergeHoldsOnlyWhatItWrote(resolverWrites: true, userSaves: true)
  }

  func testAConflictedMergeHoldsWhatItsResolverWroteAsItsOutput() async throws {
    try await assertAConflictedMergeHoldsOnlyWhatItWrote(resolverWrites: true, userSaves: false)
  }

  /// A save in the ms after a merge that stops on a conflict wrote its clean changes, before its
  /// resolver runs: to seed.md, which the merge wrote, or to peer.md, the conflict it left as
  /// this device's bytes. Both were digested from disk after that write, so the save was held
  /// as the merge's output and left out of the next commit. They are digested from the blobs.
  private func assertAConflictedMergeHoldsASaveJustAfterItsCleanChangesAsALocalEdit(to path: String, file: StaticString = #filePath, line: UInt = #line) async throws {
    let a = try fixture(diverged: true, conflicting: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let saved = "saved just after the merge wrote its clean changes\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .afterMergeOutput { try saved.write(to: a.appendingPathComponent(path), atomically: true, encoding: .utf8) }
    })
    guard case .conflicts = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: []) else {
      return XCTFail("peer.md is a conflict", file: file, line: line)
    }
    XCTAssertEqual(read(path, in: a), saved, file: file, line: line)
    XCTAssertEqual(try PendingMergeFiles.recorded(repoPath: a), ["peer.md", "seed.md"], file: file, line: line)
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), Set(["peer.md", "seed.md"]).subtracting([path]), "a save just after the merge's write is a local edit", file: file, line: line)
  }

  func testAConflictedMergeHoldsASaveJustAfterItWroteACleanChangeAsALocalEdit() async throws {
    try await assertAConflictedMergeHoldsASaveJustAfterItsCleanChangesAsALocalEdit(to: "seed.md")
  }

  func testAConflictedMergeHoldsASaveToAConflictJustBeforeItsResolverAsALocalEdit() async throws {
    try await assertAConflictedMergeHoldsASaveJustAfterItsCleanChangesAsALocalEdit(to: "peer.md")
  }

  private static let task = "task/task_1.toml"

  /// A and the peer both edit task/task_1.toml on adjacent lines, so git stops on a conflict:
  /// A its title, the peer its status, and its title too when `peerEditsTheTitle`. The
  /// structured resolver merges the file, or writes its partial merge with the title left.
  private func taskFixture(peerEditsTheTitle: Bool) throws -> URL {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("merge-worktree-\(UUID().uuidString)")
    let a = root.appendingPathComponent("a"), b = root.appendingPathComponent("b")
    try FileManager.default.createDirectory(at: a.appendingPathComponent("task"), withIntermediateDirectories: true)
    git(["init", "-q", "-b", "main"], in: a)
    try write("title = \"Original\"\nstatus = \"Todo\"\n", Self.task, in: a)
    git(["add", "-A"], in: a)
    git(["commit", "-q", "-m", "seed"], in: a)
    git(["clone", "-q", a.path, b.path], in: root)
    try write("title = \"\(peerEditsTheTitle ? "Peer" : "Original")\"\nstatus = \"Done\"\n", Self.task, in: b)
    git(["commit", "-q", "-am", "peer"], in: b)
    git(["fetch", "-q", b.path, "main:imported"], in: a)
    try write("title = \"Local\"\nstatus = \"Todo\"\n", Self.task, in: a)
    git(["commit", "-q", "-am", "local"], in: a)
    return a
  }

  /// The structured resolver wrote its merge (or partial merge) over whatever was on disk: a
  /// save in the ms before its write was replaced. It writes only over this device's side, so
  /// the save stays, the whole file is left a conflict, and the save is a local edit.
  private func assertTheResolverKeepsASaveThatLandsJustBeforeItsWrite(partial: Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    TestJSRuntime.install()
    let a = try taskFixture(peerEditsTheTitle: partial)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let saved = "title = \"Saved during the merge\"\nstatus = \"Todo\"\n"
    let resolver = StructuredPoutineGitConflictResolver(beforeWrite: { path in
      if path == Self.task { try saved.write(to: a.appendingPathComponent(path), atomically: true, encoding: .utf8) }
    })
    guard case .conflicts(let conflicts) = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: []) else {
      return XCTFail("the resolver wrote over the save and settled the conflict", file: file, line: line)
    }
    XCTAssertEqual(conflicts.map(\.path), [Self.task], file: file, line: line)
    XCTAssertEqual(conflicts.map(\.field), [nil], "the whole file is the conflict", file: file, line: line)
    XCTAssertEqual(read(Self.task, in: a), saved, "the resolver wrote over a save made just before its write", file: file, line: line)
    XCTAssertEqual(try PendingMergeFiles.untouched(repoPath: a), [], "the save is a local edit", file: file, line: line)
  }

  func testTheResolversMergeKeepsASaveThatLandsJustBeforeItsWrite() async throws {
    try await assertTheResolverKeepsASaveThatLandsJustBeforeItsWrite(partial: false)
  }

  func testTheResolversPartialMergeKeepsASaveThatLandsJustBeforeItsWrite() async throws {
    try await assertTheResolverKeepsASaveThatLandsJustBeforeItsWrite(partial: true)
  }

  /// The fixture above with no save: the resolver merges the two edits and the merge commits.
  func testTheResolverMergesTheTaskFixtureWhenNothingIsSaved() async throws {
    TestJSRuntime.install()
    let a = try taskFixture(peerEditsTheTitle: false)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    guard case .clean = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: StructuredPoutineGitConflictResolver(), excluding: []) else {
      return XCTFail("the resolver merges a title and a status edit")
    }
    let merged = git(["show", "main:\(Self.task)"], in: a)
    XCTAssertTrue(merged.contains("title = \"Local\"") && merged.contains("status = \"Done\""), merged)
  }

  // Not on Windows: libgit2 tells these two files apart by ctime and inode, and Windows gives it neither.
  #if !os(Windows)
  /// The stat cache outside a merge's paths: a same-size save, in place (the inode stays), set
  /// back to the indexed mtime to the ns. Git status and the plain commit still see it, through
  /// the ctime, which no save can set back (core.trustctime; libgit2 diff_generate.c
  /// maybe_modified). Only the checkout trusts mtime and size alone (`keepingSaves`).
  func testAPlainCommitRecordsASameSizeSaveWithTheIndexedMtime() async throws {
    let a = try fixture(diverged: false)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    Self.setModified("local.md", in: a)
    git(["update-index", "--refresh"], in: a)
    let handle = try FileHandle(forWritingTo: a.appendingPathComponent("local.md"))
    try handle.write(contentsOf: Data("local v2\n".utf8))
    try handle.close()
    Self.setModified("local.md", in: a)
    let hasChanges = try await driver.hasWorkingTreeChanges(repoPath: a)
    XCTAssertTrue(hasChanges, "git status missed a same-size save with the indexed mtime")
    try await LibGit2VaultRepository(repoPath: a, repoId: "repo", deviceId: "dev", driver: driver).commitLocalChanges(deviceId: "dev")
    XCTAssertEqual(git(["show", "main:local.md"], in: a), "local v2", "the plain commit missed a same-size save with the indexed mtime")
  }
  #endif

  /// Writes its partial merge of peer.md (reported, as the structured resolver does) when
  /// `writes`, then saves committed.md and seed.md, and peer.md when `saves`, as the app would
  /// during a merge.
  private struct SavingResolver: PoutineGitConflictResolving {
    static let saved = "saved while the merge resolved its conflicts\n"
    static let partial = "peer.md, the resolver's partial merge\n"
    let repo: URL
    let writes: Bool
    let saves: Bool

    func resolveConflicts(repoPath: URL, branch: String, nativeConflicts: [ConflictRecord]) async throws -> ConflictResolverResult {
      var written: [String: String] = [:]
      if writes {
        try Self.partial.write(to: repo.appendingPathComponent("peer.md"), atomically: true, encoding: .utf8)
        written["peer.md"] = PendingMergeFiles.digest(of: Data(Self.partial.utf8))
      }
      for path in ["committed.md", "seed.md"] + (saves ? ["peer.md"] : []) {
        try Self.saved.write(to: repo.appendingPathComponent(path), atomically: true, encoding: .utf8)
      }
      return ConflictResolverResult(unresolved: nativeConflicts, written: written)
    }
  }

  /// Settles the peer.md conflict by writing its own merge of it.
  private struct ResolvingResolver: PoutineGitConflictResolving {
    static let resolved = "peer.md, resolved\n"

    func resolveConflicts(repoPath: URL, branch: String, nativeConflicts: [ConflictRecord]) async throws -> ConflictResolverResult {
      try Self.resolved.write(to: repoPath.appendingPathComponent("peer.md"), atomically: true, encoding: .utf8)
      return ConflictResolverResult(unresolved: [], written: ["peer.md": PendingMergeFiles.digest(of: Data(Self.resolved.utf8))])
    }
  }

  /// A resolver that settles every conflict: the merge commits the resolution at once. It
  /// stages the working tree, commits it and checks the commit out, FORCE: a save between the
  /// staging and the checkout was written over with the bytes just staged.
  func testAResolutionCommitKeepsASaveThatLandsBeforeItsCheckout() async throws {
    let a = try fixture(diverged: true, conflicting: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let saved = "peer.md, saved during the resolution commit\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .beforeCheckout { try saved.write(to: a.appendingPathComponent("peer.md"), atomically: true, encoding: .utf8) }
    })
    guard case .clean = try await saving.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: ResolvingResolver(), excluding: []) else {
      return XCTFail("the resolver settled the conflict")
    }
    XCTAssertEqual(read("peer.md", in: a), saved, "the resolution commit's checkout wrote over a save made during it")
    XCTAssertEqual(git(["show", "main:peer.md"], in: a), "peer.md, resolved", "the resolution commit has the resolver's bytes")
    XCTAssertEqual(git(["show", "main:seed.md"], in: a), "seed, edited by the peer")
    XCTAssertFalse(FileManager.default.fileExists(atPath: a.appendingPathComponent(PendingCheckout.relativePath).path))
    try await LibGit2VaultRepository(repoPath: a, repoId: "repo", deviceId: "dev", driver: driver).commitLocalChanges(deviceId: "dev")
    XCTAssertEqual(git(["show", "main:peer.md"], in: a), saved.trimmingCharacters(in: .newlines), "the next commit records the save")
  }

  /// A resolution commit a later step rejected is rolled back (resetMain), checking out every
  /// path it changed, FORCE: a save to one of them since was written over with the old bytes.
  func testARollbackKeepsASaveThatLandsBeforeItsCheckout() async throws {
    let a = try fixture(diverged: false)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let before = git(["rev-parse", "main"], in: a).trimmingCharacters(in: .whitespacesAndNewlines)
    git(["merge", "-q", "--ff-only", "imported"], in: a)
    let saved = "seed, saved during the rollback\n"
    let saving = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      if step == .beforeCheckout { try saved.write(to: a.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8) }
    })
    try await saving.resetMain(repoPath: a, branch: "main", to: before)
    XCTAssertEqual(git(["rev-parse", "main"], in: a).trimmingCharacters(in: .whitespacesAndNewlines), before)
    XCTAssertEqual(read("seed.md", in: a), saved, "the rollback's checkout wrote the old bytes over a save made during it")
    XCTAssertNil(read("peer.md", in: a), "the rollback removed the peer's file")
    XCTAssertFalse(FileManager.default.fileExists(atPath: a.appendingPathComponent(PendingCheckout.relativePath).path))
  }

  func testAnEditToAPathThePeerAlsoChangedStopsTheMergeUntilItIsCommitted() async throws {
    let a = try fixture(diverged: true)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    try write("mine, saved during the sync\n", "peer.md", in: a)
    let before = git(["rev-parse", "main"], in: a)
    do {
      _ = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
      XCTFail("the merge must not overwrite an uncommitted edit of a path it changes")
    } catch LibGit2RepositoryError.localChangesDuringSync(let paths) {
      XCTAssertEqual(paths, ["peer.md"])
    }
    XCTAssertEqual(git(["rev-parse", "main"], in: a), before, "nothing moved")
    XCTAssertEqual(read("peer.md", in: a), "mine, saved during the sync\n")
    // The next round commits it first; then the merge runs (here: a conflict the resolver reports).
    git(["add", "-A"], in: a)
    git(["commit", "-q", "-m", "saved"], in: a)
    _ = try await driver.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
    XCTAssertEqual(read("peer.md", in: a), "mine, saved during the sync\n", "a conflict keeps the local side on disk")
  }

  private struct KilledAfterTheBranchMove: Error {}

  /// HelperChaosE2ETests kill -9 seed 3: a sync killed after it moved main but before it
  /// checked the new tree out left the peer's files missing from the index and the working
  /// tree, so the next commit recorded them as this device's deletions (and the peer's next
  /// edit of one became a modify/delete conflict). The next save finishes the checkout
  /// first; a file written since the kill is a local edit and is kept.
  private func assertACommitAfterAKillBetweenTheBranchMoveAndTheCheckoutDeletesNothing(
    diverged: Bool, writtenSince: String? = nil, file: StaticString = #filePath, line: UInt = #line
  ) async throws {
    let a = try fixture(diverged: diverged)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let killed = BundledLibGit2RepositoryDriver(branchMoveHook: { if $0 == .beforeCheckout { throw KilledAfterTheBranchMove() } })
    do {
      _ = try await killed.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
      XCTFail("the kill point did not run", file: file, line: line)
    } catch is KilledAfterTheBranchMove {}
    XCTAssertEqual(git(["status", "--porcelain", "--", "peer.md"], in: a), "D  peer.md", "the state a kill leaves", file: file, line: line)
    if let writtenSince { try write(writtenSince, "peer.md", in: a) }

    let vault = LibGit2VaultRepository(repoPath: a, repoId: "repo", deviceId: "dev", driver: driver)
    try await vault.commitLocalChanges(deviceId: "dev")
    let expected = writtenSince ?? "from the peer\n"
    XCTAssertEqual(read("peer.md", in: a), expected, file: file, line: line)
    XCTAssertEqual(git(["show", "main:peer.md"], in: a), expected.trimmingCharacters(in: .newlines), "the commit kept the peer's file", file: file, line: line)
    XCTAssertEqual(git(["status", "--porcelain", "--untracked-files=no"], in: a), "", file: file, line: line)
    XCTAssertFalse(FileManager.default.fileExists(atPath: a.appendingPathComponent(PendingCheckout.relativePath).path), file: file, line: line)
  }

  func testACommitAfterAKillBetweenAFastForwardAndItsCheckoutDeletesNothing() async throws {
    try await assertACommitAfterAKillBetweenTheBranchMoveAndTheCheckoutDeletesNothing(diverged: false)
  }

  func testACommitAfterAKillBetweenAMergeCommitAndItsCheckoutDeletesNothing() async throws {
    try await assertACommitAfterAKillBetweenTheBranchMoveAndTheCheckoutDeletesNothing(diverged: true)
  }

  func testAFileWrittenAfterTheKillIsALocalEditTheRecoveryKeeps() async throws {
    try await assertACommitAfterAKillBetweenTheBranchMoveAndTheCheckoutDeletesNothing(diverged: true, writtenSince: "mine, after the kill\n")
  }

  /// A writer outside the repo lock that moves main between the merge's plan and its ref
  /// move: the move is refused and nothing changes, so the outsider's commit is never
  /// orphaned and the merge never lands on a head it did not merge with.
  private func assertAMergeRefusesAMainThatMovedSincePlanned(diverged: Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let a = try fixture(diverged: diverged)
    defer { try? FileManager.default.removeItem(at: a.deletingLastPathComponent()) }
    let outsider = BundledLibGit2RepositoryDriver(branchMoveHook: { step in
      guard step == .beforeRefMove else { return }
      _ = runTestProcess(["git", "-c", "user.name=T", "-c", "user.email=t@poutine.app", "commit", "-q", "--allow-empty", "-m", "outside the lock"], in: a)
    })
    do {
      _ = try await outsider.merge(repoPath: a, branch: "imported", into: "main", conflictResolver: resolver, excluding: [])
      XCTFail("the merge moved a main that moved since it was planned", file: file, line: line)
    } catch LibGit2RepositoryError.branchMovedDuringSync(let branch) {
      XCTAssertEqual(branch, "main", file: file, line: line)
    }
    XCTAssertEqual(git(["log", "-1", "--format=%s", "main"], in: a), "outside the lock", "the outsider's commit is still main", file: file, line: line)
    XCTAssertNil(read("peer.md", in: a), "nothing was checked out", file: file, line: line)
    XCTAssertFalse(FileManager.default.fileExists(atPath: a.appendingPathComponent(PendingCheckout.relativePath).path), file: file, line: line)
  }

  func testAFastForwardRefusesAMainThatMovedSincePlanned() async throws {
    try await assertAMergeRefusesAMainThatMovedSincePlanned(diverged: false)
  }

  func testAMergeCommitRefusesAMainThatMovedSincePlanned() async throws {
    try await assertAMergeRefusesAMainThatMovedSincePlanned(diverged: true)
  }
}

/// Stats one file in a loop on its own thread until `finish`: how often, and how often it was
/// absent or of a size not in `sizes`.
private final class WholeFilePoll: Sendable {
  private let stop = Atomic<Bool>(false)
  private let reads = Atomic<Int>(0)
  private let torn = Atomic<Int>(0)
  private let done = DispatchSemaphore(value: 0)

  init(path: String, sizes: Set<Int>) {
    Thread.detachNewThread { [self] in
      while !stop.load(ordering: .relaxed) {
        let size = (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int
        reads.add(1, ordering: .relaxed)
        if !(size.map(sizes.contains) ?? false) { torn.add(1, ordering: .relaxed) }
      }
      done.signal()
    }
  }

  func finish() -> (reads: Int, torn: Int) {
    stop.store(true, ordering: .relaxed)
    done.wait()
    return (reads.load(ordering: .relaxed), torn.load(ordering: .relaxed))
  }
}
