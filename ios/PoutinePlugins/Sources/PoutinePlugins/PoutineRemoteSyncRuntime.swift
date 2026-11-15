import Foundation
import PoutineGitCore
import PoutineMobileCore
import PoutineSyncCore
import PoutineCapture

/// Remote Sync on iPhone and iPad (docs/shared-vaults-design.md, decision 5): the device fetches
/// and pushes the vault's git remote itself through the shared `RemoteSyncScheduler` (the Mac
/// helper's `MacRemoteGitSyncService` drives the same one), so the round, the periodic loop,
/// verify and erase are one implementation. This file adds only what is iOS's: the token in the
/// Keychain under the vault's key (never handed back to the web view), the vault's write queue
/// as the round's lock, its events in the canonical renderer shape, and the device index told
/// which paths a round changed.
actor PoutineRemoteSyncRuntime {
  static let shared = PoutineRemoteSyncRuntime()
  private static let maxTokenLength = 8 * 1024
  private static let keychainPrefix = "poutine.remoteSyncToken"

  /// Sends one event to the web views (set by the plugin; repo-tagged here).
  private var sink: (@Sendable ([String: Any]) -> Void)?
  private var built: (repoPath: URL, service: RemoteRelaySyncService)?
  private lazy var scheduler = RemoteSyncScheduler(
    service: { [weak self] in
      guard let self else { throw RemoteSyncSchedulerError.notConfigured }
      return try await self.serviceForOpenVault()
    },
    onBackgroundRound: { [weak self] summary in
      Task { await self?.send(.remoteStatus(summary, passive: true)) }
    }
  )

  func setEventSink(_ next: @escaping @Sendable ([String: Any]) -> Void) {
    sink = next
  }

  // MARK: - Token (Keychain, by vault key)

  static func keychainKey(_ vaultKey: String) -> String? {
    VaultKeychainKey.key(keychainPrefix, vaultKey: vaultKey)
  }

  static func storedToken(_ vaultKey: String) -> String? {
    guard let key = keychainKey(vaultKey), let data = SurfacedMobileFailure.optional("plugin.poutine_remote_sync_runtime.load_42", { try KeychainStore.load(key: key) })else { return nil }
    let token = String(decoding: data, as: UTF8.self)
    return token.isEmpty ? nil : token
  }

  static func saveToken(_ token: String, vaultKey: String) throws {
    guard let key = keychainKey(vaultKey) else { throw RemoteGitRelayError.operationFailed("The vault has no id to keep its token under.") }
    let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= maxTokenLength, !trimmed.contains("\n"), !trimmed.contains("\r") else {
      throw RemoteGitRelayError.operationFailed("The token is not valid.")
    }
    try KeychainStore.save(key: key, data: Data(trimmed.utf8))
  }

  static func deleteToken(vaultKey: String) {
    guard let key = keychainKey(vaultKey) else { return }
    KeychainStore.delete(key: key)
  }

  static func remote(vaultKey: String, remoteUrl: String, username: String, token: String? = nil) -> RemoteSyncScheduler.Remote {
    let chosen = token?.trimmingCharacters(in: .whitespacesAndNewlines)
    let secret = chosen?.isEmpty == false ? chosen : storedToken(vaultKey)
    return RemoteSyncScheduler.Remote(remoteUrl: remoteUrl, credentials: secret.map { RemoteGitCredentials(username: username, token: $0) })
  }

  // MARK: - The schedule (shared)

  /// Sets (an empty URL: clears) the open vault's remote, with the token the Keychain holds.
  func configure(vaultKey: String, remoteUrl: String, username: String) async {
    await scheduler.configure(Self.remote(vaultKey: vaultKey, remoteUrl: remoteUrl, username: username))
  }

  func round(pushOnly: Bool) async throws -> RemoteRelaySyncSummary {
    try await scheduler.round(pushOnly: pushOnly)
  }

  /// The background refresh's round (nothing until the app set the vault's remote in this process).
  func backgroundRound() async {
    await scheduler.backgroundRound()
  }

  func verify(vaultKey: String, remoteUrl: String, username: String, token: String?) async throws -> RemoteVaultStatus {
    try await scheduler.verify(Self.remote(vaultKey: vaultKey, remoteUrl: remoteUrl, username: username, token: token))
  }

  func erase(objectPath: String, previewOnly: Bool) async throws -> RemoteHistoryEraseSummary {
    try await scheduler.erase(objectPath: objectPath, previewOnly: previewOnly)
  }

  // MARK: - iOS's own parts

  private func send(_ event: CanonicalSyncEvent) {
    guard let built else { return }
    sink?(event.tagged(repoPath: built.repoPath.path, vaultId: VaultIdentity.readVaultId(vaultRoot: built.repoPath)).asJSONObject())
  }

  /// A round's event: to the web views, and the paths the remote's main changed to the device
  /// index (as a LAN sync's are, PoutineDeviceIndex), so lists and search see them at once.
  private func deliver(_ event: RemoteRelaySyncEvent, repoPath: URL) async {
    if case let .peerSynced(_, _, changedPaths) = event, let owner = PoutineDeviceIndex.owner {
      await owner.syncChanged(root: repoPath.path, changes: changedPaths?.map { VaultIndexChange(path: $0.path, status: $0.status) })
    }
    send(.remote(event))
  }

  /// The service of the open (primary) vault; rebuilt when the vault changes.
  private func serviceForOpenVault() async throws -> RemoteRelaySyncService {
    let store = MobileRuntimeStore.shared
    let runtime = try await store.bootstrappedRuntime()
    let repoPath = runtime.repository.repoPath
    if let built, built.repoPath == repoPath { return built.service }
    VaultIdentity.installRuntime(PoutineMobileJSRuntime.factory)
    let service = RemoteRelaySyncService(
      repoPath: repoPath,
      repoId: await store.repoId,
      deviceId: await store.deviceId,
      deviceName: await store.deviceName,
      // Every git write of a round is one exclusive job of the vault's write queue (STORE-9, SYNC-3).
      writeLock: VaultWriteQueueRepoLock(repoPath: repoPath, reason: .sync),
      draftState: runtime.draftState,
      onEvent: { [weak self] event in Task { await self?.deliver(event, repoPath: repoPath) } }
    )
    built = (repoPath, service)
    return service
  }
}
