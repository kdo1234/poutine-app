import Foundation

/// One vault's Remote Sync schedule (docs/shared-vaults-design.md), the same on the Mac helper
/// (`MacRemoteGitSyncService`) and on iPhone and iPad (`PoutineRemoteSyncRuntime`): the remote
/// the vault is set to, the periodic round while it is set, and the requested rounds, verify and
/// erase against it. Each platform supplies only its `RemoteRelaySyncService` (its write lock and
/// draft flush) and what it does with a background round's outcome.
public actor RemoteSyncScheduler {
  /// The vault's remote: its address and the credentials it is fetched and pushed with.
  public struct Remote: Equatable, Sendable {
    public var remoteUrl: String
    public var credentials: RemoteGitCredentials?

    public init(remoteUrl: String, credentials: RemoteGitCredentials?) {
      self.remoteUrl = remoteUrl
      self.credentials = credentials
    }
  }

  /// The background round's cadence while a remote is set.
  public static let periodicInterval: TimeInterval = 300

  private let interval: TimeInterval
  private let service: @Sendable () async throws -> RemoteRelaySyncService
  private let onBackgroundRound: @Sendable (RemoteRelaySyncSummary) -> Void
  private var remote: Remote?
  private var periodic: Task<Void, Never>?

  public init(
    interval: TimeInterval = RemoteSyncScheduler.periodicInterval,
    service: @escaping @Sendable () async throws -> RemoteRelaySyncService,
    onBackgroundRound: @escaping @Sendable (RemoteRelaySyncSummary) -> Void
  ) {
    self.interval = interval
    self.service = service
    self.onBackgroundRound = onBackgroundRound
  }

  deinit { periodic?.cancel() }

  public var isConfigured: Bool { remote != nil }

  /// Sets the vault's remote (nil or an empty address: none) and restarts the periodic round.
  public func configure(_ next: Remote?) {
    let normalized = next.flatMap { $0.remoteUrl.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
    remote = normalized
    periodic?.cancel()
    periodic = nil
    guard normalized != nil else { return }
    let nanoseconds = UInt64(interval * 1_000_000_000)
    periodic = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: nanoseconds) // best-effort: a cancelled wait ends the pause
        if Task.isCancelled { return }
        await self?.backgroundRound()
      }
    }
  }

  /// A requested round (Sync now, the push after local commits settle).
  public func round(pushOnly: Bool) async throws -> RemoteRelaySyncSummary {
    guard let remote else { throw RemoteSyncSchedulerError.notConfigured }
    let service = try await service()
    return await service.sync(remoteUrl: remote.remoteUrl, credentials: remote.credentials, pushOnly: pushOnly)
  }

  /// The periodic loop's round, and a platform's background refresh: nothing without a remote;
  /// its outcome (an error too) goes to `onBackgroundRound`.
  public func backgroundRound() async {
    guard remote != nil else { return }
    do {
      onBackgroundRound(try await round(pushOnly: false))
    } catch {
      onBackgroundRound(RemoteRelaySyncSummary(status: .error, message: (error as? LocalizedError)?.errorDescription ?? String(describing: error)))
    }
  }

  /// The Connect check of an explicit, not yet saved remote.
  public func verify(_ candidate: Remote) async throws -> RemoteVaultStatus {
    let service = try await service()
    return try await service.verifyRemote(remoteUrl: candidate.remoteUrl, credentials: candidate.credentials)
  }

  public func erase(objectPath: String, previewOnly: Bool) async throws -> RemoteHistoryEraseSummary {
    guard let remote else { throw RemoteSyncSchedulerError.notConfigured }
    let service = try await service()
    return await service.eraseRemoteNoteHistory(remoteUrl: remote.remoteUrl, credentials: remote.credentials, objectPath: objectPath, previewOnly: previewOnly)
  }
}

public enum RemoteSyncSchedulerError: Error, Equatable, LocalizedError {
  case notConfigured

  public var errorDescription: String? {
    switch self {
    case .notConfigured: "No remote is configured for this vault."
    }
  }
}
