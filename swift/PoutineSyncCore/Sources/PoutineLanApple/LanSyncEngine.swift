import Foundation
import Network
import Crypto
import PoutineSyncCore
import Synchronization

public final class LanSyncEngine: Sendable {
  // Identity / config
  private let localDeviceId: String
  private let localRepoId: String
  /// This vault's durable identity (`vaultId` from settings/settings.yaml), or nil
  /// for an unstamped vault. Hashed into the Bonjour tag's vault half and enforced during
  /// the sync handshake (see LanTcpSyncTransport.validateRemoteHeads).
  private let localVaultId: String?
  private let port: UInt16
  /// Distinguishes this engine's Bonjour instance when the device runs one engine per
  /// mounted vault (nil = the single-vault instance name).
  private let bonjourInstanceScope: String?
  /// How the transport's and the manager's waits end (`LanWaitClock`): `.wall` in production, `.eventsOnly` in tests that do not measure time.
  private let waitClock: LanWaitClock

  // Platform deps
  private let repository: GitVaultRepository?
  private let writeLock: RepoWriteLocking
  private let draftState: DraftStateProvider
  private let trustStore: TrustedDeviceStore
  /// Synchronous list of the active paired devices, for the manager's non-awaitable
  /// callbacks and discovery (a Bonjour tag is matched against each one's keys).
  private let pairedPeersSync: @Sendable () -> [PairedDevice]
  /// `pairedPeersSync` for the browse-result hot path (`recognise`); cleared by every save.
  private let recognisedPeers: LanPairedPeersCache
  private let signing: @Sendable () throws -> P256.Signing.PrivateKey
  private let agreement: @Sendable () throws -> P256.KeyAgreement.PrivateKey
  /// The trust store's `tagKeyGeneration`, read synchronously like `pairedPeersSync`.
  private let tagKeyGeneration: @Sendable () throws -> Int
  /// The peers that still need a rotation hint (`PairingTrustStore.tagKeyUndeliveredPeers`).
  private let rotationHintPeers: @Sendable () -> [PairedDevice]
  private let sessionSecurity: LanTcpSyncTransport.SessionSecurity?
  private let loadSyncState: @Sendable () -> PersistentSyncState
  /// Who drives a sync on connect / inbound headsChanged. true = this process drives it
  /// directly (the Mac helper owns background sync); false = emit `.headsChanged` and let
  /// the host drive (iOS: the JS background engine syncs on the event).
  private let drivesBackgroundSync: Bool
  /// Asked before each sync this engine drives itself (connect, headsChanged, local commit,
  /// wake); false skips it. nil = always allowed (the Mac helper). iOS gates on an empty
  /// conflict inbox, as its renderer engine did before the drive moved native.
  private let autoSyncAllowed: (@Sendable () async -> Bool)?
  /// Test seam (the LAN helper's `POUTINE_HELPER_TEST_BACKGROUND_SYNC_DELAY_MS`): how long each
  /// background sync waits before it starts, so a process test can make it overlap a sync the
  /// peer starts. Nil in production.
  private let backgroundSyncDelay: (@Sendable () -> TimeInterval)?
  private let onEvent: @Sendable (LanSyncEngineEvent) -> Void

  /// Orders compound updates (a check and the writes that follow). Each field below lives in
  /// `state`; a getter or setter takes that lock and never calls `queue.sync`.
  private let queue = DispatchQueue(label: "app.poutine.lan-sync.engine")
  private let state: Mutex<State>

  private struct State: Sendable {
    var transport: LanTcpSyncTransport
    var connectionManager: LanConnectionManager?
    var browser: LanServiceBrowser?
    var localDeviceName: String
    var listenerStarted = false
    /// Pairing locators (`PairingLocator`) of the codes this device is pairing with now.
    var wantedLocators: Set<String> = []
    var ollamaSharePort: UInt16?
    var refusedProtocolVersions: [String: String] = [:]
    var backgroundSyncInFlight: Set<String> = []
    var backgroundSyncRerun: Set<String> = []
    var autoSyncEnabled = true
    var localCommitWatch: Task<Void, Never>?
    var pathMonitor: (reachability: NetworkReachability, token: UUID)?
    var lastPathSignature: String?
    var pinnedEndpoints: [String: (host: String, port: UInt16)] = [:]
    var localWakeInfo: DeviceWakeInfo?
    var reportedPendingPeers: Set<String>?
    var reportedPendingHead: String?
    var syncedHead: [String: String] = [:]
  }

  private(set) var transport: LanTcpSyncTransport {
    get { state.withLock { $0.transport } }
    set { state.withLock { $0.transport = newValue } }
  }
  private var connectionManager: LanConnectionManager? {
    get { state.withLock { $0.connectionManager } }
    set { state.withLock { $0.connectionManager = newValue } }
  }
  private var browser: LanServiceBrowser? {
    get { state.withLock { $0.browser } }
    set { state.withLock { $0.browser = newValue } }
  }
  private var localDeviceName: String {
    get { state.withLock { $0.localDeviceName } }
    set { state.withLock { $0.localDeviceName = newValue } }
  }
  private var listenerStarted: Bool {
    get { state.withLock { $0.listenerStarted } }
    set { state.withLock { $0.listenerStarted = newValue } }
  }
  private var wantedLocators: Set<String> {
    get { state.withLock { $0.wantedLocators } }
    set { state.withLock { $0.wantedLocators = newValue } }
  }
  /// The local Ollama port shared with paired devices over the LAN relay (decision 8),
  /// re-applied to every transport the engine builds; nil = sharing off (the default).
  private var ollamaSharePort: UInt16? {
    get { state.withLock { $0.ollamaSharePort } }
    set { state.withLock { $0.ollamaSharePort = newValue } }
  }
  /// Y1: the `pv` each peer was last refused for, so a re-resolved advertisement reports the
  /// refusal once, not on every Bonjour update.
  private var refusedProtocolVersions: [String: String] {
    get { state.withLock { $0.refusedProtocolVersions } }
    set { state.withLock { $0.refusedProtocolVersions = newValue } }
  }
  /// Peers a background sync is in-flight for (de-dups bursts of connect/headsChanged).
  private var backgroundSyncInFlight: Set<String> {
    get { state.withLock { $0.backgroundSyncInFlight } }
    set { state.withLock { $0.backgroundSyncInFlight = newValue } }
  }
  /// Peers that got another trigger while their background sync was in flight: run once
  /// more when it finishes, so a commit made mid-sync is never dropped.
  private var backgroundSyncRerun: Set<String> {
    get { state.withLock { $0.backgroundSyncRerun } }
    set { state.withLock { $0.backgroundSyncRerun = newValue } }
  }
  /// Auto-sync switch (host setting). Off: no sync on connect / headsChanged / local
  /// commit — only explicit sync commands. On by default.
  private var autoSyncEnabled: Bool {
    get { state.withLock { $0.autoSyncEnabled } }
    set { state.withLock { $0.autoSyncEnabled = newValue } }
  }
  /// Polls the local main head and pushes new local commits to reachable peers (hosts
  /// that drive background sync — the Mac helper, whose commits are made by Electron).
  private var localCommitWatch: Task<Void, Never>? {
    get { state.withLock { $0.localCommitWatch } }
    set { state.withLock { $0.localCommitWatch = newValue } }
  }
  /// Wi-Fi / interface changes → redial peers at once instead of waiting out backoff.
  private var pathMonitor: (reachability: NetworkReachability, token: UUID)? {
    get { state.withLock { $0.pathMonitor } }
    set { state.withLock { $0.pathMonitor = newValue } }
  }
  private var lastPathSignature: String? {
    get { state.withLock { $0.lastPathSignature } }
    set { state.withLock { $0.lastPathSignature = newValue } }
  }
  /// How often the local-commit watch reads the main head.
  public static let localCommitPollIntervalSeconds: TimeInterval = 0.5
  /// Pause after a failed background sync before its (deduped) rerun.
  public static let failedAutoSyncRetryDelaySeconds: TimeInterval = 2
  /// Serializes pairing-trust read-modify-write so two concurrent handshake
  /// completions (active + passive) can't both warn off the stale state or race the
  /// save. Replaces the Mac helper's git-lock coupling and the iOS PairingTrustGate.
  private let pairingTrustGate = PairingTrustGateActor()
  /// Whether to publish a Bonjour advertisement on start. Always true in production
  /// (peers can't discover us otherwise); false in tests so loopback runs (which inject
  /// endpoints directly) never broadcast onto the real LAN where real devices would
  /// briefly see them.
  private let advertises: Bool
  /// Endpoints injected with `setPeerEndpoint` (bypassing Bonjour). The queue orders a
  /// read with the dial that follows; the lock guards the dictionary itself.
  private var pinnedEndpoints: [String: (host: String, port: UInt16)] {
    get { state.withLock { $0.pinnedEndpoints } }
    set { state.withLock { $0.pinnedEndpoints = newValue } }
  }
  /// This device's wake info (L2), re-applied to every transport the engine builds.
  private var localWakeInfo: DeviceWakeInfo? {
    get { state.withLock { $0.localWakeInfo } }
    set { state.withLock { $0.localWakeInfo = newValue } }
  }
  /// L2 pending-peer tracking: the last reported set (nil = not computed yet) and, per peer,
  /// the local head a completed sync / served pull covered. The queue orders the compare
  /// with the store; the lock guards the fields.
  private var reportedPendingPeers: Set<String>? {
    get { state.withLock { $0.reportedPendingPeers } }
    set { state.withLock { $0.reportedPendingPeers = newValue } }
  }
  private var reportedPendingHead: String? {
    get { state.withLock { $0.reportedPendingHead } }
    set { state.withLock { $0.reportedPendingHead = newValue } }
  }
  private var syncedHead: [String: String] {
    get { state.withLock { $0.syncedHead } }
    set { state.withLock { $0.syncedHead = newValue } }
  }

