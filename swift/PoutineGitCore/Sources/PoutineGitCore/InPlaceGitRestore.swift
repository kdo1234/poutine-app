import Foundation
import PoutineSyncCore
import PoutineFileProtection

/// Reports whether deleting a vault-relative path would follow a symlink.
/// The iOS plugin passes `PosixRestoreSymlinkWalk` (`open` / `openat` with
/// `O_NOFOLLOW`). `portable` uses Foundation's symlink resource key.
public struct RestoreSymlinkWalk: Sendable {
  public var deletionFollowsSymlink: @Sendable (_ root: String, _ parts: [String]) -> Bool

  public init(_ deletionFollowsSymlink: @escaping @Sendable (_ root: String, _ parts: [String]) -> Bool) {
    self.deletionFollowsSymlink = deletionFollowsSymlink
  }

  public static let portable = RestoreSymlinkWalk { root, parts in
    foundationDeletionFollowsSymlink(vaultRoot: URL(fileURLWithPath: root, isDirectory: true), parts: parts)
  }
}

/// A forward restore's commit (`commitRestoreForward`) and the commit it goes on top of.
public struct RestoreCommit: Equatable, Sendable {
  public let commit: String
  public let parent: String?
}

/// The `.git.restore-checkout` marker, the Mac's `RestoreMarker` (electron/gitRepoBackupStore.ts):
/// the restore's commit, the vault's commit before it, and the leftovers folder (vault-relative)
/// with the paths moved into it.
public struct RestoreMarker: Codable, Equatable, Sendable {
  public struct Leftovers: Codable, Equatable, Sendable {
    public var folder: String
    public var paths: [String]

    public init(folder: String, paths: [String]) {
      self.folder = folder
      self.paths = paths
    }
  }

  public var target: String
  public var previousHead: String?
  public var leftovers: Leftovers?

  public init(target: String, previousHead: String?, leftovers: Leftovers?) {
    self.target = target
    self.previousHead = previousHead
    self.leftovers = leftovers
  }
}

/// How a restore settled: `restored` (HEAD is the restore's commit) or back as it was; the
/// leftovers folder; the files settling moved aside; the files that stay in the folder after a
/// restore went back; and every file the folder holds now (the Mac's `SettledRestore`).
public struct SettledRestore: Equatable, Sendable {
  public let restored: Bool
  public let folder: URL?
  public let setAside: [String]
  public let stranded: [String]

  public var inFolder: [String] { restored ? movedFirst + setAside : stranded }
  /// The leftovers the restore moved aside before it applied.
  let movedFirst: [String]
}

/// Moves files a restore must not overwrite, and back (the app's `RestoreSurvivors` on iOS):
/// `moveAside` moves vault-relative paths into `folder` (nil: a new dated leftovers folder) and
/// returns the folder; `putBack` moves them back and returns those that stay in the folder.
public struct RestoreLeftoverMover: Sendable {
  public var moveAside: @Sendable (_ paths: [String], _ folder: URL?) throws -> URL
  public var putBack: @Sendable (_ paths: [String], _ folder: URL) -> [String]

  public init(
    moveAside: @escaping @Sendable (_ paths: [String], _ folder: URL?) throws -> URL,
    putBack: @escaping @Sendable (_ paths: [String], _ folder: URL) -> [String]
  ) {
    self.moveAside = moveAside
    self.putBack = putBack
  }
}

/// Both restores settle the same way as the Mac's `restoreInVault`: the marker, written first,
/// names the restore's commit and the commit before it; `settle` makes the working tree the one
/// HEAD names and moves every file in its way aside first, so no checkout overwrites a file and
/// no tree is left mixed. A fresh restore (a new history) swaps `.git` (`replaceGitDirectory`,
/// undone by `swapBack`); an in-place restore is a forward commit whose branch moves
/// (`BundledLibGit2RepositoryDriver.commitRestoreForward` / `moveRestoreRef`, SY6). While the
/// marker is there nothing commits the working tree (`hasUnsettledRestore`), and launch recovery
/// (`recover`) settles it.
public enum InPlaceGitRestore {
  public static let checkoutMarkerName = ".git.restore-checkout"
  static let stagingGitName = ".git.restore-new"
  static let previousGitName = ".git.restore-old"

