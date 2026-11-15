import Foundation
import UIKit
import PoutineCapture
@preconcurrency import PoutineMobileCore
@preconcurrency import PoutineSyncCore

enum MobileRuntimeSyncNotifications {
  static let progress = Notification.Name("PoutineMobileRuntimeSyncProgress")
  static let completed = Notification.Name("PoutineMobileRuntimeSyncCompleted")
  static let unpairNotice = Notification.Name("PoutineMobileRuntimeUnpairNotice")
  /// A signed unpair notice over Bluetooth was refused; userInfo has `deviceId` (the claimed sender) and `message`.
  static let unpairNoticeRefused = Notification.Name("PoutineMobileRuntimeUnpairNoticeRefused")
}

/// The one place that builds the human-readable device name, e.g.
/// "iPhone (iOS 26.5)". Used both for what the device shows about itself
/// (PoutineVaultPlugin.getDeviceInfo → displayName) and for what it advertises /
/// stores on peers (MobileRuntimeStore.deviceName), so the two never diverge.
enum PoutineDeviceDisplayName {
  static func current(_ device: UIDevice? = nil) -> String {
    // isolation: UIDevice is main-actor isolated; this reads the device name the caller already has, or the current device.
    let device = device ?? UIDevice.current
    let isPad = device.userInterfaceIdiom == .pad
    let modelName = isPad ? "iPad" : "iPhone"
    let systemName = device.systemName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? (isPad ? "iPadOS" : "iOS")
      : device.systemName
    let systemVersion = device.systemVersion
    let baseName = device.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? modelName : device.name
    let systemLabel = [systemName, systemVersion]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    return systemLabel.isEmpty ? baseName : "\(baseName) (\(systemLabel))"
  }
}

