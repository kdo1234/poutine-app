import CryptoKit
import Synchronization
import Foundation
import os
import Testing
@testable import PoutineMobileCore
import PoutineGitCore
@preconcurrency import PoutineSyncCore

/// The iOS backup store (TQ9): the sidecar every archive carries (SY13), the format refusal
/// before unpacking, the Mac's pax archives (SY7), and the refs-digest safety-backup reuse.
/// Records each logged exception as `<event> settled=<settled> <error>` (N6: the iOS undo-failure log).
private final class RecordingLogger: PoutineNativeLogging, Sendable {
  private struct State {
    var recorded: [String] = []
  }
  private let state = Mutex(State())
  var exceptions: [String] { state.withLock { s in s.recorded } }

  func debug(_: String, _: PoutineNativeLogDetails) {}
  func info(_: String, _: PoutineNativeLogDetails) {}
  func warn(_: String, _: PoutineNativeLogDetails) {}
  func error(_: String, _: PoutineNativeLogDetails) {}
  func exception(_ event: String, _ error: Error, _ details: PoutineNativeLogDetails) {
    var settled = "-"
    if case .string(let value)? = details.fields["settled"] { settled = value }
    state.withLock { s in s.recorded.append("\(event) settled=\(settled) \(error.localizedDescription)") }
  }
}

@Suite struct GitRepoBackupReminderLaunchArgumentSuite {
  /// UI tests silence the modal backup reminder; a launch argument opts a test of the reminder back in.
  @Test func theUiTestArgumentSilencesTheReminderUnlessTheReminderArgumentOptsBackIn() {
    #expect(GitRepoArchiveStore.uiTestSilencesBackupReminder(arguments: ["App", "--poutine-ui-test"]))
    #expect(!GitRepoArchiveStore.uiTestSilencesBackupReminder(arguments: ["App", "--poutine-ui-test", "--poutine-ui-test-backup-reminder"]))
    #expect(!GitRepoArchiveStore.uiTestSilencesBackupReminder(arguments: ["App"]))
  }
}

@Suite final class GitRepoArchiveStoreSuite {
  private struct Fixture {
    let root: URL
    let vault: URL
    let backups: URL
    /// The app's temporary folder, where an encrypted backup's plaintext lives (SY9).
    let plaintextRoot: URL
    let store: GitRepoArchiveStore
    let driver = BundledLibGit2RepositoryDriver()

    init() async throws {
      root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-archive-store-\(UUID().uuidString)", isDirectory: true)
      vault = root.appendingPathComponent("vault", isDirectory: true)
      backups = root.appendingPathComponent("backups", isDirectory: true)
      plaintextRoot = root.appendingPathComponent("app-tmp", isDirectory: true)
      store = GitRepoArchiveStore(symlinkWalk: RestoreSymlinkWalk { _, _ in false }, appVersion: "9.8.7", plaintextRoot: plaintextRoot)
      try await driver.ensureRepository(at: vault, mainBranch: "main", deviceBranch: "main")
      try await commit("tasks/task_a.toml", "format = \"poutine.task.v1\"\n")
    }

    @discardableResult
    func commit(_ path: String, _ text: String) async throws -> String {
      let url = vault.appendingPathComponent(path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text.utf8).write(to: url)
      try await driver.stageAllVaultFiles(repoPath: vault, excluding: MobileVaultBootstrapper.gitExcludedPaths)
      return try #require(await driver.commit(repoPath: vault, message: "Edit \(path)", identity: GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local"), branch: "main"))
    }

    func archive(password: String? = nil) async throws -> URL {
      try await store.createArchive(vaultRoot: vault, backupDirectory: backups, password: password)
    }

    func extract(_ archive: URL, password: String? = nil) async throws -> URL {
      try await store.extractArchive(vaultRoot: vault, archivePath: archive.path, backupDirectory: backups, password: password)
    }

    func archives() throws -> [String] {
      try FileManager.default.contentsOfDirectory(atPath: backups.path).sorted()
    }

    /// The backup folder's names that are an encrypted backup's plaintext: an unpack or a `.tgz`.
    func plaintextInBackupFolder() -> [String] {
      Self.plaintext(in: backups)
    }

    static func plaintext(in backups: URL) -> [String] {
      ((try? FileManager.default.contentsOfDirectory(atPath: backups.path)) ?? []).filter { $0.hasSuffix(".unpacked") || $0.hasSuffix(".tgz") }
    }

    func plaintextFolders() -> [String] {
      (try? FileManager.default.contentsOfDirectory(atPath: plaintextRoot.path)) ?? []
    }
  }

  /// A fresh vault per test (Swift Testing makes one suite instance per test).
  private let fixture: Fixture

  init() async throws {
    fixture = try await Fixture()
  }

  deinit {
    try? FileManager.default.removeItem(at: fixture.root)
  }