  public init(
    localDeviceId: String,
    localRepoId: String,
    localVaultId: String? = nil,
    deviceName: String,
    port: UInt16 = 0,
    repository: GitVaultRepository?,
    writeLock: RepoWriteLocking,
    draftState: DraftStateProvider,
    trustStore: TrustedDeviceStore,
    pairedPeersSync: @escaping @Sendable () -> [PairedDevice],
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey,
    keyAgreementPrivateKeyProvider: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey,
    trustStoreSync: @escaping @Sendable () throws -> PairingTrustStore,
    sessionSecurity: LanTcpSyncTransport.SessionSecurity? = nil,
    loadSyncState: @escaping @Sendable () -> PersistentSyncState,
    drivesBackgroundSync: Bool,
    autoSyncAllowed: (@Sendable () async -> Bool)? = nil,
    backgroundSyncDelay: (@Sendable () -> TimeInterval)? = nil,
    advertises: Bool = true,
    bonjourInstanceScope: String? = nil,
    waitClock: LanWaitClock = .wall,
    onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void
  ) {
    self.bonjourInstanceScope = bonjourInstanceScope
    self.waitClock = waitClock
    self.localDeviceId = localDeviceId
    self.localRepoId = localRepoId
    self.localVaultId = (localVaultId?.isEmpty == false) ? localVaultId : nil
    self.port = port
    self.repository = repository
    self.writeLock = writeLock
    self.draftState = draftState
    let recognisedPeers = LanPairedPeersCache(read: pairedPeersSync)
    let trustStore = LanCacheInvalidatingTrustStore(base: trustStore, cache: recognisedPeers)
    self.recognisedPeers = recognisedPeers
    self.trustStore = trustStore
    self.pairedPeersSync = pairedPeersSync
    self.signing = signingPrivateKeyProvider
    self.agreement = keyAgreementPrivateKeyProvider
    let tagKeyGeneration: @Sendable () throws -> Int = { try trustStoreSync().tagKeyGeneration }
    let rotationHintPeers: @Sendable () -> [PairedDevice] = { (SurfacedSyncFailure.optional("sync.lan_sync_engine.init_8378", { try trustStoreSync() }))?.tagKeyUndeliveredPeers(excluding: localDeviceId) ?? [] }
    self.tagKeyGeneration = tagKeyGeneration
    self.rotationHintPeers = rotationHintPeers
    self.sessionSecurity = sessionSecurity
    self.loadSyncState = loadSyncState
    self.drivesBackgroundSync = drivesBackgroundSync
    self.autoSyncAllowed = autoSyncAllowed
    self.backgroundSyncDelay = backgroundSyncDelay
    self.advertises = advertises
    self.onEvent = onEvent
    let transport = LanSyncEngine.makeTransport(
      localDeviceId: localDeviceId, localRepoId: localRepoId, localVaultId: self.localVaultId, port: port,
      bonjourInstanceScope: bonjourInstanceScope, waitClock: waitClock,
      repository: repository, writeLock: writeLock, draftState: draftState,
      trustStore: trustStore, signing: signingPrivateKeyProvider,
      agreement: keyAgreementPrivateKeyProvider, tagKeyGeneration: tagKeyGeneration, rotationHintPeers: rotationHintPeers, sessionSecurity: sessionSecurity,
      loadSyncState: loadSyncState, onEvent: onEvent)
    self.state = Mutex(State(transport: transport, localDeviceName: deviceName))
    if repository != nil {
      self.connectionManager = makeConnectionManager()
    }
    wireTransport()
  }

  /// A best-effort trust-store edit from an authenticated transport callback (a signed
  /// heads' name or tag key): load, apply `change`, and save and report only when it
  /// changed something. A failure is dropped; the next authenticated exchange repeats it.
  private func updateTrustStoreInBackground(
    _ change: @escaping @Sendable (inout PairingTrustStore) -> Bool, changed: @escaping @Sendable () -> Void = {}
  ) {
    let trustStore = self.trustStore
    Task<Void, Never> {
      guard await SurfacedSyncFailure.optional("sync.lan_sync_engine.update_trust_store_in_background_10075", { try await trustStore.updateTrustStore(change) }) == true else { return }
      changed()
    }
  }

  // MARK: - Transport construction (eager; rebuilt on restart)

