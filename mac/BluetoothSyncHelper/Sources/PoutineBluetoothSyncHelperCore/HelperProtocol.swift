import Foundation
import PoutineSyncCore
import PoutineLanApple
import PoutinePairingQRApple

// SyncHelperCommandName, SyncHelperEventKind, SyncHelperCommand and
// SyncHelperEvent are generated from shared/contracts/native/lan-sync-helper.json
// into HelperProtocol.generated.swift (npm run native-contracts:generate).

/// A trusted device for the renderer's paired-device list (parity with the iOS
/// PoutineSecurity.listPairedDevices shape; keys are base64 like the JS bridge).
public struct HelperPairedDevice: Codable, Equatable, Sendable {
  public var deviceId: String
  public var deviceName: String
  public var publicKey: String
  public var keyAgreementPublicKey: String
  public var keyId: String
  public var isRevoked: Bool
  /// L2: the peer's authenticated wake info (APNs token / Ethernet MACs), if known.
  public var wake: DeviceWakeInfo?
  /// RD-5: the peer's platform ("mac" / "ios") and when it was last seen (ISO 8601), from
  /// its authenticated heads; absent until its first sync after pairing.
  public var platform: String?
  public var lastSeenAt: String?
  /// The peer's IANA zone from its signed heads. Absent until a sync sends one `TimeZone` accepts.
  public var timeZone: String?

  public init(deviceId: String, deviceName: String, publicKey: String, keyAgreementPublicKey: String, keyId: String, isRevoked: Bool, wake: DeviceWakeInfo? = nil, platform: String? = nil, lastSeenAt: String? = nil, timeZone: String? = nil) {
    self.deviceId = deviceId
    self.deviceName = deviceName
    self.publicKey = publicKey
    self.keyAgreementPublicKey = keyAgreementPublicKey
    self.keyId = keyId
    self.isRevoked = isRevoked
    self.wake = wake
    self.platform = platform
    self.lastSeenAt = lastSeenAt
    self.timeZone = timeZone
  }
}

/// One conflict resolution from the renderer's group-resolve dialog (mirrors the iOS
/// plugin's `{id, decision, value?}` array).
public struct ConflictResolutionInput: Codable, Equatable, Sendable {
  public var id: String
  public var decision: String
  public var value: String?

  public init(id: String, decision: String, value: String? = nil) {
    self.id = id
    self.decision = decision
    self.value = value
  }
}

/// The public pairing identity a discovered peer is advertising while it shows a
/// pairing code. Attached to `device_found` events so the renderer can mark the
/// peer pairable and the helper can build the responder handshake. The pairing
/// code itself is never advertised or carried here.
public struct SyncHelperPairingIdentity: Codable, Equatable, Sendable {
  public var publicKey: Data
  public var syncKeyAgreementPublicKey: Data
  public var keyAgreementPublicKey: Data
  public var pairingSessionId: String
  public var nonce: String

  public init(publicKey: Data, syncKeyAgreementPublicKey: Data, keyAgreementPublicKey: Data, pairingSessionId: String, nonce: String) {
    self.publicKey = publicKey
    self.syncKeyAgreementPublicKey = syncKeyAgreementPublicKey
    self.keyAgreementPublicKey = keyAgreementPublicKey
    self.pairingSessionId = pairingSessionId
    self.nonce = nonce
  }

  /// Returns nil unless the advertised identity carries every field the responder
  /// handshake and the renderer's "pairable" check require (the shared invariant
  /// lives in `BluetoothPairingIdentity.publicPairingFields`).
  public init?(_ identity: BluetoothPairingIdentity) {
    guard let fields = identity.publicPairingFields else { return nil }
    self.init(
      publicKey: fields.publicKey,
      syncKeyAgreementPublicKey: fields.syncKeyAgreementPublicKey,
      keyAgreementPublicKey: fields.keyAgreementPublicKey,
      pairingSessionId: fields.pairingSessionId,
      nonce: fields.nonce
    )
  }
}

