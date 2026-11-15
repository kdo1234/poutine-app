import Foundation
import os
import zlib
import PoutineFileProtection
import PoutineGitCore
import PoutineSyncCore
import PoutineCapture

public struct GitRepoArchiveFileEntry: Equatable, Sendable {
  public let path: String
  public let updatedAt: String
  public let size: Int
}

public struct GitRepoArchiveEntry: Equatable, Sendable {
  public let path: String
  public let name: String
  public let updatedAt: String
  public let size: Int
  /// A password-protected `.tgz.enc` (SY9).
  public let encrypted: Bool
}

public struct GitRepoExtractEntry: Equatable, Sendable {
  public let path: String
  public let name: String
  public let updatedAt: String
  public let size: Int
  public let files: [GitRepoArchiveFileEntry]
}

// The web view's shapes of the listing (shared/contracts/native/plugins/PoutineVault.json).
public extension GitRepoArchiveFileEntry {
  var payload: [String: Any] { ["path": path, "updatedAt": updatedAt, "size": size] }
}

public extension GitRepoArchiveEntry {
  var payload: [String: Any] {
    var payload: [String: Any] = ["path": path, "name": name, "updatedAt": updatedAt, "size": size]
    if encrypted { payload["encrypted"] = true }
    return payload
  }
}

public extension GitRepoExtractEntry {
  var payload: [String: Any] { ["path": path, "name": name, "updatedAt": updatedAt, "size": size, "files": files.map(\.payload)] }
}

public struct GitRepoRestoreResult: Sendable {
  public let backupURL: URL
  /// SY3: where the restore moved the files the backup does not hold; nil when there was none.
  public let leftovers: GitRepoRestoreLeftovers?
}

public extension GitRepoRestoreResult {
  /// The web view's `RestoreResult` without `restoredCommit` (shared/contracts/native/plugins/PoutineVault.json).
  var payload: [String: Any] {
    var result: [String: Any] = [
      "ok": true,
      "backupPath": backupURL.path,
    ]
    if let leftovers { result["leftovers"] = leftovers.payload }
    return result
  }
}

/// Whether the vault has history newer than its latest backup.
public struct GitRepoBackupStatus: Equatable, Sendable {
  public let needsBackup: Bool
  public let archiveCount: Int
  public let latestCommit: String?
  public let latestCommitAt: String?
  public let latestArchiveAt: String?
}

public enum GitRepoArchiveStoreError: LocalizedError, Equatable {
  case missingGitRepo
  case invalidArchive
  case invalidExtract
  case invalidBackupItem
  case unsafePath(String)
  case gzipFailure(String)
  case iCloudDownloadTimeout
  /// The archive's sidecar names another vault format, or it has none (SY13).
  case formatRefused(String)
  /// R13: an entry the tar reader refuses by name (a Windows-reserved name, a case collision).
  case refusedEntry(String)
  /// SY9: an encrypted backup was asked to unpack without a password.
  case passwordRequired
  /// SY9: the password does not open the backup, or the file is damaged.
  case wrongPassword
  /// SY9: an encrypted backup's unpack whose password this app process no longer holds.
  /// SY9: the latest backup is encrypted and no password was given for the safety backup.
  case latestBackupEncrypted
  /// The vault has writes not yet committed and no committer to commit them (it is not open),
  /// so a backup of HEAD would leave them out.
  case unsavedEdits

  public var errorDescription: String? {
    switch self {
    case .missingGitRepo:
      return "Vault does not have a .git directory to archive."
    case .invalidArchive:
      return "Selected archive is not a git repo archive next to this vault."
    case .invalidExtract:
      return "Selected unpacked backup does not contain a .git directory."
    case .invalidBackupItem:
      return "Item is not a valid git repo archive or unpacked backup in the backup directory."
    case .unsafePath(let path):
      return "Archive contains a path outside .git: \(path)"
    case .gzipFailure(let reason), .formatRefused(let reason), .refusedEntry(let reason):
      return reason
    case .iCloudDownloadTimeout:
      return "Timed out waiting for the iCloud item to become available. Please check your connection and try again."
    // The Mac's words (electron/gitRepoBackupStore.ts).
    case .passwordRequired:
      return "This backup is password-protected. Enter its password to unpack it."
    case .wrongPassword:
      return "Wrong password or damaged backup"
    case .latestBackupEncrypted:
      return "Your latest backup is password-protected. Enter the backup password so the safety backup made before restoring is encrypted too."
    case .unsavedEdits:
      return "This vault's latest edits aren't saved to its history yet, so a backup would leave them out. Open the vault and try again."
    }
  }
}

/// What a restore does, for `restoreTracked`: the commit it moves HEAD to, the commit HEAD names
/// before it, how it moves HEAD there and how it moves it back (internal so a test can make an
/// undo fail).
struct RestorePlan {
  let target: String
  let previousHead: String?
  let apply: () async throws -> Void
  let undo: () async throws -> Void
}

/// The iOS vault `.git` backup store (TQ9: moved out of the plugin so it is tested): archive,
/// list, unpack, restore and delete backups in the backup folder.
///
/// - A backup first commits the vault's pending edits through its write queue, then streams
///   `.git` as ustar (`GitBackupTar`, SY7) through `GzipFileWriter` into a temp file (SY11: no
///   whole tar in memory), with a `<archive>.json` sidecar (`GitRepoArchiveSidecar`, SY13).
/// - Unpacking refuses an archive of another vault format, or one without a sidecar, before any
///   byte is unpacked; nothing is converted (STORE-6).
/// - A restore's safety backup is skipped when the latest archive's refs digest is the vault's.
/// - SY9: a backup with a password is a `.tgz.enc` (`BackupGcm`, the Mac's format). Its
///   plaintext (the decrypted `.tgz` and the unpack) lives only in `plaintextRoot`, the app's own
///   temporary folder, never in the backup folder, which is often iCloud Drive. The password an
///   encrypted backup was unpacked with stays in process memory (never on disk), so the restore's
///   safety backup is encrypted with it; when the latest backup is encrypted, the safety backup
///   needs a password too. An encrypted backup's unpack is removed when its restore ends, done or
///   failed, and launch recovery removes whatever an earlier run left in `plaintextRoot`.
/// - Both restores settle through `InPlaceGitRestore` (a fresh one swaps `.git`, an in-place one
///   moves the branch) and write only inside the vault and the backup folder, never beside the vault.
public final class GitRepoArchiveStore: Sendable {
  private var fileManager: FileManager { .default }
  private let appVersion: String
  private let logger: PoutineNativeLogging
  /// The Apple no-follow walk; the plugin edge injects it (SYNC-5).
  private let symlinkWalk: RestoreSymlinkWalk

  /// SY9: where an encrypted backup's plaintext lives, one folder per operation.
  private let plaintextRoot: URL