  @Test func everyArchiveCarriesASidecarWithTheVaultFormatHeadAndRefsDigest() async throws {
    let head = try await fixture.commit("notes/note_b.md", "# B\n")

    let archive = try await fixture.archive()

    let sidecar = try #require(GitRepoArchiveSidecar.read(archive: archive))
    let refs = try await fixture.driver.refsState(repoPath: fixture.vault)
    #expect(sidecar == GitRepoArchiveSidecar(appVersion: "9.8.7", vaultFormat: VaultFormatContract.format, headCommit: head, refsDigest: refs.refsDigest))
    #expect(try fixture.archives() == [archive.lastPathComponent, "\(archive.lastPathComponent).json"])
  }

  @Test func aBackupOfAVaultWithUncommittedQueueWritesAndNoCommitterIsRefused() async throws {
    let queue = VaultWriteQueue.forVault(fixture.vault)
    try await queue.perform(.write, source: .localNative) { try $0.writeText("# Unsaved\n", to: "notes/note_unsaved.md") }
    #expect(queue.pendingPaths == ["notes/note_unsaved.md"])

    await #expect(throws: GitRepoArchiveStoreError.unsavedEdits) { try await fixture.archive() }
    #expect(((try? fixture.archives()) ?? []).isEmpty)

    // With a committer the same backup commits the write first and its HEAD holds it.
    let (driver, vault) = (fixture.driver, fixture.vault)
    queue.setCommitter({ _ in
      try await driver.stageAllVaultFiles(repoPath: vault, excluding: MobileVaultBootstrapper.gitExcludedPaths)
      _ = try await driver.commit(repoPath: vault, message: "Backup", identity: GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local"), branch: "main")
      return true
    }, autoCommit: .manual)
    defer { queue.setCommitter(nil) }
    _ = try await fixture.archive()
    #expect(queue.pendingPaths.isEmpty)
    #expect(try await !fixture.driver.hasWorkingTreeChanges(repoPath: fixture.vault))
  }

  @Test(arguments: [nil, "poutine.vaultFormat.v9"] as [String?])
  func anArchiveOfAnotherVaultFormatOrWithoutASidecarIsRefusedBeforeUnpacking(format: String?) async throws {
    let archive = try await fixture.archive()
    if var sidecar = GitRepoArchiveSidecar.read(archive: archive), let format {
      sidecar.vaultFormat = format
      try sidecar.write(archive: archive)
    } else {
      try FileManager.default.removeItem(at: GitRepoArchiveSidecar.url(forArchive: archive))
    }

    let error = await #expect(throws: GitRepoArchiveStoreError.self) {
      _ = try await fixture.extract(archive)
    }
    guard case .formatRefused(let message) = error else { Issue.record("expected a format refusal, got \(String(describing: error))"); return }
    #expect(message == GitRepoArchiveSidecar.formatRefusal(GitRepoArchiveSidecar.read(archive: archive)))
    #expect(!(try fixture.archives()).contains { $0.hasSuffix(".unpacked") })
  }

  @Test func anOwnArchiveUnpacksToTheSameHistory() async throws {
    let archive = try await fixture.archive()

    let extract = try await fixture.extract(archive)

    #expect(extract.lastPathComponent == archive.deletingPathExtension().lastPathComponent + ".unpacked")
    #expect(try await fixture.driver.refsState(repoPath: extract) == fixture.driver.refsState(repoPath: fixture.vault))
    let listed = try await fixture.store.listArchives(vaultRoot: fixture.vault, backupDirectory: fixture.backups)
    #expect(listed.archives.map(\.name) == [archive.lastPathComponent])
    #expect(listed.extracts.first?.files.map(\.path) == ["tasks/task_a.toml"])
  }

  #if os(macOS)
  /// SY7: bsdtar writes a pax `x` header for an xattr; the Mac's archive unpacks on iOS.
  @Test func aBsdtarArchiveWithPaxXattrHeadersUnpacks() async throws {
    let config = fixture.vault.appendingPathComponent(".git/config")
    #expect(setxattr(config.path, "com.apple.provenance", "pax", 3, 0, 0) == 0)
    try FileManager.default.createDirectory(at: fixture.backups, withIntermediateDirectories: true)
    let archive = fixture.backups.appendingPathComponent("vault-git-repo-260101-000000.tgz")
    let tar = Process()
    tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
    // Without AppleDouble `._` files the xattr goes into a pax `x` record.
    tar.arguments = ["--no-mac-metadata", "-czf", archive.path, "-C", fixture.vault.path, ".git"]
    try tar.run()
    tar.waitUntilExit()
    #expect(tar.terminationStatus == 0)
    let refs = try await fixture.driver.refsState(repoPath: fixture.vault)
    try GitRepoArchiveSidecar(appVersion: "0.1.0", headCommit: refs.headCommit, refsDigest: refs.refsDigest).write(archive: archive)

    let extract = try await fixture.extract(archive)

    #expect(try Data(contentsOf: extract.appendingPathComponent(".git/config")) == Data(contentsOf: config))
    #expect(try await fixture.driver.refsState(repoPath: extract) == refs)
  }

