import Foundation
import Capacitor
import UIKit
import UniformTypeIdentifiers
@preconcurrency import PoutineMobileCore
import PoutineSyncCore
import PoutineGitCore
import PoutineGitRestoreApple
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineVault.ErrorCode

/// Capacitor plugin that bridges the sandboxed iOS vault filesystem to JS.
///
/// JS name: "PoutineVault"
/// All path arguments are relative to the vault root.
// isolation: subscriptions are written in load and cleared in deinit; callbacks only notify.
@objc(PoutineVaultPlugin)
public class PoutineVaultPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineVaultPlugin"
@objc public let jsName = "PoutineVault"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "bootstrap", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "chooseVault", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getVaultRoot", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "mountVault", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pickVaultFolder", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listMountedFolderGrants", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "forgetMountedFolderGrant", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "unmountVault", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getWindowIdentity", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getDeviceKind", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getDeviceInfo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getLocalePreferences", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "readFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "readFileTail", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "readBinaryFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "fileExists", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "writeFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "writeBinaryFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "appendFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "moveFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "fileBatch", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pathExists", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "keepChatsLocal", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listFiles", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listDirectory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listMarkdown", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listChatFiles", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "indexVaultReady", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "indexVaultIndexed", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "rebuildVaultIndex", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "indexedCopyOriginal", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "backupVaultGitRepo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "gitRepoBackupStatus", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listVaultGitRepoArchives", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "extractVaultGitRepoArchive", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "restoreVaultGitRepoArchiveExtract", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "restoreVaultGitRepoArchiveExtractFresh", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteVaultGitRepoItem", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pickSourceFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pickBackupFolder", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getBackupFolderInfo", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearCustomBackupFolder", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancelBackupOperation", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  /// The backup store, given the Apple no-follow walk at this edge (SYNC-5).
  private let gitRepoArchiveStore = GitRepoArchiveStore(symlinkWalk: RestoreSymlinkWalk { root, parts in
    PosixRestoreSymlinkWalk.deletionFollowsSymlink(root: root, parts: parts)
  })
  private static let logger = PoutineNativeLogger(category: "vault")
  private var pendingChooseVaultCall: CAPPluginCall?
  private var pendingPickVaultFolderCall: CAPPluginCall?
  private var pendingPickBackupFolderCall: CAPPluginCall?
  private var pendingPickSourceCall: CAPPluginCall?
  /// True while a vault restore runs in ANY window: writes from every window are blocked.
  private var restoreInProgress: Bool { VaultRestoreGate.shared.isRestoring }
  private var indexChangeSubscription: NativeEventFanout<IndexChangedEvent>.Subscription?
  private var readErrorSubscription: NativeEventFanout<VaultReadErrorsEvent>.Subscription?
  /// This window's id for the process's one backup or extract (`VaultArchiveOperations`).
  private let archiveClaimant = UUID()
  private var archiveSubscription: NativeEventFanout<VaultArchiveOperationState?>.Subscription?
  private var queueChangeObserver: UUID?
  /// This web view's id: the claimant of the vaults it mounts (SEC-1, APP-5), set in `load()`.
  private var claimant = ""
  private var primaryChangeSubscription: NativeEventFanout<PrimaryVaultChange>.Subscription?
  private var restoreSubscription: NativeEventFanout<VaultRestoredEvent>.Subscription?
  /// Both restores; `password` is the one entered for the safety backup (SY9).
  private func runRestoreArchiveExtract(_ call: CAPPluginCall, fresh: Bool) {
    guard let path = call.getString("path") else {
      return call.resolve(["ok": false, "reason": "path is required"])
    }
    let password = call.getString("password")
    if let refusal = VaultRestoreGate.shared.beginRestore() {
      return call.resolve(["ok": false, "reason": refusal])
    }
    Task {
      defer { VaultRestoreGate.shared.endRestore() }
      do {
        // The vault this call named. A root this web view has not mounted is refused
        // here, so the restore does not replace the process primary instead.
        let root = try await vaultRoot(for: call)
        let backupDir = store.resolveBackupDirectory()
        // The whole restore is one exclusive job of the vault's write queue (STORE-9): every
        // write and commit asked for meanwhile waits for the replaced vault. It is refused
        // while a sync is mid-exchange (VaultRestoreSyncGuard).
        let progress: @Sendable (String) -> Void = { [weak self] msg in
          self?.notifyListeners("restoreProgress", data: ["message": msg])
        }
        let restoreResult = try await VaultRestoreSyncGuard.run(root: root) { [gitRepoArchiveStore] in
          if fresh {
            return try await gitRepoArchiveStore.restoreExtractFresh(vaultRoot: root, extractPath: path, backupDirectory: backupDir, password: password, progress: progress)
          }
          return try await gitRepoArchiveStore.restoreExtract(vaultRoot: root, extractPath: path, backupDirectory: backupDir, password: password, progress: progress)
        }
        try await resolveRestoreArchiveExtract(call, root: root, restoreResult: restoreResult)
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
      }
    }
  }

  private func resolveRestoreArchiveExtract(_ call: CAPPluginCall, root: URL, restoreResult: GitRepoRestoreResult) async throws {
    var restoredCommitData: [String: Any] = [:]
    if let commit = await SurfacedMobileFailure.flattened("plugin.poutine_vault_plugin.refs_125", { try await BundledLibGit2RepositoryDriver().commitLog(repoPath: root, maxCount: 1).first }){
      restoredCommitData = [
        "hash": commit.revision,
        "shortHash": commit.shortRevision,
        "committedAt": commit.committedAt,
        "subject": commit.subject,
      ]
    }

    // Every window shows the restored vault, not only this one (APP-5).
    MobileMountedVaults.restores.publish(VaultRestoredEvent(root: root.path, backupPath: restoreResult.backupURL.path))
    var result = restoreResult.payload
    if !restoredCommitData.isEmpty { result["restoredCommit"] = restoredCommitData }
    call.resolve(result)
  }

  public override func load() {
    claimant = webViewVaultClaimant()
    MobileMountedVaults.webViewLoaded(claimant)
    // The process's primary vault changed in some window: this window follows it (APP-5).
    let windowClaimant = claimant
    primaryChangeSubscription = MobileMountedVaults.primaryChanges.subscribe { [weak self] change in
      self?.notifyListeners("primaryVaultChanged", data: [
        "root": change.root,
        "previousRoot": change.previousRoot,
        "thisWindow": change.initiator == windowClaimant,
      ])
    }
    // A restore in any window replaced the vault every window shows (APP-5).
    restoreSubscription = MobileMountedVaults.restores.subscribe { [weak self] restored in
      self?.notifyListeners("vaultRestored", data: ["root": restored.root, "backupPath": restored.backupPath])
    }
    // Every file job of a vault write queue (STORE-9): the web view reindexes what it did not
    // write itself from the files (STORE-2).
    queueChangeObserver = VaultWriteQueue.addChangeObserver { [weak self] event in
      self?.notifyListeners(VaultPluginEvents.filesChanged, data: [ // "vaultFilesChanged"
        "root": event.root,
        "source": event.source.rawValue,
        "jobId": event.jobId,
        "changes": event.changes.map { change -> [String: Any] in
          var entry: [String: Any] = ["relativePath": change.relativePath, "event": change.event.rawValue]
          if let contentHash = change.contentHash { entry["contentHash"] = contentHash }
          return entry
        },
      ])
    }
    // The device index's change broadcasts (READ-6): this web view's read-model client
    // invalidates by them, whichever scene or sync caused the change (APP-5).
    // Retained: the owner often finishes a build before this web view's listener exists.
    // A dropped broadcast leaves the page with no seen version, so a delete waits out the
    // catch-up and stays blocked (READ-2) while reads already work. One retained event is
    // the phone's one vault; the page also asks for each open vault's current version.
    indexChangeSubscription = PoutineDeviceIndex.owner?.events.subscribe { [weak self] event in
      guard let data = SurfacedMobileFailure.flattened("plugin.poutine_vault_plugin.decode_174", { try JSONSerialization.jsonObject(with: Data(event.json.utf8)) as? [String: Any] })else { return }
      self?.notifyListeners(VaultPluginEvents.indexChanged, data: data, retainUntilConsumed: true) // "indexChanged"
    }
    // A file a sync made unreadable (or readable again) shows in every window as it happens (SE4).
    readErrorSubscription = PoutineDeviceIndex.owner?.readErrorEvents.subscribe { [weak self] event in
      guard let data = SurfacedMobileFailure.flattened("plugin.poutine_vault_plugin.encode_179", { try JSONSerialization.jsonObject(with: JSONEncoder().encode(event)) as? [String: Any] })else { return }
      self?.notifyListeners("vaultReadErrors", data: data)
    }
    // The process's one backup or extract (APP-5): every window sees it run, with its
    // progress, and can cancel it.
    let archiveOwner = archiveClaimant
    archiveSubscription = VaultArchiveOperations.shared.events.subscribe { [weak self] operation in
      self?.notifyListeners("archiveOperation", data: Self.archiveOperationPayload(operation, claimant: archiveOwner))
      guard let operation, let message = operation.message else { return }
      self?.notifyListeners(operation.kind == .backup ? "backupProgress" : "extractProgress", data: ["message": message])
    }
  }

  deinit {
    // The window closed: the vaults only it mounted are unmounted (APP-5).
    MobileMountedVaults.release(claimant: claimant, stillLive: false)
    if let primaryChangeSubscription { MobileMountedVaults.primaryChanges.unsubscribe(primaryChangeSubscription) }
    if let restoreSubscription { MobileMountedVaults.restores.unsubscribe(restoreSubscription) }
    if let archiveSubscription { VaultArchiveOperations.shared.events.unsubscribe(archiveSubscription) }
    if let indexChangeSubscription { PoutineDeviceIndex.owner?.events.unsubscribe(indexChangeSubscription) }
    if let readErrorSubscription { PoutineDeviceIndex.owner?.readErrorEvents.unsubscribe(readErrorSubscription) }
    if let queueChangeObserver { VaultWriteQueue.removeChangeObserver(queueChangeObserver) }
  }

  @objc func bootstrap(_ call: CAPPluginCall) {
    Self.logger.debug("native.vault.bootstrap.started")
    // A page boots once per load and starts with no mounts: a reloaded page's old mounts go.
    MobileMountedVaults.release(claimant: claimant, stillLive: true)
    Task {
      do {
        let result = try await store.bootstrap()
        Self.logger.debug("native.vault.bootstrap.succeeded", .safe([
          "status": .string(statusString(result.status)),
          "repoPath": .pathToken(result.repoPath),
          "gitBackendAvailable": .bool(result.gitBackendAvailable),
        ]))
        // An unsettled restore settles before this vault is ready (nothing commits until then),
        // moving any file in its way aside instead of overwriting it.
        let leftovers = await VaultWriteQueue.forVault(result.repoPath).exclusive(VaultPluginWrites.interruptedRestoreReason) { [gitRepoArchiveStore] in
          await gitRepoArchiveStore.recoverInterruptedRestore(vaultRoot: result.repoPath)
        }
        var response: [String: Any] = [
          "status": statusString(result.status),
          "repoPath": result.repoPath.path,
          "gitBackendAvailable": result.gitBackendAvailable,
        ]
        // What the settle left aside, for the vault-open notice (the Mac's vault:watch restoreLeftovers).
        if let leftovers { response["restoreLeftovers"] = leftovers.payload }
        call.resolve(response)
      } catch {
        Self.logger.exception("native.vault.bootstrap.failed", error)
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func getVaultRoot(_ call: CAPPluginCall) {
    Task {
      let root = await store.vaultRoot
      call.resolve(["path": root.path])
    }
  }

  @objc func getWindowIdentity(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      // This view's window only. Another connected scene is not this web view.
      let sceneId = ScenePresentationTarget.windowSceneId(
        own: self.bridge?.viewController?.view.window?.windowScene?.session.persistentIdentifier
      )
      call.resolve([
        "windowId": MobileWindowId.fromSceneId(sceneId),
        "sceneId": sceneId,
        "platform": MobileWindowId.platform,
      ])
    }
  }

  @objc func chooseVault(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.pendingChooseVaultCall == nil else {
        call.reject("A vault chooser is already open.", code: ErrorCode.busy)
        return
      }
      self.pendingChooseVaultCall = call
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
      if let initialURL = self.initialDirectoryURL(from: call.getString("initialPath")) {
        picker.directoryURL = initialURL
      }
      picker.delegate = self
      picker.allowsMultipleSelection = false
      picker.shouldShowFileExtensions = false
      self.bridge?.viewController?.present(picker, animated: true)
    }
  }

  /// Multi-vault mount UI: pick a folder to mount beside the primary vault. Unlike
  /// chooseVault it does not switch the primary; the pick is granted for mountVault
  /// (security-scoped access is held for this app session only).
  @objc func pickVaultFolder(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.pendingChooseVaultCall == nil, self.pendingPickVaultFolderCall == nil else {
        call.reject("A vault chooser is already open.", code: ErrorCode.busy)
        return
      }
      self.pendingPickVaultFolderCall = call
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
      picker.directoryURL = self.initialDirectoryURL(from: nil)
      picker.delegate = self
      picker.allowsMultipleSelection = false
      picker.shouldShowFileExtensions = false
      self.bridge?.viewController?.present(picker, animated: true)
    }
  }

  private func finishPickVaultFolder(_ urls: [URL]) {
    let call = pendingPickVaultFolderCall
    pendingPickVaultFolderCall = nil
    guard let selectedURL = urls.first else {
      call?.resolve(["path": NSNull()])
      return
    }
    _ = selectedURL.startAccessingSecurityScopedResource()
    MobileMountedVaults.rememberPickedFolder(selectedURL)
    Self.logger.info("native.vault.pick_mount_folder.succeeded", .safe([
      "rootPath": .pathToken(selectedURL),
    ]))
    call?.resolve(["path": MountedVaultRegistry<MobileMountedVault>.canonicalPath(selectedURL)])
  }

  /// Folders picked to mount, restored from their bookmarks at launch: `stale` ones must be picked again.
  @objc func listMountedFolderGrants(_ call: CAPPluginCall) {
    let grants = MobileMountedVaults.restoreBookmarkedFolders()
    call.resolve(["grants": grants.map { ["path": $0.path, "state": $0.state.rawValue] }])
  }

  @objc func forgetMountedFolderGrant(_ call: CAPPluginCall) {
    guard let path = call.getString("path"), !path.isEmpty else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    MobileMountedVaults.forgetPickedFolder(path: path, primary: store.currentVaultRoot)
    call.resolve(["ok": true])
  }

  private func initialDirectoryURL(from path: String?) -> URL? {
    let trimmed = (path ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let explicitURL = trimmed.isEmpty ? nil : URL(fileURLWithPath: trimmed, isDirectory: true)
    let activeURL = explicitURL ?? store.currentVaultRoot
    let parentURL = activeURL.deletingLastPathComponent()
    let fileManager = FileManager.default
    if fileManager.fileExists(atPath: parentURL.path) { return parentURL }
    return fileManager.fileExists(atPath: activeURL.path) ? activeURL : nil
  }

  @objc func pickBackupFolder(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.pendingPickBackupFolderCall == nil else {
        call.reject("A folder picker is already open.", code: ErrorCode.busy)
        return
      }
      self.pendingPickBackupFolderCall = call
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
      picker.delegate = self
      picker.allowsMultipleSelection = false
      self.bridge?.viewController?.present(picker, animated: true)
    }
  }

  /// "Import file" on iOS: the Files picker (a copy of any file type).
  /// The chosen file is copied into the vault's git-ignored staging area
  /// (`SourcePickStaging`); JS moves it to its asset path with moveFile,
  /// so the bytes never cross the Capacitor bridge.
  @objc func pickSourceFile(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard self.pendingPickSourceCall == nil else {
        call.reject("A file picker is already open.", code: ErrorCode.busy)
        return
      }
      self.pendingPickSourceCall = call
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
      picker.delegate = self
      picker.allowsMultipleSelection = false
      self.bridge?.viewController?.present(picker, animated: true)
    }
  }

  private func finishPickSource(_ urls: [URL]) {
    let call = pendingPickSourceCall
    pendingPickSourceCall = nil
    guard let pickedURL = urls.first else {
      call?.resolve(["cancelled": true])
      return
    }
    Task {
      let root = await store.vaultRoot
      do {
        SourcePickStaging.removeStaleStagingCopies(vaultRoot: root)
        let staged = try SourcePickStaging.stage(pickedFile: pickedURL, vaultRoot: root, token: UUID().uuidString.lowercased())
        Self.logger.info("native.vault.source_pick.staged", .safe([
          "byteSize": .int(staged.byteSize),
        ]))
        call?.resolve(["cancelled": false, "path": staged.relativePath, "fileName": staged.fileName, "byteSize": staged.byteSize])
      } catch {
        Self.logger.exception("native.vault.source_pick.failed", error)
        call?.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func getBackupFolderInfo(_ call: CAPPluginCall) {
    let info = store.getBackupFolderInfo()
    call.resolve(["path": info.path, "type": info.type])
  }

  @objc func clearCustomBackupFolder(_ call: CAPPluginCall) {
    store.clearCustomBackupFolder()
    let info = store.getBackupFolderInfo()
    call.resolve(["ok": true, "path": info.path, "type": info.type])
  }

  // UIDocumentPickerDelegate is main-actor isolated. The conformance stays on an extension so the
  // plugin's CAPBridgedPlugin requirements stay nonisolated.
}

extension PoutineVaultPlugin: UIDocumentPickerDelegate {
  public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    if pendingPickSourceCall != nil {
      finishPickSource([])
      return
    }
    if pendingPickVaultFolderCall != nil {
      finishPickVaultFolder([])
      return
    }
    if pendingPickBackupFolderCall != nil {
      pendingPickBackupFolderCall?.resolve(["ok": false, "cancelled": true])
      pendingPickBackupFolderCall = nil
    } else {
      pendingChooseVaultCall?.resolve(["path": NSNull()])
      pendingChooseVaultCall = nil
    }
  }

  public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    if pendingPickSourceCall != nil {
      finishPickSource(urls)
      return
    }
    if pendingPickVaultFolderCall != nil {
      finishPickVaultFolder(urls)
      return
    }
    if pendingPickBackupFolderCall != nil {
      guard let selectedURL = urls.first else {
        pendingPickBackupFolderCall?.resolve(["ok": false, "cancelled": true])
        pendingPickBackupFolderCall = nil
        return
      }
      let call = pendingPickBackupFolderCall
      pendingPickBackupFolderCall = nil
      do {
        try store.setCustomBackupFolder(selectedURL)
        let info = store.getBackupFolderInfo()
        Self.logger.info("native.vault.backup_folder.selected", .safe([
          "selectedPath": .pathToken(selectedURL),
          "type": .string(info.type),
        ]))
        call?.resolve(["ok": true, "path": info.path, "type": info.type])
      } catch {
        Self.logger.exception("native.vault.backup_folder.failed", error)
        call?.reject(error.localizedDescription, code: ErrorCode.failed)
      }
      return
    }
    guard let selectedURL = urls.first else {
      pendingChooseVaultCall?.resolve(["path": NSNull()])
      pendingChooseVaultCall = nil
      return
    }
    let call = pendingChooseVaultCall
    pendingChooseVaultCall = nil
    let claimant = claimant
    Task {
      let previous = await store.vaultRoot
      // Every window shows the old primary until it follows the switch: it stays mounted for
      // each of them, so their unsaved edits still land in it, never in the new vault (STORE-4).
      let retiring = MobileMountedVaults.liveWebViewClaimants
      MobileMountedVaults.adoptRetiredPrimary(
        previous, primary: selectedURL.standardizedFileURL,
        repoId: await store.repoId, deviceId: await store.deviceId, deviceName: await store.deviceName
      )
      let root: URL
      do {
        root = try await store.setVaultRoot(selectedURL)
      } catch {
        // Not switched: nothing retires.
        MobileMountedVaults.dropRetiredPrimary(previous, claimants: retiring)
        Self.logger.exception("native.vault.choose.failed", error)
        call?.reject(error.localizedDescription, code: ErrorCode.failed)
        return
      }
      do {
        // A folder the user picked may later be mounted beside another primary vault.
        MobileMountedVaults.registry.grant(root)
        let result = try await store.bootstrap()
        Self.logger.info("native.vault.choose.succeeded", .safe([
          "rootPath": .pathToken(root),
          "status": .string(statusString(result.status)),
        ]))
        call?.resolve(["path": root.path, "previousRoot": previous.path])
        guard MountedVaultRegistry<MobileMountedVault>.canonicalPath(root) != MountedVaultRegistry<MobileMountedVault>.canonicalPath(previous) else { return }
        // Every window follows the new primary, and LAN sync moves to it (APP-5).
        MobileMountedVaults.primaryChanges.publish(PrimaryVaultChange(root: root.path, previousRoot: previous.path, initiator: claimant))
        await PoutineLanSyncRuntime.shared.primaryVaultChanged()
      } catch {
        Self.logger.exception("native.vault.choose.failed", error)
        call?.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }
}

extension PoutineVaultPlugin {
  @objc func getDeviceKind(_ call: CAPPluginCall) {
    let kind: String
    switch UIDevice.current.userInterfaceIdiom {
    case .pad: kind = "ipad"
    default: kind = "iphone"
    }
    call.resolve(["kind": kind])
  }

  @objc func getDeviceInfo(_ call: CAPPluginCall) {
    let device = UIDevice.current
    let kind: String
    let modelName: String
    switch device.userInterfaceIdiom {
    case .pad:
      kind = "ipad"
      modelName = "iPad"
    default:
      kind = "iphone"
      modelName = "iPhone"
    }
    let systemName = device.systemName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? (kind == "ipad" ? "iPadOS" : "iOS")
      : device.systemName
    let systemVersion = device.systemVersion
    let baseName = device.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? modelName : device.name
    // Single source of truth so the locally-shown name matches what peers store.
    let displayName = PoutineDeviceDisplayName.current(device)
    let deviceId = MobileRuntimeStore.deviceIdentity.current()
    call.resolve([
      "kind": kind,
      "deviceId": deviceId,
      "name": baseName,
      "modelName": modelName,
      "systemName": systemName,
      "systemVersion": systemVersion,
      "displayName": displayName,
    ])
  }

  /// D4 (L10N-4): the device locale settings for the app locale (src/domain/appLocale.ts).
  @objc func getLocalePreferences(_ call: CAPPluginCall) {
    call.resolve(PoutineLocalePreferences.payload())
  }

  /// The vault a file/index call addresses: its `root`, which must be the primary vault or a
  /// vault this web view mounted (SEC-1). A call without one is refused: a window that has not
  /// followed a primary switch yet must never have its relative paths resolved against the new
  /// primary (its root names the vault it means, which stays mounted for it meanwhile).
  private func vaultRoot(for call: CAPPluginCall) async throws -> URL {
    guard let root = call.getString("root"), !root.isEmpty else { throw VaultCallError.rootRequired }
    return try MobileMountedVaults.resolveRoot(root, primary: await store.vaultRoot, claimant: claimant)
  }

  /// Multi-vault runtime: mount a vault beside the primary one (its own git repository,
  /// bootstrapped when needed) so file/index/git calls can address it with `root`.
  @objc func mountVault(_ call: CAPPluginCall) {
    guard let root = call.getString("root"), !root.isEmpty else { return call.reject("root is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let primary = await store.vaultRoot
        let vault = try await MobileMountedVaults.mount(
          root: root,
          primary: primary,
          claimant: claimant,
          repoId: await store.repoId,
          deviceId: await store.deviceId,
          deviceName: await store.deviceName
        )
        // IN10: an older format does not open; an unknown or newer one opens read-only.
        let readOnly: String?
        do {
          readOnly = try await MobileVaultFormatOpen.open(root: vault?.root ?? primary)
        } catch {
          if vault != nil { MobileMountedVaults.unmount(path: root, claimant: claimant) }
          throw error
        }
        Self.logger.info("native.vault.mount.succeeded", .safe([
          "rootPath": .pathToken(vault?.root ?? primary),
          "primary": .bool(vault == nil),
          "readOnly": .bool(readOnly != nil),
        ]))
        var result: [String: Any] = ["ok": true, "root": (vault?.root ?? primary).path]
        if let readOnly { result["readOnly"] = readOnly }
        call.resolve(result)
      } catch {
        Self.logger.exception("native.vault.mount.failed", error)
        call.reject(error.localizedDescription, code: ErrorCode(rawValue: MobileMountedVaults.mountFailureReason(error, root: root)) ?? ErrorCode.io)
      }
    }
  }

  @objc func unmountVault(_ call: CAPPluginCall) {
    guard let root = call.getString("root"), !root.isEmpty else { return call.reject("root is required", code: ErrorCode.invalidRequest) }
    // Only this window's claim: the vault stays mounted while another window uses it (APP-5).
    MobileMountedVaults.unmount(path: root, claimant: claimant)
    call.resolve(["ok": true])
  }

  @objc func readFile(_ call: CAPPluginCall) {
    resolveVaultRead(call) { ["content": try String(contentsOf: $0, encoding: .utf8)] }
  }

  /// A bounded read (VaultFileTail): Export Debug Log never moves a whole log through the bridge.
  @objc func readFileTail(_ call: CAPPluginCall) {
    guard let maxBytes = call.getInt("maxBytes"), maxBytes >= 0 else { return call.reject("maxBytes is required", code: ErrorCode.invalidRequest) }
    resolveVaultRead(call) { url in
      let tail = try VaultFileTail.read(url, maxBytes: maxBytes)
      return ["content": tail.content, "truncated": tail.truncated]
    }
  }

  /// A vault file read: `path` resolved inside the call's vault root. A missing file rejects
  /// with code ENOENT, not only its localized description (READ-2).
  private func resolveVaultRead(_ call: CAPPluginCall, read: @escaping @Sendable (URL) throws -> [String: Any]) {
    guard let relativePath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        call.resolve(try read(VaultPathContainment.resolve(relativePath, in: try await vaultRoot(for: call))))
      } catch {
        call.reject(error.localizedDescription, code: VaultMissingFile.matches(error) ? ErrorCode.enoent : ErrorCode.failed)
      }
    }
  }

  /// A web-view write is a job of the vault's write queue (STORE-9). With `expectedRevision`
  /// (the expected text's contentRevision) or `createOnly`, the file on disk is compared
  /// inside the job, so no other writer can slip in between the check and the write.
  @objc func writeFile(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let relativePath = call.getString("path"),
          let content = call.getString("content") else {
      return call.reject("path and content are required", code: ErrorCode.invalidRequest)
    }
    let precondition: VaultWritePrecondition = call.getBool("createOnly") == true
      ? .createOnly
      : call.getString("expectedRevision").map(VaultWritePrecondition.revision) ?? .none
    guard case .queue(let kind) = VaultPluginWrites.route(method: "writeFile", relativePath: relativePath) else {
      return call.reject("path and content are required", code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: kind, resolve: { outcome in
      switch outcome {
      case .written: ["ok": true]
      case .changed(let currentRevision): ["ok": false, "reason": "changed", "currentRevision": currentRevision ?? NSNull()]
      case .exists(let currentRevision): ["ok": false, "reason": "exists", "currentRevision": currentRevision]
      }
    }) { try $0.writeText(content, to: relativePath, precondition: precondition) }
  }

  /// Runs the call as a file job of its vault's write queue and resolves when the job ran.
  private func runFileJob<T: Sendable>(
    _ call: CAPPluginCall,
    kind: VaultWriteJobKind,
    resolve: @escaping @Sendable (T) -> [String: Any],
    _ body: @escaping @Sendable (VaultWriteSession) throws -> T
  ) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let result = try await VaultWriteQueue.forVault(root).perform(kind, source: VaultPluginWrites.webViewSource, body)
        call.resolve(resolve(result))
      } catch {
        // A move of a missing source rejects with code ENOENT like a missing read (READ-2).
        call.reject(error.localizedDescription, code: VaultMissingFile.matches(error) ? ErrorCode.enoent : ErrorCode.failed)
      }
    }
  }

  @objc func readBinaryFile(_ call: CAPPluginCall) {
    resolveVaultRead(call) { ["data": try Data(contentsOf: $0).base64EncodedString()] }
  }

  /// A stat of a vault file (E5-4): attributes, not a byte read. Absent resolves
  /// exists false. Anything else rejects, so the caller keeps the files (READ-2).
  @objc func fileExists(_ call: CAPPluginCall) {
    guard let relativePath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let url = try VaultPathContainment.resolve(relativePath, in: try await vaultRoot(for: call))
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular else { throw POSIXError(.EISDIR) }
        call.resolve(["exists": true])
      } catch {
        if VaultMissingFile.matches(error) {
          call.resolve(["exists": false])
        } else {
          call.reject(error.localizedDescription, code: VaultMissingFile.matches(error) ? ErrorCode.enoent : ErrorCode.failed)
        }
      }
    }
  }

  @objc func writeBinaryFile(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let relativePath = call.getString("path"),
          let encodedData = call.getString("data"),
          let data = Data(base64Encoded: encodedData) else {
      return call.reject("path and base64 data are required", code: ErrorCode.invalidRequest)
    }
    guard case .queue(let kind) = VaultPluginWrites.route(method: "writeBinaryFile", relativePath: relativePath) else {
      return call.reject("path and base64 data are required", code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: kind, resolve: { _ in ["ok": true] }) { _ = try $0.write(data, to: relativePath) }
  }

  @objc func appendFile(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let relativePath = call.getString("path"),
          let content = call.getString("content") else {
      return call.reject("path and content are required", code: ErrorCode.invalidRequest)
    }
    // The runtime diagnostics log is device-local and never vault content: appended
    // outside the queue so logging never waits behind a sync (STORE-3).
    if case .runtimeAppend = VaultPluginWrites.route(method: "appendFile", relativePath: relativePath) {
      Task {
        do {
          let root = try await vaultRoot(for: call)
          try MobileRuntimeInternalPaths.append(content, to: relativePath, in: root)
          call.resolve(["ok": true])
        } catch {
          call.reject(error.localizedDescription, code: ErrorCode.failed)
        }
      }
      return
    }
    guard case .queue(let kind) = VaultPluginWrites.route(method: "appendFile", relativePath: relativePath) else {
      return call.reject("path and content are required", code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: kind, resolve: { _ in ["ok": true] }) { try $0.append(content, to: relativePath) }
  }

  @objc func deleteFile(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let relativePath = call.getString("path") else {
      return call.reject("path is required", code: ErrorCode.invalidRequest)
    }
    guard case .queue(let kind) = VaultPluginWrites.route(method: "deleteFile", relativePath: relativePath) else {
      return call.reject("path is required", code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: kind, resolve: { _ in ["ok": true] }) { try $0.delete(relativePath) }
  }

  @objc func moveFile(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let oldRelativePath = call.getString("fromPath"),
          let newRelativePath = call.getString("toPath") else {
      return call.reject("fromPath and toPath are required", code: ErrorCode.invalidRequest)
    }
    guard case .queue(let kind) = VaultPluginWrites.route(method: "moveFile", relativePath: oldRelativePath) else {
      return call.reject("fromPath and toPath are required", code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: kind, resolve: { _ in ["ok": true] }) { try $0.move(from: oldRelativePath, to: newRelativePath) }
  }

  /// One delete operation's batch: one job of the vault's write queue, whole or nothing (R11).
  @objc func fileBatch(_ call: CAPPluginCall) {
    guard !restoreInProgress else {
      return call.reject("Vault restore in progress — writes are temporarily blocked.", code: ErrorCode.restoreInProgress)
    }
    guard let rawOps = call.getArray("ops") as? [[String: Any]], !rawOps.isEmpty else {
      return call.reject("ops is required", code: ErrorCode.invalidRequest)
    }
    let operations: [VaultBatchOperation]
    do {
      operations = try rawOps.map(VaultBatchOperation.fromPlugin)
    } catch {
      return call.reject(error.localizedDescription, code: ErrorCode.invalidRequest)
    }
    runFileJob(call, kind: .batch, resolve: { (result: VaultBatchResult) -> [String: Any] in
      switch result {
      case .applied:
        return ["ok": true]
      case .refused(let failedOp, let outcome):
        let reason = if case .exists = outcome { "exists" } else { "changed" }
        return ["ok": false, "reason": reason, "failedOp": failedOp]
      }
    }) { try VaultBatchOperation.apply(operations, in: $0) }
  }

  /// A stat of a vault path of any type: absent resolves exists false, anything else unknown rejects (READ-2).
  @objc func keepChatsLocal(_ call: CAPPluginCall) {
    Task {
      do {
        try VaultChatExclude.ensure(repoPath: try await vaultRoot(for: call))
        call.resolve(["ok": true])
      } catch CocoaError.fileReadNoSuchFile {
        call.resolve(["ok": false, "reason": "no-repository"])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func pathExists(_ call: CAPPluginCall) {
    guard let relativePath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let url = try VaultPathContainment.resolve(relativePath, in: try await vaultRoot(for: call))
        _ = try FileManager.default.attributesOfItem(atPath: url.path)
        call.resolve(["exists": true])
      } catch {
        if VaultMissingFile.matches(error) {
          call.resolve(["exists": false])
        } else {
          call.reject(error.localizedDescription, code: ErrorCode.failed)
        }
      }
    }
  }

  @objc func listMarkdown(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        // Every kind's folder from the generated kind registry, plus settings.
        let files = VaultFileListing.files(in: root, directories: VaultObjectDirectories.all + ["settings"], extensions: ["yaml", "md", "toml"])
        Self.logger.debug("native.vault.markdown_list.succeeded", .safe([
          "rootPath": .pathToken(root),
          "fileCount": .int(files.count),
        ]))
        call.resolve(["files": files])
      } catch {
        Self.logger.exception("native.vault.markdown_list.failed", error)
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func listFiles(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let files = VaultFileListing.allFiles(in: root)
        call.resolve(["files": files])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func listDirectory(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        guard let path = call.getString("path") else { throw VaultPathContainmentError.unsafePath("") }
        call.resolve(["entries": try VaultFileListing.directoryEntries(in: root, path: path)])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func listChatFiles(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let files = VaultFileListing.files(in: root, directories: ["chat"], extensions: ["json"])
        Self.logger.debug("native.vault.chat_list.succeeded", .safe([
          "rootPath": .pathToken(root),
          "fileCount": .int(files.count),
        ]))
        call.resolve(["files": files])
      } catch {
        Self.logger.exception("native.vault.chat_list.failed", error)
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: The device index (READ-6)

  /// The web view's boot waits for its vault: opened by the device index owner, built and
  /// caught up to HEAD (reads are served from then on), or refused as a copy.
  @objc func indexVaultReady(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        guard let owner = PoutineDeviceIndex.owner else { return call.resolve(["ok": false, "code": "failed", "message": "The device index is not running."]) }
        await finishInterruptedCheckout(call: call, root: root)
        switch await owner.vaultReady(root: root.path) {
        case .ready(let vaultId, let readErrors): call.resolve(["ok": true, "vaultId": vaultId, "readErrors": readErrors.map { ["path": $0.path, "message": $0.message] }])
        case .rootConflict(let vaultId, let existingRoot): call.resolve(["ok": false, "code": "vault-root-conflict", "vaultId": vaultId, "existingRoot": existingRoot])
        case .notAVault(let message): call.resolve(["ok": false, "code": "not-a-vault", "message": message])
        case .failed(let message): call.resolve(["ok": false, "code": "failed", "message": message])
        }
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// The vault-open step that finishes an interrupted checkout or forked-history answer under the
  /// sync write lock and tells every window to read the conflict inbox again. A failure is
  /// logged: the next sync runs the same step and reports it.
  private func finishInterruptedCheckout(call: CAPPluginCall, root: URL) async {
    do {
      let address = try ConflictVaultAddress.resolve(root: call.getString("root"), primary: await store.vaultRoot, registry: MobileMountedVaults.registry, claimant: claimant)
      let repository: GitVaultRepository
      switch address {
      case .primary: repository = try await store.requireRuntime().repository
      case .mounted(_, let vault): repository = vault.repository
      }
      if let resolution = try await InterruptedCheckoutAtOpen.finish(repository: repository, root: root) {
        PoutineSyncPlugin.conflictEvents.publish(resolution)
      }
    } catch {
      Self.logger.exception("native.vault.finish_interrupted_checkout.failed", error)
    }
  }

  /// Read-your-writes: every write the vault's queue reported so far is indexed.
  @objc func indexVaultIndexed(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        call.resolve(["indexed": Self.indexedPayload(await PoutineDeviceIndex.owner?.indexed(root: root.path))])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// The explicit "Rebuild index": every file of the vault read again, HEAD recorded.
  @objc func rebuildVaultIndex(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        call.resolve(["indexed": Self.indexedPayload(await PoutineDeviceIndex.owner?.rebuild(root: root.path))])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// The folder the index holds `vaultId` from when `root` is a copy of it (the copied-vault flow).
  @objc func indexedCopyOriginal(_ call: CAPPluginCall) {
    guard let vaultId = call.getString("vaultId") else { return call.reject("vaultId is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let original = await PoutineDeviceIndex.owner?.copiedVaultOriginal(vaultId: vaultId, root: root.path)
        call.resolve(["root": original ?? NSNull()])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  private static func indexedPayload(_ indexed: DeviceIndexOwner.Indexed?) -> Any {
    guard let indexed else { return NSNull() }
    return ["vaultId": indexed.vaultId, "indexVersion": indexed.indexVersion, "changed": indexed.changed]
  }

  @objc func backupVaultGitRepo(_ call: CAPPluginCall) {
    // The process's one backup or extract (APP-5): every window sees its progress, and any
    // window's cancel stops it. Resolve the named vault before taking that slot, so a root
    // this web view has not mounted does not cancel a running backup or archive the process primary.
    Task {
      let root: URL
      do {
        root = try await vaultRoot(for: call)
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
        return
      }
      VaultArchiveOperations.shared.start(.backup, owner: archiveClaimant) { @MainActor [store, gitRepoArchiveStore] progress in
        do {
          let backupDir = store.resolveBackupDirectory()
          let archiveURL = try await gitRepoArchiveStore.createArchive(
            vaultRoot: root,
            backupDirectory: backupDir,
            password: call.getString("password"),
            progress: progress
          )
          try Task.checkCancellation()
          call.resolve(["ok": true, "path": archiveURL.path])
        } catch is CancellationError {
          call.resolve(["ok": false, "reason": "cancelled"])
        } catch {
          call.resolve(["ok": false, "reason": error.localizedDescription])
        }
      }
    }
  }

  @objc func gitRepoBackupStatus(_ call: CAPPluginCall) {
    let sinceHours = (call.options["sinceHours"] as? NSNumber)?.doubleValue ?? 24
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let backupDir = store.resolveBackupDirectory()
        let status = try await gitRepoArchiveStore.backupStatus(vaultRoot: root, backupDirectory: backupDir, sinceHours: sinceHours)
        var result: [String: Any] = ["ok": true, "needsBackup": status.needsBackup, "archiveCount": status.archiveCount]
        if let latestCommit = status.latestCommit { result["latestCommit"] = latestCommit }
        if let latestCommitAt = status.latestCommitAt { result["latestCommitAt"] = latestCommitAt }
        if let latestArchiveAt = status.latestArchiveAt { result["latestArchiveAt"] = latestArchiveAt }
        call.resolve(result)
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
      }
    }
  }

  @objc func listVaultGitRepoArchives(_ call: CAPPluginCall) {
    Task {
      do {
        let root = try await vaultRoot(for: call)
        let backupDir = store.resolveBackupDirectory()
        let result = try await gitRepoArchiveStore.listArchives(vaultRoot: root, backupDirectory: backupDir)
        call.resolve([
          "ok": true,
          "archives": result.archives.map(\.payload),
          "extracts": result.extracts.map(\.payload),
        ])
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
      }
    }
  }

  @objc func extractVaultGitRepoArchive(_ call: CAPPluginCall) {
    guard let path = call.getString("path") else {
      return call.resolve(["ok": false, "reason": "path is required"])
    }
    // The process's one backup or extract (APP-5): every window sees its progress, and any
    // window's cancel stops it. Resolve the named vault before taking that slot.
    Task {
      let root: URL
      do {
        root = try await vaultRoot(for: call)
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
        return
      }
      Self.logger.info("native.vault.git_extract.started", .safe([
        "archivePath": .pathToken(URL(fileURLWithPath: path)),
      ]))
      VaultArchiveOperations.shared.start(.extract, owner: archiveClaimant) { @MainActor [store, gitRepoArchiveStore] progress in
        do {
          let backupDir = store.resolveBackupDirectory()
          Self.logger.debug("native.vault.git_extract.paths_resolved", .safe([
            "rootPath": .pathToken(root),
            "backupPath": .pathToken(backupDir),
          ]))
          let extractURL = try await gitRepoArchiveStore.extractArchive(
            vaultRoot: root,
            archivePath: path,
            backupDirectory: backupDir,
            password: call.getString("password"),
            progress: progress
          )
          try Task.checkCancellation()
          Self.logger.info("native.vault.git_extract.succeeded", .safe([
            "extractPath": .pathToken(extractURL),
          ]))
          call.resolve(["ok": true, "path": extractURL.path])
        } catch is CancellationError {
          Self.logger.warn("native.vault.git_extract.cancelled", .safe([
            "archivePath": .pathToken(URL(fileURLWithPath: path)),
          ]))
          call.resolve(["ok": false, "reason": "cancelled"])
        } catch {
          Self.logger.exception("native.vault.git_extract.failed", error, .safe([
            "archivePath": .pathToken(URL(fileURLWithPath: path)),
          ]))
          call.resolve(["ok": false, "reason": error.localizedDescription])
        }
      }
    }
  }

  @objc func restoreVaultGitRepoArchiveExtractFresh(_ call: CAPPluginCall) {
    runRestoreArchiveExtract(call, fresh: true)
  }

  @objc func restoreVaultGitRepoArchiveExtract(_ call: CAPPluginCall) {
    runRestoreArchiveExtract(call, fresh: false)
  }

  @objc func deleteVaultGitRepoItem(_ call: CAPPluginCall) {
    guard let path = call.getString("path") else {
      return call.resolve(["ok": false, "reason": "path is required"])
    }
    Task {
      do {
        // Refuse a root this web view has not mounted before deleting anything from the backup folder.
        _ = try await vaultRoot(for: call)
        try gitRepoArchiveStore.deleteItem(path: path, backupDirectory: store.resolveBackupDirectory())
        call.resolve(["ok": true])
      } catch {
        call.resolve(["ok": false, "reason": error.localizedDescription])
      }
    }
  }

  /// Cancels the currently-running backup or extract operation (if any).
  /// Restore operations cannot be cancelled — interrupting a mid-swap restore could corrupt the vault.
  @objc func cancelBackupOperation(_ call: CAPPluginCall) {
    VaultArchiveOperations.shared.cancel()
    call.resolve(["ok": true])
  }

  /// The `archiveOperation` event: the process's running backup or extract as this window sees
  /// it (`thisWindow`: it started it).
  private nonisolated static func archiveOperationPayload(_ operation: VaultArchiveOperationState?, claimant: UUID) -> [String: Any] {
    guard let operation else { return ["state": "idle", "thisWindow": false] }
    var data: [String: Any] = ["state": "running", "kind": operation.kind.rawValue, "thisWindow": operation.owner == claimant]
    if let message = operation.message { data["message"] = message }
    return data
  }

  // MARK: - Private helpers

  private func statusString(_ status: MobileVaultBootstrapStatus) -> String {
    switch status {
    case .ready: "ready"
    case .created: "created"
    case .createdWithoutGit: "createdWithoutGit"
    }
  }
}

/// A web view's vault call without the vault it means.
enum VaultCallError: Error, LocalizedError {
  case rootRequired

  var errorDescription: String? { "root is required: a vault call names the vault it means." }
}

/// Going to the background commits what every vault write queue holds pending (R6: the iOS
/// counterpart of the Mac's quit drain), inside a background-task assertion. The write queues
/// are per process (`VaultWriteQueue.forVault`), so the drain is installed once, at launch —
/// not in `PoutineVaultPlugin.load()`, which runs once per bridge (per iPad window) and would
/// drain once per window.
enum PoutineVaultWriteDrain {
  private static let launch = OncePerProcess()

  static func installAtLaunch() {
    launch.run {
      NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated {
          let window = ExpiringUIBackgroundTask.begin("poutine.vault-write-drain")
          Task { await window.run { await VaultWriteQueue.drainAll() } }
        }
      }
    }
  }
}
