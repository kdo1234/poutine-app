import Foundation
import os
import PoutineSyncCore
import Synchronization
import PoutineGitCore
import PoutineJSHostJSC
import PoutineLanApple

/// Thin macOS adapter over the shared `LanSyncEngine`. All LAN orchestration —
/// discovery, the Bonjour pairing advertisement, the pairing handshake (QR / pairing code), the
/// signed/encrypted sync (active + passive), background sync, and conflict resolution
/// — lives in the engine, shared verbatim with iOS. This adapter only: builds the
/// platform dependencies (a libgit2 repository, the cross-process `.git` write lock,
/// the renderer draft-flush round-trip, the keychain identity/trust stores) and maps
/// the engine's event stream to the helper's stdio `SyncHelperEvent` protocol.
public final class MacLanSyncService: MacSyncServing, Sendable {
  private let engine: LanSyncEngine
  private let identityStore: MacDeviceIdentityStore
  /// The vault write-queue hold plus the repo lock. Membership signing writes through it (STORE-9).
  private let writeLock: RepoWriteLocking
  /// Present only in full-sync mode; the renderer acks `flush_drafts_done` through it.
  private let draftFlush: MacDraftFlushCoordinator?
  private let localDeviceId: String
  /// The full node's repository (nil in pairing-only mode), for the start-up checkout recovery.
  private let vaultRepository: LibGit2VaultRepository?
  private struct Names: Sendable {
    var localDeviceName: String
    var lastAdvertisedPairing: SyncHelperPairingIdentity?
  }
  private let names: Mutex<Names>

