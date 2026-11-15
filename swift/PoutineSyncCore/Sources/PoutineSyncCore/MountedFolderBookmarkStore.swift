import Foundation
import PoutineFileProtection
import Synchronization

/// A folder picked to mount beside the primary vault, as restored at launch.
public struct MountedFolderGrant: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable {
    /// Resolved and opened: the folder may be mounted again.
    case granted
    /// No longer resolves or opens (moved, deleted, access revoked): pick it again.
    case stale
  }

  public var path: String
  public var state: State

  public init(path: String, state: State) {
    self.path = path
    self.state = state
  }
}

/// Folders the user picked to mount (multi-vault M2), remembered across launches as
/// bookmarks in app-local state (never in a vault). On launch each bookmark is resolved,
/// opened (security-scoped access) and granted to the mounted-vault registry; a bookmark
/// the OS reports stale is refreshed, and one that no longer resolves or opens is
/// reported `stale` so the UI asks for a re-pick. The OS calls are injected so the
/// policy is testable off-device.
public final class MountedFolderBookmarkStore: Sendable {
  private let fileURL: URL
  private let makeBookmark: @Sendable (URL) throws -> Data
  private let resolve: @Sendable (Data) throws -> (url: URL, isStale: Bool)
  private let startAccessing: @Sendable (URL) -> Bool
  private let lock = Mutex(())

  public init(
    fileURL: URL,
    makeBookmark: @escaping @Sendable (URL) throws -> Data,
    resolve: @escaping @Sendable (Data) throws -> (url: URL, isStale: Bool),
    startAccessing: @escaping @Sendable (URL) -> Bool
  ) {
    self.fileURL = fileURL
    self.makeBookmark = makeBookmark
    self.resolve = resolve
    self.startAccessing = startAccessing
  }

  private func load() -> [String: Data] {
    guard let data = SurfacedSyncFailure.optional("sync.mounted_folder_bookmark_store.load_1725", absentIfMissing: true, { try Data(contentsOf: fileURL) }),
          let entries = SurfacedSyncFailure.optional("sync.mounted_folder_bookmark_store.load_1781", { try JSONDecoder().decode([String: Data].self, from: data) }) else { return [:] }
    return entries
  }

  private func save(_ entries: [String: Data]) {
    do {
      try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
      try VaultFileAccess.replace(JSONEncoder().encode(entries), at: fileURL)
    } catch {
      // Best effort: the folder stays granted for this session and is re-picked after a relaunch.
    }
  }

  /// Remember a picked folder (call while its security-scoped access is open).
  public func remember(_ url: URL) throws {
    let bookmark = try makeBookmark(url)
    let path = MountedVaultRegistry<Int>.canonicalPath(url)
    lock.withLock { _ in
      var entries = load()
      entries[path] = bookmark
      save(entries)
    }
  }

  /// Forget a folder (unmounted for good, or re-picked elsewhere).
  public func forget(path: String) {
    let key = MountedVaultRegistry<Int>.canonicalPath(URL(fileURLWithPath: path, isDirectory: true))
    lock.withLock { _ in
      var entries = load()
      guard entries.removeValue(forKey: key) != nil else { return }
      save(entries)
    }
  }

  /// Resolve, open and `grant` every remembered folder; report each one's state.
  public func restore(grant: (URL) -> Void) -> [MountedFolderGrant] {
    return lock.withLock { _ in
      var entries = load()
      var grants: [MountedFolderGrant] = []
      var changed = false
      for (path, bookmark) in entries.sorted(by: { $0.key < $1.key }) {
        guard let resolved = SurfacedSyncFailure.optional("sync.mounted_folder_bookmark_store.restore_3322", { try resolve(bookmark) }), startAccessing(resolved.url) else {
          grants.append(MountedFolderGrant(path: path, state: .stale))
          continue
        }
        grant(resolved.url)
        let current = MountedVaultRegistry<Int>.canonicalPath(resolved.url)
        if resolved.isStale || current != path, let refreshed = SurfacedSyncFailure.optional("sync.mounted_folder_bookmark_store.restore_3650", { try makeBookmark(resolved.url) }) {
          entries.removeValue(forKey: path)
          entries[current] = refreshed
          changed = true
        }
        grants.append(MountedFolderGrant(path: current, state: .granted))
      }
      if changed { save(entries) }
      return grants
    }
  }
}
