import Foundation
import PoutineGitCore
import PoutineSyncCore
import PoutineCapture

/// Where a restore moved the files the backup does not hold (SY3), vault-relative.
public struct GitRepoRestoreLeftovers: Equatable, Sendable {
  public let folder: URL
  public let paths: [String]

  /// The web view's shape, the Mac's `RestoreLeftovers` (shared/contracts/native/plugins/PoutineVault.json).
  public var payload: [String: Any] { ["folder": folder.path, "count": paths.count] }
}

/// A restore failed after its leftovers were moved aside, and some could not go back.
/// A restore folder whose path runs through a link or a file: nothing is written there (SEC, as
/// the Mac's `ensureDirectoryInsideVault` refuses it).
public struct RestoreFolderRefusedError: LocalizedError, Equatable {
  public let path: String

  public var errorDescription: String? {
    "Refusing to write in \(path): a folder on its path is a link or a file."
  }
}

public struct RestoreLeftoversStrandedError: LocalizedError {
  public let underlying: Error
  public let folder: URL
  public let paths: [String]

  public var errorDescription: String? {
    let count = paths.count == 1 ? "1 file could not be put back and is" : "\(paths.count) files could not be put back and are"
    return "\(underlying.localizedDescription) \(count) in \(folder.path): \(paths.joined(separator: ", "))."
  }
}

/// A restore failed and could not be undone either (the Mac's message): the marker stays and
/// launch recovery finishes the restore; the files it moved aside stay in `folder`. The undo's
/// own failure (nil when the undo went through) and the settle's are each named once (N6).
public struct RestoreUnsettledError: LocalizedError {
  public let underlying: Error
  public let undo: Error?
  public let settle: Error
  public let folder: URL?

  public var errorDescription: String? {
    let aside = folder.map { " The files it moved aside are in \($0.path)." } ?? ""
    var reasons: [String] = []
    for failure in [undo, settle].compactMap({ $0 }) where !reasons.contains(failure.localizedDescription) {
      reasons.append(failure.localizedDescription)
    }
    return "\(underlying.localizedDescription) The vault could not be put back as it was either (\(reasons.joined(separator: "; "))). "
      + "Poutine finishes the restore the next time it opens this vault.\(aside)"
  }
}

/// The iOS twin of the Mac's `restoreInVault` rules (electron/gitRepoBackupStore.ts):
/// a restore never deletes a file its backup does not hold.
///
/// - Device-local state, every path the shared list `shared/vault-git-exclusions.json`
///   excludes (`GitRefPolicy.isDerivedIndexPath`), stays with the vault (SY2); each open
///   conflict-inbox entry is flagged as from before the restore.
/// - Every other file the live index does not track (hidden files, files that arrived
///   outside the write queue, untracked files in object folders) is moved, never deleted, to
///   a new folder "<localDateKey>" in the contract's `leftoversFolder` keeping its relative
///   path (SY3). A failed restore moves them back. Inside the vault and device-local, as on the
///   Mac: never beside the vault (a picked folder's parent may not be writable) nor in the
///   backup folder (often iCloud Drive, where the files would upload).
/// - Never `.git`, a `.git.restore*` name, or the fresh restore's staging.
enum RestoreSurvivors {
  struct Listed: Equatable {
    var deviceLocal: [String] = []
    var leftovers: [String] = []
  }

  /// The live vault's files and links its index does not track, sorted. The walk follows no
  /// symlink (a link's resource values are the link's: never a directory) and lists no folder
  /// (git lists files; an empty folder is not kept).
  static func list(vaultRoot: URL, tracked: Set<String>, fileManager: FileManager) -> Listed {
    let keys: [URLResourceKey] = [.isDirectoryKey]
    guard let enumerator = fileManager.enumerator(at: vaultRoot, includingPropertiesForKeys: keys, options: []) else { return Listed() }
    var listed = Listed()
    for case let url as URL in enumerator {
      let relative = VaultFileListing.relativePath(url, root: vaultRoot)
      if relative == ".git" || relative.hasPrefix(".git.restore") || relative == RestoreContract.freshStagingPath {
        enumerator.skipDescendants()
        continue
      }
      let values = SurfacedMobileFailure.optional("mobile.restore_survivors.list_type", absentIfMissing: true, path: url, {
        try url.resourceValues(forKeys: Set(keys))
      })
      // Unreadable type is unknown, so the entry is not moved aside (READ-2).
      if values == nil || values?.isDirectory == true { continue }
      guard !relative.hasPrefix("/"), !tracked.contains(relative) else { continue }
      if GitRefPolicy.isDerivedIndexPath(relative) {
        listed.deviceLocal.append(relative)
      } else {
        listed.leftovers.append(relative)
      }
    }
    listed.deviceLocal.sort()
    listed.leftovers.sort()
    return listed
  }