  public init(
    localDeviceId: String,
    localRepoId: String = "",
    repoPath: String = "",
    deviceName: String = "",
    port: UInt16 = 0,
    identityStore: MacDeviceIdentityStore,
    trustStore: TrustedDeviceStore,
    backgroundPeers: (@Sendable () -> [PairedDevice])? = nil,
    trustStoreSync: @escaping @Sendable () throws -> PairingTrustStore,
    wakeInfo: @Sendable () -> DeviceWakeInfo? = { MacWakeInfo.local() },
    advertisesBonjour: Bool = true,
    bonjourInstanceScope: String? = nil,
    backgroundSyncDelay: (@Sendable () -> TimeInterval)? = nil,
    emit: @escaping @Sendable (SyncHelperEvent) -> Void
  ) {
    self.identityStore = identityStore
    self.localDeviceId = localDeviceId
    self.names = Mutex(Names(localDeviceName: deviceName, lastAdvertisedPairing: nil))
    // One settings runtime for this process (RULE-1). The first install builds it; a read does not build a context.
    VaultIdentity.installRuntime(JSCBundleRuntime.factory)

    let signing: @Sendable () throws -> P256.Signing.PrivateKey = { try identityStore.loadOrCreateSigningKey() }
    let agreement: @Sendable () throws -> P256.KeyAgreement.PrivateKey = { try identityStore.loadOrCreateAgreementKey() }
    let pairedPeersSync: @Sendable () -> [PairedDevice] = backgroundPeers ?? { [] }

    // Pairing/discovery-only mode (no repo path) vs full sync node. The full node gets a
    // libgit2 repository, the cross-process .git write lock, and the renderer draft-flush
    // round-trip; index rebuild is Electron's (no-op here).
    let repository: LibGit2VaultRepository?
    let writeLock: RepoWriteLocking
    let draftState: DraftStateProvider
    let draftFlush: MacDraftFlushCoordinator?
    if repoPath.isEmpty {
      repository = nil
      writeLock = NoopRepoWriteLock()
      draftState = NoopDraftStateProvider()
      draftFlush = nil
    } else {
      // The merge engine runs in JavaScriptCore (SYNC-5: this helper is the platform edge
      // that picks the shared engine's runtime; idempotent).
      MergeEngine.installRuntime(JSCBundleRuntime.factory)
      repository = LibGit2VaultRepository(
        repoPath: URL(fileURLWithPath: repoPath),
        repoId: localRepoId,
        deviceId: localDeviceId,
        deviceName: deviceName.isEmpty ? localDeviceId : deviceName,
        driver: BundledLibGit2RepositoryDriver(),
        // Field-level merges (TOML/Markdown fields, settings.yaml join, add/add seeds),
        // like iOS — the default resolver sent every concurrent edit to the inbox.
        conflictResolver: StructuredPoutineGitConflictResolver(),
        // SD2: the helper never commits a cloud vault's missing files as deleted; the desktop
        // app asks the user about them and commits what they confirm.
        deletionHold: .cloudVaultDeletions(home: FileManager.default.homeDirectoryForCurrentUser)
      )
      let flush = MacDraftFlushCoordinator(emit: emit)
      // Every write section is a vault write-queue job held by main, then the repo lock (STORE-9).
      writeLock = MacSyncWriteSection(repoPath: repoPath, repoLock: MacRepoWriteLock(repoPath: repoPath), draftFlush: flush, emit: emit)
      draftFlush = flush
      draftState = HelperDraftStateProvider(coordinator: flush)
    }
    self.draftFlush = draftFlush
    self.writeLock = writeLock
    self.vaultRepository = repository

    let stateURL = URL(fileURLWithPath: repoPath.isEmpty ? NSTemporaryDirectory() : repoPath)
    // Durable vault identity, read from the vault's own settings/settings.yaml
    // (stamped by the TS layer). nil in pairing-only mode or for an unstamped
    // vault — the handshake then never refuses on vault identity.
    let localVaultId = repoPath.isEmpty ? nil : VaultIdentity.readVaultId(vaultRoot: URL(fileURLWithPath: repoPath))
    self.engine = LanSyncEngine(
      localDeviceId: localDeviceId,
      localRepoId: localRepoId,
      localVaultId: localVaultId,
      deviceName: deviceName,
      port: port,
      repository: repository,
      writeLock: writeLock,
      draftState: draftState,
      trustStore: trustStore,
      pairedPeersSync: pairedPeersSync,
      signingPrivateKeyProvider: signing,
      keyAgreementPrivateKeyProvider: agreement,
      trustStoreSync: trustStoreSync,
      // Session encryption (LanFrameSecurity): every LAN sync frame sealed under
      // the per-pair key derived from the pairing key-agreement keys.
      sessionSecurity: LanSessionSecurity.frameEncryptionEnabled ? LanTcpSyncTransport.SessionSecurity(
        localAgreementPrivateKey: agreement,
        pairedPeers: pairedPeersSync
      ) : nil,
      loadSyncState: { PoutineSyncStatePersistence.load(repoPath: stateURL, repoId: localRepoId, deviceId: localDeviceId) },
      drivesBackgroundSync: true,
      backgroundSyncDelay: backgroundSyncDelay,
      advertises: advertisesBonjour,
      bonjourInstanceScope: bonjourInstanceScope,
      onEvent: { event in MacLanSyncService.map(event, emit: emit) }
    )
    // L2: tell paired devices how to wake this Mac (Ethernet MACs for Wake-on-LAN).
    // Only a full sync node exchanges heads; pairing-only mode has nothing to stamp.
    if !repoPath.isEmpty { engine.setLocalWakeInfo(wakeInfo()) }
  }

