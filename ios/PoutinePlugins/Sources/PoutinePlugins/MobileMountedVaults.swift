import Capacitor
import Foundation
import Synchronization
import PoutineCapture
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// The process's primary vault changed (the user chose another vault in some window): every
/// window follows it (APP-5). `initiator`: the web view whose window chose it.
struct PrimaryVaultChange: Sendable {
  let root: String
  let previousRoot: String
  let initiator: String
}

/// A backup restore replaced the vault at `root` (in any window): every window reloads it (APP-5).
struct VaultRestoredEvent: Sendable {
  let root: String
  let backupPath: String
}

// isolation: the bridge is read on the main actor; the hop does not touch other plugin state.
private struct BridgeClaimRead: @unchecked Sendable {
  let plugin: CAPPlugin

  @MainActor func clientId() -> String? {
    (plugin.bridge?.webView?.configuration.urlSchemeHandler(forURLScheme: PoutineIndexSchemeHandler.scheme) as? PoutineIndexSchemeHandler)?.clientId
  }
}

extension CAPPlugin {
  /// This plugin's web view's id (its `poutine-index:` scheme handler's client): the claimant of
  /// the vaults that web view mounts and the client its index reads carry (SEC-1, APP-5).
  func webViewVaultClaimant() -> String {
    let read = BridgeClaimRead(plugin: self)
    let id = Thread.isMainThread ? MainActor.assumeIsolated { read.clientId() } : DispatchQueue.main.sync { MainActor.assumeIsolated { read.clientId() } }
    return id ?? "webview-\(UUID().uuidString)"
  }
}

