import Foundation
import Synchronization

public enum MountedVaultRegistryError: Error, LocalizedError, Equatable {
  case notMounted(String)
  case notAccessible(String)
  case notADirectory(String)
  case notAVaultRoot(String)

  public var errorDescription: String? {
    switch self {
    case .notMounted(let path): "Vault \(path) is not mounted."
    case .notAccessible(let path): "Vault \(path) is outside the folders this app may open."
    case .notADirectory(let path): "Vault \(path) is not a folder."
    case .notAVaultRoot(let path): "\(path) is not a vault folder."
    }
  }

  /// The typed reason code a refused mount answers the web layer with (SE3, src/domain/vaultWatch.ts):
  /// a folder that is not there is `missing`, one this app may not open is `permission`, anything
  /// else is `io`. A remembered folder whose bookmark no longer resolves is `bookmark-stale`, which
  /// the plugin decides from the grant (this error does not know it).
  public var mountFailureReason: String {
    switch self {
    case .notADirectory: "missing"
    case .notAccessible, .notAVaultRoot: "permission"
    case .notMounted: "io"
    }
  }
}

/// The vaults mounted beside the primary one (multi-vault runtime). Native vault,
/// git and LAN plugins resolve a call's optional `root` here, so a call reaches the
/// primary vault or a vault the app mounted — never an arbitrary path. Each mounted
/// vault carries a caller-defined context (its git repository, its LAN engine, …).
///
/// Only exactly a vault root may be mounted (SEC-1), since mounting bootstraps a git
/// repository in it: a folder the user picked (a security-scoped document-picker
/// result, `grant`), or a folder inside an allowed container (the app's own
/// documents) or a picked folder that holds vault settings (`settings/settings.yaml`).
/// A root with a `.git` segment (any case), or inside / around the primary or a
/// mounted vault, is refused.
///
/// A mount is claimed (multi-window, APP-5): each claimant (an iPad window's web view, or a
/// native owner such as quick capture) mounts and unmounts for itself, and a vault stays
/// mounted while any claimant still claims it. A web view's call resolves only the primary and
/// the vaults that web view claims (SEC-1).
public final class MountedVaultRegistry<Context: Sendable>: Sendable {
  private struct State: Sendable {
    var granted: [String] = []
    var mounted: [(path: String, url: URL, context: Context, claimants: Set<String>)] = []
  }

  private let state = Mutex(State())
  private let allowedContainers: [String]
  private let isVaultRoot: @Sendable (URL) -> Bool

  public init(allowedContainers: [URL], isVaultRoot: @escaping @Sendable (URL) -> Bool = MountedVaultRegistry.holdsVaultSettings) {
    self.allowedContainers = allowedContainers.map(Self.canonicalPath)
    self.isVaultRoot = isVaultRoot
  }

  /// A vault folder: it holds the vault settings file the app stamps on open.
  public static func holdsVaultSettings(_ url: URL) -> Bool {
    var isDirectory: ObjCBool = false
    let settings = url.appendingPathComponent(VaultIdentity.settingsRelativePath)
    return FileManager.default.fileExists(atPath: settings.path, isDirectory: &isDirectory) && !isDirectory.boolValue
  }

  /// True when any component of the (canonical) path is a git directory, in any case.
  public static func hasGitDirectorySegment(_ path: String) -> Bool {
    path.split(separator: "/").contains { $0.lowercased() == ".git" }
  }

  /// Standardized, symlinks resolved (iOS `/var` vs `/private/var`), no trailing slash.
  public static func canonicalPath(_ url: URL) -> String {
    let path = url.standardizedFileURL.resolvingSymlinksInPath().path
    return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
  }

  private static func canonicalPath(_ path: String) -> String? {
    guard isAbsolutePath(path) else { return nil }
    return canonicalPath(URL(fileURLWithPath: path))
  }

  private static func isAbsolutePath(_ path: String) -> Bool {
    #if os(Windows)
    // A drive path, `C:\...` or `C:/...`.
    let start = Array(path.utf8.prefix(3))
    return start.count == 3 && Character(UnicodeScalar(start[0])).isLetter && start[1] == UInt8(ascii: ":")
      && (start[2] == UInt8(ascii: "/") || start[2] == UInt8(ascii: "\\"))
    #else
    return path.hasPrefix("/")
    #endif
  }

  private static func isInside(_ path: String, _ container: String) -> Bool {
    path == container || path.hasPrefix(container.hasSuffix("/") ? container : container + "/")
  }

  private func locked<T: Sendable>(_ body: (inout State) throws -> T) rethrows -> T {
    try state.withLock { state in try body(&state) }
  }

  /// A folder the user picked may be mounted even outside the allowed containers.
  public func grant(_ url: URL) {
    let path = Self.canonicalPath(url)
    locked { state in if !state.granted.contains(path) { state.granted.append(path) } }
  }