  /// Map the shared engine's broadcast events onto the helper's stdio protocol, byte-
  /// identical to what the renderer/Electron already consume.
  static func map(_ event: LanSyncEngineEvent, emit: @Sendable (SyncHelperEvent) -> Void) {
    switch event {
    case .progress(let status, let message, _, _, let source):
      let pairingProgress: Bool? = source == .pairing ? true : nil
      if let status {
        emit(SyncHelperEvent(kind: .progress, status: status, message: message, pairingProgress: pairingProgress))
      } else if let message {
        emit(SyncHelperEvent(kind: .progress, message: message, pairingProgress: pairingProgress))
      }
    case .transportStarted(let message):
      emit(SyncHelperEvent(kind: .syncTransportStarted, message: message))
    case .peerConnected(let deviceId, let inbound, let message):
      emit(SyncHelperEvent(kind: .syncPeerConnected, message: message, device: deviceId.map { PairedDevice(id: $0, name: $0) }, direction: inbound ? "inbound" : "outbound"))
    case .peerDisconnected(let deviceId, let message):
      emit(SyncHelperEvent(kind: .syncPeerDisconnected, message: message, device: deviceId.map { PairedDevice(id: $0, name: $0) }))
    case .transportError(let message, let deviceId, let errorClass):
      emit(SyncHelperEvent(kind: .syncTransportError, message: message, device: deviceId.map { PairedDevice(id: $0, name: $0) }, errorClass: errorClass))
    case .advertiseFailed(let message):
      emit(SyncHelperEvent(kind: .syncTransportError, message: message, errorClass: .pairing, advertiseFailure: true))
    case .localNetworkDenied:
      emit(SyncHelperEvent(kind: .syncTransportError, message: localNetworkDeniedMessage, errorCode: localNetworkDeniedCode, errorClass: .other))
    case .deviceFound(let deviceId, let name, _):
      emit(SyncHelperEvent(kind: .deviceFound, device: PairedDevice(id: deviceId, name: name)))
    case .deviceLost(let deviceId):
      emit(SyncHelperEvent(kind: .deviceLost, device: PairedDevice(id: deviceId, name: deviceId)))
    case .syncPeerFound(let deviceId, let name):
      emit(SyncHelperEvent(kind: .syncPeerFound, device: PairedDevice(id: deviceId, name: name)))
    case .paired(let device, _):
      emit(SyncHelperEvent(kind: .paired, message: "Paired with \(device.name)", device: device))
    case .pairingExpired:
      emit(SyncHelperEvent(kind: .pairingExpired, message: "Pairing code expired. Create a new pairing code and try again.", errorClass: .pairing))
    case .securityWarning(let warning, let device, _):
      // errorCode carries the warning subtype ("keyChanged"/"revokedRepair") so the
      // renderer can distinguish a key-substitution from a revoked-device re-pair.
      emit(SyncHelperEvent(kind: .securityWarning, message: warning.message(deviceName: device.name), device: device, errorCode: warning.rawValue))
    case .peerRenamed(let deviceId, let name):
      emit(SyncHelperEvent(kind: .peerRenamed, message: name, device: PairedDevice(id: deviceId, name: name)))
    case .headsChanged:
      // The desktop helper OWNS background sync (the engine drives it directly and
      // broadcasts a passive syncComplete); there is no headsChanged event in the stdio
      // protocol, so nothing to forward.
      break
    case .peerOllama:
      // The Mac serves its Ollama to phones; it never uses a peer's (iOS-only event).
      break
    case .pendingPeersChanged(let deviceIds):
      emit(SyncHelperEvent(kind: .peersPending, deviceIds: deviceIds))
    case .peerWakeInfo(let deviceId, let info):
      emit(SyncHelperEvent(kind: .peerWakeInfo, device: PairedDevice(id: deviceId, name: deviceId), wake: info))
    case .unpairNotice(let device, let message):
      emit(SyncHelperEvent(kind: .unpairNotice, message: message, device: device))
    case .vaultJoin(let device, let outcome, let adoption):
      emit(SyncHelperEvent(kind: .vaultJoin, message: outcome.message(deviceName: device.displayName), device: device, errorCode: outcome.rawValue,
                           vaultIdAdoption: adoption))
    case .syncCompleted(let result, let device, let changedPaths, let passive):
      emit(SyncHelperEvent(
        kind: .syncComplete,
        status: result.status,
        message: result.message ?? (device.map { "Received changes from \($0.displayName)." } ?? "Sync complete."),
        device: device,
        errorClass: result.failureClass,
        passive: passive,
        headsOnly: result.headsOnly ? true : nil,
        changedPaths: changedPaths
      ))
    case .selfDiscovered:
      emit(SyncHelperEvent(kind: .progress, message: "Saw our own advertisement (ignored); waiting for another device."))
    }
  }

