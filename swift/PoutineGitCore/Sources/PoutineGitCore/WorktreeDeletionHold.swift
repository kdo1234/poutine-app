import Foundation
import PoutineSyncCore

/// Vaults in a cloud provider's folder (SD2, STORE-12): iCloud Drive (`~/Library/Mobile
/// Documents`, and `~/Desktop`/`~/Documents` with "Desktop & Documents Folders" on), File
/// Provider clouds (`~/Library/CloudStorage/<provider>`) and the classic `~/Dropbox`. The same
/// rule as the desktop guard (electron/cloudVaultRoots.ts); both read the cases in
/// shared/contracts/cloud-vault-folders/cases.json.
public enum CloudVaultFolders {
  /// The cloud provider whose folder holds `root` (`home` is the user's home folder), or nil.
  /// `icloudHomeFolders`: the home folders iCloud Drive syncs (`icloudSyncedHomeFolders`).
  public static func provider(root: URL, home: URL, icloudHomeFolders: [String] = []) -> String? {
    let homeParts = home.standardizedFileURL.pathComponents
    let rootParts = root.standardizedFileURL.pathComponents
    guard rootParts.count > homeParts.count, Array(rootParts.prefix(homeParts.count)) == homeParts else { return nil }
    return CloudVaultRule.providerName(Array(rootParts.dropFirst(homeParts.count)), icloudHomeFolders: icloudHomeFolders)
  }

  /// The home folders (`Desktop`, `Documents`) iCloud Drive syncs: iCloud Drive holds an entry
  /// of that name resolving to the home folder, or the home folder resolves into iCloud Drive.
  public static func icloudSyncedHomeFolders(home: URL, resolve: (URL) -> String? = Self.resolvedPath) -> [String] {
    let driveURL = home.appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory: true)
    guard let drive = resolve(driveURL) else { return [] }
    return ["Desktop", "Documents"].filter { name in
      guard let folder = resolve(home.appendingPathComponent(name, isDirectory: true)) else { return false }
      return resolve(driveURL.appendingPathComponent(name, isDirectory: true)) == folder || folder.hasPrefix(drive + "/")
    }
  }

  /// iOS: the provider of a vault outside this app's own container (`appHome`), a folder other
  /// apps change too: "iCloud Drive" for one in iCloud Drive (`Mobile Documents`), else "Files"
  /// (a File Provider's folder, another app's folder picked in Files: iOS does not name the
  /// provider). nil inside the container, which only this app writes.
  public static func sharedFolderProvider(root: URL, appHome: URL) -> String? {
    if AppContainer.contains(root, appHome: appHome) { return nil }
    let rootParts = root.standardizedFileURL.pathComponents
    return rootParts.contains("Mobile Documents") ? "iCloud Drive" : "Files"
  }

  /// The placeholder iCloud leaves for an evicted file: `<dir>/.<name>.icloud`.
  public static func icloudPlaceholderPath(_ relativePath: String) -> String {
    CloudVaultRule.icloudPlaceholderPath(relativePath)
  }

  /// The symlink-free path of an existing path, nil for a missing one.
  public static func resolvedPath(_ url: URL) -> String? {
    FileManager.default.fileExists(atPath: url.path) ? url.resolvingSymlinksInPath().path : nil
  }
}

/// Which worktree deletions `LibGit2VaultRepository.commitLocalChanges` leaves out of its
/// commit (SD2, STORE-12): a cloud provider may remove a file's local copy, and git would see
/// that as a deletion that then syncs to every device.
public enum WorktreeDeletionHold: Sendable, Equatable {
  /// An evicted iCloud file (its `.<name>.icloud` placeholder is there) is never committed as
  /// deleted; every other deletion is. iOS: the app commits its own deletions through here.
  case evictedFiles
  /// Also every other deletion when the vault is in a cloud folder under `home`: the Mac LAN
  /// helper, which never deletes a vault file itself. The desktop app asks the user about a
  /// cloud vault's missing files and commits the deletions they confirm.
  case cloudVaultDeletions(home: URL)
  /// iOS, a vault in a folder other apps share (`CloudVaultFolders.sharedFolderProvider`):
  /// also every deletion this app did not make itself, until the user saves it as deleted
  /// (`CloudDeletionQuestions`, the desktop's question).
  case sharedFolder(CloudDeletionQuestions)

  /// The deleted vault-relative paths of the vault at `repoPath` the commit must leave out.
  public func held(repoPath: URL, deleted: [String]) -> Set<String> {
    guard !deleted.isEmpty else {
      if case .sharedFolder(let questions) = self { _ = questions.hold(deleted: []) }
      return []
    }
    if case .sharedFolder(let questions) = self { return questions.hold(deleted: deleted) }
    if case .cloudVaultDeletions(let home) = self {
      let synced = CloudVaultFolders.icloudSyncedHomeFolders(home: home)
      let root = repoPath.resolvingSymlinksInPath()
      let realHome = home.resolvingSymlinksInPath()
      if CloudVaultFolders.provider(root: repoPath, home: home, icloudHomeFolders: synced) != nil
        || CloudVaultFolders.provider(root: root, home: realHome, icloudHomeFolders: synced) != nil {
        return Set(deleted)
      }
    }
    return Self.evicted(repoPath: repoPath, deleted: deleted)
  }

  /// The deleted paths iCloud evicted: their `.<name>.icloud` placeholder is there.
  static func evicted(repoPath: URL, deleted: [String]) -> Set<String> {
    Set(deleted.filter { path in
      FileManager.default.fileExists(atPath: repoPath.appendingPathComponent(CloudVaultFolders.icloudPlaceholderPath(path)).path)
    })
  }
}
