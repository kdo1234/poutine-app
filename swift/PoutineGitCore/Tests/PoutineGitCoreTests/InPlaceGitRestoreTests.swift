import Clibgit2
import Foundation
#if os(Windows)
import WinSDK
#endif
@testable import PoutineGitCore
import PoutineGitRestoreApple
import XCTest

/// An in-place restore keeps the live worktree until the replacement `.git` is
/// in place and checkout has succeeded. Launch recovery checks that tree out
/// before a commit can record the cleared paths as deletions.
final class InPlaceGitRestoreTests: XCTestCase {
  private var scratch: URL!
  private let driver = BundledLibGit2RepositoryDriver()
  private let posixWalk = RestoreSymlinkWalk { root, parts in
    PosixRestoreSymlinkWalk.deletionFollowsSymlink(root: root, parts: parts)
  }

  override func setUpWithError() throws {
    scratch = FileManager.default.temporaryDirectory.appendingPathComponent("git-restore-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
  }

  override func tearDownWithError() throws {
    try? FileManager.default.removeItem(at: scratch)
  }

  func testSettlingForwardKeepsLiveFilesUntilCheckoutThenDropsOnlyThePreviousCommitsFiles() async throws {
    let vault = try await swapInBackupGit(untracked: true)

    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/backup.md").path))
    XCTAssertTrue(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))

    let settled = try await settle(vault)

    XCTAssertTrue(settled.restored)
    XCTAssertEqual(settled.setAside, [])
    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/live.md").path))
    // A file neither commit holds is never touched (the restore moved those aside first, SY3).
    XCTAssertEqual(try text("note/scratch.md", in: vault), "scratch\n")
    XCTAssertEqual(try text("README.md", in: vault), "stay\n")
    assertSettled(vault)
  }

  func testRecoveryAfterTheGitSwapSettlesForward() async throws {
    let vault = try await swapInBackupGit(untracked: true)

    let settled = try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)