  /// SY9: an encrypted backup's unpack, with the password it was unpacked with and the backup
  /// folder it belongs to, and every plaintext folder an operation is using. One per process
  /// (APP-5), in memory only.
  private struct PlaintextRegistry: Sendable {
    var unpacks: [String: (password: String, backupDirectory: String)] = [:]
    var liveFolders: Set<String> = []
  }
  private static let plaintext = OSAllocatedUnfairLock(initialState: PlaintextRegistry())

  public static let defaultPlaintextRoot = FileManager.default.temporaryDirectory
    .appendingPathComponent("poutine-backup-plaintext", isDirectory: true)

  public init(
    symlinkWalk: RestoreSymlinkWalk,
    appVersion: String? = VaultFormatGate.appVersion,
    plaintextRoot: URL = GitRepoArchiveStore.defaultPlaintextRoot,
    logger: PoutineNativeLogging = PoutineNativeLogger(category: "git-archive"),
  ) {
    // The path rules are the TypeScript bundle. One runtime for the process (RULE-1, SYNC-5).
    GitBackupTar.installRuntime(PoutineMobileJSRuntime.factory)
    self.symlinkWalk = symlinkWalk
    self.logger = logger
    self.appVersion = appVersion ?? ""
    self.plaintextRoot = plaintextRoot.resolvingSymlinksInPath()
  }

  /// A `.tgz`, or with a non-empty `password` a `.tgz.enc` (SY9).
  public func createArchive(vaultRoot: URL, backupDirectory: URL, password: String? = nil, progress: (@Sendable (String) -> Void)? = nil) async throws -> URL {
    let password = password.flatMap { $0.isEmpty ? nil : $0 }
    let gitURL = vaultRoot.appendingPathComponent(".git", isDirectory: true)
    var isDir: ObjCBool = false
    guard fileManager.fileExists(atPath: gitURL.path, isDirectory: &isDir), isDir.boolValue else {
      throw GitRepoArchiveStoreError.missingGitRepo
    }

    // SY11: the vault's pending edits are committed through its write queue (as the Mac
    // flushes before a backup), so the backup's HEAD holds them and a restore, which checks
    // out HEAD, brings them back. Staging alone left them out of every restore.
    progress?("Saving vault history…")
    let libgit2 = BundledLibGit2RepositoryDriver()
    let queue = VaultWriteQueue.forVault(vaultRoot)
    do {
      // Without a committer (the vault is not open) the snapshot commits nothing: refuse
      // rather than archive a HEAD that misses the queue's uncommitted writes.
      if try await !queue.commit(.snapshot, label: "Backup"), !queue.pendingPaths.isEmpty {
        throw GitRepoArchiveStoreError.unsavedEdits
      }
    } catch {
      logger.exception("native.git_archive.commit.failed", error, .safe([
        "vaultPath": .pathToken(vaultRoot),
      ]))
      throw error
    }
    do {
      progress?("Packing git objects…")
      _ = try await libgit2.compactReachableObjectsForBackup(repoPath: vaultRoot)
    } catch {
      logger.exception("native.git_archive.compact.failed", error, .safe([
        "vaultPath": .pathToken(vaultRoot),
      ]))
    }
    // The tree restore would refuse is refused here too (RestorableTreeRule), so no backup is made that cannot be restored.
    try await libgit2.assertTreeRestorable(repoPath: vaultRoot)
    let refs = try await libgit2.refsState(repoPath: vaultRoot)
    let sidecar = GitRepoArchiveSidecar(appVersion: appVersion, headCommit: refs.headCommit, refsDigest: refs.refsDigest)

    let archiveURL = try nextArchiveURL(vaultRoot: vaultRoot, backupDirectory: backupDirectory, suffix: password == nil ? Self.plainSuffix : Self.encryptedSuffix)
    return try await offMainThread {
      progress?("Writing backup file…")
      if let password {
        let folder = try self.newPlaintextFolder()
        defer { self.removePlaintextFolder(folder) }
        let plain = folder.appendingPathComponent("backup.tgz")
        try self.writeTarGzip(gitURL: gitURL, to: plain)
        progress?("Encrypting backup…")
        try BackupGcm.encrypt(plain: plain, to: archiveURL, password: password)
      } else {
        try self.writeTarGzip(gitURL: gitURL, to: archiveURL)
      }
      do {
        try sidecar.write(archive: archiveURL)
      } catch {
        // An archive without its sidecar is refused by every restore: it is not kept.
        _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item", absentIfMissing: true, { try self.fileManager.removeItem(at: archiveURL) })
        throw error
      }
      return archiveURL
    }
  }

