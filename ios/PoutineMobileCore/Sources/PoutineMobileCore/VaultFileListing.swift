import Foundation
import PoutineSyncCore
import Synchronization
import PoutineCapture

/// The vault file lists the web view asks for (TQ9: moved out of PoutineVaultPlugin so it is
/// tested). Paths are vault-relative; `updatedAt` is the file's ISO 8601 modification time.
public enum VaultFileListing {
  /// Files under each of `directories` with one of `extensions`, hidden files skipped.
  public static func files(in root: URL, directories: [String], extensions: Set<String>, fileManager: FileManager = .default) -> [[String: String]] {
    var results: [[String: String]] = []
    for directory in directories {
      let directoryURL = root.appendingPathComponent(directory, isDirectory: true)
      guard let enumerator = fileManager.enumerator(at: directoryURL, includingPropertiesForKeys: [.contentModificationDateKey], options: [.skipsHiddenFiles]) else { continue }
      for case let fileURL as URL in enumerator where extensions.contains(fileURL.pathExtension) {
        let modified = (SurfacedMobileFailure.optional("mobile.vault_file_listing.resource_values", absentIfMissing: true, { try fileURL.resourceValues(forKeys: [.contentModificationDateKey]) }))?.contentModificationDate
        results.append(["path": relativePath(fileURL, root: root), "updatedAt": iso8601(modified)])
      }
    }
    return results
  }

  /// Every regular file in the vault outside `.git`, sorted by path.
  public static func allFiles(in root: URL, fileManager: FileManager = .default) -> [[String: String]] {
    guard let enumerator = fileManager.enumerator(at: root, includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey], options: []) else { return [] }
    var results: [[String: String]] = []
    for case let fileURL as URL in enumerator {
      if fileURL.lastPathComponent == ".git" {
        enumerator.skipDescendants()
        continue
      }
      let values = SurfacedMobileFailure.optional("mobile.vault_file_listing.resource_values_2", absentIfMissing: true, { try fileURL.resourceValues(forKeys: [.contentModificationDateKey, .isRegularFileKey]) })
      guard values?.isRegularFile == true else { continue }
      results.append(["path": relativePath(fileURL, root: root), "updatedAt": iso8601(values?.contentModificationDate)])
    }
    return results.sorted { ($0["path"] ?? "") < ($1["path"] ?? "") }
  }

  /// The entries of one vault directory, no recursion (`vault:listDirectory`): `path` is
  /// vault-relative ("" is the root). Files and folders only, without `.git` and without links,
  /// sorted by code point. Throws for a path that leaves the vault, names `.git`, or is or passes
  /// through a symbolic link; a missing directory lists nothing.
  public static func directoryEntries(in root: URL, path: String, fileManager: FileManager = .default) throws -> [[String: Any]] {
    let directory = try VaultPathContainment.lexicalURL(path, in: root, allowRoot: true)
    var current = root
    for segment in path.split(separator: "/", omittingEmptySubsequences: true) {
      current = current.appendingPathComponent(String(segment))
      guard let type = try fileType(at: current, fileManager) else { return [] }
      if type == .typeSymbolicLink { throw VaultPathContainmentError.unsafePath(path) }
    }
    try VaultPathContainment.assertInside(directory, root: root)
    guard try fileType(at: directory, fileManager) != nil else { return [] }
    var entries: [(name: String, directory: Bool)] = []
    for name in try fileManager.contentsOfDirectory(atPath: directory.path) where name != ".git" {
      guard let type = try fileType(at: directory.appendingPathComponent(name), fileManager) else { continue }
      if type == .typeDirectory { entries.append((name, true)) } else if type == .typeRegular { entries.append((name, false)) }
    }
    return entries
      .sorted { Array($0.name.unicodeScalars.map(\.value)).lexicographicallyPrecedes($1.name.unicodeScalars.map(\.value)) }
      .map { ["name": $0.name, "directory": $0.directory] }
  }

  /// The item's type without following a link; nil when it is absent.
  private static func fileType(at url: URL, _ fileManager: FileManager) throws -> FileAttributeType? {
    do {
      return try fileManager.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
      return nil
    }
  }

  /// The enumerator returns /private/var/… even when `root` is /var/…. The containment owner
  /// treats those as one directory. A path outside the root stays absolute, as before.
  static func relativePath(_ url: URL, root: URL) -> String {
    VaultPathContainment.relativePath(of: url, in: root) ?? url.path
  }

  static func iso8601(_ date: Date?) -> String {
    date.map { Date.ISO8601FormatStyle(includingFractionalSeconds: true).format($0) } ?? ""
  }
}

/// The process's one restore gate. A restore replaces the vault every window shows, so "a
/// restore is running" (which blocks every window's writes) is per process, not per plugin
/// instance (one per bridge, i.e. per iPad window). "A sync is moving data" (which refuses a
/// restore) is the vault's sync lock, checked inside the restore's queue job
/// (`VaultRestoreSyncGuard`).
public final class VaultRestoreGate: Sendable {
  public static let shared = VaultRestoreGate()

  private let restoring = Mutex(false)

  public var isRestoring: Bool { restoring.withLock { $0 } }

  /// Start a restore, or the reason it can't start now.
  public func beginRestore() -> String? {
    restoring.withLock { restoring in
      if restoring { return "A restore is already in progress." }
      restoring = true
      return nil
    }
  }

  public func endRestore() { restoring.withLock { $0 = false } }
}
