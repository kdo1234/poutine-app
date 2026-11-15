import Foundation
import PoutineSyncCore
import PoutineGitCore
import PoutineLanApple

/// Thin macOS adapter over the shared `RemoteRelaySyncService` (PoutineGitCore):
/// Remote Sync — fetch the remote's shared `main`, merge it through the existing
/// passive-import machinery, push `main` back. This adapter only
/// builds the platform dependencies (the cross-process `.git` write lock and
/// the renderer draft-flush round-trip, same as `MacLanSyncService`), holds the
/// in-memory remote config (URL + token — the token is NEVER persisted here;
/// Electron re-sends it from secure storage on every launch), drives the
/// periodic background fetch, and maps relay events onto the helper's stdio
/// `SyncHelperEvent` protocol so remote syncs appear in the same panel/history
/// as LAN syncs.
public final class MacRemoteGitSyncService: Sendable {
  public struct Config: Equatable, Sendable {
    public var remoteUrl: String
    public var username: String
    public var token: String

    public init(remoteUrl: String, username: String = "", token: String = "") {
      self.remoteUrl = remoteUrl
      self.username = username
      self.token = token
    }

    var credentials: RemoteGitCredentials? {
      token.isEmpty ? nil : RemoteGitCredentials(username: username, token: token)
    }

    var remote: RemoteSyncScheduler.Remote {
      RemoteSyncScheduler.Remote(remoteUrl: remoteUrl, credentials: credentials)
    }
  }

  private let emit: @Sendable (SyncHelperEvent) -> Void
  private let draftFlush: MacDraftFlushCoordinator
  /// The vault's remote, its periodic round and the requested ones (shared with iOS).
  private let scheduler: RemoteSyncScheduler

  public init(
    localDeviceId: String,
    localRepoId: String,
    repoPath: String,
    deviceName: String = "",
    emit: @escaping @Sendable (SyncHelperEvent) -> Void
  ) {
    self.emit = emit
    let flush = MacDraftFlushCoordinator(emit: emit)
    self.draftFlush = flush
    let service = RemoteRelaySyncService(
      repoPath: URL(fileURLWithPath: repoPath),
      repoId: localRepoId,
      deviceId: localDeviceId,
      deviceName: deviceName,
      // The periodic and explicit rounds write the vault only inside a vault write-queue
      // job main holds for them (STORE-9), then the repo lock.
      writeLock: MacSyncWriteSection(repoPath: repoPath, repoLock: MacRepoWriteLock(repoPath: repoPath), draftFlush: flush, emit: emit),
      draftState: HelperDraftStateProvider(coordinator: flush),
      onEvent: { event in MacRemoteGitSyncService.map(event, emit: emit) }
    )
    // The periodic round's terminal event is unkeyed (passive), for the history.
    self.scheduler = RemoteSyncScheduler(service: { service }, onBackgroundRound: { summary in
      emit(MacRemoteGitSyncService.statusEvent(summary, commandId: nil))
    })
  }

  // MARK: - Configuration

  /// Set or clear the remote config. A non-empty URL starts the periodic
  /// background fetch+merge loop; an empty/nil config stops it.
  public func setConfig(_ config: Config?) async {
    await scheduler.configure(config?.remote)
  }

  // MARK: - Operations