/// The `advertise` reply's invitation (v2 QR pairing): what the Sync panel shows. It
/// carries the pairing code, so Electron main returns it only to the requesting window
/// and never broadcasts or logs it.
public struct SyncHelperPairingInvitation: Codable, Equatable, Sendable {
  public var pairingSessionId: String
  /// The QR payload (`poutine-pair:v2?…`).
  public var uri: String
  /// The typed form, in groups of five.
  public var code: String
  /// QR modules from CoreImage: rows of "1" (dark) / "0", top row first, no quiet zone.
  public var qrModules: [String]

  public init(pairingSessionId: String, uri: String, code: String, qrModules: [String]) {
    self.pairingSessionId = pairingSessionId
    self.uri = uri
    self.code = code
    self.qrModules = qrModules
  }

  public init(_ invitation: PairingInvitation, qr: any PairingQrRendering) {
    let uri = invitation.uri
    self.init(
      pairingSessionId: invitation.pairingSessionId,
      uri: uri,
      code: invitation.groupedCode,
      qrModules: qr.modules(for: uri) ?? []
    )
  }
}

public final class SyncHelperJSONCodec: Sendable {
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  public init() {
    encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
    decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
  }

  public func encodeEvent(_ event: SyncHelperEvent) throws -> Data {
    try encoder.encode(event)
  }

  public func decodeCommand(_ data: Data) throws -> SyncHelperCommand {
    try decoder.decode(SyncHelperCommand.self, from: data)
  }
}

/// Result of an active sync: the coordinator's `SyncResult` plus the paths it
/// changed in the local working tree (for scoped reindexing). `changedPaths` is
/// `[]` when nothing changed locally (no-op push / already-had pull). A `nil`
/// value means the sync result is missing required refresh data.
public struct MacSyncOutcome: Sendable {
  public let result: SyncResult
  public let changedPaths: [SyncChangedPath]?
  public init(result: SyncResult, changedPaths: [SyncChangedPath]?) {
    self.result = result
    self.changedPaths = changedPaths
  }
}

/// The transport-backed LAN sync operations the command handler drives. Discovery
/// and the pairing handshake are streamed asynchronously through the service's own
/// event sink (it owns the `LanTcpSyncTransport`); the request/response sync
/// methods (heads/bundle) are awaited and their results returned to the handler.
public protocol MacSyncServing: Sendable {
  func setLocalDeviceName(_ name: String) async
  /// Share (port) or stop sharing (nil) the local Ollama with paired devices over the
  /// encrypted LAN relay. The default throws `unavailable`: only the full LAN service does this.
  func setOllamaSharing(port: UInt16?) async throws
  func startTransport() async throws
  func startDiscovery() async throws
  /// Open a v2 pairing session (the code is generated natively) and return its invitation.
  func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation
  func stopPairing() async
  /// Pair from a scanned QR payload or a typed code: the code alone finds the advertiser.
  @discardableResult func pair(pairingCode: String) async throws -> PairedDevice
  /// Run a full active sync with a trusted peer: the helper's SyncCoordinator
  /// (over a libgit2 repository) commits local changes, exchanges heads, and
  /// transfers bundles in both directions over the transport.
  func sync(with device: PairedDevice) async throws -> MacSyncOutcome
  /// The user chose Join on a `vault_join` needs_consent (J4-1): the next sync with
  /// `deviceId` may merge this vault into the peer's. The default throws `unavailable`.
  func allowVaultJoin(deviceId: String) async throws
  /// This device's public LAN identity (id/name + signing public key in `publicKey`
  /// and sync key-agreement public key in `keyAgreementPublicKey`). Private keys
  /// never leave the helper's keychain.
  func publicIdentity() async throws -> PairedDevice
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws
  /// Renderer ack for a flush_drafts_request — unblocks the helper's preflight.
  func completeDraftFlush(requestId: String) async
  func cancel() async
  /// Sync-conflict inbox ops, resolved via the shared ConflictResolutionService (same
  /// logic as iOS). `listConflicts` is read-only; the rest commit and run under the
  /// repo write lock. Each mutating op returns the resolution events to forward.
  func listConflicts() async throws -> [EnrichedConflictEntry]
  func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent]
  func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent]
  func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent]
  func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent]
  /// Y2 held mass deletions: listed beside the inbox; `decision` is apply | keep.
  func listHeldDeletions() async throws -> [HeldDeletion]
  func resolveHeldDeletion(id: String, decision: String) async throws -> [String]
  /// SY6: a peer's history that shares no commit with this vault's (a fresh restore).
  func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion]
  func resolveUnrelatedHistory(id: String, decision: String) async throws
  /// The public pairing identity of the current `advertise` session, if any.
  func advertisedPairingIdentity() async -> SyncHelperPairingIdentity?
  /// Inject a peer endpoint (no Bonjour).
  func setPeerEndpoint(host: String, port: UInt16, for deviceId: String) async throws
  /// The renderer's auto-sync switch (off: no helper-initiated syncs). The default throws `unavailable`.
  func setAutoSyncEnabled(_ enabled: Bool) async throws
  /// Redial peers now (wake / network change). The default throws `unavailable`.
  func reconnectPeers() async throws
  /// Sync on wake (L2): redial and sync every reachable paired peer now. The default throws `unavailable`.
  func syncAllPeers(trigger: String) async throws
  /// A revoke or forget rotated this device's tag key: publish the advertisement under it now,
  /// so the revoked peer stops recognising this device at once (not at the next epoch).
  /// The default throws `unavailable`.
  func refreshAdvertisement() async throws
}

