import Foundation
@preconcurrency import PoutineSyncCore

/// The vault a sync-conflict call addresses on iOS (the PoutineSync plugin's list, resolve,
/// promote, discard and health calls): the primary vault, or a vault mounted beside it with
/// PoutineVault.mountVault. Every call must name it (`root`), and the call then runs on that
/// vault's own conflict inbox and git repository, so a mounted vault's conflicts can be listed
/// and resolved (its engine's `autoSyncAllowed` gate waits on exactly that inbox).
public enum ConflictVaultAddress<Context: Sendable>: Sendable {
  case primary(URL)
  case mounted(root: URL, context: Context)

  /// The vault root the call runs on.
  public var root: URL {
    switch self {
    case .primary(let root): root
    case .mounted(let root, _): root
    }
  }

  /// Resolve a call's `root`: the primary vault, or a vault mounted in `registry`; an absent
  /// root or one that is neither is refused (SEC-1: never an arbitrary folder). With a
  /// `claimant`, a side vault resolves only when that web view mounted it. The primary still
  /// resolves for any claimant.
  public static func resolve(root raw: String?, primary: URL, registry: MountedVaultRegistry<Context>, claimant: String? = nil) throws -> ConflictVaultAddress<Context> {
    guard let raw, !raw.isEmpty else { throw ConflictVaultAddressError.rootRequired }
    let root = try registry.resolveRoot(raw, primary: primary, claimant: claimant)
    let canonical = MountedVaultRegistry<Context>.canonicalPath(root)
    if canonical == MountedVaultRegistry<Context>.canonicalPath(primary) { return .primary(primary) }
    guard let context = registry.context(for: canonical) else { throw MountedVaultRegistryError.notMounted(raw) }
    return .mounted(root: root, context: context)
  }
}

public enum ConflictVaultAddressError: Error, LocalizedError, Equatable {
  case rootRequired

  public var errorDescription: String? {
    switch self {
    case .rootRequired: "root is required"
    }
  }
}

/// One conflict resolution's events, published to every live bridge (APP-5) with the vault they
/// happened in, so each window refreshes that vault's inbox and the device index re-reads the
/// resolved objects in that vault — not in the primary.
public struct VaultConflictResolution: Sendable {
  /// The vault's canonical root.
  public let root: String
  public let events: [ConflictResolutionEvent]

  public init(root: URL, events: [ConflictResolutionEvent]) {
    self.root = MountedVaultRegistry<MobileMountedVault>.canonicalPath(root)
    self.events = events
  }

  /// What the device index must re-read: the resolved objects of `root` (nil: nothing resolved).
  public var indexChanges: (root: String, changes: [VaultIndexChange])? {
    let paths = events.compactMap { $0.kind == .resolved ? $0.objectPath : nil }.filter { !$0.isEmpty }
    guard !paths.isEmpty else { return nil }
    return (root, paths.map { VaultIndexChange(path: $0, status: "M") })
  }
}