  private static func makeTransport(
    localDeviceId: String, localRepoId: String, localVaultId: String?, port: UInt16,
    bonjourInstanceScope: String?, waitClock: LanWaitClock,
    repository: GitVaultRepository?, writeLock: RepoWriteLocking,
    draftState: DraftStateProvider, trustStore: TrustedDeviceStore,
    signing: @escaping @Sendable () throws -> P256.Signing.PrivateKey,
    agreement: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey,
    tagKeyGeneration: @escaping @Sendable () throws -> Int,
    rotationHintPeers: @escaping @Sendable () -> [PairedDevice],
    sessionSecurity: LanTcpSyncTransport.SessionSecurity?,
    loadSyncState: @escaping @Sendable () -> PersistentSyncState,
    onEvent: @escaping @Sendable (LanSyncEngineEvent) -> Void
  ) -> LanTcpSyncTransport {
    let pairedPeerProvider: SyncPairedPeerProvider = { deviceId in
      try await trustStore.loadTrustStore().activePairedDevice(deviceId)
    }
    guard let repository else {
      // Pairing/discovery-only mode (Mac helper without a repo path).
      let scratch = FileManager.default.temporaryDirectory
      return LanTcpSyncTransport(
        configuration: LanTcpSyncTransport.Configuration(port: port, bonjourInstanceScope: bonjourInstanceScope, waitClock: waitClock),
        bundleDirectory: scratch.appendingPathComponent("poutine-lan-engine-bundles", isDirectory: true),
        nonceStore: SyncNonceStore(fileURL: scratch.appendingPathComponent("lan-nonces.json")),
        localRepoId: localRepoId,
        localVaultId: localVaultId,
        localDeviceId: localDeviceId,
        pairedPeerProvider: pairedPeerProvider,
        writeLock: writeLock,
        sessionSecurity: sessionSecurity,
        signingPrivateKeyProvider: signing,
        keyAgreementPrivateKeyProvider: agreement,
        tagKeyGenerationProvider: tagKeyGeneration,
        rotationHintPeersProvider: rotationHintPeers
      )
    }
    let repoPath = repository.repoPath
    // Passive preflight: flush the renderer's drafts, then commit local changes under the write
    // lock before answering a peer; the transport reads the heads it serves under the same lock.
    let passivePreflight: SyncPassiveLocalChangePreflight = {
      try await draftState.ensureNoUnsavedDraftsOrCommitThem()
      try await writeLock.withLock { try await repository.commitLocalChanges(deviceId: localDeviceId) }
    }
    // Passive apply: import the peer's bundle under the lock, then broadcast a passive
    // syncCompleted carrying the exact changedPaths so the renderer delta-reindexes.
    let passiveBundleHandler: SyncPassiveBundleHandler = { bundleURL, manifest, remoteDevice in
      let outcome = await repository.applyReportingChangedPaths {
        await writeLock.withLock {
          await SyncCoordinator.applyPassiveBundle(
            repository: repository,
            draftState: draftState,
            statusSink: CallbackStatusSink { status in
              onEvent(.progress(status: status, message: status.rawValue, deviceId: remoteDevice.id, deviceName: remoteDevice.name))
            },
            state: loadSyncState(),
            bundleURL: bundleURL,
            manifest: manifest,
            from: remoteDevice
          )
        }
      }
      onEvent(.syncCompleted(result: outcome.result, device: remoteDevice, changedPaths: outcome.changedPaths, passive: true))
      return outcome.result
    }
    let republish = TransportBox()
    let unpairNoticeHandler: SyncUnpairNoticeHandler = { _, device in
      try await trustStore.updateTrustStore { $0.revoke(deviceId: device.id) }
      // The revoke rotated the tag key: the peer that unpaired stops recognising this device now.
      republish.call()
      onEvent(.unpairNotice(device: device, message: "\(device.displayName) revoked this pairing."))
    }
    let transport = LanTcpSyncTransport(
      configuration: LanTcpSyncTransport.Configuration(port: port, bonjourInstanceScope: bonjourInstanceScope, waitClock: waitClock),
      bundleDirectory: LanTcpSyncTransport.incomingBundleDirectory(repoPath: repoPath),
      nonceStore: LanTcpSyncTransport.nonceStore(repoPath: repoPath),
      localRepoId: localRepoId,
      localVaultId: localVaultId,
      // Re-read the vaultId per handshake and let a new device adopt the
      // vault it joins (VaultJoinRule).
      vaultRoot: repoPath,
      localDeviceId: localDeviceId,
      headProvider: repository,
      bundleProvider: repository,
      pairedPeerProvider: pairedPeerProvider,
      passiveLocalChangePreflight: passivePreflight,
      writeLock: writeLock,
      passiveBundleHandler: passiveBundleHandler,
      unpairNoticeHandler: unpairNoticeHandler,
      sessionSecurity: sessionSecurity,
      signingPrivateKeyProvider: signing,
      keyAgreementPrivateKeyProvider: agreement,
      tagKeyGenerationProvider: tagKeyGeneration,
      rotationHintPeersProvider: rotationHintPeers
    )
    republish.set(transport)
    return transport
  }

  private func makeConnectionManager() -> LanConnectionManager {
    let manager = LanConnectionManager(
      configuration: LanConnectionManager.Configuration(waitClock: waitClock),
      localRepoId: localRepoId, localDeviceId: localDeviceId, signingPrivateKeyProvider: signing)
    manager.peerSigningPublicKey = { [pairedPeersSync] deviceId in pairedPeersSync().first { $0.id == deviceId }?.publicKey }
    if let repository {
      manager.localHeadsProvider = { try await repository.readLocalRefs() }
    }
    // The manager's persistent sockets carry sync frames too, so they are sealed
    // with the same per-pair frame keys as the transport's sync dials.
    manager.frameSecurity = sessionSecurity
    return manager
  }

  // MARK: - Transport + manager wiring

  private func wireTransport() {
    transport.localDeviceName = localDeviceName
    transport.localPairingDeviceName = localDeviceName
    transport.localWakeInfo = queue.sync { localWakeInfo }
    transport.setOllamaForwarder(queue.sync { ollamaSharePort }.map { LanOllamaLoopbackForwarder(port: $0) })
    transport.onPeerOllama = { [weak self] deviceId, shared in self?.onEvent(.peerOllama(deviceId: deviceId, shared: shared)) }
    transport.onPeerHeads = { [weak self] deviceId, facts in self?.recordPeerHeads(deviceId, facts) }
    connectionManager?.recordSignedNonce = { [transport] nonce in transport.recordObservedNonce(nonce) }
    // A bundle we streamed is not proof the peer imported it. syncedHead moves
    // only when a sync round with that peer completes, so a peer that drops the
    // import stays pending and is offered the commits again.
    transport.onBundleServed = nil
    transport.eventSink = { [weak self] kind, deviceId, message in
      guard let self else { return }
      switch kind {
      case .started:
        self.onEvent(.transportStarted(message: message))
      case .peerConnected(let inbound):
        self.onEvent(.peerConnected(deviceId: deviceId, inbound: inbound, message: message))
      case .peerDisconnected:
        self.onEvent(.peerDisconnected(deviceId: deviceId, message: message))
      case .error(let errorClass):
        self.onEvent(.transportError(message: message, deviceId: deviceId, errorClass: errorClass))
      case .advertiseFailed:
        self.onEvent(.advertiseFailed(message: message ?? "Advertising this device for pairing failed."))
      case .progress:
        if let message { self.onEvent(.progress(status: nil, message: message, deviceId: deviceId, deviceName: nil)) }
      case .pairingProgress:
        if let message { self.onEvent(.progress(status: nil, message: message, deviceId: deviceId, deviceName: nil, source: .pairing)) }
      case .localNetworkDenied:
        self.onEvent(.localNetworkDenied)
      }
    }
    // Pairing handshake completion (advertiser + responder side): pin the proven key and
    // surface a consent-relevant re-pair. Serialized by the engine actor so two
    // concurrent completions (active + passive) can't both warn / race the save.
    transport.pairingTrustUpdater = { [weak self] peer, sessionId in
      guard let self else { return }
      if let warning = try await self.applyProvenPairingSerialized(peer, sessionId: sessionId) {
        self.onEvent(.securityWarning(warning: warning, device: peer, sessionId: sessionId))
      }
    }
    transport.onPaired = { [weak self] peer, sessionId in
      self?.onEvent(.paired(device: peer, sessionId: sessionId))
    }
    transport.onVaultJoin = { [weak self] peer, outcome, adoption in
      self?.onEvent(.vaultJoin(device: peer, outcome: outcome, adoption: adoption))
    }
    transport.onPairingExpired = { [weak self] sessionId in
      self?.onEvent(.pairingExpired(sessionId: sessionId))
    }
    // Authenticated peer rename (from signed heads, never the cleartext advert).
    transport.onPeerRenamed = { [weak self] deviceId, newName in
      self?.updateTrustStoreInBackground({ $0.rename(deviceId: deviceId, to: newName) }) { [weak self] in
        self?.onEvent(.peerRenamed(deviceId: deviceId, name: newName))
      }
    }
    // Authenticated peer tag key (sealed in its signed heads): re-pin the key it rotated.
    transport.onPeerTagKey = { [weak self] deviceId, tagKey in
      self?.updateTrustStoreInBackground { $0.updateTagKey(deviceId: deviceId, to: tagKey) }
    }
    // A peer answered heads that sealed our current tag key: it needs no rotation hint any more,
    // so the advertisement drops it.
    transport.onTagKeyDelivered = { [weak self] deviceId, generation in
      self?.updateTrustStoreInBackground({ $0.markTagKeyDelivered(deviceId: deviceId, generation: generation) }) { [weak self] in
        self?.transport.republishAdvertisement()
      }
    }
    // A peer pushed heads. If the peer OWNS the only connection (we have its inbound but
    // no outbound) we must NOT act — the owner drives. Otherwise pull (or hand off to the
    // host to drive).
    transport.onSyncBackDue = { [weak self] peerId in self?.handlePullTrigger(peerId) }
    transport.onHeadsChanged = { [weak self] peerId in
      guard let self else { return }
      if let manager = self.connectionManager,
         manager.hasInboundConnection(peerId), !manager.hasOutboundConnection(peerId) { return }
      self.handlePullTrigger(peerId)
    }

    guard let manager = connectionManager else { return }
    manager.onDiagnostic = { [weak self] status in
      self?.onEvent(.progress(status: nil, message: status, deviceId: nil, deviceName: nil))
    }
    manager.onReachabilityChange = { [weak self] peerId, reachable in
      guard let self else { return }
      if reachable {
        let inbound = !(self.connectionManager?.hasOutboundConnection(peerId) ?? false)
        self.onEvent(.peerConnected(deviceId: peerId, inbound: inbound, message: nil))
      } else {
        self.onEvent(.peerDisconnected(deviceId: peerId, message: nil))
      }
    }
    manager.onConnected = { [weak self] peerId in self?.handlePullTrigger(peerId) }
    manager.onHeadsChangedReceived = { [weak self] peerId, _ in self?.handlePullTrigger(peerId) }
    transport.leasedConnectionProvider = { [weak manager] id in manager?.leasedConnection(for: id) }
    transport.onInboundConnection = { [weak manager] connection, peerId in manager?.registerInbound(connection, for: peerId) }
    transport.onInboundConnectionClosed = { [weak manager] connection, peerId in manager?.deregisterInbound(connection, for: peerId) }
  }