  /// Mount `path` for `claimant` (idempotent per claimant). Mounting the primary vault is a
  /// no-op (`context` nil): the primary is owned by the app runtime, not this registry.
  @discardableResult
  public func mount(path rawPath: String, primary: URL, claimant: String, makeContext: (URL) throws -> Context) throws -> (url: URL, context: Context?) {
    guard let path = Self.canonicalPath(rawPath) else { throw MountedVaultRegistryError.notAccessible(rawPath) }
    let primaryPath = Self.canonicalPath(primary)
    if path == primaryPath { return (primary, nil) }
    if let existing = claimExisting(path, claimant: claimant) { return existing }
    guard !Self.hasGitDirectorySegment(path) else { throw MountedVaultRegistryError.notAccessible(rawPath) }
    // Never a folder inside (or around) a vault: its git repository would nest in another.
    let vaults = locked { state in [primaryPath] + state.mounted.map(\.path) }
    guard !vaults.contains(where: { Self.isInside(path, $0) || Self.isInside($0, path) }) else {
      throw MountedVaultRegistryError.notAVaultRoot(rawPath)
    }
    let (picked, reachable) = locked { state in
      (state.granted.contains(path), (allowedContainers + state.granted).contains { Self.isInside(path, $0) })
    }
    guard picked || reachable else { throw MountedVaultRegistryError.notAccessible(rawPath) }
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), isDirectory.boolValue else {
      throw MountedVaultRegistryError.notADirectory(rawPath)
    }
    let url = URL(fileURLWithPath: path, isDirectory: true)
    guard picked || isVaultRoot(url) else { throw MountedVaultRegistryError.notAVaultRoot(rawPath) }
    let context = try makeContext(url)
    return locked { state in
      if let index = state.mounted.firstIndex(where: { $0.path == path }) {
        state.mounted[index].claimants.insert(claimant)
        return (state.mounted[index].url, state.mounted[index].context)
      }
      state.mounted.append((path, url, context, [claimant]))
      return (url, context)
    }
  }

  private func claimExisting(_ path: String, claimant: String) -> (url: URL, context: Context?)? {
    locked { state in
      guard let index = state.mounted.firstIndex(where: { $0.path == path }) else { return nil }
      state.mounted[index].claimants.insert(claimant)
      return (state.mounted[index].url, state.mounted[index].context)
    }
  }

  /// Keep `url` (the vault that just stopped being the primary) mounted for `claimants`: the
  /// windows that still show it finish writing it (their unsaved edits) before they follow the
  /// new primary and unmount it. No mount checks: it was the primary a moment ago.
  public func adopt(_ url: URL, claimants: Set<String>, makeContext: () -> Context) {
    let path = Self.canonicalPath(url)
    guard !claimants.isEmpty else { return }
    if locked({ state -> Bool in
      guard let index = state.mounted.firstIndex(where: { $0.path == path }) else { return false }
      state.mounted[index].claimants.formUnion(claimants)
      return true
    }) { return }
    let context = makeContext()
    locked { state in
      if let index = state.mounted.firstIndex(where: { $0.path == path }) {
        state.mounted[index].claimants.formUnion(claimants)
      } else {
        state.mounted.append((path, URL(fileURLWithPath: path, isDirectory: true), context, claimants))
      }
    }
  }

  /// `claimant` unmounts `path`. Returns its context when that was the last claim (the vault
  /// is unmounted and the caller stops it), else nil.
  @discardableResult
  public func unmount(path rawPath: String, claimant: String) -> Context? {
    guard let path = Self.canonicalPath(rawPath) else { return nil }
    return locked { state in
      guard let index = state.mounted.firstIndex(where: { $0.path == path }) else { return nil }
      state.mounted[index].claimants.remove(claimant)
      guard state.mounted[index].claimants.isEmpty else { return nil }
      return state.mounted.remove(at: index).context
    }
  }

  /// `claimant` is gone (its web view closed or loaded a new page): every mount only it
  /// claimed is unmounted. Returns the unmounted vaults (canonical path and context).
  @discardableResult
  public func release(claimant: String) -> [(path: String, context: Context)] {
    locked { state in
      var released: [(path: String, context: Context)] = []
      for index in state.mounted.indices.reversed() where state.mounted[index].claimants.contains(claimant) {
        state.mounted[index].claimants.remove(claimant)
        if state.mounted[index].claimants.isEmpty {
          let entry = state.mounted.remove(at: index)
          released.append((entry.path, entry.context))
        }
      }
      return released.reversed()
    }
  }

  /// The mounted vaults `claimant` claims (canonical paths).
  public func mountedPaths(claimedBy claimant: String) -> [String] {
    locked { state in state.mounted.filter { $0.claimants.contains(claimant) }.map(\.path) }
  }

  public func context(for rawPath: String) -> Context? {
    guard let path = Self.canonicalPath(rawPath) else { return nil }
    return locked { state in state.mounted.first { $0.path == path }?.context }
  }

  public var contexts: [Context] { locked { state in state.mounted.map(\.context) } }
  public var mountedPaths: [String] { locked { state in state.mounted.map(\.path) } }

  /// The folder a call addresses: its `root` when that vault is mounted, the primary
  /// vault when `root` is absent/empty (or names the primary), else an error. With a
  /// `claimant` (a web view), only a vault that claimant mounted resolves (SEC-1).
  public func resolveRoot(_ root: String?, primary: URL, claimant: String? = nil) throws -> URL {
    guard let root, !root.isEmpty else { return primary }
    guard let path = Self.canonicalPath(root) else { throw MountedVaultRegistryError.notMounted(root) }
    if path == Self.canonicalPath(primary) { return primary }
    let entry = locked { state in state.mounted.first { $0.path == path && (claimant.map($0.claimants.contains) ?? true) } }
    guard let entry else { throw MountedVaultRegistryError.notMounted(root) }
    return entry.url
  }
}
