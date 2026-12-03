import XCTest
import PoutineSyncTestSupport
import PoutineSyncCore
@testable import PoutineGitCore

/// Regression coverage for the LAN-sync data bugs:
///  - a fresh/empty device pulls ALL files from an established peer (first sync),
///  - a merge NEVER silently wipes the vault when an incomplete-tree peer committed mass
///    deletions (the destructive-merge data loss),
///  - small deletions still propagate normally,
///  - and the canonical `.gitignore` content is exactly what both platforms must write.
/// Uses the real libgit2 driver + the real bundle→import→merge flow (the production path).
final class SyncMergeSafetyTests: XCTestCase {
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()
  private let resolver = DefaultPoutineGitConflictResolver()
  private let excl = PoutineGitExclusions.defaultExcludedPaths

  private func tempRepo() throws -> URL {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("poutine-merge-safety-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    return root
  }

  private func notePath(_ repo: URL, _ i: Int) -> URL {
    repo.appendingPathComponent("notes/\(String(format: "n%02d.md", i))")
  }

  /// Long enough that a one-line edit stays similar: only exact-match rename detection
  /// tells an edited-and-moved file from a pure move.
  private func noteText(_ i: Int) -> String {
    "# note \(i)\n" + (0..<40).map { "line \($0) of a note body that stays the same\n" }.joined()
  }

  private func writeNotes(_ repo: URL, count: Int) throws {
    try FileManager.default.createDirectory(at: repo.appendingPathComponent("notes"), withIntermediateDirectories: true)
    for i in 0..<count { try noteText(i).write(to: notePath(repo, i), atomically: true, encoding: .utf8) }
  }

  private struct SyncedRepos {
    let a: URL
    let b: URL
    let bundles: URL

    func cleanup() {
      try? FileManager.default.removeItem(at: a)
      try? FileManager.default.removeItem(at: b)
      try? FileManager.default.removeItem(at: bundles)
    }
  }

  private func firstSyncedRepos(noteCount: Int = 30) async throws -> SyncedRepos {
    let a = try tempRepo()
    let b = try tempRepo()
    let bundles = try tempRepo()
    try await driver.ensureRepository(at: a, mainBranch: "main", deviceBranch: "main")
    try await driver.ensureRepository(at: b, mainBranch: "main", deviceBranch: "main")

    try writeNotes(a, count: noteCount)
    try await driver.stageAllVaultFiles(repoPath: a, excluding: excl)
    let c1opt = try await driver.commit(repoPath: a, message: "\(noteCount) notes", identity: identity, branch: "main")
    let c1 = try XCTUnwrap(c1opt)

    let aToB = bundles.appendingPathComponent("a-to-b.bundle")
    try await driver.createBundle(repoPath: a, baseCommit: nil, headCommit: c1, branch: "main", destination: aToB)
    let impA = try await driver.importBundle(aToB, repoPath: b, remoteDeviceId: "A", branch: "main")
    _ = try await driver.merge(repoPath: b, branch: impA.branch, into: "main", conflictResolver: resolver, excluding: excl)
    return SyncedRepos(a: a, b: b, bundles: bundles)
  }

  func testCanonicalGitignoreKeepsNestedUserFolders() throws {
    // The same bytes electron/workspaceGit.ts writes. Directory roots are anchored, and
    // character classes match either case with core.ignorecase on or off. git add -A
    // stages a nested user folder and skips the vault-root directory.
    let kept = ["note/logs/standup.md", "project/cache/plan.md", "source/tmp/report.pdf", "person/usage/x.md"]
    let notIgnored = kept + ["note/Logs/standup.md"]
    // An evicted iCloud file's placeholder (`.<name>.icloud`) is never staged, at any depth.
    let placeholders = ["note/.Draft.md.icloud", ".session.md.ICLOUD"]
    let ignored = ["logs/x", "cache/y", "Logs/y", "note/draft.local-backup"] + placeholders
    for ignoreCase in ["false", "true"] {
      let repo = try tempRepo().appendingPathComponent("case-\(ignoreCase)")
      try FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
      try runGit(["init", "-q", "-b", "main"], in: repo)
      try runGit(["config", "core.ignorecase", ignoreCase], in: repo)
      try Data(VaultGitignore.canonicalContent.utf8).write(to: repo.appendingPathComponent(".gitignore"))
      for path in kept + ["logs/x", "cache/y", "note/draft.local-backup"] + placeholders {
        let url = repo.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("x\n".utf8).write(to: url)
      }
      let checked = try gitOutput(["check-ignore", "-v", "--no-index", "--"] + notIgnored + ignored, in: repo)
      let ignoredPaths = Set(checked.split(separator: "\n").compactMap { $0.split(separator: "\t").last.map(String.init) })
      XCTAssertEqual(ignoredPaths, Set(ignored), "core.ignorecase \(ignoreCase): \(checked)")
      try runGit(["add", "-A"], in: repo)
      let staged = try gitOutput(["diff", "--cached", "--name-only"], in: repo)
      XCTAssertEqual(Set(staged.split(separator: "\n").map(String.init).filter { !$0.isEmpty }), Set(kept + [".gitignore"]), "core.ignorecase \(ignoreCase)")
    }
    XCTAssertTrue(VaultGitignore.canonicalLines.contains("/[Ll][Oo][Gg][Ss]/"))
    XCTAssertFalse(VaultGitignore.canonicalLines.contains("logs/"))
  }

  private func runGit(_ args: [String], in directory: URL) throws {
    let status = try gitProcess(args, in: directory).terminationStatus
    XCTAssertEqual(status, 0, "git \(args.joined(separator: " "))")
  }

  private func gitOutput(_ args: [String], in directory: URL) throws -> String {
    let process = try gitProcess(args, in: directory, capture: true)
    let data = (process.standardOutput as? Pipe)?.fileHandleForReading.readDataToEndOfFile() ?? Data()
    return String(data: data, encoding: .utf8) ?? ""
  }

  private func gitProcess(_ args: [String], in directory: URL, capture: Bool = false) throws -> Process {
    let process = Process()
    let processProgram = testProgram("git", ["-C", directory.path] + args)
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    var environment = ProcessInfo.processInfo.environment
    for key in environment.keys where key.hasPrefix("GIT_") { environment.removeValue(forKey: key) }
    environment["GIT_CONFIG_GLOBAL"] = "/dev/null"
    environment["GIT_CONFIG_NOSYSTEM"] = "1"
    process.environment = environment
    if capture { process.standardOutput = Pipe() }
    else { process.standardOutput = FileHandle.nullDevice }
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    return process
  }

  /// Commits B's working tree and merges B's new commits into A (bundle → import → merge).
  private func commitBAndMergeIntoA(_ repos: SyncedRepos, message: String) async throws {
    let bHeadRefs = try await driver.refs(repoPath: repos.b, names: ["main"])
    let bHead = try XCTUnwrap(bHeadRefs["main"])
    try await driver.stageAllVaultFiles(repoPath: repos.b, excluding: excl)
    let committed = try await driver.commit(repoPath: repos.b, message: message, identity: identity, branch: "main")
    let c2 = try XCTUnwrap(committed)
    let bToA = repos.bundles.appendingPathComponent("b-to-a-\(UUID().uuidString).bundle")
    try await driver.createBundle(repoPath: repos.b, baseCommit: bHead, headCommit: c2, branch: "main", destination: bToA)
    let impB = try await driver.importBundle(bToA, repoPath: repos.a, remoteDeviceId: "B", branch: "main")
    _ = try await driver.merge(repoPath: repos.a, branch: impB.branch, into: "main", conflictResolver: resolver, excluding: excl)
  }

  private func movedNotePath(_ repo: URL, _ i: Int) -> URL {
    repo.appendingPathComponent("notes/archive/\(String(format: "n%02d.md", i))")
  }

  private func moveNotesToArchive(_ repo: URL, _ range: Range<Int>, edit: Bool = false) throws {
    try FileManager.default.createDirectory(at: repo.appendingPathComponent("notes/archive"), withIntermediateDirectories: true)
    for i in range {
      try FileManager.default.moveItem(at: notePath(repo, i), to: movedNotePath(repo, i))
      if edit { try (noteText(i) + "one edited line\n").write(to: movedNotePath(repo, i), atomically: true, encoding: .utf8) }
    }
  }

  private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

  /// First sync transfers everything to an empty device; then an incomplete-tree peer that
  /// deleted almost everything has its deletions HELD: A keeps every file, applies B's other
  /// changes, and records one hold for B (Y2).
  func testMassDeletionIsHeldAndTheOtherChangesStillApply() async throws {
    let repos = try await firstSyncedRepos()
    defer { repos.cleanup() }
    for i in 0..<30 {
      XCTAssertTrue(exists(notePath(repos.b, i)), "first sync should deliver note \(i) to B")
    }
    for i in 1..<30 { try FileManager.default.removeItem(at: notePath(repos.b, i)) }
    try "# note 0 edited on B".write(to: notePath(repos.b, 0), atomically: true, encoding: .utf8)
    try "# new on B".write(to: repos.b.appendingPathComponent("notes/new.md"), atomically: true, encoding: .utf8)
    try await commitBAndMergeIntoA(repos, message: "deleted 29")

    for i in 1..<30 {
      XCTAssertTrue(exists(notePath(repos.a, i)), "A note \(i) must survive a held mass deletion")
    }
    XCTAssertEqual(try String(contentsOf: notePath(repos.a, 0), encoding: .utf8), "# note 0 edited on B")
    XCTAssertTrue(exists(repos.a.appendingPathComponent("notes/new.md")), "B's add still applies")
    let holds = try HeldDeletions.list(repoPath: repos.a)
    XCTAssertEqual(holds.map(\.device), ["B"])
    XCTAssertEqual(Set(holds[0].files.keys), Set((1..<30).map { "notes/\(String(format: "n%02d.md", $0))" }))
    XCTAssertEqual(holds[0].vaultFileCount, 30)
    // The merge recorded B as a parent: A's tree keeps the files and nothing is left to commit.
    XCTAssertEqual(try gitOutput(["status", "--porcelain", "--", "notes"], in: repos.a), "")
  }

  /// "Apply deletions" removes the held files that are unchanged since the hold; a file
  /// edited since stays. "Keep mine" drops the hold and keeps every file.
  func testConfirmedDeletionAppliesAndKeepMineKeeps() async throws {
    for decision in [HeldDeletionDecision.apply, .keep] {
      let repos = try await firstSyncedRepos()
      defer { repos.cleanup() }
      for i in 1..<30 { try FileManager.default.removeItem(at: notePath(repos.b, i)) }
      try await commitBAndMergeIntoA(repos, message: "deleted 29")
      try "# edited after the hold".write(to: notePath(repos.a, 5), atomically: true, encoding: .utf8)
      let removed = try HeldDeletions.resolve(id: "B", decision: decision, repoPath: repos.a)
      XCTAssertEqual(try HeldDeletions.list(repoPath: repos.a), [], "\(decision)")
      XCTAssertTrue(exists(notePath(repos.a, 5)), "an edited held file stays (\(decision))")
      XCTAssertTrue(exists(notePath(repos.a, 0)))
      for i in 1..<30 where i != 5 {
        XCTAssertEqual(exists(notePath(repos.a, i)), decision == .keep, "note \(i) (\(decision))")
      }
      XCTAssertEqual(removed.count, decision == .apply ? 28 : 0)
    }
  }

  /// Z8: moving the whole vault into a folder is not a deletion: nothing is held and the
  /// move applies. Deleting the moved files in the next round still counts.
  func testMovedFolderIsNotADeletionButMoveThenDeleteAcrossTwoRoundsCounts() async throws {
    let repos = try await firstSyncedRepos()
    defer { repos.cleanup() }
    try moveNotesToArchive(repos.b, 0..<30)
    try await commitBAndMergeIntoA(repos, message: "moved")
    XCTAssertEqual(try HeldDeletions.list(repoPath: repos.a), [])
    for i in 0..<30 {
      XCTAssertFalse(exists(notePath(repos.a, i)))
      XCTAssertTrue(exists(movedNotePath(repos.a, i)))
    }
    for i in 0..<30 { try FileManager.default.removeItem(at: movedNotePath(repos.b, i)) }
    try await commitBAndMergeIntoA(repos, message: "deleted the moved notes")
    XCTAssertEqual(try HeldDeletions.list(repoPath: repos.a).first?.files.count, 30)
    for i in 0..<30 { XCTAssertTrue(exists(movedNotePath(repos.a, i)), "held moved note \(i)") }
  }

  /// P3: only exact-content renames pair up, so an edited-and-moved file still counts as a deletion.
  func testEditedAndMovedFileStillCountsAsDeletion() async throws {
    let repos = try await firstSyncedRepos()
    defer { repos.cleanup() }
    try moveNotesToArchive(repos.b, 0..<30, edit: true)
    try await commitBAndMergeIntoA(repos, message: "moved and edited")
    XCTAssertEqual(try HeldDeletions.list(repoPath: repos.a).first?.files.count, 30)
    for i in 0..<30 {
      XCTAssertTrue(exists(notePath(repos.a, i)), "held old path \(i)")
      XCTAssertTrue(exists(movedNotePath(repos.a, i)), "the moved copy \(i) still applies")
    }
  }

  /// A normal small deletion still propagates (the guard only fires on a near-total wipe).
  func testSmallDeletionStillApplies() async throws {
    let repos = try await firstSyncedRepos()
    defer { repos.cleanup() }
    let a = repos.a
    let b = repos.b
    let bundles = repos.bundles

    let bHeadRefs = try await driver.refs(repoPath: b, names: ["main"])
    let bHead = try XCTUnwrap(bHeadRefs["main"])
    try FileManager.default.removeItem(at: notePath(b, 0))
    try FileManager.default.removeItem(at: notePath(b, 1))
    try await driver.stageAllVaultFiles(repoPath: b, excluding: excl)
    let c2opt = try await driver.commit(repoPath: b, message: "deleted 2", identity: identity, branch: "main")
    let c2 = try XCTUnwrap(c2opt)
    let bToA = bundles.appendingPathComponent("b-to-a.bundle")
    try await driver.createBundle(repoPath: b, baseCommit: bHead, headCommit: c2, branch: "main", destination: bToA)
    let impB = try await driver.importBundle(bToA, repoPath: a, remoteDeviceId: "B", branch: "main")
    _ = try await driver.merge(repoPath: a, branch: impB.branch, into: "main", conflictResolver: resolver, excluding: excl)

    // The 2 deletions applied; the rest remain.
    XCTAssertFalse(FileManager.default.fileExists(atPath: notePath(a, 0).path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: notePath(a, 1).path))
    for i in 2..<30 {
      XCTAssertTrue(FileManager.default.fileExists(atPath: notePath(a, i).path), "note \(i) should remain after a small deletion")
    }
  }

  /// 10 files in `schedule/` (the folder the routine rename no longer treats as objects)
  /// and 2 notes. Nothing here is a system path, so the guard would count all 12.
  private func writeRetiredFolderVault(_ repo: URL) throws -> [String: String] {
    var bodies: [String: String] = [:]
    for i in 0..<10 {
      let path = String(format: "schedule/schedule_%02d.toml", i)
      let body = "id = \"schedule_\(String(format: "%02d", i))\"\nname = \"retired \(i)\"\n"
      let url = repo.appendingPathComponent(path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try body.write(to: url, atomically: true, encoding: .utf8)
      bodies[path] = body
    }
    for i in 0..<2 {
      let path = String(format: "note/n%02d.md", i)
      let body = noteText(i)
      let url = repo.appendingPathComponent(path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try body.write(to: url, atomically: true, encoding: .utf8)
      bodies[path] = body
    }
    return bodies
  }

  private func assertSameBytes(_ repo: URL, _ bodies: [String: String], _ label: String) throws {
    for (path, body) in bodies {
      let url = repo.appendingPathComponent(path)
      XCTAssertTrue(exists(url), "\(label) missing \(path)")
      XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), body, "\(label) \(path)")
    }
  }

  private func importAndMerge(from repo: URL, base: String?, head: String, into dest: URL, bundles: URL, remoteDeviceId: String) async throws {
    let bundle = bundles.appendingPathComponent("\(remoteDeviceId)-\(UUID().uuidString).bundle")
    try await driver.createBundle(repoPath: repo, baseCommit: base, headCommit: head, branch: "main", destination: bundle)
    let imported = try await driver.importBundle(bundle, repoPath: dest, remoteDeviceId: remoteDeviceId, branch: "main")
    _ = try await driver.merge(repoPath: dest, branch: imported.branch, into: "main", conflictResolver: resolver, excluding: excl)
  }

  /// Y2 R-check. Both sides are renamed builds. The 10 `schedule/` files are no longer
  /// objects; sync must leave them in place. Staging with the shared exclusions, writing
  /// the canonical gitignore, and the merge's exact-match rename detection must not
  /// delete them or hold the merge.
  func testRetiredScheduleFolderSyncDeletesNothingAndHoldsNothing() async throws {
    let a = try tempRepo()
    let b = try tempRepo()
    let bundles = try tempRepo()
    defer {
      try? FileManager.default.removeItem(at: a)
      try? FileManager.default.removeItem(at: b)
      try? FileManager.default.removeItem(at: bundles)
    }
    try await driver.ensureRepository(at: a, mainBranch: "main", deviceBranch: "main")
    try await driver.ensureRepository(at: b, mainBranch: "main", deviceBranch: "main")

    let bodies = try writeRetiredFolderVault(a)
    XCTAssertEqual(bodies.count, 12)
    try await driver.stageAllVaultFiles(repoPath: a, excluding: excl)
    let c1opt = try await driver.commit(repoPath: a, message: "12 files, 10 in schedule", identity: identity, branch: "main")
    let c1 = try XCTUnwrap(c1opt)
    let tracked = Set(try await driver.listFilesAtHead(repoPath: a))
    XCTAssertEqual(tracked, Set(bodies.keys), "exclusions dropped a vault file")
    try await importAndMerge(from: a, base: nil, head: c1, into: b, bundles: bundles, remoteDeviceId: "A")
    try assertSameBytes(b, bodies, "first sync")
    XCTAssertEqual(try HeldDeletions.list(repoPath: b), [])
    XCTAssertEqual(try HeldDeletions.list(repoPath: a), [])

    try Data(VaultGitignore.canonicalContent.utf8).write(to: a.appendingPathComponent(".gitignore"))
    try await driver.stageAllVaultFiles(repoPath: a, excluding: excl)
    let c2opt = try await driver.commit(repoPath: a, message: "canonical gitignore", identity: identity, branch: "main")
    let c2 = try XCTUnwrap(c2opt)
    let process = try gitProcess(["diff-tree", "--no-commit-id", "--name-status", "-r", "-M", c1, c2], in: a, capture: true)
    XCTAssertEqual(process.terminationStatus, 0)
    let nameStatus = String(data: (process.standardOutput as? Pipe)?.fileHandleForReading.readDataToEndOfFile() ?? Data(), encoding: .utf8) ?? ""
    let statuses = nameStatus.split(separator: "\n").map(String.init).filter { !$0.isEmpty }
    XCTAssertEqual(statuses, ["A\t.gitignore"], "gitignore or exclusions deleted or renamed a vault file: \(nameStatus)")
    try assertSameBytes(a, bodies, "after gitignore")
    let trackedAfterIgnore = Set(try await driver.listFilesAtHead(repoPath: a))
    XCTAssertEqual(trackedAfterIgnore, Set(bodies.keys).union([".gitignore"]))

    try await importAndMerge(from: a, base: c1, head: c2, into: b, bundles: bundles, remoteDeviceId: "A")
    try assertSameBytes(b, bodies, "gitignore sync")
    XCTAssertEqual(try String(contentsOf: b.appendingPathComponent(".gitignore"), encoding: .utf8), VaultGitignore.canonicalContent)
    XCTAssertEqual(try HeldDeletions.list(repoPath: b), [])

    let edited = noteText(0) + "edited on B\n"
    let bBefore = try await driver.refs(repoPath: b, names: ["main"])
    let bBase = try XCTUnwrap(bBefore["main"])
    try edited.write(to: b.appendingPathComponent("note/n00.md"), atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: b, excluding: excl)
    let c3opt = try await driver.commit(repoPath: b, message: "edit a note", identity: identity, branch: "main")
    let c3 = try XCTUnwrap(c3opt)
    try await importAndMerge(from: b, base: bBase, head: c3, into: a, bundles: bundles, remoteDeviceId: "B")
    var afterEdit = bodies
    afterEdit["note/n00.md"] = edited
    try assertSameBytes(a, afterEdit, "rename detection")
    XCTAssertFalse(exists(a.appendingPathComponent("routine")), "sync must not move schedule files into routine")
    XCTAssertEqual(try HeldDeletions.list(repoPath: a), [])
    XCTAssertEqual(try gitOutput(["diff", "--name-status", "HEAD"], in: a).trimmingCharacters(in: .whitespacesAndNewlines), "")
  }
}