  // MARK: - Lifecycle

  /// Idempotent: start the listener, advertise over Bonjour, start the connection
  /// manager, and start the peer browser. Subsequent calls are a no-op + a progress line.
  public func ensureStarted() async throws {
    if queue.sync(execute: { listenerStarted }) {
      onEvent(.progress(status: nil, message: "LAN transport already running; reusing the open listener and peer browser.", deviceId: nil, deviceName: nil))
      return
    }
    let boundPort = try await transport.startListener()
    queue.sync { listenerStarted = true }
    connectionManager?.start()
    if advertises { transport.advertiseBonjour(deviceName: queue.sync { localDeviceName }) }
    onEvent(.transportStarted(message: "Advertising on port \(boundPort) under a rotating tag; scanning for peers…"))
    startBrowser()
    startLocalCommitWatch()
    startPathMonitor()
  }

  /// Force a fresh discovery query (the "Find devices" / scan action).
  public func startDiscovery() async throws {
    try await ensureStarted()
    queue.sync { browser }?.restart()
  }

  /// Clean teardown + rebuild — the iOS foreground re-arm. iOS suspends the listener/
  /// advertisement/browser/connections in the background and none auto-restart on
  /// resume; rebuilding from scratch avoids `startListener()` early-returning on a stale
  /// `boundPort`.
  public func restart() async throws {
    stop()
    let fresh = LanSyncEngine.makeTransport(
      localDeviceId: localDeviceId, localRepoId: localRepoId, localVaultId: localVaultId, port: port,
      bonjourInstanceScope: bonjourInstanceScope, waitClock: waitClock,
      repository: repository, writeLock: writeLock, draftState: draftState,
      trustStore: trustStore, signing: signing, agreement: agreement, tagKeyGeneration: tagKeyGeneration,
      rotationHintPeers: rotationHintPeers, sessionSecurity: sessionSecurity, loadSyncState: loadSyncState, onEvent: onEvent)
    queue.sync {
      self.transport = fresh
      self.connectionManager = repository != nil ? makeConnectionManager() : nil
    }
    wireTransport()
    try await ensureStarted()
  }

  public func stop() {
    queue.sync {
      self.localCommitWatch?.cancel()
      self.localCommitWatch = nil
      if let pathMonitor = self.pathMonitor { pathMonitor.reachability.removeObserver(pathMonitor.token) }
      self.pathMonitor = nil
      self.browser?.stop()
      self.browser = nil
      self.wantedLocators.removeAll()
      self.listenerStarted = false
    }
    connectionManager?.stop()
    transport.stopPairing()
    transport.stop()
  }

  /// This device's wake info (L2): stamped into the heads of every later sync.
  public func setLocalWakeInfo(_ info: DeviceWakeInfo?) {
    queue.sync { localWakeInfo = info }
    transport.localWakeInfo = info
  }

  /// Persist a peer's authenticated wake info in the trust store (only when it
  /// changed — every sync carries it) and report it.
  /// Persist what a paired peer's authenticated heads says about it: its wake info, its
  /// platform and that it was just seen. One trust store write, only when something changed.
  private func recordPeerHeads(_ deviceId: String, _ facts: PeerHeadsFacts) {
    Task<Void, Never> { [trustStore, pairingTrustGate] in
      // Same serialization gate as pairing-trust updates: never race a pairing save.
      // The update saves only when the wake info or the last-seen facts changed.
      let wakeChanged = (await SurfacedSyncFailure.optional("sync.lan_sync_engine.record_peer_heads_25209", { try await pairingTrustGate.run { () -> Bool in
        try await trustStore.updateTrustStore { store in
          let wakeChanged = facts.wake.map { store.setWakeInfo(deviceId: deviceId, $0) } ?? false
          _ = store.recordSeen(deviceId: deviceId, platform: facts.platform, timeZone: facts.timeZone)
          return wakeChanged
        }
      } })) ?? false // best-effort: the next authenticated sync carries it again
      if wakeChanged, let info = facts.wake { self.onEvent(.peerWakeInfo(deviceId: deviceId, info: info)) }
    }
  }

  public func setLocalDeviceName(_ name: String) {
    queue.sync { self.localDeviceName = name }
    transport.localDeviceName = name
    transport.localPairingDeviceName = name
    if queue.sync(execute: { listenerStarted }) {
      transport.advertiseBonjour(deviceName: name)
    }
  }

  /// Share (port) or stop sharing (nil) this device's local Ollama on 127.0.0.1 with paired
  /// devices over the encrypted LAN relay (decision 8). Nothing is advertised: paired peers
  /// learn it from the next signed heads exchange, and a request while off is refused.
  public func setOllamaSharing(port: UInt16?) {
    queue.sync { ollamaSharePort = port }
    transport.setOllamaForwarder(port.map { LanOllamaLoopbackForwarder(port: $0) })
  }

  /// Ask paired device `deviceId`'s local Ollama for `method path` over the encrypted LAN
  /// relay. Throws when the device is not paired or not reachable; a device that does not
  /// share its Ollama answers with a refusal status.
  public func ollamaRequest(method: String, path: String, body: Data, to deviceId: String) async throws -> LanOllamaReply {
    guard let peer = pairedPeerSync(deviceId) else { throw SyncProtocolError.invalidEnvelope }
    return try await transport.ollamaRequest(method: method, path: path, body: body, to: peer)
  }