  /// True while a restore's marker is in the vault (on either platform: the Mac's restore writes
  /// the same name): it has not settled, so nothing may commit the working tree.
  public static func hasUnsettledRestore(vaultRoot: URL) -> Bool {
    FileManager.default.fileExists(atPath: markerURL(vaultRoot).path)
  }

  public static func writeMarker(vaultRoot: URL, _ marker: RestoreMarker) throws {
    try VaultFileAccess.replace(JSONEncoder().encode(marker), at: markerURL(vaultRoot))
  }

  public static func removeMarker(vaultRoot: URL) {
    _ = SurfacedSyncFailure.optional("git.in_place_git_restore.remove_105", absentIfMissing: true, { try FileManager.default.removeItem(at: markerURL(vaultRoot)) })
  }

  static func readMarker(_ vaultRoot: URL) -> RestoreMarker? {
    guard let data = SurfacedSyncFailure.optional("git.in_place_git_restore.read_109", absentIfMissing: true, { try Data(contentsOf: markerURL(vaultRoot)) })else { return nil }
    return SurfacedSyncFailure.optional("git.in_place_git_restore.decode_110", { try JSONDecoder().decode(RestoreMarker.self, from: data) })
  }

  /// Sanitizes `sourceGitDir`, then swaps it into `vaultRoot/.git`; the vault's own `.git`
  /// becomes `.git.restore-old` until the restore settles. Writes no worktree file. A failed
  /// swap is put back by the restore's undo (`swapBack`), whose own failure is reported (N6),
  /// never here.
  public static func replaceGitDirectory(vaultRoot: URL, sourceGitDir: URL, fileManager: FileManager = .default) throws {
    let destinationGitDir = gitDirectory(vaultRoot)
    let stagingGitDir = stagingDirectory(vaultRoot)
    let oldGitDir = previousDirectory(vaultRoot)

    _ = SurfacedSyncFailure.optional("git.in_place_git_restore.remove_122", absentIfMissing: true, { try fileManager.removeItem(at: stagingGitDir) })
    _ = SurfacedSyncFailure.optional("git.in_place_git_restore.remove_123", absentIfMissing: true, { try fileManager.removeItem(at: oldGitDir) })
    try sanitizeUntrustedGitDir(sourceGitDir, fileManager: fileManager)
    try fileManager.copyItem(at: sourceGitDir, to: stagingGitDir)
    try fileManager.moveItem(at: destinationGitDir, to: oldGitDir)
    try fileManager.moveItem(at: stagingGitDir, to: destinationGitDir)
  }

  /// Undoes `replaceGitDirectory`: the vault's own `.git` goes back and the restore's waits in
  /// `.git.restore-new`, so settling still knows the restore's files (the Mac's `swapBackGitDir`).
  public static func swapBack(vaultRoot: URL, fileManager: FileManager = .default) throws {
    let destination = gitDirectory(vaultRoot)
    let staging = stagingDirectory(vaultRoot)
    let old = previousDirectory(vaultRoot)
    guard fileManager.fileExists(atPath: old.path) else { return }
    if fileManager.fileExists(atPath: destination.path) {
      _ = SurfacedSyncFailure.optional("git.in_place_git_restore.remove_138", absentIfMissing: true, { try fileManager.removeItem(at: staging) })
      try fileManager.moveItem(at: destination, to: staging)
    }
    try fileManager.moveItem(at: old, to: destination)
  }