extension MacSyncServing {
  public func advertisedPairingIdentity() async -> SyncHelperPairingIdentity? { nil }
  public func setPeerEndpoint(host: String, port: UInt16, for deviceId: String) async throws { throw SyncProtocolError.unavailable }
  /// Not this service: only the full LAN service serves the Ollama relay.
  public func setOllamaSharing(port: UInt16?) async throws { throw SyncProtocolError.unavailable }
  /// Not this service: only the full LAN service runs the vault join rule.
  public func allowVaultJoin(deviceId: String) async throws { throw SyncProtocolError.unavailable }
  /// Not this service: only the full LAN service auto-syncs and keeps peer connections.
  public func setAutoSyncEnabled(_ enabled: Bool) async throws { throw SyncProtocolError.unavailable }
  public func reconnectPeers() async throws { throw SyncProtocolError.unavailable }
  public func syncAllPeers(trigger: String) async throws { throw SyncProtocolError.unavailable }
  /// Not this service: only the full LAN service advertises over Bonjour.
  public func refreshAdvertisement() async throws { throw SyncProtocolError.unavailable }
}

/// Translates the stdio JSON command protocol into transport operations. Pairing
/// trust (persisted on a verified handshake) and the `paired`/`device_found`
/// events flow asynchronously through the service's event sink; this handler
/// only awaits the request/response operations and applies local trust edits
/// (rotate/revoke/notify-unpair).
public actor SyncHelperCommandHandler {
  private let trustStore: TrustedDeviceStore
  /// The mounted vault repos, one sync context each (multi-vault runtime). Repo-scoped
  /// commands route to a context by `repoPath`; device-level ones go to the device
  /// context (pairing, identity) or fan out to every context (transport, name, auto-sync).
  private let registry: HelperRepoRegistry
  // Long-running commands (pair, sync, Remote Sync) run beside the command pump's ordered
  // commands (`beside`) and emit their terminal/streamed events through a sink, so a slow or
  // hung pair/sync can't block quick commands (get_identity, cancel, revoke) behind it.
  private let emit: @Sendable (SyncHelperEvent) -> Void
  /// The helper's command pump, whose task group runs the long rounds; nil for a test that
  /// drives one command at a time, where the round runs before `handle` returns.
  private let background: HelperCommandPump?
  /// The pairing invitation's QR matrix (SYNC-5: CoreImage at this Apple edge; tests inject their own).
  private let qr: any PairingQrRendering

  /// Single fixed service (no multi-vault registry): the handler tests and pairing-only use.
  public init(trustStore: TrustedDeviceStore, service: MacSyncServing, remoteService: MacRemoteGitSyncService? = nil, qr: any PairingQrRendering = CoreImagePairingQr(), background: HelperCommandPump? = nil, emit: @escaping @Sendable (SyncHelperEvent) -> Void = { _ in }) {
    self.trustStore = trustStore
    self.registry = HelperRepoRegistry(fixedService: service, remoteService: remoteService, emit: emit)
    self.qr = qr
    self.background = background
    self.emit = emit
  }

  public init(trustStore: TrustedDeviceStore, registry: HelperRepoRegistry, qr: any PairingQrRendering = CoreImagePairingQr(), background: HelperCommandPump? = nil, emit: @escaping @Sendable (SyncHelperEvent) -> Void = { _ in }) {
    self.trustStore = trustStore
    self.registry = registry
    self.qr = qr
    self.background = background
    self.emit = emit
  }

  /// Runs a long round a command starts beside the commands after it: a child of the pump's
  /// task group, or here when there is no pump.
  private func beside(_ work: @escaping HelperCommandPump.Work) async {
    if let background { background.startRound(work) } else { await work() }
  }

  /// The device-level service (pairing, identity, advertised pairing session).
  private var service: MacSyncServing { registry.deviceContext().service }

  /// The mounted vault a repo-scoped command addresses, or a not-mounted error.
  private func repoContext(_ command: SyncHelperCommand) throws -> HelperRepoContext {
    guard let context = registry.context(for: command.repoPath) else {
      throw HelperRepoNotMountedError(repoPath: command.repoPath ?? "")
    }
    return context
  }

  public func handle(_ command: SyncHelperCommand) async -> [SyncHelperEvent] {
    do {
      switch command.command {
      case .addRepo:
        let context = try await registry.add(command.repoPath ?? "")
        return [context.tag(SyncHelperEvent(commandId: command.id, kind: .repoAdded, message: "Vault repo mounted."))]
      case .removeRepo:
        guard let path = HelperRepoRegistry.normalizedRepoPath(command.repoPath) else { throw SyncProtocolError.invalidEnvelope }
        await registry.remove(path)
        return [SyncHelperEvent(commandId: command.id, kind: .repoRemoved, message: "Vault repo unmounted.", repoPath: path)]
      case .forgetRepo:
        guard let path = HelperRepoRegistry.normalizedRepoPath(command.repoPath) else { throw SyncProtocolError.invalidEnvelope }
        await registry.remove(path)
        try VaultIdentity.forget(vaultRoot: URL(fileURLWithPath: path))
        return [SyncHelperEvent(commandId: command.id, kind: .repoForgotten, message: "Vault forgotten on this device.", repoPath: path)]
      case .startSyncTransport:
        try await registry.startTransport()
        return []
      case .setPeerEndpoint:
        guard let deviceId = command.deviceId, let port = command.peerPort.flatMap({ UInt16(exactly: $0) }), port > 0 else {
          throw SyncProtocolError.invalidEnvelope
        }
        try await repoContext(command).service.setPeerEndpoint(host: command.peerHost ?? "127.0.0.1", port: port, for: deviceId)
        return [SyncHelperEvent(commandId: command.id, kind: .progress, message: "Peer \(deviceId) endpoint set.")]
      case .scan:
        try await registry.startDiscovery()
        return []
      case .advertise:
        return try await advertise(command)
      case .pair:
        // Parse up front so a malformed code or a typo is answered right away, clearly.
        guard let pairingCode = command.pairingCode else { throw SyncProtocolError.invalidEnvelope }
        do {
          _ = try PairingCredential.parse(pairingCode)
        } catch {
          return [SyncHelperEvent(commandId: command.id, kind: .syncTransportError, message: "Pairing failed: \(describeHelperError(error))", errorClass: .pairing)]
        }
        // Run the handshake beside the ordered commands — it can take up to the request
        // timeout (e.g. when the peer is unreachable), and must not freeze other
        // commands. `paired` streams from the service's onPaired sink; surface a
        // failure as a transport error so the UI doesn't hang on "pairing…".
        let svc = service
        let sink = emit
        let commandId = command.id
        await beside {
          do {
            _ = try await svc.pair(pairingCode: pairingCode)
          } catch {
            sink(SyncHelperEvent(commandId: commandId, kind: .syncTransportError, message: "Pairing failed: \(describeHelperError(error))", errorClass: .pairing))
          }
        }
        return []
      case .rotateKey:
        return try await rotateKey(command)
      case .revoke:
        return try await revoke(command)
      case .forget:
        return try await forget(command)
      case .notifyUnpair:
        return try await notifyUnpair(command)
      case .sync:
        guard let deviceId = command.deviceId else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        let device = try await trustedPeer(deviceId)
        // Run the sync beside the ordered commands (it holds the .git lock for up to 90s) so
        // it can't block other commands. The terminal sync_complete/error (keyed by
        // commandId, which Electron waits on) streams through the vault's tagged sink.
        let svc = context.service
        let sink = context.emit
        let commandId = command.id
        if command.joinVault == true { try await svc.allowVaultJoin(deviceId: deviceId) }
        await beside {
          do {
            sink(syncOutcomeEvent(commandId: commandId, outcome: try await svc.sync(with: device)))
          } catch {
            sink(SyncHelperEvent(commandId: commandId, kind: .error, message: "Sync failed: \(describeHelperError(error))", errorCode: String(describing: type(of: error)), errorClass: SyncErrorDescription.errorClass(error)))
          }
        }
        return []
      case .getIdentity:
        return [SyncHelperEvent(commandId: command.id, kind: .identity, device: try await service.publicIdentity())]
      case .setLocalDeviceName:
        await registry.setLocalDeviceName(command.localDeviceName ?? "")
        return []
      case .setAutoSync:
        try await registry.setAutoSyncEnabled(command.enabled ?? true)
        return [SyncHelperEvent(commandId: command.id, kind: .progress, message: "Auto-sync \(command.enabled ?? true ? "on" : "off").")]
      case .reconnectPeers:
        for context in registry.allContexts() { try await context.service.reconnectPeers() }
        return [SyncHelperEvent(commandId: command.id, kind: .progress, message: "Reconnecting to peers.")]
      case .syncAllPeers:
        let trigger = command.reason ?? "wake"
        for context in registry.allContexts() { try await context.service.syncAllPeers(trigger: trigger) }
        return [SyncHelperEvent(commandId: command.id, kind: .progress, message: "Syncing with every reachable peer (\(trigger)).")]
      case .setOllamaShare:
        try await registry.setOllamaSharing(port: command.ollamaPort.flatMap { UInt16(exactly: $0) })
        return []
      case .flushDraftsDone:
        // Every flush coordinator (LAN + remote, per vault) keys requests by unique
        // ids, so routing the ack to all is safe — only the owner resumes.
        for context in registry.allContexts() {
          await context.service.completeDraftFlush(requestId: command.id)
          context.remoteService?.completeDraftFlush(requestId: command.id)
        }
        return []
      case .queueHoldGranted:
        // Main started the vault queue's `sync` job for this hold id (MacSyncWriteSection).
        MacQueueHoldGrants.shared.grant(command.id)
        return []
      case .cancel:
        for context in registry.allContexts() { await context.service.cancel() }
        return [SyncHelperEvent(commandId: command.id, kind: .cancelled)]
      case .listConflicts:
        // Read-only + fast — run synchronously and reply by commandId (like getIdentity).
        let context = try repoContext(command)
        return [context.tag(SyncHelperEvent(
          commandId: command.id, kind: .conflicts,
          conflictEntries: try await context.service.listConflicts(),
          heldDeletions: try await context.service.listHeldDeletions(),
          unrelatedHistories: try await context.service.listUnrelatedHistories()
        ))]
      case .resolveConflict:
        guard let id = command.conflictId, let decision = command.decision else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        return helperConflictEvents(commandId: command.id, try await context.service.resolveConflict(id: id, decision: decision)).map(context.tag)
      case .resolveConflictGroup:
        guard let resolutions = command.resolutions, !resolutions.isEmpty else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        return helperConflictEvents(commandId: command.id, try await context.service.resolveConflictGroup(resolutions)).map(context.tag)
      case .promoteConflictCopy:
        guard let id = command.conflictId else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        return helperConflictEvents(commandId: command.id, try await context.service.promoteConflictCopy(id: id)).map(context.tag)
      case .discardConflictCopy:
        guard let id = command.conflictId else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        return helperConflictEvents(commandId: command.id, try await context.service.discardConflictCopy(id: id)).map(context.tag)
      case .resolveHeldDeletion:
        guard let id = command.conflictId, let decision = command.decision else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        let removed = try await context.service.resolveHeldDeletion(id: id, decision: decision)
        return [context.tag(SyncHelperEvent(
          commandId: command.id, kind: .syncConflictResolved,
          changedPaths: removed.map { SyncChangedPath(path: $0, status: "D") },
          conflictId: id, conflictDecision: decision
        ))]
      case .resolveUnrelatedHistory:
        guard let id = command.conflictId, let decision = command.decision else { throw SyncProtocolError.invalidEnvelope }
        let context = try repoContext(command)
        try await context.service.resolveUnrelatedHistory(id: id, decision: decision)
        return [context.tag(SyncHelperEvent(commandId: command.id, kind: .syncConflictResolved, conflictId: id, conflictDecision: decision))]
      case .listPairedDevices:
        // Read-only — surface the persisted trust store so the desktop can list paired
        // devices (and attach connection state). Keys base64 to match the iOS shape.
        let store = try await trustStore.loadTrustStore()
        let devices = store.devices.values.map { key in
          HelperPairedDevice(
            deviceId: key.deviceId,
            deviceName: key.deviceName,
            publicKey: key.publicKey.base64EncodedString(),
            keyAgreementPublicKey: key.keyAgreementPublicKey.base64EncodedString(),
            keyId: key.keyId,
            isRevoked: key.isRevoked,
            wake: key.wake,
            platform: key.platform?.rawValue,
            lastSeenAt: key.lastSeenAt.map { OsTime($0).iso8601 },
            timeZone: key.timeZone
          )
        }
        return [SyncHelperEvent(commandId: command.id, kind: .pairedDevices, pairedDevices: devices)]
      case .clearPairedDevices:
        // Count the active peers we're removing (parity with the iOS count), then drop the
        // whole store by replacing it with an empty one in the same update, no tombstones.
        let count = try await trustStore.updateTrustStore { store in
          let count = store.devices.values.filter { !$0.isRevoked && $0.keyId != "self" }.count
          store = PairingTrustStore()
          return count
        }
        return [SyncHelperEvent(commandId: command.id, kind: .pairedDevicesCleared, message: String(count))]
      case .setRemoteSyncConfig:
        guard let context = registry.context(for: command.repoPath), let remoteService = context.remoteService else {
          return [remoteSyncUnavailableEvent(command)]
        }
        let url = (command.remoteUrl ?? "").trimmingCharacters(in: .whitespaces)
        await remoteService.setConfig(url.isEmpty ? nil : MacRemoteGitSyncService.Config(
          remoteUrl: url,
          username: command.remoteUsername ?? "",
          token: command.remoteToken ?? ""
        ))
        return [context.tag(SyncHelperEvent(
          commandId: command.id,
          kind: .remoteSyncStatus,
          status: .complete,
          message: url.isEmpty ? "Remote Sync disconnected. The repository was left unchanged." : "Remote Sync configured.",
          errorCode: url.isEmpty ? "disabled" : "configured"
        ))]
      case .remoteSyncNow, .remoteSyncPush:
        guard let remoteService = registry.context(for: command.repoPath)?.remoteService else { return [remoteSyncUnavailableEvent(command)] }
        // Long-running (network + .git lock) — run beside the ordered commands like
        // pair/sync; the terminal remote_sync_status streams through the sink.
        let pushOnly = command.command == .remoteSyncPush
        let commandId = command.id
        await beside {
          await remoteService.runConfiguredSync(commandId: commandId, pushOnly: pushOnly)
        }
        return []
      case .remoteSyncVerify:
        guard let remoteService = registry.context(for: command.repoPath)?.remoteService else { return [remoteSyncUnavailableEvent(command)] }
        guard let url = command.remoteUrl?.trimmingCharacters(in: .whitespaces), !url.isEmpty else {
          throw SyncProtocolError.invalidEnvelope
        }
        let commandId = command.id
        let config = MacRemoteGitSyncService.Config(remoteUrl: url, username: command.remoteUsername ?? "", token: command.remoteToken ?? "")
        await beside {
          await remoteService.verify(commandId: commandId, config: config)
        }
        return []
      case .remoteClone:
        // Open shared vault: no repo context yet (the vault doesn't exist until the clone).
        guard let url = command.remoteUrl?.trimmingCharacters(in: .whitespaces), !url.isEmpty,
              let target = command.repoPath?.trimmingCharacters(in: .whitespaces), !target.isEmpty else {
          throw SyncProtocolError.invalidEnvelope
        }
        let config = MacRemoteGitSyncService.Config(remoteUrl: url, username: command.remoteUsername ?? "", token: command.remoteToken ?? "")
        let commandId = command.id
        let emit = self.emit
        await beside {
          await MacRemoteGitSyncService.cloneSharedVault(commandId: commandId, into: target, config: config, emit: emit)
        }
        return []
      case .eraseRemoteNoteHistory:
        guard let remoteService = registry.context(for: command.repoPath)?.remoteService else { return [remoteSyncUnavailableEvent(command)] }
        guard let objectPath = command.objectPath?.trimmingCharacters(in: .whitespacesAndNewlines), !objectPath.isEmpty else {
          throw SyncProtocolError.invalidEnvelope
        }
        let commandId = command.id
        let previewOnly = command.previewOnly ?? false
        await beside {
          await remoteService.eraseNoteHistory(commandId: commandId, objectPath: objectPath, previewOnly: previewOnly)
        }
        return []
      }
    } catch {
      // A failed advertise ends the pairing session it was opening: class pairing, advertiseFailure.
      let advertising = command.command == .advertise
      let event = SyncHelperEvent(
        commandId: command.id, kind: .error, message: String(describing: error), errorCode: String(describing: type(of: error)),
        errorClass: advertising ? .pairing : SyncErrorDescription.errorClass(error), advertiseFailure: advertising ? true : nil
      )
      return [registry.context(for: command.repoPath)?.tag(event) ?? event]
    }
  }

  private func advertise(_ command: SyncHelperCommand) async throws -> [SyncHelperEvent] {
    guard let pairingSessionId = command.pairingSessionId, !pairingSessionId.isEmpty,
          let nonce = command.nonce, !nonce.isEmpty else {
      throw SyncProtocolError.invalidEnvelope
    }
    let invitation = try await service.advertisePairing(pairingSessionId: pairingSessionId, nonce: nonce)
    let label = command.localDeviceName ?? command.localDeviceId ?? "this device"
    // The public pairing identity (what Bonjour advertises; never the code) and the
    // invitation the Sync panel shows (QR + typed code) — the reply's only secret.
    let pairing = await service.advertisedPairingIdentity()
    return [SyncHelperEvent(
      commandId: command.id, kind: .progress, status: .exchangingHeads, message: "Advertising \(label) for pairing",
      pairing: pairing, pairingInvitation: SyncHelperPairingInvitation(invitation, qr: qr), pairingProgress: true
    )]
  }

  private func rotateKey(_ command: SyncHelperCommand) async throws -> [SyncHelperEvent] {
    guard let deviceId = command.deviceId,
          let publicKey = command.newPublicKey ?? command.publicKey,
          let rotationSignature = command.rotationSignature else {
      throw SyncProtocolError.invalidEnvelope
    }
    // Signed by the peer's currently pinned key: the renderer alone can't re-pin a peer.
    let keyId = command.id
    try await trustStore.updateTrustStore { try $0.rotateKey(deviceId: deviceId, publicKey: publicKey, keyId: keyId, oldKeySignature: rotationSignature) }
    let device = PairedDevice(id: deviceId, name: command.deviceName ?? deviceId, publicKey: publicKey, lastSeenAt: Date())
    return [SyncHelperEvent(commandId: command.id, kind: .keyRotated, message: "Pairing key rotated. Old signed challenges are no longer trusted.", device: device)]
  }

  private func revoke(_ command: SyncHelperCommand) async throws -> [SyncHelperEvent] {
    guard let deviceId = command.deviceId else { throw SyncProtocolError.invalidEnvelope }
    try await trustStore.updateTrustStore { $0.revoke(deviceId: deviceId) }
    try await refreshAdvertisements()
    return [
      SyncHelperEvent(commandId: command.id, kind: .unpairNotice, message: "Unpair notification queued for \(deviceId)."),
      SyncHelperEvent(commandId: command.id, kind: .revoked, message: deviceId),
    ]
  }

  private func forget(_ command: SyncHelperCommand) async throws -> [SyncHelperEvent] {
    guard let deviceId = command.deviceId else { throw SyncProtocolError.invalidEnvelope }
    // Full removal of the trust entry (no revoked tombstone). The renderer drops it
    // from the paired list on `revoked`. Parity with iOS PoutineSecurity.forgetDevice.
    _ = try await trustStore.updateTrustStore { $0.forget(deviceId: deviceId) }
    try await refreshAdvertisements()
    return [SyncHelperEvent(commandId: command.id, kind: .revoked, message: deviceId)]
  }

  /// Every vault's advertisement, under the tag key a revoke or forget just rotated.
  private func refreshAdvertisements() async throws {
    for context in registry.allContexts() { try await context.service.refreshAdvertisement() }
  }

  private func notifyUnpair(_ command: SyncHelperCommand) async throws -> [SyncHelperEvent] {
    guard let deviceId = command.deviceId else { throw SyncProtocolError.invalidEnvelope }
    let store = try await trustStore.loadTrustStore()
    guard let trusted = store.devices[deviceId], !trusted.isRevoked else {
      throw SyncProtocolError.revokedDevice(deviceId)
    }
    return [SyncHelperEvent(commandId: command.id, kind: .unpairNotice, message: command.reason ?? "This device is requesting unpairing.", device: PairedDevice(id: deviceId, name: command.deviceName ?? deviceId, publicKey: trusted.publicKey))]
  }

  private func remoteSyncUnavailableEvent(_ command: SyncHelperCommand) -> SyncHelperEvent {
    SyncHelperEvent(
      commandId: command.id,
      kind: .remoteSyncStatus,
      status: .error,
      message: command.repoPath.map { "Remote Sync is unavailable: vault repo \($0) is not mounted in the helper." }
        ?? "Remote Sync is unavailable: the helper is running without a vault repository.",
      errorCode: "not_configured",
      repoPath: command.repoPath
    )
  }

  /// Resolve a non-revoked paired peer (with its stored key material, so the
  /// transport can sign heads and ECDH-encrypt bundles), or throw.
  private func trustedPeer(_ deviceId: String) async throws -> PairedDevice {
    guard let device = try await trustStore.loadTrustStore().activePairedDevice(deviceId) else {
      throw SyncProtocolError.revokedDevice(deviceId)
    }
    return device
  }
}