  /// Marks every conflict-inbox entry `beforeRestore`. An inbox that can't be read is left as it is (STORE-4).
  static func flagConflictInboxBeforeRestore(_ root: URL) async {
    _ = await SurfacedMobileFailure.optional("mobile.restore_survivors.conflict_inbox_manager", { try await ConflictInboxManager(repoPath: root).markAllBeforeRestore() })
  }

  /// A new dated folder in the vault's `leftoversFolder` (" 2", " 3" when taken), not yet made.
  static func nextFolder(vaultRoot: URL, fileManager: FileManager, now: Date = Date()) -> URL {
    let parent = url(RestoreContract.leftoversFolder, in: vaultRoot)
    let base = localDateKey(now)
    var folder = parent.appendingPathComponent(base, isDirectory: true)
    var index = 2
    while itemExists(folder, fileManager: fileManager) {
      folder = parent.appendingPathComponent("\(base) \(index)", isDirectory: true)
      index += 1
    }
    return folder
  }

  /// SY3: moves each path, keeping its relative path, into `folder` (made when missing, never
  /// through a link) and never over a file. A failed move puts back what had moved and throws.
  static func moveAside(_ paths: [String], into folder: URL, vaultRoot: URL, fileManager: FileManager) throws {
    guard !paths.isEmpty else { return }
    // Only a folder right in the leftovers folder, made part by part without following a link (SEC).
    let relative = "\(RestoreContract.leftoversFolder)/\(folder.lastPathComponent)"
    guard url(relative, in: vaultRoot).standardizedFileURL.path == folder.standardizedFileURL.path else { throw RestoreFolderRefusedError(path: folder.path) }
    try ensureDirectory(relative, in: vaultRoot, fileManager: fileManager)
    var moved: [String] = []
    do {
      for relative in paths {
        try ensureDirectory(parentPath(relative), in: folder, fileManager: fileManager)
        try fileManager.moveItem(at: url(relative, in: vaultRoot), to: url(relative, in: folder))
        moved.append(relative)
      }
    } catch {
      throw failure(error, folder: folder, stranded: putBack(moved, from: folder, vaultRoot: vaultRoot, fileManager: fileManager))
    }
  }

  /// Undo `moveAside`: every file goes back where it was (never over a file that took its path)
  /// and the emptied folder is removed. Returns the paths that stay in the folder.
  static func putBack(_ paths: [String], from folder: URL, vaultRoot: URL, fileManager: FileManager) -> [String] {
    var stranded: [String] = []
    for relative in paths {
      do {
        try ensureDirectory(parentPath(relative), in: vaultRoot, fileManager: fileManager)
        try fileManager.moveItem(at: url(relative, in: folder), to: url(relative, in: vaultRoot))
      } catch {
        stranded.append(relative)
      }
    }
    _ = removeEmptyFolders(folder, fileManager: fileManager)
    return stranded
  }

  /// The error to throw after a failed restore: a file that stays in the leftovers folder is
  /// named in it, so none is left there silently.
  static func failure(_ error: Error, folder: URL?, stranded: [String]) -> Error {
    guard let folder, !stranded.isEmpty else { return error }
    return RestoreLeftoversStrandedError(underlying: error, folder: folder, paths: stranded)
  }

  /// The leftovers folder and the files it holds after `settled`; nil when it holds none.
  static func inFolder(_ settled: SettledRestore) -> GitRepoRestoreLeftovers? {
    guard let folder = settled.folder, !settled.inFolder.isEmpty else { return nil }
    return GitRepoRestoreLeftovers(folder: folder, paths: settled.inFolder)
  }