  // MARK: - MacSyncServing

  public func setLocalDeviceName(_ name: String) async {
    names.withLock { $0.localDeviceName = name }
    engine.setLocalDeviceName(name)
  }

  /// Share (port) or stop sharing (nil) the Mac's local Ollama with paired devices over
  /// the encrypted LAN relay (decision 8). Electron sends it from the owner's setting.
  public func setOllamaSharing(port: UInt16?) async {
    engine.setOllamaSharing(port: port)
  }

  public func startTransport() async throws {
    await finishInterruptedCheckout()
    try await engine.ensureStarted()
  }

  /// A helper killed between a sync's move of main and its checkout left a PendingCheckout
  /// record, and Electron's snapshot commit waits while it is there. Finish it as the
  /// transport starts, in the write section a sync takes, rather than at the next sync. A
  /// failure is left to that sync: its commitLocalChanges runs the same step and reports it.
  private func finishInterruptedCheckout() async {
    guard let vaultRepository, vaultRepository.hasInterruptedCheckout else { return }
    do {
      try await writeLock.withLock { try await vaultRepository.finishInterruptedCheckout() }
    } catch {
      SurfacedSyncFailure.log("lan.finish_interrupted_checkout", error)
    }
  }

  public func setAutoSyncEnabled(_ enabled: Bool) async { engine.setAutoSyncEnabled(enabled) }

  public func reconnectPeers() async { engine.reconnectPeers() }
  public func refreshAdvertisement() async { engine.refreshAdvertisement() }

  public func syncAllPeers(trigger: String) async { engine.syncReachablePeers(trigger: trigger) }

  public func startDiscovery() async throws { try await engine.startDiscovery() }

  public func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation {
    let session = try await engine.advertisePairing(pairingSessionId: pairingSessionId, nonce: nonce)
    names.withLock { $0.lastAdvertisedPairing = SyncHelperPairingIdentity(session.advertised) }
    return session.invitation
  }

  public func advertisedPairingIdentity() async -> SyncHelperPairingIdentity? {
    names.withLock { $0.lastAdvertisedPairing }
  }

  public func setPeerEndpoint(host: String, port: UInt16, for deviceId: String) async {
    engine.setPeerEndpoint(host: host, port: port, for: deviceId)
  }

  public func stopPairing() async { await engine.stopPairing() }

  @discardableResult
  public func pair(pairingCode: String) async throws -> PairedDevice {
    try await engine.pair(pairingCode: pairingCode)
  }

  public func publicIdentity() async throws -> PairedDevice {
    let identity = try identityStore.publicIdentity()
    let name = names.withLock { $0.localDeviceName }
    return PairedDevice(
      id: localDeviceId,
      name: name.isEmpty ? localDeviceId : name,
      publicKey: identity.signingPublicKey,
      keyAgreementPublicKey: identity.keyAgreementPublicKey
    )
  }

  public func allowVaultJoin(deviceId: String) async {
    engine.allowVaultJoin(deviceId: deviceId)
  }

  public func sync(with device: PairedDevice) async throws -> MacSyncOutcome {
    let outcome = try await engine.sync(with: device)
    return MacSyncOutcome(result: outcome.result, changedPaths: outcome.changedPaths)
  }

  public func listConflicts() async throws -> [EnrichedConflictEntry] {
    try await engine.listConflicts()
  }

  public func listHeldDeletions() async throws -> [HeldDeletion] {
    try await engine.listHeldDeletions()
  }

