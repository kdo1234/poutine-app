import Foundation

public enum VaultRuntimeFolderError: Error, Equatable {
  /// The vault folder is not there (mid-restore swap, unmounted, deleted): nothing is created.
  case vaultMissing(String)
}

/// Creates a sync runtime folder inside a vault's `.poutine/` (the sync lock, received and
/// outgoing bundles, the nonce store, the journal, the writer lock's parent), never the vault
/// folder itself (SYNC-3).
///
/// These device-local files are written outside the vault queue's hold (a sync lock is held
/// across a whole network exchange; a bundle lands when a peer sends it). A fresh restore swaps
/// the vault folder in with two renames (`electron/gitRepoBackupStore.ts`): with
/// `withIntermediateDirectories: true`, a write in the instant between them recreated
/// `<vault>/.poutine/sync`, so the swap failed and the old vault stayed beside it. Every
/// component below the vault folder is created on its own (`mkdir`, non-recursive), so when the
/// vault folder is absent the creation fails (`vaultMissing`) and the writer retries later.
public enum VaultRuntimeFolder {
  /// The vault folder `directory` sits in: the path before its last `.poutine` component.
  public static func vaultRoot(of directory: URL) -> URL? {
    let components = directory.standardizedFileURL.pathComponents
    guard let index = components.lastIndex(of: ".poutine"), index > 0 else { return nil }
    return URL(fileURLWithPath: NSString.path(withComponents: Array(components[..<index])), isDirectory: true)
  }

  public static func createDirectory(_ directory: URL) throws {
    let target = directory.standardizedFileURL
    guard let root = vaultRoot(of: target) else {
      // Not inside a vault's `.poutine/` (a test's or an app-local folder): created as usual.
      try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
      return
    }
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: root.path, isDirectory: &isDirectory), isDirectory.boolValue else {
      throw VaultRuntimeFolderError.vaultMissing(root.path)
    }
    var current = root
    for component in target.pathComponents.dropFirst(root.pathComponents.count) {
      current.appendPathComponent(component, isDirectory: true)
      // Windows CRT mkdir takes a path only. The POSIX mode stays on other platforms.
      #if os(Windows)
      let created = mkdir(current.path)
      #else
      let created = mkdir(current.path, 0o755)
      #endif
      if created == 0 { continue }
      let error = errno
      if error == EEXIST { continue }
      // The vault folder (or a folder above this one) went away between the steps.
      if error == ENOENT { throw VaultRuntimeFolderError.vaultMissing(root.path) }
      throw POSIXError(POSIXErrorCode(rawValue: error) ?? .EIO)
    }
  }
}