  /// SY6: a fresh restore is a one-commit history whose trailer names the roots of the vault's
  /// history and the backup's (here they differ: the vault started over after the backup), so a
  /// peer on either refuses to merge it (UnrelatedHistoryRule).
  @Test func aFreshRestoreIsANewHistoryWhoseTrailerNamesTheVaultsAndTheBackupsRoots() async throws {
    let archive = try await fixture.archive()
    let extract = try await fixture.extract(archive)
    try FileManager.default.removeItem(at: fixture.vault.appendingPathComponent(".git"))
    try await fixture.driver.ensureRepository(at: fixture.vault, mainBranch: "main", deviceBranch: "main")
    try await fixture.commit("notes/note_b.md", "# B\n")
    let liveRoots = try await fixture.driver.rootCommits(repoPath: fixture.vault)
    let backupRoots = try await fixture.driver.rootCommits(repoPath: extract.appendingPathComponent(".git"))
    #expect(!liveRoots.isEmpty && !backupRoots.isEmpty && Set(liveRoots).isDisjoint(with: backupRoots))

    _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)

    let log = Process()
    let output = Pipe()
    log.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    log.arguments = ["-C", fixture.vault.path, "log", "--format=%B%x00"]
    log.standardOutput = output
    try log.run()
    let messages = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    log.waitUntilExit()
    #expect(messages.split(separator: "\0").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
      == [FreshRestoreHistory.commitMessage(replacing: liveRoots + backupRoots).trimmingCharacters(in: .whitespacesAndNewlines)])
  }
  #endif

  @Test func aBackupOfAGitDirHoldingALinkIsRefusedByNameAndLeavesNothing() async throws {
    let link = fixture.vault.appendingPathComponent(".git/objects/pack-link")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: fixture.vault)

    await #expect(throws: GitRepoArchiveStoreError.refusedEntry("This vault can't be backed up: .git holds a symbolic link (.git/objects/pack-link).")) { try await fixture.archive() }
    #expect(((try? fixture.archives()) ?? []).isEmpty)
  }

  @Test func aBackupWhoseHeadTreeHoldsALinkIsRefusedByName() async throws {
    try FileManager.default.createSymbolicLink(at: fixture.vault.appendingPathComponent("tasks/task_link.toml"), withDestinationURL: fixture.vault)
    try await fixture.driver.stageAllVaultFiles(repoPath: fixture.vault, excluding: [])
    _ = try await fixture.driver.commit(repoPath: fixture.vault, message: "link", identity: GitCommitIdentity(name: "Poutine Test", email: "test@poutine.local"), branch: "main")

    await #expect(throws: LibGit2RepositoryError.operationFailed("This backup contains a symbolic link (tasks/task_link.toml) and can't be restored.")) { try await fixture.archive() }
    #expect(((try? fixture.archives()) ?? []).isEmpty)
  }

  @Test func aFreshRestoreRefusesAnExtractWhoseGitHoldsALinkBeforeAnythingOpensIt() async throws {
    let archive = try await fixture.archive()
    let extract = try await fixture.extract(archive)
    let link = extract.appendingPathComponent(".git/objects/pack-link")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: fixture.vault)

    await #expect(throws: UntrustedGitDirError.self) {
      _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    }
  }

  @Test func aRestoreReusesTheLatestArchiveOnlyWhileItsRefsDigestIsTheVaults() async throws {
    let archive = try await fixture.archive()
    let extract = try await fixture.extract(archive)

    let same = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    #expect(same.backupURL.resolvingSymlinksInPath() == archive.resolvingSymlinksInPath())

    try await fixture.commit("notes/note_c.md", "# C\n")
    let moved = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    #expect(moved.backupURL.resolvingSymlinksInPath() != archive.resolvingSymlinksInPath())
    #expect(GitRepoArchiveSidecar.read(archive: moved.backupURL) != nil)
  }

  /// SY6: an in-place restore adds "Restore vault to <day>" on top of the vault's own history
  /// (as the Mac does), so a peer still at the pre-restore head fast-forwards to the restore
  /// instead of this device fast-forwarding back to the peer's head.
  @Test func anInPlaceRestoreIsAForwardCommitOnTopOfTheVaultsHistory() async throws {
    let archive = try await fixture.archive()
    let liveHead = try await fixture.commit("notes/note_b.md", "# B\n")
    let extract = try await fixture.extract(archive)

    _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)

    let restore = try #require(try await fixture.driver.commitLog(repoPath: fixture.vault, maxCount: 1).first)
    #expect(restore.subject == RestoreContract.inPlaceCommitSubjectPrefix + RestoreSurvivors.localDateKey(Date()))
    #expect(try await fixture.driver.revList(repoPath: fixture.vault, from: liveHead, to: restore.revision) == [restore.revision])
    #expect(try await fixture.driver.isAncestor(repoPath: fixture.vault, ancestor: liveHead, descendant: restore.revision))
    #expect(read("notes/note_b.md") == nil)
    #expect(read("tasks/task_a.toml") != nil)
    #expect(try await fixture.driver.listIndexedFiles(repoPath: fixture.vault) == ["tasks/task_a.toml"])
    let names = try FileManager.default.contentsOfDirectory(atPath: fixture.vault.path)
    #expect(!names.contains { $0.hasPrefix(".git.restore") })
  }

  /// RESTORE-DRILL, iOS .tgz cross-device: the archive the Mac wrote (shared/contracts/restore-drill,
  /// also restored by electron/restoreDrill.test.ts) restores here to its manifest, byte-identical,
  /// with the exec bit, unicode paths and the binary attachment.
  @Test(arguments: [false, true])
  func aMacWrittenArchiveRestoresByteIdenticalWithTheExecBit(fresh: Bool) async throws {
    let contract = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("shared/contracts/restore-drill", isDirectory: true)
    struct Manifest: Decodable {
      struct Entry: Decodable { let sha256: String; let exec: Bool }
      let files: [String: Entry]
    }
    let manifest = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: contract.appendingPathComponent("manifest.json")))
    try FileManager.default.createDirectory(at: fixture.backups, withIntermediateDirectories: true)
    let name = "Vault-git-repo-260602-123456.tgz"
    for file in [name, name + ".json"] {
      try FileManager.default.copyItem(at: contract.appendingPathComponent(file), to: fixture.backups.appendingPathComponent(file))
    }

    let extract = try await fixture.extract(fixture.backups.appendingPathComponent(name))
    if fresh {
      _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    } else {
      _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    }

    #expect(manifest.files.count >= 6)
    for (path, entry) in manifest.files {
      let url = fixture.vault.appendingPathComponent(path)
      let bytes = try #require(try? Data(contentsOf: url), "\(path) is missing")
      #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == entry.sha256, "\(path) differs")
      let mode = try #require(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber).intValue
      #expect((mode & 0o111 != 0) == entry.exec, "\(path) exec bit")
    }
    #expect(read("tasks/task_a.toml") == nil)
  }

  @Test func deletingAnArchiveDeletesItsSidecarAndAnythingOutsideTheBackupFolderIsRefused() async throws {
    let archive = try await fixture.archive()

    #expect(throws: GitRepoArchiveStoreError.invalidBackupItem) {
      try fixture.store.deleteItem(path: fixture.vault.appendingPathComponent("tasks/task_a.toml").path, backupDirectory: fixture.backups)
    }
    #expect(throws: GitRepoArchiveStoreError.invalidBackupItem) {
      try fixture.store.deleteItem(path: GitRepoArchiveSidecar.url(forArchive: archive).path, backupDirectory: fixture.backups)
    }
    try fixture.store.deleteItem(path: archive.path, backupDirectory: fixture.backups)
    #expect(try fixture.archives() == [])
  }

  @Test func theFileListingsAreVaultRelativeAndSkipGit() async throws {
    try Data("{}".utf8).write(to: fixture.vault.appendingPathComponent("tasks/.hidden.toml"))

    #expect(VaultFileListing.files(in: fixture.vault, directories: ["tasks", "missing"], extensions: ["toml"]).map { $0["path"] } == ["tasks/task_a.toml"])
    let all = VaultFileListing.allFiles(in: fixture.vault).compactMap { $0["path"] }
    #expect(all.contains("tasks/task_a.toml") && all.contains("tasks/.hidden.toml"))
    #expect(!all.contains { $0.hasPrefix(".git/") })
  }

  // MARK: - SY2/SY3: a restore keeps device-local state and moves the files the backup does not hold aside

  /// Device-local state (shared/vault-git-exclusions.json) by vault-relative path.
  private static let deviceFiles: [String: String] = [
    ".poutine/sync/conflict-inbox.json": #"[{"id":"ipad:tasks/task_a.toml","objectPath":"tasks/task_a.toml","objectType":"task","device":"ipad","autoMergedFields":[],"pendingFields":["name"],"lifecycle":"temporary","detectedAt":"2026-06-02T00:00:00.000Z"}]"#,
    ".poutine/sync/conflicts/local-save_1": "other\n",
    ".poutine/agent-runs.jsonl": "runs\n",
    "settings/app-settings.json": #"{"theme":"dark"}"#,
    "usage/local.txt": "usage\n",
    "widget.local-backup": "local-backup\n",
    "note/scratch.local-backup": "kept-copy\n",
  ]

  /// Every other file the backup does not hold.
  private static let leftoverFiles: [String: Data] = [
    ".hidden-root.md": Data("hidden\n".utf8),
    "inbox/scan.pdf": Data([0x25, 0x50, 0x44, 0x46, 0x00, 0xFF]),
    "note/scratch.md": Data("scratch\n".utf8),
  ]

  /// A backup, then a commit it does not hold and the device data; returns the unpacked backup.
  private func vaultWithDeviceData() async throws -> URL {
    let extract = try await fixture.extract(fixture.archive())
    try await fixture.commit("doomed.md", "doomed\n")
    for (path, text) in Self.deviceFiles { try write(Data(text.utf8), at: path) }
    for (path, bytes) in Self.leftoverFiles { try write(bytes, at: path) }
    return extract
  }

  private func write(_ data: Data, at path: String) throws {
    let url = fixture.vault.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url)
  }

  private func read(_ path: String, in root: URL? = nil) -> Data? {
    try? Data(contentsOf: (root ?? fixture.vault).appendingPathComponent(path))
  }

  /// Inside the vault and device-local (restore contract), never in the backup folder.
  private var leftoversFolder: URL {
    RestoreSurvivors.url(RestoreContract.leftoversFolder, in: fixture.vault)
      .appendingPathComponent(RestoreSurvivors.localDateKey(Date()), isDirectory: true)
  }

  /// The vault's parent is read-only, as a picked folder's parent may be: neither restore writes
  /// beside the vault, and the leftovers stay out of the backup folder (often iCloud Drive): they
  /// and a fresh restore's staging are inside the vault.
  @Test(arguments: [false, true])
  func aRestoreKeepsDeviceLocalStateAndMovesTheFilesTheBackupDoesNotHoldAside(fresh: Bool) async throws {
    let extract = try await vaultWithDeviceData()
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: fixture.root.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fixture.root.path) }
    let result = fresh
      ? try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      : try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)

    #expect(read("tasks/task_a.toml") != nil)
    #expect(read("doomed.md") == nil)
    for (path, text) in Self.deviceFiles where !path.hasSuffix("conflict-inbox.json") {
      #expect(read(path) == Data(text.utf8), "\(path)")
    }
    let inbox = try await ConflictInboxManager(repoPath: fixture.vault).list()
    #expect(inbox.map(\.id) == ["ipad:tasks/task_a.toml"])
    #expect(inbox.map(\.beforeRestore) == [true])
    let leftovers = try #require(result.leftovers)
    #expect(leftovers.folder.resolvingSymlinksInPath() == leftoversFolder.resolvingSymlinksInPath())
    #expect(leftovers.paths == Self.leftoverFiles.keys.sorted())
    #expect(leftovers.payload["count"] as? Int == 3)
    // The web view's result names the leftovers folder and carries no prepChanges key.
    #expect(result.payload["prepChanges"] == nil)
    #expect((result.payload["leftovers"] as? [String: Any])?["folder"] as? String == leftovers.folder.path)
    for (path, bytes) in Self.leftoverFiles {
      #expect(read(path) == nil, "\(path)")
      #expect(read(path, in: leftovers.folder) == bytes, "\(path)")
    }
    let tracked = try await fixture.driver.listIndexedFiles(repoPath: fixture.vault)
    #expect(tracked == ["tasks/task_a.toml"])
    #expect(!FileManager.default.fileExists(atPath: RestoreSurvivors.url(RestoreContract.freshStagingPath, in: fixture.vault).path))
    #expect(try FileManager.default.contentsOfDirectory(atPath: fixture.root.path).sorted() == ["backups", "vault"])
    #expect(!(try fixture.archives()).contains { $0.contains("leftovers") })
  }

  @Test func aSymlinkInTheVaultMovesAsTheLinkAndTheFolderItPointsAtIsNotWalked() async throws {
    let outside = fixture.root.appendingPathComponent("outside", isDirectory: true)
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    try Data("secret\n".utf8).write(to: outside.appendingPathComponent("diary.md"))
    try FileManager.default.createSymbolicLink(at: fixture.vault.appendingPathComponent("linked"), withDestinationURL: outside)
    let extract = try await fixture.extract(fixture.archive())

    let result = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)

    let leftovers = try #require(result.leftovers)
    #expect(leftovers.paths == ["linked"])
    let moved = leftovers.folder.appendingPathComponent("linked").path
    #expect(try FileManager.default.destinationOfSymbolicLink(atPath: moved) == outside.path)
    #expect(read("diary.md", in: outside) == Data("secret\n".utf8))
  }

  @Test(arguments: [false, true])
  func aSymlinkedPoutineFolderIsRefusedAndNothingIsWrittenThroughIt(fresh: Bool) async throws {
    try Data("scan\n".utf8).write(to: fixture.vault.appendingPathComponent("scan.md"))
    let extract = try await fixture.extract(fixture.archive())
    let outside = fixture.root.appendingPathComponent("outside", isDirectory: true)
    try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
    let poutine = fixture.vault.appendingPathComponent(".poutine")
    try? FileManager.default.removeItem(at: poutine)
    try FileManager.default.createSymbolicLink(at: poutine, withDestinationURL: outside)

    await #expect(throws: RestoreFolderRefusedError.self) {
      if fresh {
        _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      } else {
        _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      }
    }
    #expect(try FileManager.default.contentsOfDirectory(atPath: outside.path).isEmpty)
    #expect(read("scan.md") == Data("scan\n".utf8))
  }

  @Test func aFailedInPlaceRestorePutsEveryLeftoverBackAndLeavesNoLeftoversFolder() async throws {
    let extract = try await vaultWithDeviceData()
    // A backup .git without HEAD: the checkout after the .git swap fails.
    try FileManager.default.removeItem(at: extract.appendingPathComponent(".git/HEAD"))

    await #expect(throws: (any Error).self) {
      try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    }
    for (path, bytes) in Self.leftoverFiles { #expect(read(path) == bytes, "\(path)") }
    #expect(!FileManager.default.fileExists(atPath: leftoversFolder.path))
  }

  @Test func aLeftoverThatCannotGoBackStaysInTheLeftoversFolderAndTheErrorNamesIt() async throws {
    _ = try await vaultWithDeviceData()
    let paths = Self.leftoverFiles.keys.sorted()
    try RestoreSurvivors.moveAside(paths, into: leftoversFolder, vaultRoot: fixture.vault, fileManager: .default)
    try write(Data("arrived\n".utf8), at: "note/scratch.md")

    let stranded = RestoreSurvivors.putBack(paths, from: leftoversFolder, vaultRoot: fixture.vault, fileManager: .default)
    let error = RestoreSurvivors.failure(GitRepoArchiveStoreError.invalidExtract, folder: leftoversFolder, stranded: stranded)

    #expect(stranded == ["note/scratch.md"])
    #expect(error.localizedDescription == "\(GitRepoArchiveStoreError.invalidExtract.localizedDescription) 1 file could not be put back and is in \(leftoversFolder.path): note/scratch.md.")
    #expect(read("note/scratch.md") == Data("arrived\n".utf8))
    #expect(read("note/scratch.md", in: leftoversFolder) == Data("scratch\n".utf8))
    #expect(read("inbox/scan.pdf") == Self.leftoverFiles["inbox/scan.pdf"])
    #expect(!FileManager.default.fileExists(atPath: leftoversFolder.appendingPathComponent("inbox").path))
  }

  /// A restore whose checkout fails in this session is undone at once, as on the Mac: HEAD goes
  /// back, the vault's files are as they were, the leftovers go back and nothing stays unsettled.
  @Test(arguments: [false, true])
  func aRestoreWhoseCheckoutFailsIsUndoneAtOnceAndPutsTheLeftoversBack(fresh: Bool) async throws {
    let extract = try await vaultWithDeviceData()
    let before = try await fixture.commit("locked/doomed.md", "doomed\n")
    let locked = fixture.vault.appendingPathComponent("locked")
    // The checkout must remove locked/doomed.md (the backup does not hold it) and can't.
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: locked.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: locked.path) }

    await #expect(throws: (any Error).self) {
      if fresh {
        _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      } else {
        _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      }
    }

    let head = try await fixture.driver.headCommit(repoPath: fixture.vault)
    #expect(head == before)
    #expect(read("doomed.md") == Data("doomed\n".utf8))
    #expect(read("locked/doomed.md") == Data("doomed\n".utf8))
    for (path, bytes) in Self.leftoverFiles { #expect(read(path) == bytes, "\(path)") }
    #expect(!FileManager.default.fileExists(atPath: leftoversFolder.path))
    #expect(!InPlaceGitRestore.hasUnsettledRestore(vaultRoot: fixture.vault))
  }

  /// N6: an undo that fails is never dropped. When the vault cannot settle either, the error
  /// names the undo's failure and launch recovery finishes the restore; when HEAD stayed at the
  /// restore's commit and the settle went through, the restore is finished forward.
  @Test(arguments: [false, true])
  func aRestoreWhoseUndoFailsNamesItOrFinishesForward(settles: Bool) async throws {
    struct Injected: LocalizedError {
      let errorDescription: String?
    }
    let extract = try await vaultWithDeviceData()
    let locked = fixture.vault.appendingPathComponent("locked")
    if !settles {
      try await fixture.commit("locked/doomed.md", "doomed\n")
      // Going forward must remove locked/doomed.md and can't, so no settle finishes.
      try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: locked.path)
    }
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: locked.path) }
    let restore = try await fixture.driver.commitRestoreForward(repoPath: fixture.vault, backupGitDir: extract.appendingPathComponent(".git"), branch: "main")
    let driver = fixture.driver
    let vault = fixture.vault
    let plan = RestorePlan(
      target: restore.commit,
      previousHead: restore.parent,
      apply: {
        try await driver.moveRestoreRef(repoPath: vault, branch: "main", from: restore.parent, to: restore.commit)
        if settles { throw Injected(errorDescription: "apply failed") }
      },
      undo: { throw Injected(errorDescription: "ref locked") }
    )

    let logged = RecordingLogger()
    let store = GitRepoArchiveStore(symlinkWalk: RestoreSymlinkWalk { _, _ in false }, appVersion: "9.8.7", plaintextRoot: fixture.plaintextRoot, logger: logged)
    var failure: Error?
    do {
      _ = try await store.restoreTracked(vaultRoot: vault, backupURL: fixture.backups, progress: nil, plan: plan)
    } catch {
      failure = error
    }

    // The undo's failure is logged once, with where the vault ended up.
    #expect(logged.exceptions == ["native.git_archive.restore_undo_failed settled=\(settles ? "restored" : "unsettled") ref locked"])
    if settles {
      #expect(failure == nil)
      #expect(try await fixture.driver.headCommit(repoPath: vault) == restore.commit)
      #expect(read("doomed.md") == nil)
      #expect(!InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
    } else {
      let error = try #require(failure as? RestoreUnsettledError)
      #expect(error.localizedDescription.contains("could not be put back as it was either (ref locked; "))
      #expect(InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: locked.path)
      _ = await fixture.store.recoverInterruptedRestore(vaultRoot: vault)
      #expect(read("locked/doomed.md") == nil)
      #expect(!InPlaceGitRestore.hasUnsettledRestore(vaultRoot: vault))
    }
  }

  /// Launch recovery of a restore killed after HEAD moved settles it forward, moves a file put at
  /// a restored path aside instead of overwriting it, and returns the folder so the user is told.
  @Test func launchRecoverySettlesAKilledRestoreAndNamesTheFilesItMovedAside() async throws {
    let extract = try await vaultWithDeviceData()
    let restore = try await fixture.driver.commitRestoreForward(repoPath: fixture.vault, backupGitDir: extract.appendingPathComponent(".git"), branch: "main")
    try InPlaceGitRestore.writeMarker(vaultRoot: fixture.vault, RestoreMarker(target: restore.commit, previousHead: restore.parent, leftovers: nil))
    try await fixture.driver.moveRestoreRef(repoPath: fixture.vault, branch: "main", from: restore.parent, to: restore.commit)
    try write(Data("mine\n".utf8), at: "tasks/task_a.toml")

    let leftovers = try #require(await fixture.store.recoverInterruptedRestore(vaultRoot: fixture.vault))

    #expect(leftovers.paths == ["tasks/task_a.toml"])
    #expect(read("tasks/task_a.toml", in: leftovers.folder) == Data("mine\n".utf8))
    #expect(read("tasks/task_a.toml") != Data("mine\n".utf8))
    #expect(read("doomed.md") == nil)
    #expect(!InPlaceGitRestore.hasUnsettledRestore(vaultRoot: fixture.vault))
  }

  // MARK: - SY9: password-protected backups

  @Test func aBackupWithAPasswordIsAnEncryptedArchiveThatUnpacksOnlyWithIt() async throws {
    let head = try await fixture.commit("notes/note_b.md", "# B\n")
    let archive = try await fixture.archive(password: "pass phrase")

    #expect(archive.lastPathComponent.hasSuffix(".tgz.enc"))
    #expect(try Data(contentsOf: archive).prefix(8) == BackupGcm.magic)
    #expect(GitRepoArchiveSidecar.read(archive: archive)?.headCommit == head)
    let listed = try await fixture.store.listArchives(vaultRoot: fixture.vault, backupDirectory: fixture.backups).archives
    #expect(listed.map(\.encrypted) == [true])
    #expect(listed.first?.payload["encrypted"] as? Bool == true)
    // No plaintext is staged in the backup folder.
    #expect(try fixture.archives() == [archive.lastPathComponent, "\(archive.lastPathComponent).json"])

    await #expect(throws: GitRepoArchiveStoreError.passwordRequired) { _ = try await fixture.extract(archive) }
    await #expect(throws: GitRepoArchiveStoreError.wrongPassword) { _ = try await fixture.extract(archive, password: "wrong") }
    #expect(try fixture.archives().count == 2)

    let extract = try await fixture.extract(archive, password: "pass phrase")
    #expect(extract.lastPathComponent == archive.lastPathComponent.replacingOccurrences(of: ".tgz.enc", with: ".unpacked"))
    let unpacked = try await fixture.driver.refsState(repoPath: extract)
    #expect(unpacked.headCommit == head)
  }

  /// The safety backup of an encrypted backup's restore is encrypted with the unpack password, and the
  /// decrypted unpack is removed when the restore ends.
  @Test(arguments: [false, true])
  func restoringAnEncryptedBackupMakesAnEncryptedSafetyBackupAndRemovesTheUnpack(fresh: Bool) async throws {
    let extract = try await fixture.extract(fixture.archive(password: "pass phrase"), password: "pass phrase")
    try await fixture.commit("doomed.md", "doomed\n")
    let before = Set(try fixture.archives())

    let result = fresh
      ? try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
      : try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)

    #expect(result.backupURL.lastPathComponent.hasSuffix(".tgz.enc"))
    #expect(!before.contains(result.backupURL.lastPathComponent))
    let plain = fixture.root.appendingPathComponent("safety.tgz")
    try BackupGcm.decrypt(archive: result.backupURL, to: plain, password: "pass phrase")
    #expect(!FileManager.default.fileExists(atPath: extract.path))
    #expect(!(try fixture.archives()).contains { $0.hasSuffix(".unpacked") || $0.hasSuffix(".tgz") })
  }

  @Test func aPlainRestoreWhileTheLatestBackupIsEncryptedNeedsThePasswordForItsSafetyBackup() async throws {
    let plain = try await fixture.archive()
    let extract = try await fixture.extract(plain)
    try await fixture.commit("notes/note_b.md", "# B\n")
    let encrypted = try await fixture.archive(password: "pass phrase")
    // Made within one second they still get two stems, so the plain unpack is not the encrypted one's.
    #expect(GitRepoArchiveStore.extractName(forArchive: encrypted.lastPathComponent) != extract.lastPathComponent)
    try await fixture.commit("notes/note_c.md", "# C\n")

    await #expect(throws: GitRepoArchiveStoreError.latestBackupEncrypted) {
      _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups)
    }
    #expect(read("notes/note_c.md") != nil)

    let result = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups, password: "pass phrase")
    #expect(result.backupURL.lastPathComponent.hasSuffix(".tgz.enc"))
    #expect(read("notes/note_c.md") == nil)
    // A plain backup's unpack stays.
    #expect(FileManager.default.fileExists(atPath: extract.path))
  }

  // MARK: - SY9: an encrypted backup's plaintext never sits in the backup folder

  @Test func anEncryptedBackupUnpacksInTheAppsTemporaryFolderAndIsListedFromThere() async throws {
    let archive = try await fixture.archive(password: "pass phrase")
    let extract = try await fixture.extract(archive, password: "pass phrase")

    #expect(extract.path.hasPrefix(fixture.plaintextRoot.resolvingSymlinksInPath().path + "/"))
    #expect(fixture.plaintextInBackupFolder().isEmpty)
    let listed = try await fixture.store.listArchives(vaultRoot: fixture.vault, backupDirectory: fixture.backups).extracts
    #expect(listed.map(\.path) == [extract.path])
    #expect(listed.first?.name == GitRepoArchiveStore.extractName(forArchive: archive.lastPathComponent))
    // Unpacked again, the earlier unpack is replaced.
    let again = try await fixture.extract(archive, password: "pass phrase")
    #expect(try await fixture.store.listArchives(vaultRoot: fixture.vault, backupDirectory: fixture.backups).extracts.map(\.path) == [again.path])
    #expect(fixture.plaintextFolders().count == 1)
    try fixture.store.deleteItem(path: again.path, backupDirectory: fixture.backups)
    #expect(fixture.plaintextFolders().isEmpty)
  }

  /// While a restore of an encrypted backup runs, and after it fails midway, no plaintext of it
  /// is in the backup folder; once it ended, none is left in the app's temporary folder either.
  @Test(arguments: [false, true])
  func aRestoreThatFailsMidwayLeavesNoPlaintextInTheBackupFolderOrBehind(fresh: Bool) async throws {
    let extract = try await fixture.extract(fixture.archive(password: "pass phrase"), password: "pass phrase")
    try await fixture.commit("doomed.md", "doomed\n")
    // A backup .git without HEAD: the restore fails after its safety backup, at the checkout.
    try FileManager.default.removeItem(at: extract.appendingPathComponent(".git/HEAD"))
    let seen = OSAllocatedUnfairLock<[String]>(initialState: [])
    let backups = fixture.backups
    let progress: @Sendable (String) -> Void = { _ in
      let found = Fixture.plaintext(in: backups)
      seen.withLock { $0.append(contentsOf: found) }
    }

    await #expect(throws: (any Error).self) {
      if fresh {
        _ = try await fixture.store.restoreExtractFresh(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups, progress: progress)
      } else {
        _ = try await fixture.store.restoreExtract(vaultRoot: fixture.vault, extractPath: extract.path, backupDirectory: fixture.backups, progress: progress)
      }
    }
    #expect(seen.withLock { $0 }.isEmpty)
    #expect(fixture.plaintextInBackupFolder().isEmpty)
    #expect(fixture.plaintextFolders().isEmpty)
  }

  /// Launch recovery: what an earlier run left in the temporary folder (killed mid-unpack, or
  /// unpacked and never restored) is removed; this run's unpack stays.
  @Test func launchRecoveryRemovesAnEarlierRunsPlaintextAndKeepsThisRunsUnpack() async throws {
    let live = try await fixture.extract(fixture.archive(password: "pass phrase"), password: "pass phrase")
    let earlier = fixture.plaintextRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: earlier.appendingPathComponent("vault-git-repo-old.unpacked/.git", isDirectory: true), withIntermediateDirectories: true)
    try Data("plain".utf8).write(to: earlier.appendingPathComponent("backup.tgz"))

    await fixture.store.recoverInterruptedRestore(vaultRoot: fixture.vault)

    #expect(!FileManager.default.fileExists(atPath: earlier.path))
    #expect(FileManager.default.fileExists(atPath: live.appendingPathComponent(".git", isDirectory: true).path))
    #expect(fixture.plaintextFolders().count == 1)
  }
}