/// The vaults mounted beside the primary vault on iOS (multi-vault runtime,
/// docs/multi-vault-session-design.md). PoutineVault.mountVault adds one (its own git
/// repository, bootstrapped if needed); every vault file/index/git call may then name it
/// with `root`. PoutineLanSync.addRepo gives it its own LAN engine. A root that is not
/// the primary and not mounted is refused — a call never reaches an arbitrary folder.
enum MobileMountedVaults {
  static let registry = MountedVaultRegistry<MobileMountedVault>(allowedContainers: [
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0],
  ])

  /// Folders picked to mount from outside the app container, remembered as bookmarks in
  /// Application Support (app-local, never in a vault) and granted again on launch (M2).
  static let bookmarks = MountedFolderBookmarkStore(
    fileURL: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Poutine", isDirectory: true)
      .appendingPathComponent("mounted-folder-bookmarks.json"),
    makeBookmark: { url in try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) },
    resolve: { data in
      var isStale = false
      let url = try URL(resolvingBookmarkData: data, options: [], relativeTo: nil, bookmarkDataIsStale: &isStale)
      return (url, isStale)
    },
    startAccessing: { url in url.startAccessingSecurityScopedResource() }
  )

  private struct Launch {
    /// The remembered folders' states, once restored this launch.
    var restoredGrants: [MountedFolderGrant]?
    /// Roots the device no longer knows that were still mounted when that was learned: their
    /// rows go once they are unmounted.
    var forgetOnUnmount: Set<String> = []
    /// The live web views (their `poutine-index:` client ids): the windows that show the
    /// primary vault, so a primary switch keeps the old one mounted for each of them
    /// (`adoptRetiredPrimary`).
    var liveWebViews: Set<String> = []
  }

  private static let launch = Mutex(Launch())

  /// Resolve + grant the remembered folders once per launch; their states (stale = pick again).
  static func restoreBookmarkedFolders() -> [MountedFolderGrant] {
    launch.withLock { launch in
      if let restoredGrants = launch.restoredGrants { return restoredGrants }
      let grants = bookmarks.restore { url in registry.grant(url) }
      launch.restoredGrants = grants
      return grants
    }
  }

  /// A folder picked this session: granted now and remembered for the next launch.
  static func rememberPickedFolder(_ url: URL) {
    registry.grant(url)
    _ = SurfacedMobileFailure.optional("plugin.mobile_mounted_vaults.call_85", { try bookmarks.remember(url) })
    launch.withLock { launch in
      let path = MountedVaultRegistry<MobileMountedVault>.canonicalPath(url)
      var grants = (launch.restoredGrants ?? []).filter { $0.path != path }
      grants.append(MountedFolderGrant(path: path, state: .granted))
      launch.restoredGrants = grants
    }
  }

  /// Forget a remembered folder (the user re-picked it elsewhere or dropped it): its grant is
  /// revoked, so the device index drops the rows it holds from that folder.
  static func forgetPickedFolder(path: String, primary: URL) {
    bookmarks.forget(path: path)
    launch.withLock { launch in
      let key = MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: path, isDirectory: true))
      launch.restoredGrants = launch.restoredGrants?.filter { $0.path != key }
    }
    forgetIndex(root: path, primary: primary)
  }

  /// The device no longer knows the vault at `root`: its picked-folder grant was revoked (on iOS
  /// the device's registry of vaults outside the app container is these grants; the web layer's
  /// `vaults` list holds only what a window mounts, so leaving it is an unmount). The device
  /// index drops its rows (READ-6). Never the primary vault, and a mounted vault only once it is
  /// unmounted (`unmount`). A mere unmount keeps the rows.
  static func forgetIndex(root: String, primary: URL) {
    let key = MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true))
    guard key != MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary) else { return }
    if registry.mountedPaths.contains(key) {
      launch.withLock { _ = $0.forgetOnUnmount.insert(key) }
      return
    }
    Task { await PoutineDeviceIndex.owner?.forgetVault(root: key) }
  }

  /// The claimant of vaults a native owner mounts with no web view (quick capture): never released.
  static let nativeClaimant = "native"

  /// Every primary switch, to every live bridge (`PoutineVault` `primaryVaultChanged`).
  static let primaryChanges = NativeEventFanout<PrimaryVaultChange>()
  /// Every backup restore, to every live bridge (`PoutineVault` `vaultRestored`).
  static let restores = NativeEventFanout<VaultRestoredEvent>()

  /// Mounts `claimants` took for a retired primary, undone (the switch failed).
  static func dropRetiredPrimary(_ previous: URL, claimants: Set<String>) {
    for claimant in claimants { unmount(path: previous.path, claimant: claimant) }
  }

  static var liveWebViewClaimants: Set<String> { launch.withLock { $0.liveWebViews } }

  static func webViewLoaded(_ claimant: String) {
    launch.withLock { _ = $0.liveWebViews.insert(claimant) }
  }

  /// A web view closed (its plugin went) or loaded a new page (which starts with no mounts):
  /// every vault only it mounted is unmounted.
  static func release(claimant: String, stillLive: Bool) {
    if !stillLive { launch.withLock { _ = $0.liveWebViews.remove(claimant) } }
    for released in registry.release(claimant: claimant) { didUnmount(released.path) }
  }

  /// The vault that stopped being the primary stays mounted for every live web view until it
  /// unmounts it (`PoutineVault.unmountVault`, once its window wrote its unsaved edits there and
  /// followed the new primary) or goes (STORE-4: no window's edits land in the new primary).
  static func adoptRetiredPrimary(_ previous: URL, primary: URL, repoId: String, deviceId: String, deviceName: String) {
    guard MountedVaultRegistry<MobileMountedVault>.canonicalPath(previous) != MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary) else { return }
    let claimants = launch.withLock { $0.liveWebViews }
    registry.adopt(previous, claimants: claimants) {
      let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: previous, repoId: repoId, deviceId: deviceId, deviceName: deviceName)
      MobileVaultCommits.attachCommitter(root: vault.root, repository: vault.repository)
      return vault
    }
  }

  /// `claimant` unmounted `root`: once no claimant mounts it, rows of a vault the device stopped
  /// knowing meanwhile go.
  static func unmount(path root: String, claimant: String) {
    guard registry.unmount(path: root, claimant: claimant) != nil else { return }
    didUnmount(MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true)))
  }

  private static func didUnmount(_ key: String) {
    let forget = launch.withLock { $0.forgetOnUnmount.remove(key) != nil }
    if forget { Task { await PoutineDeviceIndex.owner?.forgetVault(root: key) } }
  }

  /// Mount `root` beside `primary` for `claimant`; nil when `root` is the primary vault itself.
  static func mount(root: String, primary: URL, claimant: String, repoId: String, deviceId: String, deviceName: String) async throws -> MobileMountedVault? {
    _ = restoreBookmarkedFolders()
    let (_, vault) = try registry.mount(path: root, primary: primary, claimant: claimant) { url in
      PoutineMobileRuntimeFactory.makeMountedVault(repoPath: url, repoId: repoId, deviceId: deviceId, deviceName: deviceName)
    }
    guard let vault else { return nil }
    MobileVaultCommits.attachCommitter(root: vault.root, repository: vault.repository)
    do {
      _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: repoId, deviceId: deviceId)
    } catch {
      registry.unmount(path: root, claimant: claimant)
      throw error
    }
    // SD2 (S16): a shared-folder vault's missing files are asked about when it is opened.
    let opened = vault.root
    Task { await MobileVaultCommits.askAboutMissingFiles(roots: [opened]) }
    return vault
  }

  /// The typed reason code a refused mount of `root` answers (SE3): `bookmark-stale` for a
  /// remembered folder whose bookmark no longer resolves, else the registry error's own code
  /// (`missing` / `permission`), else `io`. Never "open in another instance".
  static func mountFailureReason(_ error: Error, root: String) -> String {
    let key = MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true))
    let stale = restoreBookmarkedFolders().contains { grant in
      grant.state == .stale && MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: grant.path, isDirectory: true)) == key
    }
    if stale { return "bookmark-stale" }
    if error is VaultOpenRefusedError { return VaultOpenRefusedError.mountFailureReason }
    if let refusal = error as? MountedVaultRegistryError { return refusal.mountFailureReason }
    let code = (error as NSError).code
    return [NSFileReadNoPermissionError, NSFileWriteNoPermissionError].contains(code) ? "permission" : "io"
  }

  /// The folder a plugin call addresses: its `root` when mounted (for a web view: mounted by that
  /// web view, SEC-1), else the primary.
  static func resolveRoot(_ root: String?, primary: URL, claimant: String? = nil) throws -> URL {
    try registry.resolveRoot(root, primary: primary, claimant: claimant)
  }

  /// Whether the web view `claimant` has the vault at canonical `root` open: the primary, or a
  /// vault it mounted (SEC-1, the device index's per-web-view rule).
  static func webViewHasVault(_ claimant: String, root: String, primary: URL) -> Bool {
    let key = MountedVaultRegistry<MobileMountedVault>.canonicalPath(URL(fileURLWithPath: root, isDirectory: true))
    return key == MountedVaultRegistry<MobileMountedVault>.canonicalPath(primary) || registry.mountedPaths(claimedBy: claimant).contains(key)
  }
}