  /// Lists all backup archives and unpacked extracts in `backupDirectory`.
  /// The extract file list is the extracted `.git`'s index (or HEAD tree), so the user sees
  /// vault files, not raw git objects.
  public func listArchives(vaultRoot _: URL, backupDirectory: URL) async throws -> (archives: [GitRepoArchiveEntry], extracts: [GitRepoExtractEntry]) {
    let backupDir = backupDirectory.standardizedFileURL
    let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey, .isDirectoryKey]
    let entries = fileManager.fileExists(atPath: backupDir.path)
      ? try fileManager.contentsOfDirectory(at: backupDir, includingPropertiesForKeys: keys)
      : []
    var archives: [GitRepoArchiveEntry] = []
    var extracts: [GitRepoExtractEntry] = []
    for url in entries {
      let values = try url.resourceValues(forKeys: Set(keys))
      if values.isDirectory == true, Self.isUnpackedBackupName(url.lastPathComponent) {
        var isDir: ObjCBool = false
        guard fileManager.fileExists(atPath: url.appendingPathComponent(".git", isDirectory: true).path, isDirectory: &isDir), isDir.boolValue else { continue }
        let files = await listExtractFiles(extractURL: url.standardizedFileURL)
        extracts.append(GitRepoExtractEntry(path: url.path, name: url.lastPathComponent, updatedAt: Self.formatDate(values.contentModificationDate), size: 0, files: files))
      } else if values.isDirectory != true, Self.isArchiveName(url.lastPathComponent) {
        archives.append(GitRepoArchiveEntry(
          path: url.path,
          name: url.lastPathComponent,
          updatedAt: Self.formatDate(values.contentModificationDate),
          size: values.fileSize ?? 0,
          encrypted: Self.isEncryptedArchiveName(url.lastPathComponent)
        ))
      }
    }
    // SY9: this folder's encrypted unpacks, which live in the app's temporary folder.
    for url in encryptedUnpacks(of: backupDirectory) {
      let updatedAt = (SurfacedMobileFailure.optional("mobile.git_repo_archive_store.resource_values", absentIfMissing: true, { try url.resourceValues(forKeys: [.contentModificationDateKey]) }))?.contentModificationDate
      let files = await listExtractFiles(extractURL: url)
      extracts.append(GitRepoExtractEntry(path: url.path, name: url.lastPathComponent, updatedAt: Self.formatDate(updatedAt), size: 0, files: files))
    }
    archives.sort { $0.updatedAt > $1.updatedAt }
    extracts.sort { $0.updatedAt > $1.updatedAt }
    return (archives, extracts)
  }

  /// Unpacks `archivePath` as `<name>.unpacked`: a plain backup next to it, an encrypted one in
  /// its own folder under `plaintextRoot` (SY9). Refused, before anything is unpacked, when the
  /// archive's sidecar names another vault format or is missing, or when it is encrypted and
  /// `password` is empty.
  public func extractArchive(vaultRoot _: URL, archivePath: String, backupDirectory: URL, password: String? = nil, progress: (@Sendable (String) -> Void)? = nil) async throws -> URL {
    let archiveURL = try siblingArchiveURL(path: archivePath, backupDirectory: backupDirectory)
    let encrypted = Self.isEncryptedArchiveName(archiveURL.lastPathComponent)
    let password = encrypted ? password.flatMap { $0.isEmpty ? nil : $0 } : nil
    if encrypted, password == nil { throw GitRepoArchiveStoreError.passwordRequired }
    // The archive may be an iCloud placeholder.
    progress?("Checking availability…")
    try await ensureLocallyAvailable(archiveURL)
    let sidecarURL = GitRepoArchiveSidecar.url(forArchive: archiveURL)
    if fileManager.fileExists(atPath: sidecarURL.path) { try await ensureLocallyAvailable(sidecarURL) }
    if let refusal = GitRepoArchiveSidecar.formatRefusal(GitRepoArchiveSidecar.read(archive: archiveURL)) {
      throw GitRepoArchiveStoreError.formatRefused(refusal)
    }
    try Task.checkCancellation()
    let extractName = Self.extractName(forArchive: archiveURL.lastPathComponent)
    // An earlier unpack of this backup is replaced.
    for earlier in encryptedUnpacks(of: backupDirectory) where earlier.lastPathComponent == extractName {
      dropEncryptedUnpack(earlier)
    }
    let plaintextFolder = password == nil ? nil : try newPlaintextFolder()
    let extractURL = (plaintextFolder ?? archiveURL.deletingLastPathComponent()).appendingPathComponent(extractName, isDirectory: true)
    return try await offMainThread {
      var tgzURL = archiveURL
      var decrypted: URL?
      defer {
        if let url = decrypted {
          _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_2", absentIfMissing: true, { try self.fileManager.removeItem(at: url) })
        }
      }
      do {
        _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_3", absentIfMissing: true, { try self.fileManager.removeItem(at: extractURL) })
        if let password, let plaintextFolder {
          progress?("Decrypting backup…")
          let plain = plaintextFolder.appendingPathComponent("backup.tgz")
          decrypted = plain
          try BackupGcm.decrypt(archive: archiveURL, to: plain, password: password)
          tgzURL = plain
        }
        try self.fileManager.createDirectory(at: extractURL, withIntermediateDirectories: true)
        try VaultFileProtection.apply(.readable, to: extractURL, fileManager: self.fileManager)
        progress?("Unpacking files (0)…")
        let entryCount = try self.extractGzipTarArchive(tgzURL, to: extractURL) { unpacked, _ in
          if unpacked == 1 || unpacked % 25 == 0 { progress?("Unpacking files (\(unpacked))…") }
        }
        progress?("Unpacking files (\(entryCount))…")
        if let password {
          let backupFolder = backupDirectory.resolvingSymlinksInPath().path
          Self.plaintext.withLock { $0.unpacks[extractURL.resolvingSymlinksInPath().path] = (password, backupFolder) }
        }
        _ = try self.siblingExtractURL(path: extractURL.path, backupDirectory: backupDirectory)
        return extractURL
      } catch {
        self.logger.exception("native.git_archive.extract.failed", error, .safe([
          "archivePath": .pathToken(archiveURL),
        ]))
        if let plaintextFolder {
          Self.plaintext.withLock { _ = $0.unpacks.removeValue(forKey: extractURL.resolvingSymlinksInPath().path) }
          self.removePlaintextFolder(plaintextFolder)
        } else {
          _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_4", absentIfMissing: true, { try self.fileManager.removeItem(at: extractURL) })
        }
        throw error
      }
    }
  }

  /// A fresh restore: a new repository whose one commit holds the backup's files, swapped in
  /// as an in-place restore swaps the backup's `.git`. It is built in
  /// the contract's `freshStagingPath` inside the vault and its leftovers go to its
  /// `leftoversFolder` there, so a vault in a picked folder whose parent can't be written restores too.
  public func restoreExtractFresh(vaultRoot: URL, extractPath: String, backupDirectory: URL, password: String? = nil, progress: (@Sendable (String) -> Void)? = nil) async throws -> GitRepoRestoreResult {
    let extractURL = try siblingExtractURL(path: extractPath, backupDirectory: backupDirectory)
    defer { dropEncryptedUnpack(extractURL) }
    // Before anything opens the backup's `.git` (libgit2 reads its config, hooks and alternates):
    // links refused, config replaced, hooks and alternates removed.
    try sanitizeUntrustedGitDir(extractURL.appendingPathComponent(".git", isDirectory: true), fileManager: fileManager)
    let backupURL = try await backupArchiveBeforeRestore(vaultRoot: vaultRoot, extractURL: extractURL, backupDirectory: backupDirectory, enteredPassword: password, progress: progress)
    // Never through a symlinked `.poutine` (SEC, as the Mac): the folder above it is checked
    // before anything is removed or written there.
    guard RestoreSurvivors.parentsAreFolders(RestoreContract.freshStagingPath, in: vaultRoot, fileManager: fileManager) else {
      throw RestoreFolderRefusedError(path: RestoreContract.freshStagingPath)
    }
    let stagingURL = RestoreSurvivors.url(RestoreContract.freshStagingPath, in: vaultRoot)
    _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_5", absentIfMissing: true, { try fileManager.removeItem(at: stagingURL) })
    defer { _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_6", absentIfMissing: true, { try fileManager.removeItem(at: stagingURL) })}

    progress?("Preparing fresh working tree…")
    try RestoreSurvivors.ensureDirectory(RestoreContract.freshStagingPath, in: vaultRoot, fileManager: fileManager)
    try await BundledLibGit2RepositoryDriver().checkoutWorkingTree(gitDir: extractURL.appendingPathComponent(".git", isDirectory: true), workTree: stagingURL)
    _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_7", absentIfMissing: true, { try fileManager.removeItem(at: stagingURL.appendingPathComponent(".git", isDirectory: true)) })

    progress?("Creating fresh git repo…")
    let libgit2 = BundledLibGit2RepositoryDriver()
    // SY6: the new history names the roots it replaces, so a peer still on the old history
    // refuses to merge it and asks its user (FreshRestoreHistory, UnrelatedHistoryRule).
    let replacedRoots = try await libgit2.rootCommits(repoPath: vaultRoot)
      + libgit2.rootCommits(repoPath: extractURL.appendingPathComponent(".git", isDirectory: true))
    try await libgit2.ensureRepository(at: stagingURL, mainBranch: GitRefPolicy.mainBranch, deviceBranch: GitRefPolicy.mainBranch)
    try await libgit2.stageAllVaultFiles(repoPath: stagingURL, excluding: MobileVaultBootstrapper.gitExcludedPaths)
    let freshCommit = try await libgit2.commit(
      repoPath: stagingURL,
      message: FreshRestoreHistory.commitMessage(replacing: replacedRoots),
      identity: GitCommitIdentity(name: "Poutine", email: "poutine@local"),
      branch: GitRefPolicy.mainBranch
    )
    guard let freshCommit else { throw LibGit2RepositoryError.operationFailed("The fresh restore made no commit.") }
    let freshGitDir = stagingURL.appendingPathComponent(".git", isDirectory: true)
    let previousHead = try await libgit2.headCommit(repoPath: vaultRoot)
    return try await restoreTracked(vaultRoot: vaultRoot, backupURL: backupURL, progress: progress, plan: RestorePlan(
      target: freshCommit,
      previousHead: previousHead,
      apply: { [fileManager] in
        progress?("Replacing .git directory…")
        try InPlaceGitRestore.replaceGitDirectory(vaultRoot: vaultRoot, sourceGitDir: freshGitDir, fileManager: fileManager)
      },
      undo: { [fileManager] in try InPlaceGitRestore.swapBack(vaultRoot: vaultRoot, fileManager: fileManager) }
    ))
  }

  /// An in-place restore is a forward commit on top of the vault's own history (SY6,
  /// `commitRestoreForward`): the backup's `.git` is only the source of its tree's objects.
  public func restoreExtract(vaultRoot: URL, extractPath: String, backupDirectory: URL, password: String? = nil, progress: (@Sendable (String) -> Void)? = nil) async throws -> GitRepoRestoreResult {
    let extractURL = try siblingExtractURL(path: extractPath, backupDirectory: backupDirectory)
    defer { dropEncryptedUnpack(extractURL) }
    let backupURL = try await backupArchiveBeforeRestore(vaultRoot: vaultRoot, extractURL: extractURL, backupDirectory: backupDirectory, enteredPassword: password, progress: progress)
    let backupGitDir = extractURL.appendingPathComponent(".git", isDirectory: true)
    let driver = BundledLibGit2RepositoryDriver()
    let restore = try await driver.commitRestoreForward(repoPath: vaultRoot, backupGitDir: backupGitDir, branch: GitRefPolicy.mainBranch)
    return try await restoreTracked(vaultRoot: vaultRoot, backupURL: backupURL, progress: progress, plan: RestorePlan(
      target: restore.commit,
      previousHead: restore.parent,
      apply: { try await driver.moveRestoreRef(repoPath: vaultRoot, branch: GitRefPolicy.mainBranch, from: restore.parent, to: restore.commit) },
      undo: { try await driver.moveRestoreRef(repoPath: vaultRoot, branch: GitRefPolicy.mainBranch, from: restore.commit, to: restore.parent) }
    ))
  }

  /// Both restores, the Mac's `restoreInVault` rules: device-local state stays where it is (SY2).
  /// The marker, written first, names the restore's commit, the vault's commit before it and the
  /// leftovers: the other files the index does not track, which move to a new leftovers folder
  /// so no checkout writes over one (SY3). `apply` moves HEAD and `InPlaceGitRestore.settle` makes
  /// the tree match it. A failure in this session is undone at once (`undo`, then settle back):
  /// the vault is as it was (the leftovers go back) or, when the undo did not take, fully
  /// restored; never a mixed tree. When neither can finish, the marker stays: nothing commits
  /// until launch recovery settles it, and the leftovers stay aside so it overwrites none.
  func restoreTracked(
    vaultRoot: URL,
    backupURL: URL,
    progress: (@Sendable (String) -> Void)?,
    plan: RestorePlan
  ) async throws -> GitRepoRestoreResult {
    progress?("Listing tracked files…")
    let leftovers = try await listRestoreSurvivors(vaultRoot).leftovers
    let folder = leftovers.isEmpty ? nil : RestoreSurvivors.nextFolder(vaultRoot: vaultRoot, fileManager: fileManager)
    try InPlaceGitRestore.writeMarker(vaultRoot: vaultRoot, RestoreMarker(
      target: plan.target,
      previousHead: plan.previousHead,
      leftovers: folder.map { RestoreMarker.Leftovers(folder: "\(RestoreContract.leftoversFolder)/\($0.lastPathComponent)", paths: leftovers) }
    ))
    do {
      if let folder { try RestoreSurvivors.moveAside(leftovers, into: folder, vaultRoot: vaultRoot, fileManager: fileManager) }
    } catch {
      InPlaceGitRestore.removeMarker(vaultRoot: vaultRoot)
      throw error
    }
    let settle = { [fileManager, symlinkWalk] in
      try await InPlaceGitRestore.settle(
        vaultRoot: vaultRoot,
        mover: RestoreSurvivors.mover(vaultRoot: vaultRoot),
        fileManager: fileManager,
        symlinkWalk: symlinkWalk
      )
    }
    var settled: SettledRestore
    do {
      try await plan.apply()
      progress?("Restoring files…")
      settled = try await settle()
    } catch let applyError {
      // N6: a failed undo is never dropped; it is logged with where the vault ended up, and the
      // error names it when the vault cannot settle either.
      var undoError: Error?
      do { try await plan.undo() } catch { undoError = error }
      do {
        settled = try await settle()
      } catch {
        logRestoreUndoFailure(undoError, settled: "unsettled", vaultRoot: vaultRoot)
        throw RestoreUnsettledError(underlying: applyError, undo: undoError, settle: error, folder: folder)
      }
      logRestoreUndoFailure(undoError, settled: settled.restored ? "restored" : "as-before", vaultRoot: vaultRoot)
      if !settled.restored { throw RestoreSurvivors.failure(applyError, folder: settled.folder, stranded: settled.stranded) }
    }
    await RestoreSurvivors.flagConflictInboxBeforeRestore(vaultRoot)
    return GitRepoRestoreResult(backupURL: backupURL, leftovers: RestoreSurvivors.inFolder(settled))
  }

  /// N6: a restore's undo failed; `settled` says where the vault ended up after it.
  private func logRestoreUndoFailure(_ error: Error?, settled: String, vaultRoot: URL) {
    guard let error else { return }
    logger.exception("native.git_archive.restore_undo_failed", error, .safe([
      "repoPath": .pathToken(vaultRoot),
      "settled": .string(settled),
    ]))
  }

  /// The live vault's untracked files, against its own index (the Mac lists them with git).
  private func listRestoreSurvivors(_ vaultRoot: URL) async throws -> RestoreSurvivors.Listed {
    let tracked = try await BundledLibGit2RepositoryDriver().listIndexedFiles(repoPath: vaultRoot)
    return RestoreSurvivors.list(vaultRoot: vaultRoot, tracked: Set(tracked), fileManager: fileManager)
  }

  /// Settles a restore a killed app left unsettled (`InPlaceGitRestore.recover`). Call once at
  /// app start after the vault root is known, before any `commitLocalChanges`. Returns the
  /// leftovers folder and the files in it when settling moved any aside, so the user is told.
  @discardableResult
  public func recoverInterruptedRestore(vaultRoot: URL) async -> GitRepoRestoreLeftovers? {
    removeEarlierRunsPlaintext()
    // A fresh restore stopped before its swap leaves only its staging: the vault is untouched.
    if RestoreSurvivors.parentsAreFolders(RestoreContract.freshStagingPath, in: vaultRoot, fileManager: fileManager) {
      _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_8", absentIfMissing: true, { try fileManager.removeItem(at: RestoreSurvivors.url(RestoreContract.freshStagingPath, in: vaultRoot)) })
    }
    do {
      let settled = try await InPlaceGitRestore.recover(
        vaultRoot: vaultRoot,
        mover: RestoreSurvivors.mover(vaultRoot: vaultRoot),
        fileManager: fileManager,
        symlinkWalk: symlinkWalk
      )
      return settled.flatMap(RestoreSurvivors.inFolder)
    } catch {
      logger.exception("native.git_archive.restore_checkout_failed", error, .safe([
        "repoPath": .pathToken(vaultRoot),
      ]))
      return nil
    }
  }

  /// Launch argument of UI tests: the vault needs no backup, so the modal reminder stays out of the way.
  public static let uiTestArgument = "--poutine-ui-test"
  /// Launch argument that lets a UI test of the reminder itself see the real answer under `uiTestArgument`.
  public static let uiTestBackupReminderArgument = "--poutine-ui-test-backup-reminder"

  /// UI tests run on whatever vault the simulator holds. Its unbacked commits would open the modal
  /// "Back up your vault?" reminder, which makes the app behind it inert, over every test: under
  /// `uiTestArgument` the vault needs no backup, unless `uiTestBackupReminderArgument` opts back in.
  static func uiTestSilencesBackupReminder(arguments: [String]) -> Bool {
    arguments.contains(uiTestArgument) && !arguments.contains(uiTestBackupReminderArgument)
  }

  /// A backup is due when the vault's latest commit is within `sinceHours` and newer than the
  /// latest archive.
  public func backupStatus(vaultRoot: URL, backupDirectory: URL, sinceHours: Double, now: Date = Date()) async throws -> GitRepoBackupStatus {
    #if DEBUG
      if Self.uiTestSilencesBackupReminder(arguments: ProcessInfo.processInfo.arguments) {
        return GitRepoBackupStatus(needsBackup: false, archiveCount: 0, latestCommit: nil, latestCommitAt: nil, latestArchiveAt: nil)
      }
    #endif
    let archives = try await listArchives(vaultRoot: vaultRoot, backupDirectory: backupDirectory).archives
    let latestArchiveAt = archives.first?.updatedAt
    guard let latest = try await BundledLibGit2RepositoryDriver().commitLog(repoPath: vaultRoot, maxCount: 1).first,
          let latestCommitDate = Self.parseDate(latest.committedAt) else {
      return GitRepoBackupStatus(needsBackup: false, archiveCount: archives.count, latestCommit: nil, latestCommitAt: nil, latestArchiveAt: nil)
    }
    let cutoff = now.addingTimeInterval(-max(sinceHours, 1) * 60 * 60)
    let archiveIsOlder = latestArchiveAt.flatMap(Self.parseDate).map { $0 < latestCommitDate } ?? true
    return GitRepoBackupStatus(
      needsBackup: latestCommitDate >= cutoff && archiveIsOlder,
      archiveCount: archives.count,
      latestCommit: latest.revision,
      latestCommitAt: latest.committedAt,
      latestArchiveAt: latestArchiveAt
    )
  }

  /// Deletes an archive (with its sidecar) or an unpacked backup; anything else, or anything
  /// outside the backup folder, is refused.
  public func deleteItem(path: String, backupDirectory: URL) throws {
    let itemURL = URL(fileURLWithPath: path)
    let name = itemURL.lastPathComponent
    // Both sides resolved: /var and /private/var name the same folder on iOS.
    if encryptedUnpacks(of: backupDirectory).contains(itemURL.resolvingSymlinksInPath()) {
      dropEncryptedUnpack(itemURL)
      return
    }
    guard itemURL.resolvingSymlinksInPath().deletingLastPathComponent().path == backupDirectory.resolvingSymlinksInPath().path,
          Self.isArchiveName(name) || Self.isUnpackedBackupName(name) else {
      throw GitRepoArchiveStoreError.invalidBackupItem
    }
    try removeBackupItem(itemURL)
    let sidecarURL = GitRepoArchiveSidecar.url(forArchive: itemURL)
    if Self.isArchiveName(name), fileManager.fileExists(atPath: sidecarURL.path) {
      try removeBackupItem(sidecarURL)
    }
  }

  // MARK: - Private

  private func offMainThread<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      DispatchQueue.global(qos: .utility).async {
        continuation.resume(with: Result { try body() })
      }
    }
  }

  private func removeBackupItem(_ url: URL) throws {
    do {
      try fileManager.removeItem(at: url)
    } catch {
      try makeWritable(url)
      try fileManager.removeItem(at: url)
    }
  }

  private func makeWritable(_ url: URL) throws {
    var isDirectory: ObjCBool = false
    guard fileManager.fileExists(atPath: url.path, isDirectory: &isDirectory) else { return }
    try VaultFileProtection.apply(.ownerOnly, to: url, fileManager: fileManager)
    guard isDirectory.boolValue, let children = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.contents_of_directory", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: url, includingPropertiesForKeys: nil) }) else { return }
    try children.forEach(makeWritable)
  }

  /// SY9/SY13/SY14: the restore's safety copy of the live vault. It is encrypted with the
  /// password the backup was unpacked with, or, when the latest backup is encrypted, with the
  /// one entered. A plain latest archive whose refs digest is the vault's is reused.
  private func backupArchiveBeforeRestore(
    vaultRoot: URL,
    extractURL: URL,
    backupDirectory: URL,
    enteredPassword: String?,
    progress: (@Sendable (String) -> Void)?
  ) async throws -> URL {
    let unpackPassword = Self.plaintext.withLock { $0.unpacks[extractURL.resolvingSymlinksInPath().path]?.password }
    progress?("Checking existing backup…")
    let latest = latestArchive(vaultRoot: vaultRoot, backupDirectory: backupDirectory)
    let latestEncrypted = latest.map { Self.isEncryptedArchiveName($0.lastPathComponent) } ?? false
    let password = unpackPassword ?? (latestEncrypted ? enteredPassword.flatMap { $0.isEmpty ? nil : $0 } : nil)
    if latestEncrypted, password == nil { throw GitRepoArchiveStoreError.latestBackupEncrypted }
    if password == nil, let latest, let sidecar = GitRepoArchiveSidecar.read(archive: latest),
       GitRepoArchiveSidecar.formatRefusal(sidecar) == nil,
       let current = await SurfacedMobileFailure.optional("mobile.git_repo_archive_store.bundled_lib_git2_repository_driver", { try await BundledLibGit2RepositoryDriver().refsState(repoPath: vaultRoot) }),
       sidecar.refsDigest == current.refsDigest {
      return latest
    }
    progress?("Creating safety backup…")
    return try await createArchive(vaultRoot: vaultRoot, backupDirectory: backupDirectory, password: password, progress: progress)
  }

  /// The newest archive of this vault, plain or encrypted.
  private func latestArchive(vaultRoot: URL, backupDirectory: URL) -> URL? {
    let prefix = Self.archivePrefix(vaultRoot: vaultRoot)
    let keys: [URLResourceKey] = [.contentModificationDateKey, .isRegularFileKey]
    return ((SurfacedMobileFailure.optional("mobile.git_repo_archive_store.contents_of_directory_2", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: backupDirectory, includingPropertiesForKeys: keys) })) ?? [])
      .filter { $0.lastPathComponent.hasPrefix(prefix) && Self.isArchiveName($0.lastPathComponent) }
      .compactMap { url -> (url: URL, date: Date)? in
        let values = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.resource_values_2", absentIfMissing: true, { try url.resourceValues(forKeys: Set(keys)) })
        guard values?.isRegularFile == true else { return nil }
        return (url, values?.contentModificationDate ?? .distantPast)
      }
      .max { $0.date < $1.date }?.url
  }

  /// SY9: an encrypted backup's decrypted unpack is removed with its plaintext folder, and its
  /// password forgotten, when its restore ends (done, failed or cancelled). A plain backup's
  /// unpack stays.
  private func dropEncryptedUnpack(_ extractURL: URL) {
    let path = extractURL.resolvingSymlinksInPath().path
    guard Self.plaintext.withLock({ $0.unpacks.removeValue(forKey: path) }) != nil else { return }
    removePlaintextFolder(URL(fileURLWithPath: path).deletingLastPathComponent())
  }

  /// The encrypted unpacks of `backupDirectory` this process made, that are still there.
  private func encryptedUnpacks(of backupDirectory: URL) -> [URL] {
    let backupFolder = backupDirectory.resolvingSymlinksInPath().path
    return Self.plaintext.withLock { registry in registry.unpacks.filter { $0.value.backupDirectory == backupFolder }.map(\.key) }
      .map { URL(fileURLWithPath: $0, isDirectory: true) }
      .filter { fileManager.fileExists(atPath: $0.appendingPathComponent(".git", isDirectory: true).path) }
  }

  /// SY9: a new folder, readable only by this app's user, for one operation's plaintext.
  private func newPlaintextFolder() throws -> URL {
    let folder = plaintextRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
    Self.plaintext.withLock { _ = $0.liveFolders.insert(folder.path) }
    do {
      try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
      try VaultFileProtection.apply(.ownerOnly, to: folder, fileManager: fileManager)
    } catch {
      removePlaintextFolder(folder)
      throw error
    }
    return folder
  }

  private func removePlaintextFolder(_ folder: URL) {
    _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_backup_item", absentIfMissing: true, { try removeBackupItem(folder) })
    Self.plaintext.withLock { _ = $0.liveFolders.remove(folder.path) }
  }

  /// SY9 launch recovery: plaintext an earlier run left (killed mid-unpack, or unpacked and
  /// never restored) is removed; its password went with that run, so it could never restore.
  private func removeEarlierRunsPlaintext() {
    let live = Self.plaintext.withLock { $0.liveFolders }
    for folder in (SurfacedMobileFailure.optional("mobile.git_repo_archive_store.contents_of_directory_3", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: plaintextRoot, includingPropertiesForKeys: nil) })) ?? []
    where !live.contains(folder.resolvingSymlinksInPath().path) {
      _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_backup_item_2", absentIfMissing: true, { try removeBackupItem(folder) })
    }
  }

  /// Backup names come from the restore contract, as on the Mac (src/domain/backupNames.ts).
  static let plainSuffix = RestoreContract.plainArchiveSuffix
  static let encryptedSuffix = RestoreContract.encryptedArchiveSuffix

  static func isArchiveName(_ name: String) -> Bool {
    name.hasSuffix(plainSuffix) || isEncryptedArchiveName(name)
  }

  static func isEncryptedArchiveName(_ name: String) -> Bool {
    name.hasSuffix(encryptedSuffix)
  }

  /// `<stem>.tgz` and `<stem>.tgz.enc` both unpack to `<stem>.unpacked`.
  static func extractName(forArchive name: String) -> String {
    let suffix = isEncryptedArchiveName(name) ? encryptedSuffix : plainSuffix
    return "\(name.dropLast(suffix.count))\(RestoreContract.unpackedSuffix)"
  }

  /// Waits (up to 60 s) for a ubiquitous (iCloud) item to be downloaded before it is read.
  private func ensureLocallyAvailable(_ url: URL) async throws {
    guard let status = (SurfacedMobileFailure.optional("mobile.git_repo_archive_store.resource_values_3", absentIfMissing: true, { try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]) }))?.ubiquitousItemDownloadingStatus,
          status != .current else { return }
    try fileManager.startDownloadingUbiquitousItem(at: url)
    let deadline = Date().addingTimeInterval(60)
    while Date() < deadline {
      try await Task.sleep(nanoseconds: 250_000_000)
      if (SurfacedMobileFailure.optional("mobile.git_repo_archive_store.resource_values_4", absentIfMissing: true, { try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]) }))?.ubiquitousItemDownloadingStatus == .current { return }
    }
    throw GitRepoArchiveStoreError.iCloudDownloadTimeout
  }

  static func archivePrefix(vaultRoot: URL) -> String {
    "\(vaultRoot.lastPathComponent)-git-repo-"
  }

  private func nextArchiveURL(vaultRoot: URL, backupDirectory: URL, suffix: String) throws -> URL {
    _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.create_directory", { try fileManager.createDirectory(at: backupDirectory, withIntermediateDirectories: true) })
    let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day, .hour, .minute, .second], from: Date())
    let stamp = String(format: "%02d%02d%02d-%02d%02d%02d", (parts.year ?? 0) % 100, parts.month ?? 0, parts.day ?? 0, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0)
    let baseName = "\(Self.archivePrefix(vaultRoot: vaultRoot))\(stamp)"
    // The restore contract's stem rule (the Mac's nextFreeGitRepoBackupStem): a stem no archive
    // of either kind or unpack has, so a plain and an encrypted backup made in one second never
    // share one unpack name.
    let taken = { (stem: String) in
      RestoreContract.backupNameSuffixes.contains { self.fileManager.fileExists(atPath: backupDirectory.appendingPathComponent(stem + $0).path) }
    }
    var stem = baseName
    var index = 2
    while taken(stem) {
      stem = "\(baseName)-\(index)"
      index += 1
    }
    return backupDirectory.appendingPathComponent(stem + suffix)
  }

  /// `path` resolved, when it is an archive directly in the backup folder (both sides resolve
  /// the /var ↔ /private/var alias).
  private func siblingArchiveURL(path: String, backupDirectory: URL) throws -> URL {
    let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
    guard url.deletingLastPathComponent().path == backupDirectory.resolvingSymlinksInPath().path,
          Self.isArchiveName(url.lastPathComponent) else {
      throw GitRepoArchiveStoreError.invalidArchive
    }
    return url
  }

  /// `path` resolved, when it is an unpack directly in the backup folder or one of its encrypted
  /// unpacks (SY9), with a `.git` folder.
  private func siblingExtractURL(path: String, backupDirectory: URL) throws -> URL {
    let url = URL(fileURLWithPath: path).resolvingSymlinksInPath()
    let backupFolder = backupDirectory.resolvingSymlinksInPath().path
    let encryptedUnpack = Self.plaintext.withLock { $0.unpacks[url.path]?.backupDirectory == backupFolder }
    guard encryptedUnpack || url.deletingLastPathComponent().path == backupFolder,
          Self.isUnpackedBackupName(url.lastPathComponent),
          Self.isRealDirectory(URL(fileURLWithPath: path), fileManager),
          Self.isRealDirectory(url.appendingPathComponent(".git", isDirectory: true), fileManager) else {
      throw GitRepoArchiveStoreError.invalidExtract
    }
    return url
  }

  /// A folder that is itself a folder, a link to one not counting (lstat, not followed).
  private static func isRealDirectory(_ url: URL, _ fileManager: FileManager) -> Bool {
    (SurfacedMobileFailure.optional("mobile.git_repo_archive_store.attributes_of_item_dir", absentIfMissing: true, path: url, { try fileManager.attributesOfItem(atPath: url.path) }))?[.type] as? FileAttributeType == .typeDirectory
  }

  private static func isUnpackedBackupName(_ name: String) -> Bool {
    name.hasSuffix(RestoreContract.unpackedSuffix)
  }

  private static func formatDate(_ date: Date?) -> String {
    date.map { Date.ISO8601FormatStyle(includingFractionalSeconds: true).format($0) } ?? ""
  }

  private static func parseDate(_ value: String) -> Date? {
    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value)) // best-effort: a timestamp of another shape is tried next
  }

  // MARK: gzip

  /// Streams `.git` as a tar through gzip into a temp file beside `archiveURL`, then moves it
  /// in (SY11): no whole tar or gzip is ever held in memory.
  private func writeTarGzip(gitURL: URL, to archiveURL: URL) throws {
    let tempURL = archiveURL.deletingLastPathComponent().appendingPathComponent(".\(archiveURL.lastPathComponent).partial-\(UUID().uuidString)")
    let writer = try GzipFileWriter(url: tempURL)
    do {
      try GitBackupTar.archive(gitDirectory: gitURL, fileManager: fileManager, write: writer.write)
      try writer.finish()
      if fileManager.fileExists(atPath: archiveURL.path) { try fileManager.removeItem(at: archiveURL) }
      try fileManager.moveItem(at: tempURL, to: archiveURL)
    } catch {
      writer.abandon()
      _ = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.remove_item_9", absentIfMissing: true, { try fileManager.removeItem(at: tempURL) })
      if case GitBackupTarError.symbolicLink(let path) = error {
        throw GitRepoArchiveStoreError.refusedEntry("This vault can't be backed up: .git holds a symbolic link (\(path)).")
      }
      if case GitBackupTarError.changedWhileArchived = error {
        throw GitRepoArchiveStoreError.gzipFailure("A git file changed size while it was archived.")
      }
      throw error
    }
  }

  /// Gunzips `archiveURL` in 64 KiB chunks straight into the streaming tar reader.
  private func extractGzipTarArchive(_ archiveURL: URL, to destination: URL, progress: ((Int, String) -> Void)? = nil) throws -> Int {
    let input = try FileHandle(forReadingFrom: archiveURL)
    defer { try? input.close() } // best-effort: closing a finished handle never fails the caller
    var stream = z_stream()
    guard inflateInit2_(&stream, 15 + 32, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK else {
      throw GitRepoArchiveStoreError.gzipFailure("Unable to initialise gzip codec.")
    }
    defer { inflateEnd(&stream) }
    let extractor = GitBackupTar.Extractor(destination: destination, fileManager: fileManager, progress: progress)
    let chunkSize = 64 * 1024
    var output = [UInt8](repeating: 0, count: chunkSize)
    var reachedEnd = false
    do {
      while !reachedEnd {
        let inputData = try input.read(upToCount: chunkSize) ?? Data()
        if inputData.isEmpty { break }
        try inputData.withUnsafeBytes { inputBuffer in
          stream.next_in = UnsafeMutablePointer(mutating: inputBuffer.bindMemory(to: Bytef.self).baseAddress)
          stream.avail_in = uInt(inputData.count)
          // A full output buffer may leave output inside zlib: inflate again before reading on.
          var more = true
          while more && !reachedEnd {
            let status = output.withUnsafeMutableBufferPointer { buffer in
              stream.next_out = buffer.baseAddress
              stream.avail_out = uInt(chunkSize)
              return inflate(&stream, Z_NO_FLUSH)
            }
            if status == Z_BUF_ERROR { break }
            guard status == Z_OK || status == Z_STREAM_END else {
              throw GitRepoArchiveStoreError.gzipFailure("This backup is damaged and was not unpacked (gzip data is corrupt).")
            }
            reachedEnd = status == Z_STREAM_END
            let produced = chunkSize - Int(stream.avail_out)
            if produced > 0 { try extractor.append(Data(output[0..<produced])) }
            more = stream.avail_in > 0 || stream.avail_out == 0
          }
        }
      }
      // A gzip stream that stops before its end (and its CRC) is a damaged backup.
      guard reachedEnd else { throw GitRepoArchiveStoreError.gzipFailure("This backup is damaged and was not unpacked (it ends early).") }
      return try extractor.finish()
    } catch let error as GitBackupTarError {
      switch error {
      case .unsafePath(let path): throw GitRepoArchiveStoreError.unsafePath(path)
      case .invalidArchive, .changedWhileArchived: throw GitRepoArchiveStoreError.invalidArchive
      // The Mac's words (electron/gitRepoTar.ts gitRepoTarEntriesRefusal).
      case .symbolicLink(let path): throw GitRepoArchiveStoreError.refusedEntry("Archive contains a symbolic link: \(path)")
      case .reservedName(let path): throw GitRepoArchiveStoreError.refusedEntry("Archive contains a name Windows reserves: \(path)")
      case .unsupportedEntryType(let path): throw GitRepoArchiveStoreError.refusedEntry("Archive contains an entry that is not a file or folder: \(path)")
      case .caseCollision(let seen, let path): throw GitRepoArchiveStoreError.refusedEntry("Archive contains two paths that differ only by case: \(seen) and \(path)")
      }
    }
  }

  /// The extract's vault file list: `.git/index` parsed directly (works with an unborn HEAD),
  /// then libgit2's HEAD tree, then libgit2's index reader.
  private func listExtractFiles(extractURL: URL) async -> [GitRepoArchiveFileEntry] {
    let resolvedURL = extractURL.resolvingSymlinksInPath()
    var paths = Self.parseGitIndex(extractURL: resolvedURL)
    let libgit2 = BundledLibGit2RepositoryDriver()
    if paths.isEmpty { paths = (await SurfacedMobileFailure.optional("mobile.git_repo_archive_store.list_files_at_head", { try await libgit2.listFilesAtHead(repoPath: resolvedURL) })) ?? [] }
    if paths.isEmpty { paths = (await SurfacedMobileFailure.optional("mobile.git_repo_archive_store.list_indexed_files", { try await libgit2.listIndexedFiles(repoPath: resolvedURL) })) ?? [] }
    return paths.map { GitRepoArchiveFileEntry(path: $0, updatedAt: "", size: 0) }
  }

  /// The paths in `.git/index` (DIRC versions 2–4); empty when absent or corrupt.
  static func parseGitIndex(extractURL: URL) -> [String] {
    let indexURL = extractURL.appendingPathComponent(".git", isDirectory: true).appendingPathComponent("index")
    guard let data = SurfacedMobileFailure.optional("mobile.git_repo_archive_store.data", absentIfMissing: true, { try Data(contentsOf: indexURL) }), data.count >= 12,
          data[0] == 0x44, data[1] == 0x49, data[2] == 0x52, data[3] == 0x43 else { return [] }
    let version = data.readUInt32BE(at: 4)
    let entryCount = data.readUInt32BE(at: 8)
    guard version >= 2, version <= 4, entryCount > 0 else { return [] }

    var offset = 12
    var paths: [String] = []
    for _ in 0..<entryCount {
      // ctime(8) mtime(8) dev ino mode uid gid size (4 each) sha1(20) = 60 bytes, then flags.
      guard offset + 62 <= data.count else { break }
      let flags = data.readUInt16BE(at: offset + 60)
      let extended = version >= 3 && (flags & 0x4000) != 0
      var nameOffset = offset + 62 + (extended ? 2 : 0)
      let name: String?
      if version == 4 {
        // Prefix-compressed: strip `stripLength` bytes of the previous name, then the suffix.
        let (stripLength, varintBytes) = data.readVarint(at: nameOffset)
        nameOffset += varintBytes
        let suffixEnd = data.nullTerminatedEnd(from: nameOffset)
        let suffix = String(data: data.subdata(in: nameOffset..<suffixEnd), encoding: .utf8) ?? ""
        let keep = (paths.last?.count ?? 0) - Int(stripLength)
        name = (keep >= 0 ? String((paths.last ?? "").prefix(keep)) : "") + suffix
        offset = suffixEnd + 1
      } else {
        let nameEnd = data.nullTerminatedEnd(from: nameOffset)
        name = String(data: data.subdata(in: nameOffset..<nameEnd), encoding: .utf8)
        let rawSize = (extended ? 64 : 62) + (nameEnd - nameOffset) + 1
        offset += (rawSize + 7) & ~7
      }
      if let name, !name.isEmpty { paths.append(name) }
    }
    return paths
  }
}