  /// Run one round against the configured remote. `commandId` keys the terminal
  /// `remote_sync_status` event Electron awaits.
  public func runConfiguredSync(commandId: String?, pushOnly: Bool) async {
    do {
      emit(Self.statusEvent(try await scheduler.round(pushOnly: pushOnly), commandId: commandId))
    } catch {
      emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .error, message: describeHelperError(error), errorCode: "not_configured"))
    }
  }

  static func statusEvent(_ summary: RemoteRelaySyncSummary, commandId: String?) -> SyncHelperEvent {
    SyncHelperEvent(
      commandId: commandId,
      kind: .remoteSyncStatus,
      status: summary.status,
      message: summary.message,
      errorCode: summary.status == .error ? "sync_failed" : nil,
      passive: commandId == nil
    )
  }

  /// Connect-flow verification against an EXPLICIT (possibly not-yet-saved)
  /// remote: classifies it as empty / bound-to-this-vault, or reports the
  /// wrong-vault/foreign-repo refusal. Never mutates state.
  public func verify(commandId: String, config: Config) async {
    do {
      let status = try await scheduler.verify(config.remote)
      switch status {
      case .empty:
        emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .complete, message: "The remote is empty and will be initialized by the first sync.", errorCode: "empty"))
      case .matched:
        emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .complete, message: "The remote already syncs this vault.", errorCode: "matched"))
      }
    } catch {
      emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .error, message: describeHelperError(error), errorCode: verifyErrorCode(error)))
    }
  }

  /// Rewrite one note out of this device's history against the configured remote.
  /// `previewOnly` reports the commit count and does not push.
  public func eraseNoteHistory(commandId: String, objectPath: String, previewOnly: Bool) async {
    let summary: RemoteHistoryEraseSummary
    do {
      summary = try await scheduler.erase(objectPath: objectPath, previewOnly: previewOnly)
    } catch {
      emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .error, message: describeHelperError(error), errorCode: "not_configured"))
      return
    }
    emit(SyncHelperEvent(
      commandId: commandId,
      kind: .remoteSyncStatus,
      status: summary.status,
      message: summary.message,
      errorCode: summary.status == .error ? "sync_failed" : nil,
      rewrittenCommits: summary.rewrittenCommits
    ))
  }

  /// Open shared vault: clone `config`'s remote into `target` (no repo context exists yet) and
  /// report the vault id, or the reason, as the command's terminal remote_sync_status.
  public static func cloneSharedVault(commandId: String, into target: String, config: Config, emit: @Sendable (SyncHelperEvent) -> Void) async {
    do {
      let cloned = try await RemoteSharedVaultClone.clone(into: URL(fileURLWithPath: target), remoteUrl: config.remoteUrl, credentials: config.credentials)
      emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .complete, message: "Opened the shared vault.", errorCode: "cloned", vaultId: cloned.vaultId))
    } catch {
      emit(SyncHelperEvent(commandId: commandId, kind: .remoteSyncStatus, status: .error, message: describeHelperError(error), errorCode: "clone_failed"))
    }
  }

  private func verifyErrorCode(_ error: Error) -> String {
    switch error as? RemoteGitRelayError {
    case .wrongVault: "wrong_vault"
    case .notAPoutineRelay: "not_poutine_relay"
    case .vaultNotStamped: "vault_not_stamped"
    case .authenticationFailed: "auth_failed"
    case .remoteNotPrivate: "remote_not_private"
    default: "error"
    }
  }

  /// Renderer ack for a flush_drafts_request issued by THIS service's preflight.
  public func completeDraftFlush(requestId: String) {
    draftFlush.complete(requestId: requestId)
  }

  // MARK: - Event mapping

  /// Map relay progress onto the helper's existing sync event surface: peer
  /// merges surface as passive `sync_complete` events (device = the remote
  /// peer) so the sync history shows remote syncs alongside LAN ones. EVERY
  /// relay event carries `direction: "remote"` so the renderer keeps it out of
  /// LAN UI state (retry/block/last-run/status — sync-git #14).
  static func map(_ event: RemoteRelaySyncEvent, emit: @Sendable (SyncHelperEvent) -> Void) {
    switch event {
    case .status(let status, let message):
      emit(SyncHelperEvent(kind: .progress, status: status, message: message, direction: "remote"))
    case .peerSynced(let deviceId, let result, let changedPaths):
      emit(SyncHelperEvent(
        kind: .syncComplete,
        status: result.status,
        message: result.message ?? "Received changes from the remote.",
        device: PairedDevice(id: deviceId, name: "the remote"),
        passive: true,
        changedPaths: changedPaths,
        direction: "remote"
      ))
    }
  }
}