  private func pairedPeerSync(_ deviceId: String) -> PairedDevice? {
    pairedPeersSync().first { $0.id == deviceId }
  }

  // MARK: - Pairing

  /// Initiator: open a single-use v2 pairing session (the code is generated natively),
  /// advertise its public identity over Bonjour, and return the invitation the UI shows
  /// as a QR code and typed code. `advertised` is the public identity — the fields the
  /// Bonjour TXT record carries — for a caller that hands it over out of band.
  @discardableResult
  public func advertisePairing(pairingSessionId: String, nonce: String) async throws -> (invitation: PairingInvitation, advertised: BluetoothPairingIdentity) {
    try await ensureStarted()
    let identity = try transport.beginPairing(pairingSessionId: pairingSessionId, nonce: nonce)
    guard let invitation = PairingInvitation(identity: identity) else { throw BluetoothPairingError.invalidSession }
    if advertises { transport.advertiseBonjour(deviceName: queue.sync { localDeviceName }, pairing: identity) }
    startBrowser()
    var advertised = identity
    advertised.pairingCode = nil
    return (invitation, advertised)
  }

  public func stopPairing() async {
    transport.stopPairing()
    if advertises { transport.advertiseBonjour(deviceName: queue.sync { localDeviceName }) }
  }

  /// Responder: pair from a scanned QR payload or a typed code (`pairingCode`). The code
  /// alone finds the advertiser (`PairingLocator`: waiting up to `discoveryTimeout` for its
  /// Bonjour record to show up); its identity then arrives sealed under the code, and the
  /// transport checks it against the QR before sending anything.
  @discardableResult
  public func pair(pairingCode: String, discoveryTimeout: TimeInterval = 15) async throws -> PairedDevice {
    let credential = try PairingCredential.parse(pairingCode)
    guard let locator = PairingLocator.token(code: credential.code) else { throw BluetoothPairingError.invalidPairingEnvelope }
    try await awaitPairingEndpoint(locator: locator, displayName: credential.invitation?.deviceName ?? "", timeout: discoveryTimeout)
    return try await transport.pair(credential: credential)
  }

  /// Wait for discovery to resolve the advertiser whose record carries `locator` (a QR is
  /// often scanned before the browser has seen the device).
  func awaitPairingEndpoint(locator: String, displayName: String, timeout: TimeInterval) async throws {
    queue.sync { _ = state.withLock { $0.wantedLocators.insert(locator) } }
    defer { _ = state.withLock { $0.wantedLocators.remove(locator) } }
    let deadline = Date().addingTimeInterval(timeout)
    var nudged = false
    while !transport.hasEndpoint(forKey: PairingLocator.endpointKey(token: locator)) {
      if Date() >= deadline { throw BluetoothPairingError.peerNotFound(displayName) }
      if !nudged {
        nudged = true
        await SurfacedSyncFailure.optional("sync.lan_sync_engine.discovered_pairing_identity_30790", { try await startDiscovery() })
      }
      queue.sync { browser }?.reresolve()
      try await Task.sleep(nanoseconds: 250_000_000)
    }
  }

  public func sendUnpairNotice(to device: PairedDevice, reason: String) async throws {
    try await transport.sendUnpairNotice(to: device, reason: reason)
  }

  // MARK: - Active sync

  /// Active sync the local device initiates. Refreshes the peer's live endpoint when not
  /// already connected, then syncs reporting changed paths, holding the write lock only
  /// while it writes.
  /// The user chose Join (merge) on a `vaultJoin(.needsConsent)` for `deviceId` (J4-1): the
  /// next sync with it may merge this vault into the peer's.
  public func allowVaultJoin(deviceId: String) {
    transport.allowVaultJoin(deviceId)
  }

  public func sync(with device: PairedDevice) async throws -> (result: SyncResult, changedPaths: [SyncChangedPath]?) {
    guard let repository else { throw SyncProtocolError.unavailable }
    let connected = connectionManager.map { $0.hasOutboundConnection(device.id) || $0.hasInboundConnection(device.id) } ?? false
    if !connected { await refreshPeerEndpoint(device.id, timeout: 4) }
    // L2: a completed exchange covers (at least) the head we had when it started.
    let headBefore = await currentMainHead()
    let exchanged = ExchangeFlag()
    // The sync holds the write lock only while it writes (SyncCoordinator.writeSection):
    // never across the head exchange or a bundle transfer. On iOS the lock is the vault
    // write queue's exclusive `sync` job, so a save during a slow exchange waits only for
    // the sync's commit, merge and result writes (STORE-9, SYNC-3).
    let coordinator = SyncCoordinator(
      repository: repository,
      transport: self.transport,
      draftState: self.draftState,
      statusSink: CallbackStatusSink { [onEvent = self.onEvent] status in
        onEvent(.progress(status: status, message: status.rawValue, deviceId: device.id, deviceName: device.name))
      },
      state: self.loadSyncState(),
      writeSection: writeLock
    )
    let outcome: (result: SyncResult, changedPaths: [SyncChangedPath]?) = try await repository.applyReportingChangedPaths {
      if let manager = self.connectionManager {
        switch try await manager.managedSync(with: device, using: coordinator) {
        case .pushedHeads:
          // We're not the connection owner, so we pushed our heads and the owner drives the
          // real bidirectional exchange; its changes arrive via our passive handler (a
          // separate syncCompleted). Don't claim a completed change-transfer here.
          return SyncResult.notifiedPeer(device)
        case .synced(let synced):
          exchanged.set()
          return synced
        }
      }
      exchanged.set()
      return await coordinator.syncWithDevice(device)
    }
    if exchanged.isSet, outcome.result.status == .complete, !outcome.result.headsOnly, let headBefore {
      queue.sync { syncedHead[device.id] = headBefore }
      await refreshPendingPeers()
    }
    return outcome
  }

  private func currentMainHead() async -> String? {
    guard let repository else { return nil }
    return await SurfacedSyncFailure.optional("sync.lan_sync_engine.current_main_head_unreadable", {
      try await repository.readLocalRefs()
    })?.heads[GitRefPolicy.mainBranch]
  }

  /// Recompute which paired peers lack the current head and report a change (L2).
  /// Only hosts that drive background sync (the Mac helper) track this.
  func refreshPendingPeers() async {
    guard drivesBackgroundSync, let repository,
          let heads = await SurfacedSyncFailure.optional("sync.lan_sync_engine.refresh_pending_peers_34230", { try await repository.readLocalRefs() }),
          let head = heads.heads[GitRefPolicy.mainBranch],
          let store = await SurfacedSyncFailure.optional("sync.lan_sync_engine.refresh_pending_peers_34350", { try await trustStore.loadTrustStore() }) else { return }
    let peers = store.devices.values
      .filter { !$0.isRevoked && $0.deviceId != localDeviceId && $0.keyId != "self" }
      .map(\.deviceId)
    var tracking: [String: String] = [:]
    for peer in peers { tracking[peer] = heads.heads[GitRefPolicy.remoteTrackingBranch(deviceId: peer)] }
    let synced = queue.sync { syncedHead }
    let pending = await LanPendingPeers.compute(
      head: head, peers: peers, syncedHead: synced, trackingHead: tracking,
      isAncestor: { ancestor, of in
        (await SurfacedSyncFailure.optional("sync.lan_sync_engine.ancestor_unreadable", {
          try await repository.isAncestor(ancestor, of: of)
        })) == true
      }
    )
    // Report a changed set, and re-report the same non-empty set for every new head:
    // each new commit is new work for a device that is away (the Mac may wake it).
    let changed = queue.sync { () -> Bool in
      defer { reportedPendingPeers = pending; reportedPendingHead = head }
      return reportedPendingPeers != pending || (!pending.isEmpty && reportedPendingHead != head)
    }
    if changed { onEvent(.pendingPeersChanged(deviceIds: pending.sorted())) }
  }