private extension Data {
  func readUInt32BE(at offset: Int) -> UInt32 {
    guard offset + 4 <= count else { return 0 }
    return UInt32(self[offset]) << 24 | UInt32(self[offset + 1]) << 16 | UInt32(self[offset + 2]) << 8 | UInt32(self[offset + 3])
  }

  func readUInt16BE(at offset: Int) -> UInt16 {
    guard offset + 2 <= count else { return 0 }
    return UInt16(self[offset]) << 8 | UInt16(self[offset + 1])
  }

  /// The index of the first zero byte at or after `start`, clamped to `count`.
  func nullTerminatedEnd(from start: Int) -> Int {
    var index = start
    while index < count && self[index] != 0 { index += 1 }
    return index
  }

  /// A git variable-length integer (v4 index prefix compression): (value, bytes consumed).
  func readVarint(at offset: Int) -> (UInt32, Int) {
    var value: UInt32 = 0
    var index = offset
    while index < count {
      let byte = self[index]
      index += 1
      value = index == offset + 1 ? UInt32(byte & 0x7F) : ((value + 1) << 7) | UInt32(byte & 0x7F)
      if byte & 0x80 == 0 { break }
    }
    return (value, index - offset)
  }
}

/// A gzip stream written to a file chunk by chunk (SY11: the iOS backup never builds its tar in
/// memory). The one gzip writer of the iOS backup.
final class GzipFileWriter {
  static let chunkSize = 256 * 1024
  private var stream = z_stream()
  private let handle: FileHandle
  private var open = true