  /// Settles the restore the marker names, in the direction HEAD shows: at the restore's commit
  /// forward, anywhere else back to the vault's commit before it. Every file at a path either
  /// commit holds that has neither commit's bytes (a file put there since, a local edit, or a
  /// folder or link in the way) first moves to the leftovers folder. Then HEAD is checked out
  /// unless the worktree already matches it, and the files only the other commit holds are
  /// removed (they are in the safety backup, or are the restore's own). Going back puts the
  /// leftovers back. The marker and the other `.git` go last; a failure keeps them, so launch
  /// recovery settles it again (the Mac's `finishRestoreCheckout`).
  public static func settle(
    vaultRoot: URL,
    mover: RestoreLeftoverMover,
    driver: BundledLibGit2RepositoryDriver = BundledLibGit2RepositoryDriver(),
    fileManager: FileManager = .default,
    symlinkWalk: RestoreSymlinkWalk = .portable
  ) async throws -> SettledRestore {
    let head = try await driver.headCommit(repoPath: vaultRoot)
    // A marker that can't be read names no commits: HEAD is checked out, still moving what is in the way aside.
    let marker = readMarker(vaultRoot) ?? RestoreMarker(target: head ?? "", previousHead: nil, leftovers: nil)
    let restored = head == marker.target
    if head != nil { try await driver.rejectLinksAtHead(repoPath: vaultRoot) }
    let gitDirs = [gitDirectory(vaultRoot), previousDirectory(vaultRoot), stagingDirectory(vaultRoot)]
    let headBlobs = await driver.treeBlobs(gitDirs: gitDirs, rev: restored ? marker.target : marker.previousHead)
    let otherBlobs = await driver.treeBlobs(gitDirs: gitDirs, rev: restored ? marker.previousHead : marker.target)
    let leftoversFolder = marker.leftovers.flatMap { leftovers in
      leftovers.folder.hasPrefix(RestoreContract.leftoversFolder + "/") ? fileURL(leftovers.folder, vaultRoot: vaultRoot) : nil
    }
    var (onDisk, foreign) = await worktreeAgainst(vaultRoot, headBlobs, otherBlobs, driver: driver, fileManager: fileManager)
    var folder = leftoversFolder
    if !foreign.isEmpty {
      folder = try mover.moveAside(foreign, folder)
      for path in foreign { onDisk[path] = nil }
    }
    let otherOnly = otherBlobs.keys.filter { headBlobs[$0] == nil }.sorted()
    let matchesHead = headBlobs.allSatisfy { onDisk[$0.key] == $0.value } && otherOnly.allSatisfy { onDisk[$0] == nil }
    if !matchesHead && !headBlobs.isEmpty {
      try await driver.checkoutWorkingTree(repoPath: vaultRoot)
    }
    for path in otherOnly where onDisk[path] != nil {
      try removeVaultRelative(path, vaultRoot: vaultRoot, fileManager: fileManager, symlinkWalk: symlinkWalk)
    }
    var stranded: [String] = []
    if !restored, let leftoversFolder, let leftovers = marker.leftovers {
      stranded = mover.putBack(leftovers.paths, leftoversFolder)
    }
    try? fileManager.removeItem(at: markerURL(vaultRoot)) // best-effort: a failed cleanup stays for the next launch recovery
    try? fileManager.removeItem(at: previousDirectory(vaultRoot)) // best-effort: a failed cleanup stays for the next launch recovery
    try? fileManager.removeItem(at: stagingDirectory(vaultRoot)) // best-effort: a failed cleanup stays for the next launch recovery
    return SettledRestore(
      restored: restored,
      folder: folder,
      setAside: foreign,
      stranded: stranded + (restored ? [] : foreign),
      movedFirst: leftoversFolder == nil ? [] : marker.leftovers?.paths ?? []
    )
  }