  /// Re-resolve the peer's CURRENT host:port without tearing the browser down (NWBrowser
  /// doesn't re-notify on a same-named service's port change, so the cached endpoint goes
  /// stale → dials refused). Best-effort: returns once it re-resolves or the timeout
  /// elapses.
  private func refreshPeerEndpoint(_ deviceId: String, timeout: TimeInterval) async {
    // A pinned (manually injected) endpoint is authoritative: re-apply it rather
    // than wiping it and waiting for a Bonjour result that may never come (no
    // Bonjour, or a peer that restarted on a new port it was re-pinned to).
    if let pinned = queue.sync(execute: { pinnedEndpoints[deviceId] }) {
      setPeerEndpoint(host: pinned.host, port: pinned.port, for: deviceId)
      return
    }
    transport.removeEndpoint(for: deviceId)
    connectionManager?.removeEndpoint(for: deviceId)
    await SurfacedSyncFailure.optional("sync.lan_sync_engine.refresh_peer_endpoint_36300", { try await ensureStarted() })
    queue.sync { browser }?.reresolve()
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if transport.resolvedPeerIds().contains(deviceId) { return }
      try? await Task.sleep(nanoseconds: 100_000_000) // best-effort: a cancelled wait ends the pause
    }
  }

  /// A connect / inbound-heads event that should result in a pull. Either drive it here
  /// (Mac helper owns background sync) or hand it to the host via `.headsChanged` (iOS:
  /// the JS background engine syncs on the event).
  private func handlePullTrigger(_ peerId: String) {
    if drivesBackgroundSync, repository != nil {
      guard queue.sync(execute: { autoSyncEnabled }) else { return }
      driveBackgroundSync(peerId, trigger: "peer")
    } else {
      onEvent(.headsChanged(deviceId: peerId))
    }
  }

  /// Resolve a paired peer and run a background sync, de-duped per peer. The background
  /// path discards the function result, so it broadcasts a passive `syncCompleted` with
  /// the changedPaths or received commits never reach the renderer's SQLite index.
  private func driveBackgroundSync(_ peerId: String, trigger: String) {
    guard let peer = pairedPeerSync(peerId) else { return }
    let shouldRun = queue.sync { () -> Bool in
      guard !backgroundSyncInFlight.contains(peerId) else {
        // Never lose a trigger behind an in-flight sync: it may predate this commit, or
        // be stuck dialing a stale endpoint while the peer just reconnected. One rerun
        // (deduped) — a no-op exchange at worst.
        backgroundSyncRerun.insert(peerId)
        return false
      }
      backgroundSyncInFlight.insert(peerId)
      return true
    }
    guard shouldRun else { return }
    Task { [weak self] in
      guard let self else { return }
      if let allowed = self.autoSyncAllowed, await allowed() == false {
        // Gated off (e.g. unresolved conflicts): drop this trigger and any rerun queued
        // behind it; the next trigger after the gate opens syncs.
        self.queue.sync {
          self.backgroundSyncInFlight.remove(peerId)
          self.backgroundSyncRerun.remove(peerId)
        }
        self.onEvent(.progress(status: nil, message: "Auto-sync with \(peer.displayName) (\(trigger)) skipped: unresolved conflicts", deviceId: peerId, deviceName: peer.name))
        return
      }
      #if os(macOS)
      // L2: keep App Nap from throttling the helper mid-sync while no window is open
      // (idle system sleep is still allowed; Electron owns any sleep hold).
      let activity = ProcessInfo.processInfo.beginActivity(
        options: [.userInitiatedAllowingIdleSystemSleep], reason: "Poutine LAN sync")
      defer { ProcessInfo.processInfo.endActivity(activity) }
      #endif
      if let delay = self.backgroundSyncDelay?(), delay > 0 {
        try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
      }
      let started = Date()
      var failure: String?
      do {
        let outcome = try await self.sync(with: peer)
        if outcome.result.status == .error { failure = outcome.result.message ?? "sync failed" }
        // Always report it (changedPaths [] = nothing to reindex) so the host's status
        // indicator knows this peer is synced even when only our side had changes. Nil (the
        // sync couldn't tell what it changed) stays nil: the host reindexes the vault instead
        // of reading it as "nothing changed".
        self.onEvent(.syncCompleted(result: outcome.result, device: peer, changedPaths: outcome.changedPaths, passive: true))
      } catch {
        failure = SyncErrorDescription.describe(error)
      }
      // Telemetry (L1): trigger, duration, and why it failed — lands in the host's event log.
      let elapsedMs = Int(Date().timeIntervalSince(started) * 1000)
      let summary = failure.map { "failed after \(elapsedMs) ms: \($0)" } ?? "done in \(elapsedMs) ms"
      self.onEvent(.progress(status: nil, message: "Auto-sync with \(peer.displayName) (\(trigger)) \(summary)", deviceId: peerId, deviceName: peer.name))
      // A failed background sync (peer unreachable, or it unpaired us) is not retried at
      // once: still marked in flight, triggers meanwhile only queue one rerun. Rerunning
      // immediately made a tight loop that re-took the repo write lock the moment it was
      // free, so the desktop app and lock-needing commands could starve (multi-device soak).
      if failure != nil { try? await Task.sleep(nanoseconds: UInt64(LanSyncEngine.failedAutoSyncRetryDelaySeconds * 1_000_000_000)) } // best-effort: a cancelled wait ends the pause
      let rerun = self.queue.sync { () -> Bool in
        self.backgroundSyncInFlight.remove(peerId)
        return self.backgroundSyncRerun.remove(peerId) != nil
      }
      if rerun { self.driveBackgroundSync(peerId, trigger: "rerun") }
    }
  }

  // MARK: - Responsiveness (L1): auto-sync switch, local-commit push, reconnects

  /// The host's auto-sync setting. Off stops every automatic sync this engine would
  /// start (connect, headsChanged, local commit); explicit `sync` still works.
  public func setAutoSyncEnabled(_ enabled: Bool) {
    queue.sync { autoSyncEnabled = enabled }
  }

  public var isAutoSyncEnabled: Bool { queue.sync { autoSyncEnabled } }

  /// True while a sync this engine drives itself is running (or queued to rerun) — what an
  /// iOS background-task window waits for before letting the app suspend.
  public var isBackgroundSyncInFlight: Bool {
    queue.sync { !backgroundSyncInFlight.isEmpty || !backgroundSyncRerun.isEmpty }
  }

  /// Wake from sleep / network change / foreground: redial every peer now and
  /// re-query discovery, instead of waiting out reconnect backoff.
  public func reconnectPeers() {
    connectionManager?.reconnectNow()
    queue.sync { browser }?.reresolve()
  }

  /// Sync on wake (L2): redial/re-query like `reconnectPeers`, and sync every paired
  /// peer that is reachable right now — a peer still connected across the sleep would
  /// otherwise only catch up when it next pushes. Peers that reconnect sync on connect.
  /// Only for hosts that drive background sync, and only while auto-sync is on.
  public func syncReachablePeers(trigger: String) {
    reconnectPeers()
    guard drivesBackgroundSync, repository != nil, queue.sync(execute: { autoSyncEnabled }) else { return }
    for peerId in reachablePeerIds().sorted() where pairedPeerSync(peerId) != nil {
      driveBackgroundSync(peerId, trigger: trigger)
    }
  }

  private func startPathMonitor() {
    let reachability = NetworkReachability(label: "app.poutine.lan-sync.path-monitor")
    let previousMonitor = queue.sync { () -> (reachability: NetworkReachability, token: UUID)? in
      lastPathSignature = nil
      defer { pathMonitor = nil }
      return pathMonitor
    }
    if let previousMonitor { previousMonitor.reachability.removeObserver(previousMonitor.token) }
    let token = reachability.addObserver { [weak self] update in
      guard let self else { return }
      let previous = self.queue.sync { () -> String? in
        defer { self.lastPathSignature = update.signature }
        return self.lastPathSignature
      }
      guard let previous, previous != update.signature, update.state == .online else { return }
      self.onEvent(.progress(status: nil, message: "Network changed; reconnecting to peers.", deviceId: nil, deviceName: nil))
      self.reconnectPeers()
    }
    queue.sync { pathMonitor = (reachability, token) }
  }

  /// Push local commits as soon as they land: poll the main head, and when it moves,
  /// sync every reachable paired peer that doesn't already have it. Only for hosts that
  /// drive background sync (the Mac helper — Electron makes the commits, with or
  /// without a renderer window, so this is what keeps a tray-only Mac pushing).
  private func startLocalCommitWatch() {
    guard drivesBackgroundSync, let repository else { return }
    let task = Task { [weak self] in
      var last: String?
      while !Task.isCancelled {
        if let heads = await SurfacedSyncFailure.optional("sync.lan_sync_engine.start_local_commit_watch_44313", { try await repository.readLocalRefs() }), let head = heads.heads[GitRefPolicy.mainBranch] {
          if let previous = last, previous != head { await self?.pushLocalCommit(head, heads: heads) }
          // L2: a new head (or the first read) changes which peers are behind.
          if last != head { await self?.refreshPendingPeers() }
          last = head
        }
        try? await Task.sleep(nanoseconds: UInt64(LanSyncEngine.localCommitPollIntervalSeconds * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
      }
    }
    queue.sync {
      localCommitWatch?.cancel()
      localCommitWatch = task
    }
  }

  private func pushLocalCommit(_ head: String, heads: SyncHeadSummary) async {
    guard queue.sync(execute: { autoSyncEnabled }), let repository else { return }
    // Only peers with a live connection: a peer that is away gets our commits when it
    // reconnects (the connect itself drives a sync), and a doomed dial here would hold
    // the per-peer in-flight slot while the real reconnect happens.
    for peerId in reachablePeerIds().sorted() where pairedPeerSync(peerId) != nil && isPeerConnected(peerId) {
      // The peer already has this head (we fast-forwarded to its commit, or it pulled).
      if let remote = heads.heads[GitRefPolicy.remoteTrackingBranch(deviceId: peerId)] {
        if remote == head { continue }
        if (await SurfacedSyncFailure.optional("sync.lan_sync_engine.push_local_commit_45645", { try await repository.isAncestor(head, of: remote) })) == true { continue }
      }
      driveBackgroundSync(peerId, trigger: "local-commit")
    }
  }

  // MARK: - Conflict resolution (under the write lock; read-only list unlocked)

  public func listConflicts() async throws -> [EnrichedConflictEntry] {
    guard let repository else { return [] }
    return try await ConflictResolutionService(repoPath: repository.repoPath, repository: repository).listConflicts()
  }

  public func resolveConflict(id: String, decision: ConflictResolutionDecision) async throws -> [ConflictResolutionEvent] {
    try await withConflictService { try await $0.resolve(id: id, decision: decision, deviceId: self.localDeviceId).events }
  }

  public func resolveConflictGroup(_ resolutions: [ConflictResolutionService.Resolution]) async throws -> [ConflictResolutionEvent] {
    try await withConflictService { try await $0.resolveGroup(resolutions, deviceId: self.localDeviceId).events }
  }

  public func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    try await withConflictService { try await $0.promote(id: id, deviceId: self.localDeviceId).events }
  }

  public func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] {
    try await withConflictService { try await $0.discard(id: id).events }
  }

  public func listHeldDeletions() async throws -> [HeldDeletion] {
    guard let repository else { return [] }
    return try await ConflictResolutionService(repoPath: repository.repoPath, repository: repository).listHeldDeletions()
  }

  /// Y2: settles one held mass deletion under the write lock; returns the removed paths.
  public func resolveHeldDeletion(id: String, decision: HeldDeletionDecision) async throws -> [String] {
    guard let repository else { throw SyncProtocolError.unavailable }
    let service = ConflictResolutionService(repoPath: repository.repoPath, repository: repository)
    return try await writeLock.withLock { try await service.resolveHeldDeletion(id: id, decision: decision, deviceId: self.localDeviceId) }
  }

  /// SY6: the open questions about a peer's history that shares no commit with this vault's.
  public func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] {
    guard let repository else { return [] }
    return try await ConflictResolutionService(repoPath: repository.repoPath, repository: repository).listUnrelatedHistories()
  }

  /// SY6: answers one under the write lock.
  public func resolveUnrelatedHistory(id: String, decision: UnrelatedHistoryDecision) async throws {
    guard let repository else { throw SyncProtocolError.unavailable }
    let service = ConflictResolutionService(repoPath: repository.repoPath, repository: repository)
    try await writeLock.withLock { try await service.resolveUnrelatedHistory(id: id, decision: decision, deviceId: self.localDeviceId) }
  }

  private func withConflictService(
    _ body: @Sendable (ConflictResolutionService) async throws -> [ConflictResolutionEvent]
  ) async throws -> [ConflictResolutionEvent] {
    guard let repository else { throw SyncProtocolError.unavailable }
    let service = ConflictResolutionService(repoPath: repository.repoPath, repository: repository)
    return try await writeLock.withLock { try await body(service) }
  }

  // MARK: - Discovery

  private func startBrowser() {
    queue.sync {
      guard browser == nil else { return }
      let browser = LanServiceBrowser(
        localDeviceId: self.localDeviceId,
        onStateChange: { [weak self] state in
          self?.onEvent(.progress(status: nil, message: "Discovery \(state)", deviceId: nil, deviceName: nil))
        },
        onAdvertisementRemoved: { [weak self] advertisement in self?.handleAdvertisementRemoved(advertisement) },
        onSelfDiscovered: { [weak self] _ in self?.onEvent(.selfDiscovered) },
        onLocalNetworkDenied: { [weak self] in self?.onEvent(.localNetworkDenied) },
        resolve: { [weak self] raw in self?.recognise(raw) },
        onResult: { [weak self] advertisement, endpoint in
          self?.handleResolvedAdvertisement(advertisement, endpoint: endpoint)
        }
      )
      self.browser = browser
      browser.start()
    }
  }

  /// A peer's advertisement resolved to a connectable endpoint: set it on the transport
  /// (and, when paired, the connection manager), cache any pairing identity, and surface
  /// `deviceFound` (with a sanitized name) + `syncPeerFound` for an already-paired peer.
  /// Internal (not private) so it's exercised directly in tests without real Bonjour.
  func handleResolvedAdvertisement(_ advertisement: LanDiscovery.Advertisement, endpoint: NWEndpoint) {
    // Y1: a peer on another LAN sync protocol is not dialed; the refusal names the device that
    // is behind (reported once per protocol version).
    if let refusal = VaultFormatGate.lanProtocolRefusal(peer: advertisement.protocolVersion, peerName: LanDiscovery.sanitizedDeviceName(advertisement.deviceName)) {
      let first = queue.sync { () -> Bool in
        defer { refusedProtocolVersions[advertisement.deviceId] = advertisement.protocolVersion }
        return refusedProtocolVersions[advertisement.deviceId] != advertisement.protocolVersion
      }
      if first { onEvent(.transportError(message: refusal.errorDescription, deviceId: advertisement.deviceId, errorClass: .other)) }
      return
    }
    // A device advertises one instance per mounted vault: take only the endpoint of the
    // instance serving THIS vault (a pairing advertisement is device-level, so it stays
    // dialable for the handshake — a later sync is still refused on a vault mismatch).
    // A pairing advertisement (a locator this device asked for) is only dialed: it names no
    // device, so nothing is surfaced before the handshake.
    if advertisement.pairingLocator != nil {
      transport.setEndpoint(endpoint, for: advertisement.deviceId)
      return
    }
    let servesThisVault = advertisement.servesThisVault
    if servesThisVault {
      transport.setEndpoint(endpoint, for: advertisement.deviceId)
    }
    let pairedPeer = servesThisVault ? pairedPeerSync(advertisement.deviceId) : nil
    if pairedPeer != nil {
      connectionManager?.setEndpoint(endpoint, for: advertisement.deviceId)
    }
    // Sanitize the name: a pairing advertisement's is cleartext (spoofable).
    let name = LanDiscovery.sanitizedDeviceName(advertisement.deviceName)
    onEvent(.deviceFound(deviceId: advertisement.deviceId, name: name,
                         protocolVersion: advertisement.protocolVersion))
    if let pairedPeer {
      let display = pairedPeer.name.isEmpty ? name : pairedPeer.name
      onEvent(.syncPeerFound(deviceId: advertisement.deviceId, name: display))
    }
  }

  /// PV5: match a raw TXT record against this device's own tag key (Bonjour reflects our own
  /// advertisement back) and every active paired device's pinned one, for this engine's vault. A
  /// stranger's record (or an unpaired device not showing a pairing code) yields nil.
  /// Internal for direct testing.
  func recognise(_ raw: LanDiscovery.RawAdvertisement, at date: Date = Date()) -> LanDiscovery.Advertisement? {
    var candidates = recognisedPeers.peers()
    if let agreement = SurfacedSyncFailure.optional("sync.lan_sync_engine.recognise_52818", { try agreement() }), let generation = SurfacedSyncFailure.optional("sync.lan_sync_engine.recognise_52853", { try tagKeyGeneration() }) {
      candidates.insert(PairedDevice(id: localDeviceId, name: queue.sync { localDeviceName },
                                     tagKey: LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreement, generation: generation)), at: 0)
    }
    let vaultId = repository.flatMap { VaultIdentity.readVaultId(vaultRoot: $0.repoPath) } ?? localVaultId
    let localDeviceId = self.localDeviceId
    let localAgreement = raw.rotationHints == nil ? nil : SurfacedSyncFailure.optional("sync.lan_sync_engine.recognise_53324", { try agreement() })
    return LanDiscovery.recognise(raw, candidates: candidates, localVaultId: vaultId, at: date, wantedLocators: wantedLocators) { candidate in
      guard let localAgreement, candidate.id != localDeviceId, let peerKey = candidate.keyAgreementPublicKey else { return nil }
      return SurfacedSyncFailure.optional("sync.lan_sync_engine.recognise_53594", { try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: localAgreement, peerAgreementPublicKey: peerKey, from: candidate.id, to: localDeviceId) })
    }
  }

  /// Publish this engine's advertisement again now: after a revoke or forget rotated this
  /// device's tag key, so the revoked peer stops recognising it at once (not at the next epoch).
  public func refreshAdvertisement() {
    transport.republishAdvertisement()
  }

  /// A peer instance left the network. Only the instance serving this vault clears the
  /// peer (another vault's instance of the same device going away leaves it reachable).
  func handleAdvertisementRemoved(_ advertisement: LanDiscovery.Advertisement) {
    guard advertisement.servesThisVault else { return }
    handlePeerRemoved(advertisement.deviceId)
  }

  /// A peer left the network: clear its endpoint on BOTH the transport and the connection
  /// manager (else the manager keeps dialing a now-stale port), drop any cached pairing
  /// identity, and surface `deviceLost`. Internal for direct testing.
  func handlePeerRemoved(_ deviceId: String) {
    transport.removeEndpoint(for: deviceId)
    connectionManager?.removeEndpoint(for: deviceId)
    onEvent(.deviceLost(deviceId: deviceId))
  }

  /// Pin a freshly-proven pairing under the engine's serialization gate so two concurrent
  /// handshake completions (active + passive) can't both warn off the stale pre-pairing
  /// state or race the save. Returns the consent-relevant warning (or nil). Internal for
  /// direct testing of the serialization guarantee.
  func applyProvenPairingSerialized(_ peer: PairedDevice, sessionId: String) async throws -> PairingChangeWarning? {
    try await pairingTrustGate.run { [trustStore] in
      try await trustStore.updateTrustStore { $0.applyProvenPairing(peer, keyId: sessionId) }
    }
  }

  // MARK: - Identity passthrough helpers

  public var deviceId: String { localDeviceId }
  public var currentDeviceName: String { queue.sync { localDeviceName } }
  public func reachablePeerIds() -> Set<String> {
    transport.resolvedPeerIds().union(connectionManager?.reachablePeers() ?? [])
  }

  /// The transport's bound listening port once started (nil before `ensureStarted()`).
  public var listeningPort: UInt16? { transport.currentBoundPort }

  /// Whether the connection manager has a live (outbound or inbound) connection to the
  /// peer — the same check `sync()` uses to decide whether to refresh the endpoint. (A
  /// resolved endpoint in the transport does NOT imply a live connection, so callers that
  /// need the socket up must wait on this, not `reachablePeerIds()`.)
  public func isPeerConnected(_ deviceId: String) -> Bool {
    connectionManager.map { $0.hasOutboundConnection(deviceId) || $0.hasInboundConnection(deviceId) } ?? false
  }

  /// Inject a resolved endpoint for a peer directly, bypassing Bonjour discovery —
  /// mirrors what the browser's `onResult` does (set it on the transport, and on the
  /// connection manager when the peer is paired). Used to point at a known host:port and
  /// by loopback tests.
  public func setPeerEndpoint(host: String, port: UInt16, for deviceId: String) {
    queue.sync { pinnedEndpoints[deviceId] = (host, port) }
    transport.setEndpoint(host: host, port: port, for: deviceId)
    if pairedPeerSync(deviceId) != nil {
      connectionManager?.setEndpoint(host: host, port: port, for: deviceId)
    }
  }
}