/// Build the terminal event for an active sync. Successful completions must include
/// `changedPaths`: empty means skip reindex, non-empty means scoped reindex.
func syncOutcomeEvent(commandId: String, outcome: MacSyncOutcome) -> SyncHelperEvent {
  let result = outcome.result
  switch result.status {
  case .complete:
    return SyncHelperEvent(commandId: commandId, kind: .syncComplete, status: result.status, message: result.message ?? "Sync complete.", headsOnly: result.headsOnly ? true : nil, changedPaths: outcome.changedPaths)
  case .conflict:
    return SyncHelperEvent(commandId: commandId, kind: .syncComplete, status: result.status, message: result.message ?? "Sync completed with conflicts to review.", errorClass: result.failureClass, changedPaths: outcome.changedPaths)
  default:
    return SyncHelperEvent(commandId: commandId, kind: .error, status: result.status, message: result.message ?? "Sync did not complete.", errorClass: result.failureClass)
  }
}

func describeHelperError(_ error: Error) -> String {
  (error as? LocalizedError)?.errorDescription ?? String(describing: error)
}

/// Map shared `ConflictResolutionEvent`s to forwardable helper events. Each carries
/// `commandId` so the awaiting Electron handler resolves on the first one, and the
/// renderer's `onSyncConflictEvent` receives the same `{id, decision, objectPath}`.
func helperConflictEvents(commandId: String, _ events: [ConflictResolutionEvent]) -> [SyncHelperEvent] {
  events.map { event in
    SyncHelperEvent(
      commandId: commandId,
      kind: event.kind == .resolved ? .syncConflictResolved : .syncConflictUpdated,
      conflictId: event.id,
      conflictDecision: event.decision,
      objectPath: event.objectPath
    )
  }
}
