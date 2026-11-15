import Foundation
import Synchronization

public struct CaptureVaultOption: Codable, Equatable, Sendable {
  public var root: String
  public var name: String
  /// The vault's current user (its person id), so a capture's "@me" resolves there.
  public var currentUserId: String?

  public init(root: String, name: String, currentUserId: String? = nil) {
    self.root = root
    self.name = name
    self.currentUserId = currentUserId
  }
}

public struct CaptureProjectOption: Codable, Equatable, Sendable {
  public var id: String
  public var name: String

  public init(id: String, name: String) {
    self.id = id
    self.name = name
  }
}

/// What the app last told the extensions (vaults for the Capture vault setting, and each
/// vault's projects for the Share sheet's optional project picker). Written only by the
/// process's `CaptureContextOwner` (APP-5). Device/app-group state, not vault data: only this
/// build's format is read (PROD-2); anything else reads as empty until the app publishes again.
public struct CaptureContext: Codable, Equatable, Sendable {
  public var vaults: [CaptureVaultOption]
  /// Each listed vault's project choices, by vault root (from the device index, READ-1).
  public var projectsByVault: [String: [CaptureProjectOption]]

  public init(vaults: [CaptureVaultOption] = [], projectsByVault: [String: [CaptureProjectOption]] = [:]) {
    self.vaults = vaults
    self.projectsByVault = projectsByVault
  }

  /// The project choices of the vault a capture is saved to (none for an unknown vault).
  public func projects(forVault root: String?) -> [CaptureProjectOption] {
    root.flatMap { projectsByVault[$0] } ?? []
  }
}

/// The one per-process owner of the capture context (APP-5): every window (web view)
/// publishes its vaults under its own key and the owner writes their union, so one iPad
/// window never overwrites another's; project choices are set per vault by the app's native
/// side from the device index, never by whichever window ran last.
public final class CaptureContextOwner: Sendable {
  private struct State: Sendable {
    /// Window → its vaults, in the order the windows first published.
    var windows: [(id: String, vaults: [CaptureVaultOption])] = []
  }

  private let settings: CaptureSettingsStore
  private let state = Mutex(State())

  public init(settings: CaptureSettingsStore) {
    self.settings = settings
  }

  /// The roots every live window lists (or, with none left, the last published list).
  public var vaultRoots: [String] {
    state.withLock { _ in settings.context.vaults.map(\.root) }
  }

  /// `window`'s vaults (replacing what it published before) and the vault it last used.
  public func publish(window: String, vaults: [CaptureVaultOption], lastUsedVaultRoot: String?) {
    state.withLock { s in
      if let index = s.windows.firstIndex(where: { $0.id == window }) {
        s.windows[index].vaults = vaults
      } else {
        s.windows.append((window, vaults))
      }
      writeMerged(&s)
      if let lastUsedVaultRoot, !lastUsedVaultRoot.isEmpty { settings.lastUsedVaultRoot = lastUsedVaultRoot }
    }
  }

  /// A window went away. The last one leaving keeps the list: the extensions still need it.
  public func withdraw(window: String) {
    state.withLock { s in
      s.windows.removeAll { $0.id == window }
      if !s.windows.isEmpty { writeMerged(&s) }
    }
  }

  /// A listed vault's project choices; ignored for a vault no window lists.
  public func setProjects(_ projects: [CaptureProjectOption], forVault root: String) {
    state.withLock { _ in
      var context = settings.context
      guard context.vaults.contains(where: { $0.root == root }), context.projectsByVault[root] != projects else { return }
      context.projectsByVault[root] = projects
      settings.context = context
    }
  }

  private func writeMerged(_ state: inout State) {
    var seen = Set<String>()
    let merged = state.windows.flatMap(\.vaults).filter { seen.insert($0.root).inserted }
    var context = settings.context
    context.vaults = merged
    context.projectsByVault = context.projectsByVault.filter { seen.contains($0.key) }
    if context != settings.context { settings.context = context }
  }
}

public enum CaptureVaultResolver {
  /// The "Capture vault" setting when that vault is still available, else the
  /// last-used vault, else the first available one.
  public static func resolve(setting: String?, lastUsed: String?, available: [String]) -> String? {
    if available.isEmpty { return setting ?? lastUsed }
    if let setting, available.contains(setting) { return setting }
    if let lastUsed, available.contains(lastUsed) { return lastUsed }
    return available.first
  }
}

/// Capture settings in the app group's shared defaults (app + extensions).
// isolation: UserDefaults is thread-safe; this type stores only that reference and key names.
public final class CaptureSettingsStore: @unchecked Sendable {
  private static let captureVaultKey = "capture.vaultRoot"
  private static let lastUsedVaultKey = "capture.lastUsedVaultRoot"
  private static let contextKey = "capture.context"

  private let defaults: UserDefaults

  public init(defaults: UserDefaults) {
    self.defaults = defaults
  }

  public static func shared(appGroupId: String) -> CaptureSettingsStore {
    CaptureSettingsStore(defaults: UserDefaults(suiteName: appGroupId) ?? .standard)
  }

  /// The "Capture vault" setting (nil = follow the last-used vault).
  public var captureVaultRoot: String? {
    get { defaults.string(forKey: Self.captureVaultKey) }
    set { defaults.set(newValue, forKey: Self.captureVaultKey) }
  }

  public var lastUsedVaultRoot: String? {
    get { defaults.string(forKey: Self.lastUsedVaultKey) }
    set { defaults.set(newValue, forKey: Self.lastUsedVaultKey) }
  }

  public var context: CaptureContext {
    get {
      guard let data = defaults.data(forKey: Self.contextKey) else { return CaptureContext() }
      return (try? JSONDecoder().decode(CaptureContext.self, from: data)) ?? CaptureContext() // best-effort: a local preference falls back when it cannot be read
    }
    set { defaults.set(try? JSONEncoder().encode(newValue), forKey: Self.contextKey) } // best-effort: a local preference write never fails its caller
  }

  // periphery:ignore - read only by tests
  func setRawContextForTesting(_ data: Data) {
    defaults.set(data, forKey: Self.contextKey)
  }

  public var resolvedVaultRoot: String? {
    CaptureVaultResolver.resolve(setting: captureVaultRoot, lastUsed: lastUsedVaultRoot, available: context.vaults.map(\.root))
  }
}