/// A serial async lock that runs bodies strictly one-at-a-time — even across their `await`
/// suspension points. A plain `actor` is NOT enough: actor reentrancy lets a second call
/// interleave while the first is suspended at an `await`, so two concurrent pairing-trust
/// updates would both read the stale (pre-pairing) store, both warn, and race the save.
/// The busy flag + continuation queue give true mutual exclusion across awaits, matching
/// the Mac helper's blocking `.git` write-lock serialization.
actor PairingTrustGateActor {
  private var busy = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  private func acquire() async {
    if !busy { busy = true; return }
    await withCheckedContinuation { waiters.append($0) }
  }

  private func release() {
    if waiters.isEmpty { busy = false } else { waiters.removeFirst().resume() }
  }

  func run<T: Sendable>(_ body: @Sendable () async throws -> T) async throws -> T {
    await acquire()
    do { let result = try await body(); release(); return result }
    catch { release(); throw error }
  }
}

/// Set once a sync actually exchanged with the peer (not just pushed heads to the owner).
private final class ExchangeFlag: Sendable {
  private let value = Mutex(false)
  func set() { value.withLock { $0 = true } }
  var isSet: Bool { value.withLock { $0 } }
}

/// Lets a transport callback built before its transport reach it (set right after it is made).
/// The closure holds the transport weakly, so the handler does not keep the transport alive.
private final class TransportBox: Sendable {
  private let republish = Mutex<(@Sendable () -> Void)?>(nil)

  func call() {
    let action = republish.withLock { $0 }
    action?()
  }

  func set(_ transport: LanTcpSyncTransport) {
    republish.withLock { $0 = { [weak transport] in transport?.republishAdvertisement() } }
  }
}