  /// Launch recovery: finishes an interrupted `.git` swap (a vault left with no `.git` gets the
  /// one the swap was moving in, or its own back) and settles the restore the marker names.
  /// Without a marker (the restore settled and only its cleanup stopped) the swap's folders are
  /// removed and nil is returned. Throws when settling fails; the marker stays for the next launch.
  @discardableResult
  public static func recover(
    vaultRoot: URL,
    mover: RestoreLeftoverMover,
    driver: BundledLibGit2RepositoryDriver = BundledLibGit2RepositoryDriver(),
    fileManager: FileManager = .default,
    symlinkWalk: RestoreSymlinkWalk = .portable
  ) async throws -> SettledRestore? {
    let git = gitDirectory(vaultRoot)
    let staging = stagingDirectory(vaultRoot)
    let previous = previousDirectory(vaultRoot)
    if !isDirectory(git, fileManager) {
      if isDirectory(staging, fileManager) {
        // The staging copy is promoted into the vault: sanitized again, so a swap stopped
        // and its staging replaced can't bring a link or a hook in.
        try sanitizeUntrustedGitDir(staging, fileManager: fileManager)
        try fileManager.moveItem(at: staging, to: git)
      } else if isDirectory(previous, fileManager) {
        try fileManager.moveItem(at: previous, to: git)
      }
    }
    guard fileManager.fileExists(atPath: markerURL(vaultRoot).path) else {
      try? fileManager.removeItem(at: staging) // best-effort: a failed cleanup stays for the next launch recovery
      try? fileManager.removeItem(at: previous) // best-effort: a failed cleanup stays for the next launch recovery
      return nil
    }
    guard isDirectory(git, fileManager) else { return nil }
    return try await settle(vaultRoot: vaultRoot, mover: mover, driver: driver, fileManager: fileManager, symlinkWalk: symlinkWalk)
  }

  /// The blob id of each file at a path of either tree, and the paths whose content is neither
  /// tree's: a file with other bytes, a folder or link where a file goes, or a file or link in
  /// place of a folder one of them holds (the Mac's `worktreeAgainst`). Nothing is followed.
  private static func worktreeAgainst(
    _ vaultRoot: URL,
    _ headBlobs: [String: String],
    _ otherBlobs: [String: String],
    driver: BundledLibGit2RepositoryDriver,
    fileManager: FileManager
  ) async -> (onDisk: [String: String], foreign: [String]) {
    var onDisk: [String: String] = [:]
    var foreign = Set<String>()
    var checkedParents = Set<String>()
    for path in Set(headBlobs.keys).union(otherBlobs.keys).sorted() {
      guard let url = fileURL(path, vaultRoot: vaultRoot) else { continue }
      let parts = path.split(separator: "/").map(String.init)
      var blocked = false
      for depth in 1..<parts.count where !blocked {
        let parent = parts.prefix(depth).joined(separator: "/")
        if foreign.contains(parent) {
          blocked = true
        } else if checkedParents.insert(parent).inserted, let type = entryType(vaultRoot.appendingPathComponent(parent), fileManager), type != .typeDirectory {
          foreign.insert(parent)
          blocked = true
        }
      }
      guard !blocked, let type = entryType(url, fileManager) else { continue }
      guard type == .typeRegular, let id = await driver.blobId(ofFile: url), id == headBlobs[path] || id == otherBlobs[path] else {
        foreign.insert(path)
        continue
      }
      onDisk[path] = id
    }
    return (onDisk, foreign.sorted())
  }
}

/// The type of the entry at `url` itself, a link not followed; nil when there is none.
private func entryType(_ url: URL, _ fileManager: FileManager) -> FileAttributeType? {
  (SurfacedSyncFailure.optional("git.in_place_git_restore.stat_270", absentIfMissing: true, { try fileManager.attributesOfItem(atPath: url.path) }))?[.type] as? FileAttributeType
}

private func isDirectory(_ url: URL, _ fileManager: FileManager) -> Bool {
  entryType(url, fileManager) == .typeDirectory
}

private func markerURL(_ vaultRoot: URL) -> URL {
  vaultRoot.appendingPathComponent(InPlaceGitRestore.checkoutMarkerName)
}

private func gitDirectory(_ vaultRoot: URL) -> URL {
  vaultRoot.appendingPathComponent(".git", isDirectory: true)
}