  public func resolveHeldDeletion(id: String, decision: String) async throws -> [String] {
    guard let decisionValue = HeldDeletionDecision(rawValue: decision) else { throw SyncProtocolError.invalidEnvelope }
    return try await engine.resolveHeldDeletion(id: id, decision: decisionValue)
  }

  public func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] {
    try await engine.listUnrelatedHistories()
  }

  public func resolveUnrelatedHistory(id: String, decision: String) async throws {
    guard let decisionValue = UnrelatedHistoryDecision(rawValue: decision) else { throw SyncProtocolError.invalidEnvelope }
    try await engine.resolveUnrelatedHistory(id: id, decision: decisionValue)
  }

  public func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent] {
    guard let decisionValue = ConflictResolutionDecision(rawValue: decision) else { throw SyncProtocolError.invalidEnvelope }
    return try await engine.resolveConflict(id: id, decision: decisionValue)
  }

  public func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent] {
    let resolutions = try inputs.map { input -> ConflictResolutionService.Resolution in
      guard let decisionValue = ConflictResolutionDecision(rawValue: input.decision) else { throw SyncProtocolError.invalidEnvelope }
      return ConflictResolutionService.Resolution(id: input.id, decision: decisionValue, value: input.value)
    }
    return try await engine.resolveConflictGroup(resolutions)
  }

  public func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    try await engine.promoteConflictCopy(id: id)
  }

  public func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    try await engine.discardConflictCopy(id: id)
  }

  public func sendUnpairNotice(to device: PairedDevice, reason: String) async throws {
    try await engine.sendUnpairNotice(to: device, reason: reason)
  }

  public func completeDraftFlush(requestId: String) async {
    draftFlush?.complete(requestId: requestId)
  }

  public func cancel() async { engine.stop() }
}

// MARK: - Coordinator shims (the Mac helper defers indexing + draft flush to Electron)

/// No-op: pairing-only mode has no working tree to flush.
struct NoopDraftStateProvider: DraftStateProvider {
  func ensureNoUnsavedDraftsOrCommitThem() async throws {}
}

/// Round-trips a "flush unsaved drafts to disk" request to the renderer (via
/// Electron) and awaits the ack, so a helper-side commit captures the latest
/// in-editor edits. Best-effort: resumes after a timeout if no ack arrives, so it
/// can never block a sync. Emits `flush_drafts_request` (commandId = request id);
/// the renderer replies with a `flush_drafts_done` command carrying that id.
final class MacDraftFlushCoordinator: Sendable {
  private let emit: @Sendable (SyncHelperEvent) -> Void
  private let pending = OSAllocatedUnfairLock<[String: CheckedContinuation<Void, Never>]>(initialState: [:])

  init(emit: @escaping @Sendable (SyncHelperEvent) -> Void) { self.emit = emit }

  func requestFlush(timeout: TimeInterval = 5) async {
    let requestId = UUID().uuidString
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      pending.withLock { $0[requestId] = continuation }
      emit(SyncHelperEvent(commandId: requestId, kind: .flushDraftsRequest))
      Task { [weak self] in
        try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000)) // best-effort: the flush wait ends when the reply arrives or the task is cancelled
        self?.resume(requestId)
      }
    }
  }

  func complete(requestId: String) { resume(requestId) }

  private func resume(_ requestId: String) {
    let continuation = pending.withLock { $0.removeValue(forKey: requestId) }
    continuation?.resume()
  }
}

/// `DraftStateProvider` that flushes the renderer's unsaved drafts via the
/// round-trip coordinator before the helper reads/commits the working tree.
struct HelperDraftStateProvider: DraftStateProvider {
  let coordinator: MacDraftFlushCoordinator
  func ensureNoUnsavedDraftsOrCommitThem() async throws {
    // Inside a write section the renderer's saves wait behind the hold, so a flush could only
    // time out; the section flushed before it asked for the hold.
    guard MacSyncWriteSection.heldRepos.isEmpty else { return }
    await coordinator.requestFlush()
  }
}