  init(url: URL) throws {
    guard VaultFileAccess.createFile(atPath: url.path, contents: nil) else {
      throw GitRepoArchiveStoreError.gzipFailure("Unable to create the backup file.")
    }
    handle = try FileHandle(forWritingTo: url)
    let status = deflateInit2_(&stream, Z_BEST_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
    guard status == Z_OK else {
      try? handle.close() // best-effort: closing a finished handle never fails the caller
      throw GitRepoArchiveStoreError.gzipFailure("Unable to initialise gzip codec.")
    }
  }

  func write(_ data: Data) throws {
    try data.withUnsafeBytes { buffer in
      guard let base = buffer.bindMemory(to: Bytef.self).baseAddress else { return }
      stream.next_in = UnsafeMutablePointer<Bytef>(mutating: base)
      stream.avail_in = uInt(data.count)
      while stream.avail_in > 0 { _ = try deflateChunk(flush: Z_NO_FLUSH) }
    }
  }

  func finish() throws {
    while try deflateChunk(flush: Z_FINISH) != Z_STREAM_END {}
    deflateEnd(&stream)
    open = false
    try handle.synchronize()
    try handle.close()
  }

  /// Gives up a failed archive: the codec and the file are closed; the caller removes the file.
  func abandon() {
    guard open else { return }
    deflateEnd(&stream)
    open = false
    try? handle.close() // best-effort: closing a finished handle never fails the caller
  }

  private func deflateChunk(flush: Int32) throws -> Int32 {
    var output = [UInt8](repeating: 0, count: Self.chunkSize)
    let (status, produced) = output.withUnsafeMutableBufferPointer { buffer -> (Int32, Int) in
      stream.next_out = buffer.baseAddress
      stream.avail_out = uInt(Self.chunkSize)
      let status = deflate(&stream, flush)
      return (status, Self.chunkSize - Int(stream.avail_out))
    }
    guard status == Z_OK || status == Z_STREAM_END || status == Z_BUF_ERROR else {
      throw GitRepoArchiveStoreError.gzipFailure("Unable to compress git repo archive.")
    }
    if produced > 0 { try handle.write(contentsOf: output[0..<produced]) }
    return status
  }
}