private func stagingDirectory(_ vaultRoot: URL) -> URL {
  vaultRoot.appendingPathComponent(InPlaceGitRestore.stagingGitName, isDirectory: true)
}

private func previousDirectory(_ vaultRoot: URL) -> URL {
  vaultRoot.appendingPathComponent(InPlaceGitRestore.previousGitName, isDirectory: true)
}

private func removeVaultRelative(_ relative: String, vaultRoot: URL, fileManager: FileManager, symlinkWalk: RestoreSymlinkWalk) throws {
  guard let url = fileURL(relative, vaultRoot: vaultRoot) else { return }
  guard vaultRelative(url, vaultRoot: vaultRoot) == relative else { return }
  // `removeItem` follows an intermediate symlink. The walk lstats each
  // component and the path stays when any component before the last is a link.
  // The last component may be a link: deleting it unlinks that symlink.
  guard !deletionFollowsSymlink(vaultRoot: vaultRoot, relative: relative, symlinkWalk: symlinkWalk) else { return }
  // A file that can't be removed fails the settle (its marker stays) instead of leaving a mixed tree.
  do {
    try fileManager.removeItem(at: url)
  } catch CocoaError.fileNoSuchFile {
    return
  }
}

/// True when deleting `relative` would follow a symlink. An empty or unsafe
/// relative path is treated as unsafe so the caller skips the delete.
private func deletionFollowsSymlink(vaultRoot: URL, relative: String, symlinkWalk: RestoreSymlinkWalk) -> Bool {
  let parts = relative.split(separator: "/").map(String.init)
  guard !parts.isEmpty else { return true }
  return symlinkWalk.deletionFollowsSymlink(vaultRoot.path, parts)
}

private func foundationDeletionFollowsSymlink(vaultRoot: URL, parts: [String]) -> Bool {
  guard parts.count > 1 else { return false }
  var current = vaultRoot
  for part in parts.dropLast() {
    current.appendPathComponent(part)
    if VaultPathContainment.isWindowsLink(current) { return true }
    guard let values = SurfacedSyncFailure.optional("git.in_place_git_restore.stat_321", absentIfMissing: true, { try current.resourceValues(forKeys: [.isSymbolicLinkKey]) })else { return false }
    if values.isSymbolicLink == true { return true }
  }
  return false
}

private func isSafeVaultRelative(_ relative: String) -> Bool {
  if relative.isEmpty || relative.contains("\n") || relative.contains("\r") || relative.contains("\0") {
    return false
  }
  if relative.hasPrefix("/") || relative.hasPrefix("~") { return false }
  if relative == ".git" || relative.hasPrefix(".git/") { return false }
  if relative == InPlaceGitRestore.checkoutMarkerName { return false }
  if relative == InPlaceGitRestore.stagingGitName || relative.hasPrefix(InPlaceGitRestore.stagingGitName + "/") {
    return false
  }
  if relative == InPlaceGitRestore.previousGitName || relative.hasPrefix(InPlaceGitRestore.previousGitName + "/") {
    return false
  }
  let parts = relative.split(separator: "/", omittingEmptySubsequences: false)
  return !parts.isEmpty && !parts.contains("..") && !parts.contains("") && !parts.contains(".")
}

private func fileURL(_ relative: String, vaultRoot: URL) -> URL? {
  guard isSafeVaultRelative(relative) else { return nil }
  return relative.split(separator: "/").reduce(vaultRoot) { partial, part in
    partial.appendingPathComponent(String(part))
  }
}

/// Path of `url` relative to `vaultRoot`, without resolving `url` itself.
/// `/var` and `/private/var` are the same directory on Apple platforms;
/// `resolvingSymlinksInPath()` does not always rewrite that alias.
private func vaultRelative(_ url: URL, vaultRoot: URL) -> String? {
  guard let relative = VaultPathContainment.relativePath(of: url, in: vaultRoot) else { return nil }
  return isSafeVaultRelative(relative) ? relative : nil
}