  /// `InPlaceGitRestore.settle`'s mover: into the folder named, or a new dated one.
  static func mover(vaultRoot: URL) -> RestoreLeftoverMover {
    RestoreLeftoverMover(
      moveAside: { paths, folder in
        let target = folder ?? nextFolder(vaultRoot: vaultRoot, fileManager: .default)
        try moveAside(paths, into: target, vaultRoot: vaultRoot, fileManager: .default)
        return target
      },
      putBack: { paths, folder in putBack(paths, from: folder, vaultRoot: vaultRoot, fileManager: .default) }
    )
  }

  /// Removes `folder` when it holds only empty folders; a file or link keeps it. True when gone.
  @discardableResult
  static func removeEmptyFolders(_ folder: URL, fileManager: FileManager) -> Bool {
    guard let children = SurfacedMobileFailure.optional("mobile.restore_survivors.contents_of_directory", absentIfMissing: true, { try fileManager.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isDirectoryKey]) }) else {
      return !itemExists(folder, fileManager: fileManager)
    }
    var empty = true
    for child in children {
      let isFolder = (SurfacedMobileFailure.optional("mobile.restore_survivors.resource_values", absentIfMissing: true, { try child.resourceValues(forKeys: [.isDirectoryKey]) }))?.isDirectory == true
      if !isFolder || !removeEmptyFolders(child, fileManager: fileManager) { empty = false }
    }
    guard empty else { return false }
    return (SurfacedMobileFailure.optional("mobile.restore_survivors.remove_item", absentIfMissing: true, { try fileManager.removeItem(at: folder) })) != nil
  }

  /// `YYYY-MM-DD` of the local day, as `localDateKey` in src/domain/dateKeys.ts.
  static func localDateKey(_ date: Date, calendar: Calendar = .current) -> String {
    let parts = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
  }

  /// Creates `relative` and each missing folder above it inside `root`, never through a link: a
  /// component that is a symlink or a file throws `RestoreFolderRefusedError`, and so does `..`.
  @discardableResult
  static func ensureDirectory(_ relative: String, in root: URL, fileManager: FileManager) throws -> URL {
    var current = root
    for part in relative.split(separator: "/").map(String.init) {
      guard part != "..", part != "." else { throw RestoreFolderRefusedError(path: relative) }
      current.appendPathComponent(part, isDirectory: true)
      // `attributesOfItem` reads a link itself, never its target.
      if let type = (SurfacedMobileFailure.optional("mobile.restore_survivors.attributes_of_item", absentIfMissing: true, { try fileManager.attributesOfItem(atPath: current.path) }))?[.type] as? FileAttributeType {
        guard type == .typeDirectory else { throw RestoreFolderRefusedError(path: relative) }
      } else {
        try fileManager.createDirectory(at: current, withIntermediateDirectories: false)
      }
    }
    return current
  }

  /// True when no folder above `relative` inside `root` is a link or a file (a missing one is fine).
  static func parentsAreFolders(_ relative: String, in root: URL, fileManager: FileManager) -> Bool {
    var current = root
    for part in relative.split(separator: "/").dropLast().map(String.init) {
      current.appendPathComponent(part, isDirectory: true)
      do {
        let attributes = try fileManager.attributesOfItem(atPath: current.path)
        guard let type = attributes[.type] as? FileAttributeType else { return true }
        if type != .typeDirectory { return false }
      } catch {
        // A missing parent is absence. Any other stat error must not let a restore through (READ-2).
        if VaultMissingFile.matches(error) { return true }
        SurfacedMobileFailure.log("mobile.restore_survivors.parent_stat", error, path: current)
        return false
      }
    }
    return true
  }

  private static func parentPath(_ relative: String) -> String {
    relative.split(separator: "/").dropLast().joined(separator: "/")
  }

  static func url(_ relative: String, in root: URL) -> URL {
    relative.split(separator: "/").reduce(root) { $0.appendingPathComponent(String($1)) }
  }

  /// True for a dangling symlink too (`fileExists` follows the link).
  private static func itemExists(_ url: URL, fileManager: FileManager) -> Bool {
    (SurfacedMobileFailure.optional("mobile.restore_survivors.attributes_of_item_2", absentIfMissing: true, { try fileManager.attributesOfItem(atPath: url.path) })) != nil
  }
}