/// Lazily initialised, app-lifetime runtime shared across all plugins.
actor MobileRuntimeStore {
  static let shared = MobileRuntimeStore()

  private var runtime: PoutineMobileRuntime?
  /// One bootstrap at a time: the web layer's PoutineVault.bootstrap and a background
  /// wake (arriving home, a silent push) can both ask at cold launch.
  private var bootstrapInFlight: Task<MobileVaultBootstrapResult, Error>?
  private var activeSecurityScopedVaultRoot: URL?
  private static let defaultRepoId = "poutine-mobile-vault"
  private static let vaultRootBookmarkKey = "poutineVaultRootBookmark"
  private static let customBackupFolderBookmarkKey = "poutineCustomBackupFolderBookmark"

  var vaultRoot: URL {
    if let activeSecurityScopedVaultRoot {
      return activeSecurityScopedVaultRoot
    }
    if let bookmark = UserDefaults.standard.data(forKey: Self.vaultRootBookmarkKey) {
      var isStale = false
      let resolved: URL?
      do {
        resolved = try URL(
          resolvingBookmarkData: bookmark,
          options: [],
          relativeTo: nil,
          bookmarkDataIsStale: &isStale
        )
      } catch {
        SurfacedMobileFailure.log("plugin.mobile_runtime_store.vault_bookmark_resolve", error)
        resolved = nil
      }
      if let url = resolved {
        _ = url.startAccessingSecurityScopedResource()
        activeSecurityScopedVaultRoot = url
        if isStale, let refreshed = SurfacedMobileFailure.optional("plugin.mobile_runtime_store.bookmark_60", { try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) }){
          UserDefaults.standard.set(refreshed, forKey: Self.vaultRootBookmarkKey)
        }
        return url
      }
    }
    return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("PoutineVault", isDirectory: true)
  }

  /// Returns the directory where git repo backups should be stored.
  /// Priority: (1) iCloud Drive, (2) user-chosen custom folder, (3) app Library (deleted with app).
  nonisolated func resolveBackupDirectory() -> URL {
    if let icloud = FileManager.default.url(forUbiquityContainerIdentifier: nil) {
      let dir = icloud.appendingPathComponent("Documents/Poutine Backups", isDirectory: true)
      _ = SurfacedMobileFailure.optional("plugin.mobile_runtime_store.mkdir_75", { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) })
      return dir
    }
    if let custom = resolveCustomBackupFolder() {
      return custom
    }
    let lib = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
    let dir = lib.appendingPathComponent("Poutine Backups", isDirectory: true)
    _ = SurfacedMobileFailure.optional("plugin.mobile_runtime_store.mkdir_83", { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) })
    return dir
  }

  /// Returns the currently-configured custom backup folder (from a security-scoped
  /// bookmark), or nil if none is set or the bookmark can no longer be resolved.
  nonisolated func resolveCustomBackupFolder() -> URL? {
    guard let bookmark = UserDefaults.standard.data(forKey: Self.customBackupFolderBookmarkKey) else { return nil }
    var isStale = false
    let resolved: URL?
    do {
      resolved = try URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &isStale)
    } catch {
      SurfacedMobileFailure.log("plugin.mobile_runtime_store.backup_bookmark_resolve", error)
      resolved = nil
    }
    guard let url = resolved else { return nil }
    _ = url.startAccessingSecurityScopedResource()
    if isStale, let refreshed = SurfacedMobileFailure.optional("plugin.mobile_runtime_store.bookmark_94", { try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) }){
      UserDefaults.standard.set(refreshed, forKey: Self.customBackupFolderBookmarkKey)
    }
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  /// Persists a security-scoped bookmark to a user-chosen backup folder.
  nonisolated func setCustomBackupFolder(_ url: URL) throws {
    _ = url.startAccessingSecurityScopedResource()
    let bookmark = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    UserDefaults.standard.set(bookmark, forKey: Self.customBackupFolderBookmarkKey)
  }

  /// Removes the user-chosen custom backup folder, reverting to the default.
  nonisolated func clearCustomBackupFolder() {
    UserDefaults.standard.removeObject(forKey: Self.customBackupFolderBookmarkKey)
  }

  /// Returns the current backup folder path and its storage type for display in the UI.
  /// Type is "icloud", "custom", or "local".
  nonisolated func getBackupFolderInfo() -> (path: String, type: String) {
    if let custom = resolveCustomBackupFolder() {
      return (custom.path, "custom")
    }
    if FileManager.default.url(forUbiquityContainerIdentifier: nil) != nil {
      return ("iCloud Drive / Poutine Backups", "icloud")
    }
    let lib = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
    return (lib.appendingPathComponent("Poutine Backups").path, "local")
  }

  nonisolated var currentVaultRoot: URL {
    if let bookmark = UserDefaults.standard.data(forKey: Self.vaultRootBookmarkKey) {
      var isStale = false
      do {
        return try URL(
          resolvingBookmarkData: bookmark,
          options: [],
          relativeTo: nil,
          bookmarkDataIsStale: &isStale
        )
      } catch {
        SurfacedMobileFailure.log("plugin.mobile_runtime_store.current_bookmark_resolve", error)
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
          .appendingPathComponent("PoutineVault", isDirectory: true)
      }
    }
    return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("PoutineVault", isDirectory: true)
  }

  // The sync protocol's repo id: one constant for every vault on every device (the Mac helper
  // defaults to the same), since a peer refuses any other (`remote.repoId == localRepoId`). It
  // tells no two vaults apart, and this device mounts several (the primary and the vaults
  // beside it), so the vault gate is each vault's stamped `vaultId` (settings/settings.yaml),
  // checked on every handshake: a mounted vault's engine never runs without one
  // (`LanSyncVaultScope.mountedEngineVaultId`), so an unstamped vault can't pass the repo-id
  // gate and adopt or pull another vault. Only the primary may sync unstamped (a new device
  // joins the paired vault by adopting its id).
  var repoId: String { Self.defaultRepoId }

  /// This device's one id, for every reader (`MobileDeviceIdentity`: only a real identifier for
  /// vendor is ever stored; a reinstall restores the id the Keychain kept, IN12).
  static let deviceIdentity = MobileDeviceIdentity(defaults: .standard, vendorId: { UIDevice.current.identifierForVendor?.uuidString }, durable: KeychainDeviceIdStore())

  var deviceId: String { Self.deviceIdentity.current() }

  /// Human-readable name advertised to peers and stored in their paired-device
  /// list. Prefers the user's typed name (Device Name input) when set; otherwise
  /// the SAME auto display string the device shows for itself locally (e.g.
  /// "iPhone (iOS 26.5)"). Falls back to the device id so it's never empty.
  var deviceName: String {
    if let custom = MobileRuntimeStore.customDeviceName() { return custom }
    let name = MobileRuntimeStore.sanitizedDeviceName(PoutineDeviceDisplayName.current())
    return name.isEmpty ? deviceId : name
  }

  private static let customDeviceNameKey = "poutineCustomDeviceName"

  /// Strip control characters and clamp length so a device name can't overflow
  /// the mDNS TXT record (which would stop the device advertising — a self-DoS)
  /// or inject control chars/newlines into a peer's UI and event log. 63 chars
  /// keeps the whole TXT record (incl. base64 pairing keys) within the single
  /// mDNS-message budget with margin.
  static func sanitizedDeviceName(_ raw: String) -> String {
    let stripped = String(raw.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return String(stripped.prefix(63))
  }

  /// The user's typed device name, or nil when unset/blank (use the auto name).
  static func customDeviceName() -> String? {
    let value = UserDefaults.standard.string(forKey: customDeviceNameKey)
      .map(sanitizedDeviceName)
    return (value?.isEmpty == false) ? value : nil
  }

  /// Persist (or clear, when blank) the user's typed device name.
  static func setCustomDeviceName(_ name: String) {
    let sanitized = sanitizedDeviceName(name)
    if sanitized.isEmpty {
      UserDefaults.standard.removeObject(forKey: customDeviceNameKey)
    } else {
      UserDefaults.standard.set(sanitized, forKey: customDeviceNameKey)
    }
  }

  func bootstrap() async throws -> MobileVaultBootstrapResult {
    if let bootstrapInFlight { return try await bootstrapInFlight.value }
    let task = Task { try await self.performBootstrap() }
    bootstrapInFlight = task
    defer { bootstrapInFlight = nil }
    return try await task.value
  }

  /// The runtime for native work that can start before the web layer booted. iOS
  /// relaunches the app in the background for a home-arrival geofence event (or a
  /// silent push) and delivers it within ~0.1 s, long before the web view calls
  /// PoutineVault.bootstrap, so requireRuntime() alone throws `notBootstrapped` there.
  func bootstrappedRuntime() async throws -> PoutineMobileRuntime {
    if let runtime { return runtime }
    _ = try await bootstrap()
    return try requireRuntime()
  }

  private func performBootstrap() async throws -> MobileVaultBootstrapResult {
    let repoPath = vaultRoot
    let rid = repoId
    let did = deviceId

    let activeRuntime: PoutineMobileRuntime
    if let runtime {
      activeRuntime = runtime
    } else {
      let deviceName = await UIDevice.current.name
      let newRuntime = PoutineMobileRuntimeFactory.makeRuntime(
        repoPath: repoPath,
        repoId: rid,
        deviceId: did,
        deviceName: deviceName,
        statusSink: CallbackStatusSink { _ in },
        passiveStatusSink: { status, remoteDevice in
          NotificationCenter.default.post(name: MobileRuntimeSyncNotifications.progress, object: nil, userInfo: [
            "status": status.rawValue,
            "deviceId": remoteDevice.id,
            "deviceName": remoteDevice.name,
          ])
        },
        passiveResultSink: { result, remoteDevice in
          NotificationCenter.default.post(name: MobileRuntimeSyncNotifications.completed, object: nil, userInfo: [
            "status": result.status.rawValue,
            "conflicts": result.conflicts.count,
            "deviceId": remoteDevice.id,
            "deviceName": remoteDevice.name,
            "message": result.message ?? "",
          ])
        },
        unpairNoticeHandler: { notice, remoteDevice in
          // The revoke rotated the tag key: every engine advertises under it now.
          try PairingTrustKeychainStore.update { $0.revoke(deviceId: remoteDevice.id) }
          PoutineLanSyncRuntime.shared.refreshAdvertisements()
          NotificationCenter.default.post(name: MobileRuntimeSyncNotifications.unpairNotice, object: nil, userInfo: [
            "deviceId": remoteDevice.id,
            "deviceName": remoteDevice.name,
            "reason": notice.reason,
            "message": "\(remoteDevice.displayName) revoked this pairing.",
          ])
        },
        unpairNoticeRefusedSink: { deviceId, message in
          NotificationCenter.default.post(name: MobileRuntimeSyncNotifications.unpairNoticeRefused, object: nil, userInfo: [
            "deviceId": deviceId,
            "message": message,
          ])
        },
        pairedPeerProvider: { deviceId in
          try PairingTrustKeychainStore.load().activePairedDevice(deviceId)
        },
        signingPrivateKeyProvider: {
          try PoutineSecurityPlugin.loadSigningPrivateKey()
        },
        keyAgreementPrivateKeyProvider: {
          try PoutineSecurityPlugin.loadOrCreateAgreementPrivateKey()
        }
      )
      runtime = newRuntime
      activeRuntime = newRuntime
      MobileVaultCommits.attachCommitter(root: repoPath, repository: newRuntime.repository)
    }
    let result = try await activeRuntime.bootstrapper.bootstrapIfNeeded(repoId: rid, deviceId: did)
    // NOTE: do NOT start the runtime's CoreBluetooth transport here (or anywhere: the app
    // syncs over LAN TCP, and nothing starts `runtime.transport`). Bootstrapping the runtime
    // is also done at app launch (PoutineVaultPlugin.bootstrap, for vault/git access), and
    // starting the CoreBluetooth transport instantiates CBCentral/CBPeripheralManager —
    // which triggers the OS Bluetooth permission prompt. Sync runs through
    // PoutineLanSyncPlugin's LAN engine, which its explicit sync paths (startSyncTransport,
    // syncWithPeer, post-pairing transition) start.
    return result
  }

  func setVaultRoot(_ url: URL) throws -> URL {
    let normalized = url.standardizedFileURL
    // SEC-1: a picked vault root never lies in a git directory (bootstrap would nest a repository there).
    let canonical = MountedVaultRegistry<MobileMountedVault>.canonicalPath(normalized)
    guard !MountedVaultRegistry<MobileMountedVault>.hasGitDirectorySegment(canonical) else {
      throw MountedVaultRegistryError.notAVaultRoot(normalized.path)
    }
    _ = normalized.startAccessingSecurityScopedResource()
    let bookmark = try normalized.bookmarkData(
      options: [],
      includingResourceValuesForKeys: nil,
      relativeTo: nil
    )
    UserDefaults.standard.set(bookmark, forKey: Self.vaultRootBookmarkKey)
    if activeSecurityScopedVaultRoot?.path != normalized.path {
      activeSecurityScopedVaultRoot?.stopAccessingSecurityScopedResource()
    }
    activeSecurityScopedVaultRoot = normalized
    runtime = nil
    return normalized
  }

  func requireRuntime() throws -> PoutineMobileRuntime {
    guard let r = runtime else { throw MobileRuntimeStoreError.notBootstrapped }
    return r
  }

  func unloadLoadedModel(modelId: String?) async -> Bool {
    guard let runtime else { return false }
    await runtime.modelRunner.unload(modelId: modelId)
    return true
  }
}

enum MobileRuntimeStoreError: Error, LocalizedError {
  case notBootstrapped

  var errorDescription: String? { "Call bootstrap() before using other vault operations." }
}

/// Adapts a closure to the `SyncStatusSink` protocol. Previously defined in the
/// (now removed) Bluetooth plugin; retained here as the runtime factory's
/// active-status sink.