    XCTAssertEqual(settled?.restored, true)
    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/live.md").path))
    XCTAssertEqual(try text("note/scratch.md", in: vault), "scratch\n")
    assertSettled(vault)
  }

  func testRecoveryPromotesAStagedGitDirBeforeSettling() async throws {
    let (vault, extract) = try await seedVaultAndBackup()
    try await writeMarker(vault: vault, extract: extract)
    let git = vault.appendingPathComponent(".git", isDirectory: true)
    try FileManager.default.moveItem(at: git, to: vault.appendingPathComponent(".git.restore-old", isDirectory: true))
    try FileManager.default.copyItem(at: extract.appendingPathComponent(".git", isDirectory: true), to: vault.appendingPathComponent(".git.restore-new", isDirectory: true))

    try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)

    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/live.md").path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: git.path))
    assertSettled(vault)
  }

  func testRecoveryRefusesAStagedGitDirHoldingASymlinkAndDoesNotPromoteIt() async throws {
    let (vault, extract) = try await seedVaultAndBackup()
    try await writeMarker(vault: vault, extract: extract)
    let git = vault.appendingPathComponent(".git", isDirectory: true)
    let staging = vault.appendingPathComponent(".git.restore-new", isDirectory: true)
    try FileManager.default.moveItem(at: git, to: vault.appendingPathComponent(".git.restore-old", isDirectory: true))
    try FileManager.default.copyItem(at: extract.appendingPathComponent(".git", isDirectory: true), to: staging)
    try FileManager.default.createSymbolicLink(at: staging.appendingPathComponent("hooks-link"), withDestinationURL: scratch)

    do {
      try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)
      XCTFail("a staged .git with a link must not be promoted")
    } catch {
      XCTAssertEqual(error as? UntrustedGitDirError, .notADirectory)
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: git.path))
  }

  func testRecoveryWithAMarkerItCannotReadChecksOutHeadAndKeepsUntrackedFiles() async throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let keep = vault.appendingPathComponent("note/keep.md")
    try await commitFile(repo: vault, relative: "note/keep.md", contents: "kept\n")
    try Data("scratch\n".utf8).write(to: vault.appendingPathComponent("note/scratch.md"))
    try "note/keep.md".write(to: vault.appendingPathComponent(".git.restore-checkout"), atomically: true, encoding: .utf8)
    try FileManager.default.removeItem(at: keep)

    try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)

    XCTAssertEqual(try text("note/keep.md", in: vault), "kept\n")
    XCTAssertEqual(try text("note/scratch.md", in: vault), "scratch\n")
    assertSettled(vault)
  }

  func testRecoveryLeavesADeletedFileAloneWhenNoRestoreIsInProgress() async throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let keep = vault.appendingPathComponent("note/keep.md")
    try await commitFile(repo: vault, relative: "note/keep.md", contents: "kept\n")
    try FileManager.default.createDirectory(at: vault.appendingPathComponent(".git.restore-old"), withIntermediateDirectories: true)
    try FileManager.default.removeItem(at: keep)

    let settled = try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)

    XCTAssertNil(settled)
    XCTAssertFalse(FileManager.default.fileExists(atPath: keep.path))
    assertSettled(vault)
  }

  /// A same-session undo (the branch moved back) settles back: a file the restore wrote is
  /// removed, a file someone put at a path the restore holds is moved aside, never overwritten,
  /// and the leftovers go back.
  func testSettlingBackRemovesTheRestoresFilesMovesAPutFileAsideAndPutsLeftoversBack() async throws {
    let (vault, backup) = try await seedVaultAndBackup()
    try await commitFile(repo: backup, relative: "note/new.md", contents: "backup new\n")
    let restore = try await driver.commitRestoreForward(repoPath: vault, backupGitDir: backup.appendingPathComponent(".git"), branch: "main")
    let folder = "\(RestoreContract.leftoversFolder)/test"
    try FileManager.default.createDirectory(at: vault.appendingPathComponent(folder), withIntermediateDirectories: true)
    try Data("scratch\n".utf8).write(to: vault.appendingPathComponent("\(folder)/scratch.md"))
    try InPlaceGitRestore.writeMarker(vaultRoot: vault, RestoreMarker(
      target: restore.commit, previousHead: restore.parent, leftovers: .init(folder: folder, paths: ["scratch.md"])
    ))
    try await driver.moveRestoreRef(repoPath: vault, branch: "main", from: restore.parent, to: restore.commit)
    // A checkout that died partway, then a file written at a path the restore holds.
    try Data("backup\n".utf8).write(to: vault.appendingPathComponent("note/backup.md"))
    try Data("mine\n".utf8).write(to: vault.appendingPathComponent("note/new.md"))
    try await driver.moveRestoreRef(repoPath: vault, branch: "main", from: restore.commit, to: restore.parent)

    let settled = try await settle(vault)

    XCTAssertFalse(settled.restored)
    XCTAssertEqual(settled.setAside, ["note/new.md"])
    XCTAssertEqual(settled.stranded, ["note/new.md"])
    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/backup.md").path))
    XCTAssertEqual(try text("\(folder)/note/new.md", in: vault), "mine\n")
    XCTAssertEqual(try text("scratch.md", in: vault), "scratch\n")
    assertSettled(vault)
  }

  /// A leftovers folder the marker names outside the leftovers folder is never read from.
  func testSettlingBackIgnoresALeftoversFolderOutsideTheVault() async throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let outside = scratch.appendingPathComponent("outside.txt")
    try await commitFile(repo: vault, relative: "note/keep.md", contents: "kept\n")
    try Data("stay\n".utf8).write(to: outside)
    let head = try await driver.headCommit(repoPath: vault)
    for folder in ["..", "../outside", RestoreContract.leftoversFolder + "/../.."] {
      try InPlaceGitRestore.writeMarker(vaultRoot: vault, RestoreMarker(
        target: String(repeating: "0", count: 40), previousHead: head, leftovers: .init(folder: folder, paths: ["outside.txt"])
      ))
      _ = try await settle(vault)
    }

    XCTAssertEqual(try String(contentsOf: outside, encoding: .utf8), "stay\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("outside.txt").path))
    XCTAssertEqual(try text("note/keep.md", in: vault), "kept\n")
  }

  func testASymlinkInTheBackupGitIsRefusedBeforeTheSwap() async throws {
    let (vault, extract) = try await seedVaultAndBackup()
    let hookdir = extract.appendingPathComponent("hookdir", isDirectory: true)
    try FileManager.default.createDirectory(at: hookdir, withIntermediateDirectories: true)
    try Data("keep".utf8).write(to: hookdir.appendingPathComponent("run"))
    let hooks = extract.appendingPathComponent(".git/hooks")
    try FileManager.default.removeItem(at: hooks)
    try FileManager.default.createSymbolicLink(atPath: hooks.path, withDestinationPath: "../hookdir")
    let before = try await driver.headCommit(repoPath: vault)

    XCTAssertThrowsError(try InPlaceGitRestore.replaceGitDirectory(vaultRoot: vault, sourceGitDir: extract.appendingPathComponent(".git", isDirectory: true))) {
      XCTAssertEqual($0 as? UntrustedGitDirError, .notADirectory)
    }

    let after = try await driver.headCommit(repoPath: vault)
    XCTAssertEqual(after, before)
    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent(".git.restore-new").path))
    XCTAssertEqual(try String(contentsOf: hookdir.appendingPathComponent("run"), encoding: .utf8), "keep")
  }

  /// The fresh restore's undo: the vault's own `.git` goes back, the restore's waits beside it,
  /// and settling back removes nothing of the vault's.
  func testSwapBackThenSettlingLeavesTheVaultAsItWas() async throws {
    let vault = try await swapInBackupGit(untracked: true)

    try InPlaceGitRestore.swapBack(vaultRoot: vault)
    let settled = try await settle(vault)

    XCTAssertFalse(settled.restored)
    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/backup.md").path))
    XCTAssertEqual(try text("note/scratch.md", in: vault), "scratch\n")
    assertSettled(vault)
  }

  func testSettlingFailureLeavesLiveFilesAndTheMarker() async throws {
    let vault = try await swapInBackupGit(untracked: false)
    try FileManager.default.removeItem(at: vault.appendingPathComponent(".git/HEAD"))

    do {
      _ = try await settle(vault)
      XCTFail("expected settling with a git dir without HEAD to fail")
    } catch {}

    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertTrue(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
    XCTAssertTrue(FileManager.default.fileExists(atPath: vault.appendingPathComponent(".git.restore-old").path))
  }

  /// A file only the previous commit holds that can't be removed fails the settle and keeps the
  /// marker, so the vault is never reported restored with an old file left in it.
  func testAFileThatCannotBeRemovedFailsTheSettleAndKeepsTheMarker() async throws {
    let (vault, extract) = try await seedVaultAndBackup()
    try await commitFile(repo: vault, relative: "gone/old.md", contents: "old\n")
    try await swapGit(vault: vault, extract: extract)
    let unlock = try makeUnremovable(vault.appendingPathComponent("gone/old.md"))
    defer { unlock() }

    do {
      _ = try await settle(vault)
      XCTFail("expected a settle that can't remove gone/old.md to fail")
    } catch {}

    XCTAssertTrue(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
    XCTAssertEqual(try text("gone/old.md", in: vault), "old\n")
    unlock()
    let settled = try await settle(vault)
    XCTAssertTrue(settled.restored)
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("gone/old.md").path))
    assertSettled(vault)
  }

  /// A backup HEAD that replaces `notes/` with a symlink is refused before anything moves. The
  /// file the link would have pointed at stays, and the live `notes/diary.md` is still the vault's.
  func testSettlingToASymlinkThatReplacesNotesLeavesTheOutsideFile() async throws {
    let (vault, extract, outside, outsideDiary) = try await notesDiaryBesideOutsideFile()
    try await commitFile(repo: extract, relative: "README.md", contents: "backup\n")
    let notes = extract.appendingPathComponent("notes")
    try FileManager.default.createSymbolicLink(atPath: notes.path, withDestinationPath: outside.path)
    try await driver.stageAllVaultFiles(repoPath: extract, excluding: [])
    let committed = try await driver.commit(
      repoPath: extract,
      message: "link",
      identity: GitCommitIdentity(name: "Poutine", email: "poutine@local"),
      branch: "main"
    )
    XCTAssertNotNil(committed)
    try await swapGit(vault: vault, extract: extract)

    do {
      _ = try await settle(vault)
      XCTFail("expected a backup symlink to be refused")
    } catch {
      XCTAssertEqual(
        error as? LibGit2RepositoryError,
        .operationFailed("This backup contains a symbolic link (notes) and can't be restored.")
      )
    }

    XCTAssertEqual(try String(contentsOf: outsideDiary, encoding: .utf8), "secret\n")
    XCTAssertEqual(try text("notes/diary.md", in: vault), "live\n")
    let notesInVault = try vault.appendingPathComponent("notes").resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey])
    XCTAssertNotEqual(notesInVault.isSymbolicLink, true)
    XCTAssertEqual(notesInVault.isDirectory, true)
    XCTAssertTrue(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
  }

  /// A gitlink in HEAD is the same refusal. Nothing moves, so the live file stays.
  func testSettlingToAGitlinkLeavesTheLiveFile() async throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let extract = scratch.appendingPathComponent("extract", isDirectory: true)
    try await commitFile(repo: vault, relative: "notes/diary.md", contents: "live\n")
    try await commitFile(repo: extract, relative: "README.md", contents: "backup\n")
    try await commitGitlink(repo: extract, relative: "modules")
    try await swapGit(vault: vault, extract: extract)

    do {
      _ = try await settle(vault)
      XCTFail("expected a backup gitlink to be refused")
    } catch {
      XCTAssertEqual(
        error as? LibGit2RepositoryError,
        .operationFailed("This backup contains a submodule (modules) and can't be restored.")
      )
    }

    XCTAssertEqual(try text("notes/diary.md", in: vault), "live\n")
  }

  /// A worktree symlink that replaced `notes/` is in the way: it moves aside as a link, and
  /// nothing is removed through it.
  func testAWorktreeSymlinkInPlaceOfAFolderMovesAsideAndTheOutsideFileStays() async throws {
    let (vault, extract, outside, outsideDiary) = try await notesDiaryBesideOutsideFile()
    try await commitFile(repo: vault, relative: "note/live.md", contents: "live\n")
    try await commitFile(repo: extract, relative: "note/backup.md", contents: "backup\n")
    try await swapGit(vault: vault, extract: extract)
    let notes = vault.appendingPathComponent("notes")
    try FileManager.default.removeItem(at: notes)
    try FileManager.default.createSymbolicLink(atPath: notes.path, withDestinationPath: outside.path)

    let settled = try await settle(vault)

    XCTAssertEqual(settled.setAside, ["notes"])
    XCTAssertEqual(try String(contentsOf: outsideDiary, encoding: .utf8), "secret\n")
    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/live.md").path))
    let moved = try XCTUnwrap(settled.folder).appendingPathComponent("notes")
    XCTAssertEqual(try moved.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink, true)
  }

  /// The posix walk and the Foundation walk agree on a real tree: an intermediate
  /// symlink is a follow, the link being deleted is not, and a real directory is not.
  func testSymlinkWalksRefuseAnIntermediateLinkAndAllowTheLinkItself() throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let outside = scratch.appendingPathComponent("outside", isDirectory: true)
    let outsideDiary = outside.appendingPathComponent("diary.md")
    try FileManager.default.createDirectory(at: vault.appendingPathComponent("real", isDirectory: true), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    try Data("secret\n".utf8).write(to: outsideDiary)
    try Data("inside\n".utf8).write(to: vault.appendingPathComponent("real/file.md"))
    try FileManager.default.createSymbolicLink(atPath: vault.appendingPathComponent("notes").path, withDestinationPath: outside.path)
    try FileManager.default.createSymbolicLink(atPath: vault.appendingPathComponent("link.md").path, withDestinationPath: outsideDiary.path)

    let root = vault.path
    for walk in [posixWalk.deletionFollowsSymlink, RestoreSymlinkWalk.portable.deletionFollowsSymlink] {
      XCTAssertTrue(walk(root, ["notes", "diary.md"]))
      XCTAssertFalse(walk(root, ["link.md"]))
      XCTAssertFalse(walk(root, ["real", "file.md"]))
      XCTAssertFalse(walk(root, ["missing.md"]))
    }
    XCTAssertTrue(PosixRestoreSymlinkWalk.deletionFollowsSymlink(root: vault.appendingPathComponent("notes").path, parts: ["diary.md"]))
    XCTAssertEqual(try String(contentsOf: outsideDiary, encoding: .utf8), "secret\n")
  }

  /// A walk that reports every path as a follow leaves the file settling did not remove.
  func testAWalkThatReportsEveryPathAsAFollowLeavesTheOmittedFile() async throws {
    let vault = try await swapInBackupGit(untracked: false)
    _ = try await settle(vault, walk: RestoreSymlinkWalk { _, _ in true })
    XCTAssertEqual(try text("note/live.md", in: vault), "live\n")
    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
  }

  /// A symlink at a path the restore holds moves aside as the link; its target is not written.
  func testASymlinkAtARestoredPathMovesAsideAndItsTargetStays() async throws {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let extract = scratch.appendingPathComponent("extract", isDirectory: true)
    let outside = scratch.appendingPathComponent("outside.txt")
    try Data("secret\n".utf8).write(to: outside)
    try await commitFile(repo: vault, relative: "README.md", contents: "live\n")
    try await commitFile(repo: extract, relative: "link.md", contents: "backup\n")
    let link = vault.appendingPathComponent("link.md")
    try FileManager.default.createSymbolicLink(atPath: link.path, withDestinationPath: outside.path)
    try await swapGit(vault: vault, extract: extract)

    let settled = try await settle(vault)

    XCTAssertEqual(settled.setAside, ["link.md"])
    XCTAssertEqual(try String(contentsOf: outside, encoding: .utf8), "secret\n")
    XCTAssertEqual(try text("link.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("README.md").path))
  }

  /// SY6: the forward restore commit has the vault's head as parent and the trailer naming the
  /// backup commit, and moves nothing; a process killed after its branch moved leaves the marker,
  /// launch recovery settles forward and a local edit the checkout would overwrite moves aside.
  func testForwardRestoreCommitsTheBackupTreeOnTheVaultsHeadAndRecoverySettlesAKilledOne() async throws {
    let (vault, backup) = try await seedVaultAndBackup()
    let backupHead = try await driver.headCommit(repoPath: backup)
    let liveCommit = try await driver.headCommit(repoPath: vault)
    let liveHead = try XCTUnwrap(liveCommit)

    let restore = try await driver.commitRestoreForward(repoPath: vault, backupGitDir: backup.appendingPathComponent(".git"), branch: "main")

    XCTAssertEqual(restore.parent, liveHead)
    let unmoved = try await driver.headCommit(repoPath: vault)
    XCTAssertEqual(unmoved, liveHead)
    try InPlaceGitRestore.writeMarker(vaultRoot: vault, RestoreMarker(target: restore.commit, previousHead: restore.parent, leftovers: nil))
    try await driver.moveRestoreRef(repoPath: vault, branch: "main", from: liveHead, to: restore.commit)
    try Data("edited\n".utf8).write(to: vault.appendingPathComponent("note/live.md"))
    XCTAssertTrue(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))

    let settled = try await InPlaceGitRestore.recover(vaultRoot: vault, mover: mover(vault), driver: driver)

    XCTAssertEqual(settled?.restored, true)
    XCTAssertEqual(settled?.setAside, ["note/live.md"])
    XCTAssertEqual(try text("note/backup.md", in: vault), "backup\n")
    XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/live.md").path))
    XCTAssertEqual(try String(contentsOf: try XCTUnwrap(settled?.folder).appendingPathComponent("note/live.md"), encoding: .utf8), "edited\n")
    assertSettled(vault)
    let added = try await driver.revList(repoPath: vault, from: liveHead, to: restore.commit)
    XCTAssertEqual(added, [restore.commit])
    let message = try commitMessage(repo: vault, commit: restore.commit)
    XCTAssertTrue(message.hasPrefix(RestoreContract.inPlaceCommitSubjectPrefix), message)
    XCTAssertTrue(message.hasSuffix("\n\n\(RestoreContract.inPlaceCommitTrailer): \(try XCTUnwrap(backupHead))\n"), message)
  }

  func testMovingTheRestoreRefRefusesABranchSomethingElseMoved() async throws {
    let (vault, backup) = try await seedVaultAndBackup()
    let restore = try await driver.commitRestoreForward(repoPath: vault, backupGitDir: backup.appendingPathComponent(".git"), branch: "main")

    do {
      try await driver.moveRestoreRef(repoPath: vault, branch: "main", from: restore.commit, to: restore.parent)
      XCTFail("expected a moved branch to be refused")
    } catch {
      XCTAssertEqual(error as? LibGit2RepositoryError, .branchMovedDuringSync("main"))
    }
    let head = try await driver.headCommit(repoPath: vault)
    XCTAssertEqual(head, restore.parent)
  }

  private func seedVaultAndBackup() async throws -> (vault: URL, backup: URL) {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let backup = scratch.appendingPathComponent("extract", isDirectory: true)
    try await commitFile(repo: vault, relative: "note/live.md", contents: "live\n")
    try await commitFile(repo: backup, relative: "note/backup.md", contents: "backup\n")
    return (vault, backup)
  }

  /// Seeds a live vault and a backup extract, writes the marker, and swaps `.git`.
  private func swapInBackupGit(untracked: Bool) async throws -> URL {
    let (vault, extract) = try await seedVaultAndBackup()
    if untracked {
      try Data("scratch\n".utf8).write(to: vault.appendingPathComponent("note/scratch.md"))
      try Data("stay\n".utf8).write(to: vault.appendingPathComponent("README.md"))
    }
    try await swapGit(vault: vault, extract: extract)
    return vault
  }

  private func writeMarker(vault: URL, extract: URL) async throws {
    let target = try await driver.headCommit(repoPath: extract)
    let previous = try await driver.headCommit(repoPath: vault)
    try InPlaceGitRestore.writeMarker(vaultRoot: vault, RestoreMarker(target: try XCTUnwrap(target), previousHead: previous, leftovers: nil))
  }

  private func swapGit(vault: URL, extract: URL) async throws {
    try await writeMarker(vault: vault, extract: extract)
    try InPlaceGitRestore.replaceGitDirectory(vaultRoot: vault, sourceGitDir: extract.appendingPathComponent(".git", isDirectory: true))
  }

  private func settle(_ vault: URL, walk: RestoreSymlinkWalk? = nil) async throws -> SettledRestore {
    try await InPlaceGitRestore.settle(vaultRoot: vault, mover: mover(vault), driver: driver, symlinkWalk: walk ?? posixWalk)
  }

  /// Moves into `<leftoversFolder>/test` (or the folder named) and back, never over a file.
  private func mover(_ vault: URL) -> RestoreLeftoverMover {
    RestoreLeftoverMover(
      moveAside: { paths, folder in
        let target = folder ?? vault.appendingPathComponent("\(RestoreContract.leftoversFolder)/test", isDirectory: true)
        for path in paths {
          let destination = target.appendingPathComponent(path)
          try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
          try FileManager.default.moveItem(at: vault.appendingPathComponent(path), to: destination)
        }
        return target
      },
      putBack: { paths, folder in
        paths.filter { (try? FileManager.default.moveItem(at: folder.appendingPathComponent($0), to: vault.appendingPathComponent($0))) == nil }
      }
    )
  }

  private func assertSettled(_ vault: URL, file: StaticString = #filePath, line: UInt = #line) {
    for name in [".git.restore-checkout", ".git.restore-old", ".git.restore-new"] {
      XCTAssertFalse(FileManager.default.fileExists(atPath: vault.appendingPathComponent(name).path), name, file: file, line: line)
    }
  }

  /// Live `notes/diary.md` plus an outside diary the restore must not remove.
  private func notesDiaryBesideOutsideFile() async throws -> (vault: URL, extract: URL, outside: URL, outsideDiary: URL) {
    let vault = scratch.appendingPathComponent("vault", isDirectory: true)
    let extract = scratch.appendingPathComponent("extract", isDirectory: true)
    let outside = scratch.appendingPathComponent("outside", isDirectory: true)
    let outsideDiary = outside.appendingPathComponent("diary.md")
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    try Data("secret\n".utf8).write(to: outsideDiary)
    try await commitFile(repo: vault, relative: "notes/diary.md", contents: "live\n")
    return (vault, extract, outside, outsideDiary)
  }

  private func commitMessage(repo: URL, commit: String) throws -> String {
    var repoPtr: OpaquePointer?
    XCTAssertEqual(git_repository_open(&repoPtr, repo.path), 0)
    defer { git_repository_free(repoPtr) }
    var oid = git_oid()
    XCTAssertEqual(git_oid_fromstr(&oid, commit), 0)
    var commitPtr: OpaquePointer?
    XCTAssertEqual(git_commit_lookup(&commitPtr, repoPtr, &oid), 0)
    defer { git_commit_free(commitPtr) }
    return String(cString: try XCTUnwrap(git_commit_message(commitPtr)))
  }

  private func text(_ relative: String, in root: URL) throws -> String {
    try String(contentsOf: root.appendingPathComponent(relative), encoding: .utf8)
  }

  private func commitFile(repo: URL, relative: String, contents: String) async throws {
    let file = repo.appendingPathComponent(relative)
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(contents.utf8).write(to: file)
    try await driver.ensureRepository(at: repo, mainBranch: "main", deviceBranch: "main")
    try await driver.stageAllVaultFiles(repoPath: repo, excluding: [])
    _ = try await driver.commit(
      repoPath: repo,
      message: "seed",
      identity: GitCommitIdentity(name: "Poutine", email: "poutine@local"),
      branch: "main"
    )
  }

  /// Records `relative` as a gitlink (mode 160000) on top of the current index and commits it.
  private func commitGitlink(repo: URL, relative: String) async throws {
    try writeGitlink(repo: repo, relative: relative)
    let committed = try await driver.commit(
      repoPath: repo,
      message: "gitlink",
      identity: GitCommitIdentity(name: "Poutine", email: "poutine@local"),
      branch: "main"
    )
    XCTAssertNotNil(committed)
  }

  private func writeGitlink(repo: URL, relative: String) throws {
    try requireSafeIndexPath(relative)
    LibGit2Runtime.initialize()
    var repoPtr: OpaquePointer?
    XCTAssertEqual(git_repository_open(&repoPtr, repo.path), 0)
    let gitRepo = try XCTUnwrap(repoPtr)
    defer { git_repository_free(gitRepo) }
    var head = git_oid()
    XCTAssertEqual(git_reference_name_to_id(&head, gitRepo, "HEAD"), 0)
    var index: OpaquePointer?
    XCTAssertEqual(git_repository_index(&index, gitRepo), 0)
    let indexPtr = try XCTUnwrap(index)
    defer { git_index_free(indexPtr) }
    let code = relative.withCString { cPath -> Int32 in
      var entry = git_index_entry()
      entry.mode = UInt32(GIT_FILEMODE_COMMIT.rawValue)
      entry.id = head
      entry.path = cPath
      return git_index_add(indexPtr, &entry)
    }
    XCTAssertEqual(code, 0)
    XCTAssertEqual(git_index_write(indexPtr), 0)
  }
}

/// Makes removing `file` fail until the answered closure runs (running it again does nothing): a folder
/// without write permission, or on Windows, which ignores that, a handle that does not share deletion.
private func makeUnremovable(_ file: URL) throws -> () -> Void {
  #if os(Windows)
  let handle = file.path.withCString(encodedAs: UTF16.self) {
    CreateFileW($0, DWORD(GENERIC_READ), DWORD(FILE_SHARE_READ), nil, DWORD(OPEN_EXISTING), DWORD(FILE_ATTRIBUTE_NORMAL), nil)
  }
  guard let handle, handle != INVALID_HANDLE_VALUE else { throw CocoaError(.fileReadUnknown) }
  var open = true
  return {
    if open { _ = CloseHandle(handle) }
    open = false
  }
  #else
  let folder = file.deletingLastPathComponent().path
  try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder)
  return { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder) } // best-effort: the test's cleanup
  #endif
}
