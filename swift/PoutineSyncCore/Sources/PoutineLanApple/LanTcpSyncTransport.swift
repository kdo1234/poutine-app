import Crypto
import Foundation
import Network
import PoutineSyncCore
import PoutineFileProtection
import Synchronization

/// LAN/TCP implementation of `SyncTransport`, a sibling to the Bluetooth
/// transport that feeds the same `SyncCoordinator`. It reuses the shared
/// envelope codec, length-prefixed framing, and bundle security, so the sync
/// algorithm (git heads exchange → bundle transfer → merge) is identical; only
/// the wire (TCP over Wi-Fi / hotspot) differs.
///
/// TCP is reliable and ordered, so the protocol is simpler than BLE: no
/// per-chunk ACKs. The active (client) side drives — sends signed heads, then
/// requests/streams bundles. The passive (server) side answers via the same
/// provider closures the Bluetooth transport uses. Envelopes are individually
/// P256-signed and bundles ChaChaPoly-encrypted end to end; with
/// `sessionSecurity` every frame is additionally sealed per pair
/// (`LanFrameSecurity`).
public final class LanTcpSyncTransport: SyncTransport, BluetoothUnpairNoticeTransport, Sendable {
  public struct Configuration: Sendable {
    public var port: UInt16
    public var maxBundleBytes: Int
    public var chunkSize: Int
    public var requestTimeoutSeconds: TimeInterval
    public var passiveIdleTimeoutSeconds: TimeInterval
    /// Multi-vault: a device runs one engine per mounted vault, each advertising its own
    /// Bonjour instance; the scope (the vault id) keeps their instance names distinct.
    /// nil = the single-vault name (unchanged).
    public var bonjourInstanceScope: String?
    /// How every connection's waits end (`LanWaitClock`): `.wall` in production; tests that
    /// do not measure time wait on events (`.eventsOnly`).
    public var waitClock: LanWaitClock = .wall

    public init(
      port: UInt16 = 0,
      maxBundleBytes: Int = SyncBundleLimits.maxBundleBytes,
      chunkSize: Int = 256 * 1024,
      requestTimeoutSeconds: TimeInterval = 30,
      // The inbound holder learns a peer is gone only when this idle elapses with no
      // frame. The dialing peer's connection manager pings every ~10s over this same
      // socket, so a healthy authenticated connection never idles more than that — 120s
      // just meant a SILENT inbound drop took 2 min to clear "Connected". 30s (3 missed
      // pings) matches the outbound side's ~25s dead-link detection. Bundle chunks reset
      // the idle continuously, so this never cuts a live transfer; a slow on-demand pull
      // that idles past it just redials, it doesn't corrupt a sync.
      passiveIdleTimeoutSeconds: TimeInterval = 30,
      bonjourInstanceScope: String? = nil,
      waitClock: LanWaitClock = .wall
    ) {
      self.bonjourInstanceScope = bonjourInstanceScope
      self.waitClock = waitClock
      self.port = port
      self.maxBundleBytes = maxBundleBytes
      self.chunkSize = chunkSize
      self.requestTimeoutSeconds = requestTimeoutSeconds
      self.passiveIdleTimeoutSeconds = passiveIdleTimeoutSeconds
    }
  }

  // `peerConnected(inbound:)` — inbound = the peer dialed us (we accepted); outbound = we
  // dialed the peer. Lets the UI show which side reached which. An error names its class (W1);
  // `advertiseFailed` is a pairing advertisement that could not go out (class pairing), which
  // ends the pairing session it was opening. `pairingProgress` is a progress line about this
  // device's pairing (the handshake and its connection, advertising with a pairing code).
  public enum EventKind: Sendable {
    case started, peerConnected(inbound: Bool), peerDisconnected, progress, pairingProgress, error(SyncErrorClass), advertiseFailed, localNetworkDenied
  }

  /// Ingredients for session encryption (`LanFrameSecurity`). The value type lives in the
  /// framework-free target so the cipher does not import Network (SYNC-5).
  public typealias SessionSecurity = LanFrameSessionSecurity

  public let configuration: Configuration
  private let parameters: NWParameters
  private let clientParametersForDevice: (@Sendable (PairedDevice) -> NWParameters)?
  private let sessionSecurity: SessionSecurity?
  private let nonceStore: SyncNonceStore
  private let localRepoId: String
  /// This vault's durable identity (`vaultId` from settings/settings.yaml), or nil
  /// for an unstamped vault. Hashed into the rotating TXT tag's vault half, stamped on
  /// every outgoing heads, and enforced in `validateRemoteHeads` (a missing id is
  /// refused, and two present ids that differ are refused).
  private let storedLocalVaultId: String?
  /// Vault root whose settings/settings.yaml is the source of truth for the
  /// local vaultId. When set, the id is re-read on every handshake (a vault
  /// stamped after the transport started is honoured) and a new device can
  /// ADOPT the peer's id (`VaultJoinRule`). nil ⇒ the fixed `localVaultId`:
  /// a missing id on either side is refused, and two present ids that differ are refused.
  private let vaultRoot: URL?
  private var localVaultId: String? {
    if let vaultRoot { return VaultIdentity.readVaultId(vaultRoot: vaultRoot) }
    return storedLocalVaultId
  }
  private let localDeviceId: String
  private let bundleDirectory: URL
  private let signingPrivateKeyProvider: @Sendable () throws -> P256.Signing.PrivateKey
  private let keyAgreementPrivateKeyProvider: @Sendable () throws -> P256.KeyAgreement.PrivateKey
  /// The trust store's `tagKeyGeneration`: which of this device's tag keys it advertises
  /// under and hands to peers (`LanDiscoveryTag.ownKey`).
  private let tagKeyGenerationProvider: @Sendable () throws -> Int
  /// The paired peers that have not learned this device's current tag key yet
  /// (`PairingTrustStore.tagKeyUndeliveredPeers`): the TXT record carries a rotation hint for each.
  private let rotationHintPeersProvider: @Sendable () -> [PairedDevice]
  private let headProvider: SyncHeadProvider?
  private let bundleProvider: SyncBundleProvider?
  private let pairedPeerProvider: SyncPairedPeerProvider?
  private let passiveLocalChangePreflight: SyncPassiveLocalChangePreflight?
  /// The repo write lock the passive serve reads this device's heads and plans a pull under
  /// (`SyncBundleRequests.servedHeads`, LAN-PULL-LOCK); the bundle itself is built outside it.
  private let writeLock: RepoWriteLocking
  private let passiveBundleHandler: SyncPassiveBundleHandler?
  /// Mutable transport state. The listener queue runs Network callbacks; it is not
  /// this lock, and this lock never calls `queue.sync`. Continuations resume after
  /// the lock is released.
  private struct State: Sendable {
    /// The peers' syncs with this device on its passive side (`waitForPeerSyncToEnd`).
    var peerActivity = SyncPeerActivity()
    /// A sync's dial in progress, per peer.
    var syncDials: [String: LanPeerConnection] = [:]
    /// Pushes waiting for this device's own sync with a peer to end.
    var ownSyncWaiters: [String: [UUID: CheckedContinuation<Void, Never>]] = [:]
    var listener: NWListener?
    var peerEndpoints: [String: NWEndpoint] = [:]
    /// Last browser resolve per device, so `resolvedPeerIds()` can drop aged-out peers.
    var peerEndpointSeenAt: [String: Date] = [:]
    /// Bumped on every advertiseBonjour so a delayed re-announce can detect it's stale.
    var advertiseGeneration = 0
    /// How many times `republishAdvertisement` ran (tests observe the re-advertise).
    var advertisementRepublishes = 0
    /// The device name of the last advertiseBonjour, re-used by the tag rotation.
    var advertisedDeviceName = ""
    /// Nil means this device is not sharing Ollama.
    var ollamaForwarder: LanOllamaForwarding?
    var activeConnections: [String: LanPeerConnection] = [:]
    var inboundConnections: [LanPeerConnection] = []
    /// SC6: connections that have not authenticated yet, by remote address.
    var preAuthLimiter = LanPreAuthLimiter()
    var eventSink: (@Sendable (EventKind, String?, String?) -> Void)?
    var onHeadsChanged: (@Sendable (String) -> Void)?
    var onSyncBackDue: (@Sendable (String) -> Void)?
    var localDeviceName = ""
    var onPeerRenamed: (@Sendable (String, String) -> Void)?
    var onPeerTagKey: (@Sendable (String, Data) -> Void)?
    var onTagKeyDelivered: (@Sendable (String, Int) -> Void)?
    var onVaultJoin: (@Sendable (PairedDevice, VaultJoinOutcome, VaultIdAdoption?) -> Void)?
    /// Peers the user chose Join for. One handshake each (`allowVaultJoin`).
    var vaultJoinConsent: Set<String> = []
    /// This device's side of each pairing, until the first sync with that peer.
    var pairingRoles: [String: VaultJoinRole] = [:]
    var onPeerOllama: (@Sendable (String, Bool) -> Void)?
    var localWakeInfo: DeviceWakeInfo?
    var onPeerHeads: (@Sendable (String, PeerHeadsFacts) -> Void)?
    var onBundleServed: (@Sendable (String, String) -> Void)?
    var leasedConnectionProvider: (@Sendable (String) -> SyncWireConnection?)?
    var onInboundConnection: (@Sendable (LanPeerConnection, String) -> Void)?
    var onInboundConnectionClosed: (@Sendable (LanPeerConnection, String) -> Void)?
    var boundPort: UInt16?
    var localPairingDeviceName = ""
    var pairingTrustUpdater: (@Sendable (PairedDevice, String) async throws -> Void)?
    var onPaired: (@Sendable (PairedDevice, String) -> Void)?
    var onPairingExpired: (@Sendable (String) -> Void)?
    /// Live pairing session while a code is shown.
    var activePairingSession: BluetoothPairingActiveSession?
    /// One pairing response is decrypted at a time.
    var pairingAcceptanceInFlight = false
    /// Test-only fault seam; nil in production.
    var faultInjector: SyncFaultInjector?
  }

  private let unpairNoticeHandler: SyncUnpairNoticeHandler?

  /// The queue the listener and its connections run on. Transport state is `state`,
  /// not this queue, so a connection callback can take the lock and the lock never
  /// calls `queue.sync`.
  private let queue = DispatchQueue(label: "app.poutine.lan-sync.transport")
  private let state = Mutex(State())

  public var eventSink: (@Sendable (EventKind, String?, String?) -> Void)? {
    get { state.withLock { $0.eventSink } }
    set { state.withLock { $0.eventSink = newValue } }
  }

  /// Fired when a paired peer pushes a `headsChanged` notification (deviceId).
  public var onHeadsChanged: (@Sendable (String) -> Void)? {
    get { state.withLock { $0.onHeadsChanged } }
    set { state.withLock { $0.onHeadsChanged = newValue } }
  }

  /// A peer's sync yielded to this device's own, which has just ended: the sync back it was
  /// promised is due (`SyncPeerActivity.Crossing.peerYields`).
  public var onSyncBackDue: (@Sendable (String) -> Void)? {
    get { state.withLock { $0.onSyncBackDue } }
    set { state.withLock { $0.onSyncBackDue = newValue } }
  }

  /// This device's current human-readable name, stamped into the signed heads we
  /// send so peers can authenticate our name (and persist a change).
  public var localDeviceName: String {
    get { state.withLock { $0.localDeviceName } }
    set { state.withLock { $0.localDeviceName = newValue } }
  }

  /// Fired (deviceId, newName) when an authenticated signed heads from a paired
  /// peer carries a name different from what we have stored. The host persists it.
  /// Only called after signature verify.
  public var onPeerRenamed: (@Sendable (String, String) -> Void)? {
    get { state.withLock { $0.onPeerRenamed } }
    set { state.withLock { $0.onPeerRenamed = newValue } }
  }

  /// Fired (deviceId, tagKey) when an authenticated signed heads from a paired peer seals a
  /// Bonjour tag key different from the pinned one. The host re-pins it.
  public var onPeerTagKey: (@Sendable (String, Data) -> Void)? {
    get { state.withLock { $0.onPeerTagKey } }
    set { state.withLock { $0.onPeerTagKey = newValue } }
  }

  /// Fired (deviceId, generation) when a paired peer holds this device's tag key of that
  /// generation. The host records it and the advertisement drops that peer's rotation hint.
  public var onTagKeyDelivered: (@Sendable (String, Int) -> Void)? {
    get { state.withLock { $0.onTagKeyDelivered } }
    set { state.withLock { $0.onTagKeyDelivered = newValue } }
  }

  /// J4-1: a first sync would join a peer's vault (`VaultJoinRule`). Fired with
  /// `.needsConsent` when this device refused because it holds its own objects, and with
  /// `.joined` after it adopted the peer's vault id, with the adoption (the id before and after).
  public var onVaultJoin: (@Sendable (PairedDevice, VaultJoinOutcome, VaultIdAdoption?) -> Void)? {
    get { state.withLock { $0.onVaultJoin } }
    set { state.withLock { $0.onVaultJoin = newValue } }
  }

  /// Fired (deviceId, shared) by every authenticated `.heads` exchange: whether that
  /// paired peer shares its local Ollama over the LAN relay.
  public var onPeerOllama: (@Sendable (String, Bool) -> Void)? {
    get { state.withLock { $0.onPeerOllama } }
    set { state.withLock { $0.onPeerOllama = newValue } }
  }

  /// L2: this device's wake info, stamped under its own signature into the heads we send.
  public var localWakeInfo: DeviceWakeInfo? {
    get { state.withLock { $0.localWakeInfo } }
    set { state.withLock { $0.localWakeInfo = newValue } }
  }

  /// Fired (deviceId, facts) by every authenticated heads from a paired peer.
  /// Only called after the heads signature verified.
  public var onPeerHeads: (@Sendable (String, PeerHeadsFacts) -> Void)? {
    get { state.withLock { $0.onPeerHeads } }
    set { state.withLock { $0.onPeerHeads = newValue } }
  }

  /// Fired (deviceId, headCommit) after a paired peer pulled our branch up to `headCommit`.
  public var onBundleServed: (@Sendable (String, String) -> Void)? {
    get { state.withLock { $0.onBundleServed } }
    set { state.withLock { $0.onBundleServed = newValue } }
  }

  /// When set, the active sync borrows the connection manager's persistent socket.
  /// Returns nil when no managed connection is available. Set by the host, which owns the manager.
  public var leasedConnectionProvider: (@Sendable (String) -> SyncWireConnection?)? {
    get { state.withLock { $0.leasedConnectionProvider } }
    set { state.withLock { $0.leasedConnectionProvider = newValue } }
  }

  /// Fired (connection, deviceId) when an inbound connection is identified.
  public var onInboundConnection: (@Sendable (LanPeerConnection, String) -> Void)? {
    get { state.withLock { $0.onInboundConnection } }
    set { state.withLock { $0.onInboundConnection = newValue } }
  }

  /// Fired (connection, deviceId) when an inbound connection's passive session ends.
  public var onInboundConnectionClosed: (@Sendable (LanPeerConnection, String) -> Void)? {
    get { state.withLock { $0.onInboundConnectionClosed } }
    set { state.withLock { $0.onInboundConnectionClosed = newValue } }
  }

  public private(set) var boundPort: UInt16? {
    get { state.withLock { $0.boundPort } }
    set { state.withLock { $0.boundPort = newValue } }
  }

  public var currentBoundPort: UInt16? { boundPort }

  private var persistedPairingRoles: VaultPairingRoles? { vaultRoot.map(VaultPairingRoles.init(vaultRoot:)) }

  private var listener: NWListener? {
    get { state.withLock { $0.listener } }
    set { state.withLock { $0.listener = newValue } }
  }

  private var advertisedDeviceName: String {
    get { state.withLock { $0.advertisedDeviceName } }
    set { state.withLock { $0.advertisedDeviceName = newValue } }
  }

  private var ollamaForwarder: LanOllamaForwarding? {
    get { state.withLock { $0.ollamaForwarder } }
    set { state.withLock { $0.ollamaForwarder = newValue } }
  }

  /// How many times `republishAdvertisement` ran (tests observe the re-advertise without
  /// publishing over mDNS).
  var advertisementRepublishes: Int { state.withLock { $0.advertisementRepublishes } }

  // MARK: - Pairing state
  /// Display name used for this device in the pairing handshake.
  public var localPairingDeviceName: String {
    get { state.withLock { $0.localPairingDeviceName } }
    set { state.withLock { $0.localPairingDeviceName = newValue } }
  }

  /// Persists a freshly paired peer (deviceId/keys) — supplied by the host so
  /// the transport stays storage-agnostic (the plugin writes the keychain).
  public var pairingTrustUpdater: (@Sendable (PairedDevice, String) async throws -> Void)? {
    get { state.withLock { $0.pairingTrustUpdater } }
    set { state.withLock { $0.pairingTrustUpdater = newValue } }
  }

  /// Fired on both devices when a pairing handshake completes (peer + sessionId).
  public var onPaired: (@Sendable (PairedDevice, String) -> Void)? {
    get { state.withLock { $0.onPaired } }
    set { state.withLock { $0.onPaired = newValue } }
  }

  /// Fired (advertiser side) when a shown pairing code's session lifetime elapses
  /// without completing — the transport has already cleared the session and
  /// re-advertised without the code. Platforms surface "code expired" to the user.
  public var onPairingExpired: (@Sendable (String) -> Void)? {
    get { state.withLock { $0.onPairingExpired } }
    set { state.withLock { $0.onPairingExpired = newValue } }
  }

  /// Pairing session lifetime (the QR / pairing code's validity window). Public so
  /// platforms scheduling their own pairing-expiry timers share one value.
  public static let pairingSessionLifetime: TimeInterval = 120

  /// Cap on concurrently-held inbound connections. With peer-to-peer (AWDL) on,
  /// any nearby device can dial the listener; without a cap an anonymous peer
  /// could open many connections to exhaust sockets/memory.
  private static let maxInboundConnections = 32
  /// Idle timeout applied to an inbound connection *before* it authenticates
  /// (valid signed heads / headsChanged, or a pairing response). A legitimate
  /// peer sends its first frame immediately on connect, so a short window here
  /// reaps drip-feed / hold-open connections without affecting real sessions.
  private static let preAuthIdleTimeoutSeconds: TimeInterval = 10

  /// Largest legitimate single wire frame. Bundles are always streamed as
  /// `chunkSize`-bounded chunks (never one frame), and a chunk is base64-encoded
  /// inside a JSON envelope (~4/3 inflation), so 2×chunkSize + headroom covers
  /// the biggest real frame while keeping an unauthenticated peer from forcing a
  /// ~maxBundleBytes (64 MB) buffer allocation per connection.
  private var maxWireFrameBytes: Int { configuration.chunkSize * 2 + 4096 }

  /// Default TCP parameters with OS keepalive enabled so dropped peers are
  /// detected and the socket is torn down promptly.
  public static func keepaliveTcpParameters() -> NWParameters {
    let tcp = NWProtocolTCP.Options()
    // Disable Nagle: the sync protocol is request/response with small heads
    // frames, so coalescing delays add round-trip latency for no benefit.
    tcp.noDelay = true
    tcp.enableKeepalive = true
    tcp.keepaliveIdle = 10
    tcp.keepaliveInterval = 5
    tcp.keepaliveCount = 3
    let params = NWParameters(tls: nil, tcp: tcp)
    // Peer-to-peer (AWDL): lets the listener be discoverable and the on-demand
    // sync connection be dialed device-to-device with no shared Wi-Fi. The
    // always-on connection manager deliberately does NOT use these params (it
    // stays infrastructure-only) so it never pins AWDL active at idle.
    params.includePeerToPeer = true
    return params
  }

  /// Listener parameters. Session security is app-layer (`LanFrameSecurity`
  /// sealing every frame), so the socket itself is plain TCP (+ p2p).
  private func makeListenerParameters() -> NWParameters {
    parameters
  }

  /// Test-only fault seam (`SyncFaultPoint.midBundleChunk`, `.receivedBundleChunk`); nil in production.
  public var faultInjector: SyncFaultInjector? {
    get { state.withLock { $0.faultInjector } }
    set { state.withLock { $0.faultInjector = newValue } }
  }

  /// Per-connection frame cipher when session security is on. `peerId` is the
  /// dialed peer (outbound) or nil (inbound: bound from the first sealed frame).
  private func makeFrameCipher(peerId: String?) -> LanFrameCipher? {
    guard let sessionSecurity else { return nil }
    return LanFrameCipher(localDeviceId: localDeviceId, security: sessionSecurity, peerId: peerId)
  }

  public init(
    configuration: Configuration = Configuration(),
    parameters: NWParameters = LanTcpSyncTransport.keepaliveTcpParameters(),
    clientParametersForDevice: (@Sendable (PairedDevice) -> NWParameters)? = nil,
    bundleDirectory: URL,
    nonceStore: SyncNonceStore,
    localRepoId: String = "",
    localVaultId: String? = nil,
    vaultRoot: URL? = nil,
    localDeviceId: String = "",
    headProvider: SyncHeadProvider? = nil,
    bundleProvider: SyncBundleProvider? = nil,
    pairedPeerProvider: SyncPairedPeerProvider? = nil,
    passiveLocalChangePreflight: SyncPassiveLocalChangePreflight? = nil,
    writeLock: RepoWriteLocking,
    passiveBundleHandler: SyncPassiveBundleHandler? = nil,
    unpairNoticeHandler: SyncUnpairNoticeHandler? = nil,
    sessionSecurity: SessionSecurity? = nil,
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey = { throw SyncProtocolError.unavailable },
    keyAgreementPrivateKeyProvider: @escaping @Sendable () throws -> P256.KeyAgreement.PrivateKey = { throw SyncProtocolError.unavailable },
    tagKeyGenerationProvider: @escaping @Sendable () throws -> Int = { 0 },
    rotationHintPeersProvider: @escaping @Sendable () -> [PairedDevice] = { [] }
  ) {
    self.configuration = configuration
    self.parameters = parameters
    self.sessionSecurity = sessionSecurity
    // Session security is app-layer frame sealing (LanFrameSecurity); dial
    // parameters stay plain unless a caller injects its own.
    self.clientParametersForDevice = clientParametersForDevice
    self.bundleDirectory = bundleDirectory
    self.nonceStore = nonceStore
    self.localRepoId = localRepoId
    self.storedLocalVaultId = (localVaultId?.isEmpty == false) ? localVaultId : nil
    self.vaultRoot = vaultRoot
    self.localDeviceId = localDeviceId
    self.headProvider = headProvider
    self.bundleProvider = bundleProvider
    self.pairedPeerProvider = pairedPeerProvider
    self.passiveLocalChangePreflight = passiveLocalChangePreflight
    self.writeLock = writeLock
    self.passiveBundleHandler = passiveBundleHandler
    self.unpairNoticeHandler = unpairNoticeHandler
    self.signingPrivateKeyProvider = signingPrivateKeyProvider
    self.keyAgreementPrivateKeyProvider = keyAgreementPrivateKeyProvider
    self.tagKeyGenerationProvider = tagKeyGenerationProvider
    self.rotationHintPeersProvider = rotationHintPeersProvider
  }

  // MARK: - Lifecycle

  /// Resume-once guard for the start continuation. A reference type (not a captured local var)
  /// so the @Sendable stateUpdateHandler can hold it. The flag is claimed under a lock, so a
  /// completion and a timeout cannot both resume the continuation.
  private final class ResumeOnceGuard: Sendable {
    private let resumed = Mutex(false)
    func tryResume(_ body: () -> Void) {
      let shouldRun = resumed.withLock { resumed -> Bool in
        if resumed { return false }
        resumed = true
        return true
      }
      if shouldRun { body() }
    }
  }

  /// Start the passive listener. Returns the bound port (useful when
  /// `configuration.port == 0`, i.e. an OS-assigned ephemeral port, which the
  /// discovery layer then advertises over Bonjour).
  @discardableResult
  public func startListener() async throws -> UInt16 {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, Error>) in
      queue.async { [self] in
        // Resume-once guard LOCAL to this call. The previous instance-property flag
        // (self.listenerResumed) was bypassed when `self` deallocated — `self?.flag != true`
        // is true when self is nil — and a leaked listener (its stateUpdateHandler strongly
        // captured `listener`) kept firing state changes after dealloc, resuming the already
        // resumed continuation a second time → CheckedContinuation trap (EXC_BREAKPOINT). A
        // per-call guard captured by the handler is correct regardless of self's lifetime. The
        // flag is claimed under a lock, so two state callbacks cannot both resume.
        let resumeGuard = ResumeOnceGuard()
        if let port = self.boundPort {
          resumeGuard.tryResume { continuation.resume(returning: port) }
          return
        }
        // Clear any received-bundle files left over from past syncs (each is
        // deleted right after import, but a crash mid-import — or an older build
        // that didn't clean up — can leave orphans). No receive is in flight at
        // (re)start, so this is safe.
        self.pruneReceivedBundles()
        do {
          let listenerParams = self.makeListenerParameters()
          let listener: NWListener
          if self.configuration.port == 0 {
            listener = try NWListener(using: listenerParams)
          } else {
            guard let listenerPort = NWEndpoint.Port(rawValue: self.configuration.port) else {
              throw SyncProtocolError.unavailable
            }
            listener = try NWListener(using: listenerParams, on: listenerPort)
          }
          self.listener = listener
          listener.newConnectionHandler = { [weak self = self] nwConnection in
            self?.acceptInbound(nwConnection)
          }
          // [weak listener] breaks the listener ↔ stateUpdateHandler retain cycle so a
          // replaced/stopped listener actually deallocates and stops firing stale events.
          listener.stateUpdateHandler = { [weak self = self, weak listener] state in
            // Resume the start continuation at most once (resumeGuard); the listener can emit
            // further state changes (e.g. .failed/.cancelled on teardown). Every state is
            // surfaced as an event so the LAN Sync panel can explain why a device is or isn't
            // discoverable.
            switch state {
            case .setup:
              self?.eventSink?(.progress, nil, "LAN listener starting…")
            case .waiting(let error) where isLocalNetworkDenied(error):
              self?.eventSink?(.localNetworkDenied, nil, nil)
            case .waiting(let error):
              // .waiting is almost always Local Network permission not yet granted
              // (or no usable Wi-Fi). Without this event an empty peer list looks
              // like a bug rather than a permission/network state.
              self?.eventSink?(.progress, nil, "LAN listener waiting: \(error.localizedDescription). This usually means Local Network permission is off (Settings ▸ Privacy & Security ▸ Local Network ▸ Poutine) or there is no usable Wi‑Fi.")
            case .ready:
              let port = listener?.port?.rawValue ?? self?.configuration.port ?? 0
              self?.boundPort = port
              resumeGuard.tryResume { continuation.resume(returning: port) }
              self?.eventSink?(.started, nil, "LAN sync listener ready on port \(port).")
            case .failed(let error):
              self?.eventSink?(.error(SyncErrorDescription.errorClass(error)), nil, "LAN listener failed: \((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)")
              resumeGuard.tryResume { continuation.resume(throwing: error) }
            case .cancelled:
              self?.eventSink?(.progress, nil, "LAN listener cancelled.")
            @unknown default:
              break
            }
          }
          listener.start(queue: self.queue)
        } catch {
          resumeGuard.tryResume { continuation.resume(throwing: error) }
        }
      }
    }
  }

  public func stop() {
    queue.async {
      let (listener, outbound, inbound, waiters) = self.state.withLock { state -> (NWListener?, [LanPeerConnection], [LanPeerConnection], [CheckedContinuation<Void, Never>]) in
        let listener = state.listener
        state.listener = nil
        state.boundPort = nil
        let outbound = Array(state.activeConnections.values)
        state.activeConnections.removeAll()
        let inbound = state.inboundConnections
        state.inboundConnections.removeAll()
        var waiters: [CheckedContinuation<Void, Never>] = []
        for key in Array(state.ownSyncWaiters.keys) {
          if let removed = state.ownSyncWaiters.removeValue(forKey: key) {
            waiters.append(contentsOf: removed.values)
          }
        }
        return (listener, outbound, inbound, waiters)
      }
      listener?.cancel()
      for connection in outbound { connection.close() }
      for connection in inbound { connection.close() }
      for waiter in waiters { waiter.resume() }
    }
  }

  /// Advertise this device over Bonjour on the listener's bound port. Must be
  /// called after `startListener()`. The discovery layer's browser on peer
  /// devices will see this advertisement's TXT record.
  public func advertiseBonjour(deviceName: String, pairing: BluetoothPairingIdentity? = nil) {
    queue.async {
      guard let listener = self.listener else {
        // Silent here would leave the device un-discoverable with no explanation
        // (the "Not currently discoverable" symptom). Surface it as an error.
        self.eventSink?(pairing == nil ? .error(.other) : .advertiseFailed, nil, "Cannot advertise over Bonjour: the LAN listener is not started yet. Start the transport before showing a pairing code.")
        return
      }
      self.advertisedDeviceName = deviceName
      let advertisedPairing = self.advertisedPairingOnQueue(pairing, deviceName: deviceName)
      let entries: [String: String]
      do {
        entries = try self.advertisementTxtRecordOnQueue(pairing: advertisedPairing)
      } catch {
        self.eventSink?(pairing == nil ? .error(.other) : .advertiseFailed, nil, "Cannot advertise over Bonjour: this device's sync keys are unavailable (\(error.localizedDescription)).")
        return
      }
      let instanceName = LanTcpSyncTransport.bonjourInstanceName(tag: entries["tag"] ?? "", scope: self.configuration.bonjourInstanceScope)
      let txt = LanDiscovery.encodeTxt(entries)
      let service = NWListener.Service(
        name: instanceName,
        type: LanDiscovery.serviceType,
        domain: nil,
        txtRecord: txt
      )
      // Re-publishing a CHANGED TXT (e.g. toggling a pairing code on/off) by simply
      // reassigning `listener.service` on a running listener often does NOT re-announce
      // the record over mDNS — browsing peers keep seeing the stale TXT (the "pairing code
      // shown but the other device never sees it" symptom). Force a withdraw + re-announce
      // by clearing the service first, then setting the new one on the next runloop. When
      // there was no prior service (initial advertise) this is just a tiny delay.
      let generation = self.state.withLock { state -> Int in
        state.advertiseGeneration += 1
        return state.advertiseGeneration
      }
      self.scheduleTagRotation(generation: generation)
      // A rotated tag is a new instance name: publishing it replaces the old registration,
      // and browsing peers see the new instance appear (no withdraw gap to wait out).
      if let current = listener.service, current.name != instanceName {
        listener.service = service
      } else if listener.service != nil {
        listener.service = nil
        self.queue.asyncAfter(deadline: .now() + 0.25) {
          // Bail if a newer advertiseBonjour superseded us in the meantime — otherwise this
          // stale block could resurrect a just-dismissed pairing code (or clobber a newer
          // service). The listener-identity check alone wouldn't catch that (same listener).
          guard self.state.withLock({ $0.listener === listener && $0.advertiseGeneration == generation }) else { return }
          listener.service = service
        }
      } else {
        listener.service = service
      }
      let portText = self.boundPort.map(String.init) ?? "pending"
      self.eventSink?(advertisedPairing != nil ? .pairingProgress : .progress, nil,
                      "Advertising \(LanDiscovery.serviceType) as \(instanceName) on port \(portText)\(advertisedPairing != nil ? " with a pairing code" : "").")
    }
  }

  /// The TXT record a plain `advertiseBonjour(deviceName:)` publishes right now
  /// (including the live pairing identity, if any).
  // periphery:ignore - read only by tests
  func advertisementTxtRecord(deviceName: String, at date: Date = Date()) throws -> [String: String] {
    try advertisementTxtRecordOnQueue(pairing: advertisedPairingOnQueue(nil, deviceName: deviceName), at: date)
  }

  /// A re-advertise for another reason (device name, tag rotation) keeps a live pairing
  /// code: dropping it made the other device see "pairing no" mid-pairing. Only the code's
  /// locator is advertised; the identity goes out sealed in the offer.
  private func advertisedPairingOnQueue(_ requested: BluetoothPairingIdentity?, deviceName: String) -> BluetoothPairingIdentity? {
    guard var identity = requested ?? state.withLock({ $0.activePairingSession })?.identity else { return nil }
    if !deviceName.isEmpty { identity.deviceName = deviceName }
    return identity
  }

  private func advertisementTxtRecordOnQueue(pairing: BluetoothPairingIdentity?, at date: Date = Date()) throws -> [String: String] {
    let agreement = try keyAgreementPrivateKeyProvider()
    let key = LanDiscoveryTag.ownKey(agreementPrivateKey: agreement, generation: try tagKeyGenerationProvider())
    let hints = rotationHintPeersProvider().compactMap { peer -> Data? in
      guard peer.id != localDeviceId, let peerKey = peer.keyAgreementPublicKey,
            let hintKey = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.advertisement_txt_record_on_queue_30628", { try LanDiscoveryTag.rotationHintKey(agreementPrivateKey: agreement, peerAgreementPublicKey: peerKey, from: localDeviceId, to: peer.id) })
      else { return nil }
      return LanDiscoveryTag.rotationHint(key: hintKey, vaultId: localVaultId, at: date)
    }
    return LanDiscovery.makeTxtRecord(
      tag: LanDiscoveryTag.tag(key: key, vaultId: localVaultId, at: date),
      pairingLocator: pairing?.pairingCode.flatMap { PairingLocator.token(code: $0) },
      rotationHints: LanDiscoveryTag.encodeRotationHints(hints)
    )
  }

  /// Publish the advertisement again now, under the trust store's current tag key and rotation
  /// hints: after a revoke or forget rotated the key, so the revoked peer stops recognising this
  /// device at once rather than at the next epoch. A no-op until the device advertises.
  public func republishAdvertisement() {
    queue.async {
      let name = self.state.withLock { state -> String? in
        state.advertisementRepublishes += 1
        guard state.listener?.service != nil else { return nil }
        return state.advertisedDeviceName
      }
      guard let name else { return }
      self.advertiseBonjour(deviceName: name)
    }
  }

  /// Re-advertise just after the next tag epoch begins, unless a newer advertise (or a stop)
  /// superseded this one.
  private func scheduleTagRotation(generation: Int) {
    let delay = LanDiscoveryTag.nextRotation(after: Date()).timeIntervalSinceNow + 1
    queue.asyncAfter(deadline: .now() + max(1, delay)) { [weak self] in
      guard let self else { return }
      let name = self.state.withLock { state -> String? in
        guard state.advertiseGeneration == generation, state.listener?.service != nil else { return nil }
        return state.advertisedDeviceName
      }
      guard let name else { return }
      self.advertiseBonjour(deviceName: name)
    }
  }

  /// Bonjour instance name for one tag: it rotates with the tag (a stable name would be a
  /// tracking identifier of its own) and differs per mounted vault (`scope`).
  public static func bonjourInstanceName(tag: String, scope: String? = nil) -> String {
    let key = scope.map { "\(tag)\u{1F}\($0)" } ?? tag
    let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    return "ptn-\(digest.prefix(16))"
  }

  /// Turn this device's Ollama sharing on (a forwarder to the local Ollama) or off (nil).
  /// Paired peers learn the state from the next signed heads exchange.
  public func setOllamaForwarder(_ forwarder: LanOllamaForwarding?) {
    ollamaForwarder = forwarder
  }

  private var sharesOllama: Bool { ollamaForwarder != nil }

  /// Where incoming LAN bundles stage: `<repo>/.poutine/sync/incoming-lan-bundles`.
  /// Shared so iOS and macOS use an identical path.
  public static func incomingBundleDirectory(repoPath: URL) -> URL {
    syncDirectory(repoPath: repoPath).appendingPathComponent("incoming-lan-bundles", isDirectory: true)
  }

  /// The LAN transport's replay-nonce store for the vault at `repoPath`:
  /// `<repo>/.poutine/sync/lan-nonces.json`, beside the incoming bundles. Every construction
  /// that has a vault injects this one (the Bluetooth transport gets its store the same way).
  public static func nonceStore(repoPath: URL) -> SyncNonceStore {
    SyncNonceStore(fileURL: syncDirectory(repoPath: repoPath).appendingPathComponent("lan-nonces.json"))
  }

  private static func syncDirectory(repoPath: URL) -> URL {
    repoPath
      .appendingPathComponent(".poutine", isDirectory: true)
      .appendingPathComponent("sync", isDirectory: true)
  }

  /// How long a resolved endpoint stays "current" without the browser re-confirming it.
  /// A backstop for missed removals; the browser normally prunes departed peers promptly
  /// (see `removeEndpoint`). Generous because the background-sync caller re-queries fresh.
  private static let resolvedPeerTTL: TimeInterval = 5 * 60

  /// Register (or update) a peer's resolved network endpoint. Called by the
  /// Bonjour discovery layer when it resolves a paired device's address.
  public func setEndpoint(_ endpoint: NWEndpoint, for deviceId: String) {
    let now = Date()
    let dropped: LanPeerConnection? = state.withLock { state in
      let moved = state.peerEndpoints[deviceId].map { String(describing: $0) } != String(describing: endpoint)
      state.peerEndpoints[deviceId] = endpoint
      state.peerEndpointSeenAt[deviceId] = now
      // A sync's dial still aimed at the old endpoint is abandoned for the new one, as the
      // connection manager's is: `connection(to:)` dials the new endpoint at once, not after
      // the dial's timeout (a device back within seconds, on a new port).
      return moved ? state.syncDials.removeValue(forKey: deviceId) : nil
    }
    dropped?.close()
  }

  /// Drop a peer's endpoint when the browser reports it left the network, so
  /// `resolvedPeerIds()` doesn't keep treating a departed peer as reachable.
  /// Whether an endpoint is stored under `key` (a device id, or a `PairingLocator.endpointKey`).
  public func hasEndpoint(forKey key: String) -> Bool { state.withLock { $0.peerEndpoints[key] != nil } }

  public func removeEndpoint(for deviceId: String) {
    state.withLock { state in
      state.peerEndpoints.removeValue(forKey: deviceId)
      state.peerEndpointSeenAt.removeValue(forKey: deviceId)
    }
  }

  /// Device ids the discovery browser has resolved a network endpoint for AND seen within
  /// the TTL — i.e. peers currently present on the LAN. Used to skip unreachable peers in
  /// background sync. Previously this never pruned, so the filter admitted every peer ever
  /// seen since launch (a no-op); removals + the TTL fix that.
  public func resolvedPeerIds() -> Set<String> {
    state.withLock { state in
      let cutoff = Date().addingTimeInterval(-Self.resolvedPeerTTL)
      return Set(state.peerEndpoints.keys.filter { (state.peerEndpointSeenAt[$0] ?? .distantPast) >= cutoff })
    }
  }

  public func setEndpoint(host: String, port: UInt16, for deviceId: String) {
    guard let endpointPort = NWEndpoint.Port(rawValue: port) else { return }
    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: endpointPort)
    setEndpoint(endpoint, for: deviceId)
  }

  /// Test/diagnostics: number of self-opened outbound sync connections currently
  /// cached. Stays 0 when syncs reuse the connection manager's leased socket.
  public var activeOutboundConnectionCount: Int { state.withLock { $0.activeConnections.count } }

  public func cancelSession(deviceId: String) {
    let connection = state.withLock { $0.activeConnections.removeValue(forKey: deviceId) }
    connection?.close()
  }

  // MARK: - SyncTransport (active / client)

  public func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    // exchangeHeads opens the session; if a cached connection went stale since
    // the last sync (e.g. the peer closed it — surfaces as "Socket is not
    // connected"/timeout), drop it and reconnect once before giving up.
    do {
      return try await exchangeHeadsOnce(localHeads, with: device)
    } catch {
      guard LanTcpSyncTransport.isRetriableConnectionError(error) else { throw error }
      dropConnection(device.id)
      return try await exchangeHeadsOnce(localHeads, with: device)
    }
  }

  /// Connection-teardown errors that justify dropping the (possibly stale)
  /// cached connection and reconnecting: our own not-connected/timeout, or any
  /// Network/POSIX socket error (ENOTCONN, ECONNRESET, EPIPE, …). Protocol-level
  /// errors (bad signature, replay, repo mismatch) are NOT retried.
  static func isRetriableConnectionError(_ error: Error) -> Bool {
    if let protocolError = error as? SyncProtocolError { return protocolError == .notConnected || protocolError == .timedOut }
    if error is NWError { return true }
    return (error as NSError).domain == NSPOSIXErrorDomain
  }

  private func exchangeHeadsOnce(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    let connection = try await connection(to: device)
    // Emit peerConnected at the START of every active sync session, not only on a
    // fresh socket open — otherwise a reused cached connection skips it and this
    // (initiator) side's "Connected" indicator goes stale while the passive side,
    // which re-emits on each incoming heads, stays "Connected". Emitting here keeps
    // both sides symmetric (both fire once per session).
    eventSink?(.peerConnected(inbound: false), device.id, nil) // we dialed → outbound
    // The generation read before the heads seal theirs (it can only be the same or older).
    let sentGeneration = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.exchange_heads_once_38735", { try tagKeyGenerationProvider() })
    try await connection.send(.heads(try signedHeadsExchange(localHeads, for: device)))
    while true {
      let envelope = try await connection.next(timeout: configuration.requestTimeoutSeconds)
      switch envelope {
      case .heads(let remote):
        let decision = try validateRemoteHeads(remote, from: device, localHeads: localHeads)
        recordAuthenticatedPeerDetails(remote, knownAs: device)
        // The peer answered only after it validated our heads and pinned the tag key they sealed.
        if let sentGeneration, device.keyAgreementPublicKey != nil { onTagKeyDelivered?(device.id, sentGeneration) }
        onPeerOllama?(device.id, remote.sharesOllama)
        if case .adopt(let vaultId) = decision {
          // New device joining the peer's vault: restamp, then let the
          // coordinator commit it and re-exchange heads under the adopted id.
          try adoptVaultId(vaultId, joining: device)
          throw SyncProtocolError.vaultAdopted
        }
        return remote
      case .syncResult(let result) where result.status == .error:
        // Validate before honoring: an unsigned/forged .error on a plaintext wire
        // would otherwise let an on-path attacker abort the sync at will (DoS).
        let signingPublicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)
        try result.validateSignature(publicKey: signingPublicKey)
        try recordNonce(result.nonce)
        dropConnection(device.id)
        throw SyncProtocolError.remoteFailure(result, fallback: "remote heads exchange failed")
      default:
        continue
      }
    }
  }

  public var maxBundleBytes: Int { configuration.maxBundleBytes }
  public func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    let connection = try await connection(to: device)
    let request = try SyncBundleRequest.signed(plan, from: localDeviceId, to: device.id, with: signingPrivateKeyProvider())
    try await connection.send(.bundleRequest(request))
    guard let agreementPublicKey = device.keyAgreementPublicKey else { throw SyncProtocolError.invalidEnvelope }
    let signingPublicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)

    var manifest: BundleManifest?
    var chunks: [BundleChunk] = []
    var receivedBytes = 0
    while true {
      let envelope = try await connection.next(timeout: configuration.requestTimeoutSeconds)
      switch envelope {
      case .bundleManifest(let received):
        // Only one manifest per bundle exchange. A second manifest would reset `chunks`
        // (and the chunkCount cap), letting a peer restart the bounded-accumulation budget
        // arbitrarily many times within one session. This loop returns at `.bundleDone`, so
        // a fresh manifest is never legitimate here.
        guard manifest == nil else { throw SyncProtocolError.invalidEnvelope }
        try validateInboundManifest(received, matches: plan, from: device, signingPublicKey: signingPublicKey)
        manifest = received
        chunks = []
      case .bundleChunk(let chunk):
        guard let manifest else { throw SyncProtocolError.invalidEnvelope }
        try faultInjector?.check(.receivedBundleChunk)
        try Self.acceptChunk(chunk, manifest: manifest, into: &chunks, receivedBytes: &receivedBytes)
      case .bundleDone(let done):
        guard let manifest, try done.verifiedBody(from: device, to: localDeviceId, nonceStore: nonceStore).ends(manifest) else {
          throw SyncProtocolError.invalidEnvelope
        }
        let ciphertext = try BundleReassembler.reassemble(manifest: manifest, chunks: chunks)
        let plaintext = try SyncBundleSecurity.decrypt(
          ciphertext: ciphertext,
          manifest: manifest,
          agreementPrivateKey: keyAgreementPrivateKeyProvider(),
          peerAgreementPublicKeyData: agreementPublicKey,
          repoId: localRepoId,
          localDeviceId: localDeviceId
        )
        let url = try writeReceivedBundle(plaintext, bundleId: manifest.bundleId)
        return url
      case .bundleRefusal(let refusal):
        // The peer's signed answer to this request: its reason, and the connection stays.
        guard manifest == nil else { throw SyncProtocolError.invalidEnvelope }
        throw try SyncBundleRequests.refused(refusal, answering: request, from: device, to: localDeviceId, nonceStore: nonceStore)
      case .syncResult(let result) where result.status == .error:
        try result.validateSignature(publicKey: signingPublicKey)
        try recordNonce(result.nonce)
        dropConnection(device.id)
        throw SyncProtocolError.remoteFailure(result, fallback: "remote bundle send failed")
      default:
        continue
      }
    }
  }

  public func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {
    let connection = try await connection(to: device)
    guard let agreementPublicKey = device.keyAgreementPublicKey else { throw SyncProtocolError.invalidEnvelope }
    let plaintext = try Data(contentsOf: bundleURL, options: [.mappedIfSafe])
    guard plaintext.count <= configuration.maxBundleBytes else {
      throw SyncProtocolError.insecureManifest("bundle exceeds configured size limit")
    }
    let encrypted = try SyncBundleSecurity.encrypt(
      plaintext,
      agreementPrivateKey: keyAgreementPrivateKeyProvider(),
      peerAgreementPublicKeyData: agreementPublicKey,
      repoId: localRepoId,
      fromDeviceId: localDeviceId,
      toDeviceId: device.id,
      plan: plan
    )
    let transfer = try signedTransfer(encrypted, plan: plan, to: device)
    do {
      try await streamBundle(transfer, to: device, over: connection)
    } catch let streamError {
      // The peer may refuse the push as soon as it reads the manifest (a
      // read-only member, or a declined history: 32h) and close while our
      // chunks are still in flight: the remaining sends then fail with a broken
      // pipe / not-connected. Its signed refusal already arrived ahead of the
      // close, so surface THAT, not the transport error it caused.
      do {
        try await awaitSyncResult(from: device, over: connection, timeout: Self.refusalGraceSeconds, pushed: transfer.manifest, expectComplete: false)
      } catch let peerFailed as SyncProtocolError where peerFailed.isPeerResult {
        throw peerFailed
      } catch let refused as SyncBundleRefused {
        throw refused
      } catch {}
      throw streamError
    }
    try await awaitSyncResult(from: device, over: connection, timeout: configuration.requestTimeoutSeconds, pushed: transfer.manifest, expectComplete: true)
  }

  /// How long a failed push waits for the peer's already-sent refusal.
  private static let refusalGraceSeconds: TimeInterval = 2

  /// Waits for the peer's signed `syncResult` for a pushed bundle: returns on
  /// `.complete` (for `pushed`, the manifest just sent, when `expectComplete`),
  /// throws `remoteSyncFailed` with the peer's message otherwise. A `.complete`
  /// that does not name that manifest is not a delivery. The peer's signed
  /// refusal of `pushed` at its manifest throws its reason (32h).
  private func awaitSyncResult(from device: PairedDevice, over connection: SyncWireConnection, timeout: TimeInterval, pushed: BundleManifest, expectComplete: Bool) async throws {
    let signingPublicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)
    while true {
      let envelope = try await connection.next(timeout: timeout)
      if case .bundleRefusal(let refusal) = envelope {
        throw try SyncBundleRequests.refused(refusal, answering: pushed, from: device, to: localDeviceId, nonceStore: nonceStore)
      }
      if case .syncResult(let result) = envelope {
        try result.validateSignature(publicKey: signingPublicKey)
        // Record the nonce so a captured signed result can't be replayed within
        // the freshness window to spoof a completion or abort a later sync.
        try recordNonce(result.nonce)
        switch result.status {
        case .complete:
          if expectComplete {
            try result.validateBundleContext(manifest: pushed)
          }
          return
        case .conflict:
          throw SyncProtocolError.remoteSyncFailed(result.message ?? "remote reported conflicts")
        default:
          throw SyncProtocolError.remoteFailure(result, fallback: "remote sync failed")
        }
      }
    }
  }

  // MARK: - LAN Ollama relay (decision 8)

  /// Ask a paired device's local Ollama for `method path` over a fresh connection of its
  /// own, sealed under the pair's frame keys (never a plain-HTTP Ollama port). The reply is
  /// the serving device's status (a refusal while it does not share Ollama) and its body as
  /// it arrives. Cancelling the calling task, or ending the body's iteration early, sends
  /// the serving side a cancel, which stops its local request, and hangs up.
  public func ollamaRequest(method: String, path: String, body: Data, to device: PairedDevice) async throws -> LanOllamaReply {
    guard sessionSecurity != nil else { throw LanOllamaRelayError.unencryptedSession }
    guard body.count <= LanOllamaRelayPolicy.maxRequestBodyBytes else { throw LanOllamaRelayError.bodyTooLarge }
    guard let endpoint = state.withLock({ $0.peerEndpoints[device.id] }) else { throw SyncProtocolError.notConnected }
    let connection = try await openConnection(to: endpoint, parameters: clientParametersForDevice?(device) ?? parameters, device: device, cached: false)
    let request = LanOllamaRequest(method: method, path: path, bodyLength: body.count)
    let response: LanOllamaResponse
    do {
      response = try await withTaskCancellationHandler {
        try await connection.send(.ollamaRequest(request))
        try await sendOllamaBody(body, requestId: request.requestId, over: connection)
        guard case .ollamaResponse(let response) = try await connection.next(timeout: LanOllamaRelayPolicy.responseTimeoutSeconds),
              response.requestId == request.requestId else {
          throw SyncProtocolError.invalidEnvelope
        }
        try Task.checkCancellation()
        return response
      } onCancel: {
        Self.cancelOllamaRequest(request.requestId, on: connection)
      }
    } catch {
      connection.close()
      throw error
    }
    return LanOllamaReply(status: response.status, body: ollamaReplyBody(requestId: request.requestId, over: connection))
  }

  /// The reply body's frames as they arrive, checked by `LanOllamaBodySequencer`; the
  /// connection closes after the final one, or with a cancel when the consumer stops early.
  private func ollamaReplyBody(requestId: String, over connection: LanPeerConnection) -> AsyncThrowingStream<Data, Error> {
    AsyncThrowingStream { continuation in
      let reader = Task {
        var sequencer = LanOllamaBodySequencer(requestId: requestId, limit: LanOllamaRelayPolicy.maxResponseBodyBytes)
        do {
          while !sequencer.finished {
            guard case .ollamaBody(let chunk) = try await connection.next(timeout: LanOllamaRelayPolicy.responseTimeoutSeconds) else {
              throw LanOllamaRelayError.malformedBody
            }
            let payload = try sequencer.accept(chunk)
            if !payload.isEmpty { continuation.yield(payload) }
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
        connection.close()
      }
      continuation.onTermination = { termination in
        guard case .cancelled = termination else { return }
        reader.cancel()
        Self.cancelOllamaRequest(requestId, on: connection)
      }
    }
  }

  /// The requester stopped reading: tell the serving side (it stops its local request) and hang up.
  private static func cancelOllamaRequest(_ requestId: String, on connection: LanPeerConnection) {
    Task<Void, Never> {
      _ = await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.cancel_ollama_request_50727", { try await connection.send(.ollamaCancel(requestId: requestId)) })
      connection.close()
    }
  }

  /// Serving side: only on a sealed session, whose frame keys name the requester; only for a
  /// paired peer and a fresh nonce. The reply comes from `LanOllamaRelayPolicy.reply` and
  /// streams as the local Ollama produces it; the requester's cancel (or hang-up) stops it.
  private func serveOllamaRequest(_ request: LanOllamaRequest, on connection: LanPeerConnection) async throws {
    guard sessionSecurity != nil, let requester = connection.frameCipher?.peerId else { throw LanOllamaRelayError.unencryptedSession }
    guard try await pairedPeerProvider?(requester) != nil else { throw SyncProtocolError.invalidEnvelope }
    guard request.nonce.count >= BluetoothSyncSecurityPolicy.minimumNonceBytes else { throw SyncProtocolError.unsignedManifest }
    try recordNonce(request.nonce)
    var assembler = try LanOllamaBodyAssembler(requestId: request.requestId, expectedLength: request.bodyLength, limit: LanOllamaRelayPolicy.maxRequestBodyBytes)
    let body = try await receiveOllamaBody(&assembler, over: connection)
    let forwarder = ollamaForwarder
    let chunkSize = configuration.chunkSize
    let serving = Task {
      let reply = await LanOllamaRelayPolicy.reply(to: request, body: body, forwarder: forwarder)
      try await connection.send(.ollamaResponse(LanOllamaResponse(requestId: request.requestId, status: reply.status)))
      try await Self.streamOllamaBody(reply.body, requestId: request.requestId, chunkSize: chunkSize, over: connection)
    }
    // Nothing else may arrive on this connection while the reply streams: a cancel frame,
    // any other frame or the requester hanging up all stop the local request.
    let watcher = Task {
      while !Task.isCancelled {
        do {
          _ = try await connection.next(timeout: LanOllamaRelayPolicy.responseTimeoutSeconds)
          break
        } catch SyncProtocolError.timedOut {
          continue
        } catch {
          break
        }
      }
      serving.cancel()
    }
    defer { watcher.cancel() }
    try await serving.value
  }

  /// Sends `body` as it arrives, cut into `chunkSize` frames, then a final frame. A reply that
  /// outgrows `maxResponseBodyBytes`, or a local stream that breaks, ends with an Ollama-style
  /// error line instead (the status already went out).
  private static func streamOllamaBody(_ body: AsyncThrowingStream<Data, Error>, requestId: String, chunkSize: Int,
                                       over connection: SyncWireConnection) async throws {
    var index = 0
    var sent = 0
    var tail = Data()
    do {
      for try await piece in body {
        guard sent + piece.count + LanOllamaRelayPolicy.tooLargeLine.count <= LanOllamaRelayPolicy.maxResponseBodyBytes else {
          tail = LanOllamaRelayPolicy.tooLargeLine
          break
        }
        for chunk in LanOllamaRelayPolicy.chunks(of: piece, requestId: requestId, chunkSize: chunkSize, firstIndex: index, final: false) {
          try await connection.send(.ollamaBody(chunk))
          index += 1
        }
        sent += piece.count
      }
    } catch {
      tail = LanOllamaRelayPolicy.errorBody("The Ollama reply broke off on this device.") + Data("\n".utf8)
    }
    try Task.checkCancellation()
    for chunk in LanOllamaRelayPolicy.chunks(of: tail, requestId: requestId, chunkSize: chunkSize, firstIndex: index) {
      try await connection.send(.ollamaBody(chunk))
    }
  }

  private func sendOllamaBody(_ body: Data, requestId: String, over connection: SyncWireConnection) async throws {
    for chunk in LanOllamaRelayPolicy.chunks(of: body, requestId: requestId, chunkSize: configuration.chunkSize) {
      try await connection.send(.ollamaBody(chunk))
    }
  }

  private func receiveOllamaBody(_ assembler: inout LanOllamaBodyAssembler, over connection: SyncWireConnection) async throws -> Data {
    while true {
      guard case .ollamaBody(let chunk) = try await connection.next(timeout: configuration.requestTimeoutSeconds) else {
        throw LanOllamaRelayError.malformedBody
      }
      if let body = try assembler.append(chunk) { return body }
    }
  }

  public func sendUnpairNotice(to device: PairedDevice, reason: String = "revoked") async throws {
    let connection = try await connection(to: device)
    let notice = try BluetoothUnpairNotice(fromDeviceId: localDeviceId, toDeviceId: device.id, reason: reason)
      .signed(with: signingPrivateKeyProvider())
    try await connection.send(.unpairNotice(notice))
  }

  private func signedTransfer(_ encrypted: EncryptedBundlePayload, plan: SyncBundlePlan, to device: PairedDevice) throws -> SignedBundleTransfer {
    try SyncBundleSecurity.makeSignedTransfer(
      bundleData: encrypted.ciphertext,
      chunkSize: configuration.chunkSize,
      plan: plan,
      repoId: localRepoId,
      fromDeviceId: localDeviceId,
      toDevice: device,
      encryptionNonce: encrypted.nonce,
      signingPrivateKey: signingPrivateKeyProvider()
    )
  }

  private func streamBundle(_ transfer: SignedBundleTransfer, to device: PairedDevice, over connection: SyncWireConnection) async throws {
    let manifest = transfer.manifest
    try await connection.send(.bundleManifest(manifest))
    for (index, chunk) in transfer.chunks.enumerated() {
      try await connection.send(.bundleChunk(chunk))
      if let faultInjector {
        do {
          try faultInjector.check(.midBundleChunk(index))
        } catch {
          // Simulated sender crash: the socket just goes away mid-bundle.
          dropConnection(device.id)
          throw error
        }
      }
    }
    try await connection.send(.bundleDone(.signed(SyncBundleDoneBody(manifest: manifest), from: localDeviceId, to: device.id, with: signingPrivateKeyProvider())))
  }

  // MARK: - Passive / server

  private func acceptInbound(_ nwConnection: NWConnection) {
    // The listener calls this on `queue`. Admission takes the state lock and does not
    // call `queue.sync` (that would deadlock against this queue).
    dispatchPrecondition(condition: .onQueue(queue))
    let host = LanPreAuthLimiter.host(of: nwConnection.endpoint)
    if state.withLock({ $0.inboundConnections.count >= Self.maxInboundConnections }) {
      // Too many inbound connections already held — refuse rather than let an
      // anonymous peer (reachable over AWDL) exhaust sockets/memory.
      nwConnection.cancel()
      eventSink?(.progress, nil, "Refused an inbound LAN connection: too many already open.")
      return
    }
    let connection = LanPeerConnection(connection: nwConnection, maxFrameBytes: maxWireFrameBytes, queue: queue)
    connection.waitClock = configuration.waitClock
    connection.frameCipher = makeFrameCipher(peerId: nil)
    // SC6: one remote address holds at most a few unauthenticated connections.
    // Re-check the global cap: a stop or another admit can land between the two locks.
    let perHost = state.withLock { state -> Bool in
      guard state.inboundConnections.count < Self.maxInboundConnections else { return false }
      guard state.preAuthLimiter.acquire(ObjectIdentifier(connection), host: host) else { return false }
      state.inboundConnections.append(connection)
      return true
    }
    guard perHost else {
      let full = state.withLock { $0.inboundConnections.count >= Self.maxInboundConnections }
      nwConnection.cancel()
      eventSink?(.progress, nil, full
        ? "Refused an inbound LAN connection: too many already open."
        : "Refused an inbound LAN connection: too many unauthenticated connections from one address.")
      return
    }
    Task { [weak self] in
      guard let self else { return }
      do {
        try await connection.start()
        try await self.runPassiveSession(connection)
      } catch {
        self.eventSink?(.error(SyncErrorDescription.errorClass(error)), nil, (error as? LocalizedError)?.errorDescription ?? error.localizedDescription)
      }
      connection.close()
      self.state.withLock { state in
        state.inboundConnections.removeAll { $0 === connection }
        state.preAuthLimiter.release(ObjectIdentifier(connection))
      }
    }
  }

  public func waitForPeerSyncToEnd(_ device: PairedDevice) async throws {
    try await SyncPeerActivity.waitForEnd { state.withLock { $0.peerActivity.hasEnded(device.id) } }
  }

  /// Tells every peer this device refused that the sync behind the refusal ended, once none of
  /// its syncs and no passive apply runs (`SyncPeerActivity.takeDue`). Best effort: a notice that
  /// does not arrive ends the peer's wait in `SyncProtocolError.peerSyncEndTimedOut`.
  private func sendDueSyncEndedNotices() {
    let due = state.withLock { $0.peerActivity.takeDue() }
    guard !due.isEmpty else { return }
    Task<Void, Never> { [self] in
      for notice in due {
        _ = await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_sync_ended", { try await sendSyncEnded(notice) })
      }
    }
  }

  func sendSyncEnded(_ owed: SyncPeerActivity.OwedNotice) async throws {
    let connection = try await connection(to: owed.peer)
    let ended = try SyncEnded.signed(SyncEndedBody(refusals: owed.refusals), from: localDeviceId, to: owed.peer.id, with: signingPrivateKeyProvider())
    try await connection.send(.syncEnded(ended))
  }

  /// A sync held by another process of this device (the Mac helper, the Electron main side) holds
  /// the vault lock: the notice waits for that process to release it, polled on the lock file
  /// (SYNC-3), for at most the time the peer waits.
  private func refusedBusy(_ peer: PairedDevice) async {
    state.withLock { $0.peerActivity.owe(peer) }
    if let vaultRoot, await SyncLockManager(repoPath: vaultRoot).isHeldByOtherProcess() {
      state.withLock { $0.peerActivity.otherProcessHoldsLock() }
      Task<Void, Never> { [self] in
        let started = Date()
        let lock = SyncLockManager(repoPath: vaultRoot)
        while await lock.isHeldByOtherProcess(), Date().timeIntervalSince(started) < SyncPeerActivity.maxWaitSeconds, !Task.isCancelled {
          try? await Task.sleep(nanoseconds: 100_000_000) // best-effort: a cancelled poll ends the pause
        }
        state.withLock { $0.peerActivity.otherProcessReleased() }
        sendDueSyncEndedNotices()
      }
      return
    }
    sendDueSyncEndedNotices()
  }

  /// This device refused a request of `peer` (its head moved, or a sync was running).
  private func refused(_ peer: PairedDevice) {
    state.withLock { $0.peerActivity.owe(peer) }
    sendDueSyncEndedNotices()
  }

  public func ownSyncStarted(with device: PairedDevice) {
    state.withLock { $0.peerActivity.beginOwnSync(device.id) }
  }

  public func ownSyncEnded(with device: PairedDevice) {
    let (syncBackDue, waiters) = state.withLock { state -> (Bool, [CheckedContinuation<Void, Never>]) in
      let due = state.peerActivity.endOwnSync(device.id)
      var waiters: [CheckedContinuation<Void, Never>] = []
      if !state.peerActivity.hasOwnSync(device.id), let removed = state.ownSyncWaiters.removeValue(forKey: device.id) {
        waiters.append(contentsOf: removed.values)
      }
      return (due, waiters)
    }
    for waiter in waiters { waiter.resume() }
    sendDueSyncEndedNotices()
    if syncBackDue { onSyncBackDue?(device.id) }
  }

  /// A push of the peer waits for this device's own sync with it to end, which it does soon
  /// (`SyncPeerActivity.Crossing.waitsForOwnSync`). Bounded below the time the peer waits for
  /// the answer: past it the push meets the busy sync lock and the peer reruns.
  private func waitForOwnSyncToEnd(_ peerId: String) async {
    let limit = configuration.requestTimeoutSeconds * 2 / 3
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let id = UUID()
      let resumeNow = state.withLock { state -> Bool in
        guard state.peerActivity.hasOwnSync(peerId) else { return true }
        state.ownSyncWaiters[peerId, default: [:]][id] = continuation
        return false
      }
      if resumeNow {
        continuation.resume()
        return
      }
      eventSink?(.progress, peerId, "A push waits for this device's own sync with \(peerId) to end.")
      configuration.waitClock.after(limit, on: queue, waitingFor: "own sync with \(peerId)", pending: { [self] in
        state.withLock { $0.ownSyncWaiters[peerId]?[id] != nil }
      }) { [self] in
        let waiter = state.withLock { $0.ownSyncWaiters[peerId]?.removeValue(forKey: id) }
        waiter?.resume()
      }
    }
  }

  /// Tells `peer` its sync crossed this device's, which goes on (`SyncPeerActivity.Crossing.peerYields`).
  private func sendPeerDrivesSync(to peer: PairedDevice, on connection: LanPeerConnection) async {
    let refusal = SyncResult(status: .error, message: SyncProtocolError.peerDrivesSync.errorDescription, errorClass: .transient, peerDrivesSync: true)
    if let signed = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_peer_drives_sync_61265", { try refusal.signed(with: signingPrivateKeyProvider(), fromDeviceId: localDeviceId, toDeviceId: peer.id) }) {
      _ = await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_peer_drives_sync_61378", { try await connection.send(.syncResult(signed)) })
    }
  }

  private func runPassiveSession(_ connection: LanPeerConnection) async throws {
    var sessionPeer: PairedDevice?
    var sessionPeerHeads: SyncHeadSummary?
    var manifest: BundleManifest?
    var chunks: [BundleChunk] = []
    var receivedBytes = 0
    // Register this inbound (peer-dialed) connection with the host's connection
    // manager once we know who the peer is, so the higher-id device tracks
    // reachability and can push headsChanged back over it. Deregistered on exit.
    var inboundRegisteredPeerId: String?
    func registerInboundOnce(_ peerId: String) {
      guard inboundRegisteredPeerId == nil else { return }
      inboundRegisteredPeerId = peerId
      onInboundConnection?(connection, peerId)
    }
    defer { if let id = inboundRegisteredPeerId { onInboundConnectionClosed?(connection, id) } }
    // The tag key generation our answering heads sealed for the peer. The dialer sends a bundle
    // request, a bundle or its next heads on this connection only after it validated those heads
    // and pinned the key, so the first such frame confirms delivery (`onTagKeyDelivered`), and
    // this side drops that peer's rotation hint too, without waiting to dial the peer itself.
    var sentTagKey: (peerId: String, generation: Int)?
    func confirmTagKeyDelivered() {
      guard let sent = sentTagKey else { return }
      sentTagKey = nil
      onTagKeyDelivered?(sent.peerId, sent.generation)
    }
    // Per-connection pairing state: the acceptance we signed, awaiting the
    // responder's completion on this same connection.
    var pendingPairingAcceptance: (signedAcceptance: BluetoothPairingAcceptance, peer: PairedDevice)?
    // Until the peer authenticates (valid signed heads/headsChanged, or a pairing
    // response), hold the connection on a short leash so an anonymous peer can't
    // park a socket open. A real peer's first frame arrives immediately.
    var authenticated = false
    // SC6: before it authenticates, the peer has one total deadline, so frames dripped in under
    // the per-frame wait cannot hold the slot. Authenticating frees its per-address slot.
    let preAuthStartedAt = configuration.waitClock.now()
    func markAuthenticated() {
      authenticated = true
      state.withLock { $0.preAuthLimiter.release(ObjectIdentifier(connection)) }
    }

    while true {
      let envelope: SyncEnvelope
      let idleTimeout = authenticated
        ? configuration.passiveIdleTimeoutSeconds
        : LanPreAuthLimiter.frameTimeout(startedAt: preAuthStartedAt, now: configuration.waitClock.now(), idle: Self.preAuthIdleTimeoutSeconds)
      if idleTimeout <= 0 { return }
      do {
        envelope = try await connection.next(timeout: idleTimeout)
      } catch {
        return // idle timeout or disconnect ends the passive session
      }
      switch envelope {
      case .heads(let remote):
        guard let peer = try await pairedPeerProvider?(remote.deviceId) else { throw SyncProtocolError.invalidEnvelope }
        var adopting = false
        do {
          let joinHeads = vaultRoot == nil ? nil : try await headProvider?.readLocalRefs()
          if case .adopt(let vaultId) = try validateRemoteHeads(remote, from: peer, localHeads: joinHeads) {
            adopting = true
            // New device joining the initiator's vault: restamp now; the
            // preflight below commits it before we answer with our heads.
            try adoptVaultId(vaultId, joining: peer)
          }
        } catch let refusal as SyncProtocolError where refusal == .vaultMismatch || refusal == .missingVaultId {
          // Tell the initiator WHY before closing, so its UI shows the clear
          // message instead of a session timeout.
          await sendSignedRefusal(refusal.errorDescription, to: peer, on: connection)
          throw refusal
        } catch SyncProtocolError.vaultJoinNeedsConsent(let name) {
          // J4-1: this device holds its own objects; its user decides (onVaultJoin fired).
          // The initiator is told that the choice is made here.
          await sendSignedRefusal(SyncProtocolError.peerVaultJoinNeedsConsent(localDeviceName.isEmpty ? localDeviceId : localDeviceName).errorDescription, to: peer, on: connection)
          throw SyncProtocolError.vaultJoinNeedsConsent(name)
        }
        if peer.id == sentTagKey?.peerId { confirmTagKeyDelivered() }
        recordAuthenticatedPeerDetails(remote, knownAs: peer)
        onPeerOllama?(peer.id, remote.sharesOllama)
        registerInboundOnce(peer.id)
        markAuthenticated()
        sessionPeer = peer
        sessionPeerHeads = remote
        eventSink?(.peerConnected(inbound: true), peer.id, nil) // peer dialed us → inbound
        // Crossed: the peer's sync stops here, before it does any work. A device joining a vault
        // answers, so the adoption above is committed and reaches the peer.
        if !adopting, state.withLock({ $0.peerActivity.crossing(with: peer.id, localDeviceId: localDeviceId) }) == .peerYields {
          await sendPeerDrivesSync(to: peer, on: connection)
          break
        }
        try await passiveLocalChangePreflight?()
        guard let headProvider else { throw SyncProtocolError.invalidEnvelope }
        let localHeads = try await SyncBundleRequests.servedHeads(from: headProvider, under: writeLock)
        // Read before the heads seal theirs, as the dialer does (the same or older).
        let generation = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.mark_authenticated_67232", { try tagKeyGenerationProvider() })
        try await connection.send(.heads(try signedHeadsExchange(localHeads, for: peer)))
        if let generation, peer.keyAgreementPublicKey != nil { sentTagKey = (peer.id, generation) }

      case .bundleRequest(let request):
        guard let bundleProvider, let peer = sessionPeer, let peerHeads = sessionPeerHeads else {
          throw SyncProtocolError.invalidEnvelope
        }
        let plan = try request.verifiedBody(from: peer, to: localDeviceId, nonceStore: nonceStore)
        confirmTagKeyDelivered()
        try await passiveLocalChangePreflight?()
        // Serve up to our head only, from a base it descends from (SyncBundleRequests.check), our
        // head read under the write lock. A request this device will not serve gets its signed
        // refusal and the session goes on: the requester may ask again on it (the whole history,
        // after `unknownBase`, SY6).
        do {
          try await SyncBundleRequests.check(plan, peerHeads: peerHeads, provider: bundleProvider, under: writeLock)
        } catch let refusal as SyncBundleRequestRefusal {
          try await connection.send(.bundleRefusal(SyncBundleRequests.refusal(refusal, answering: request, from: localDeviceId, with: signingPrivateKeyProvider())))
          if refusal.reason == .staleHead { refused(peer) }
          continue
        }
        guard let agreementPublicKey = peer.keyAgreementPublicKey else { throw SyncProtocolError.invalidEnvelope }
        // Over the size cap, the first commit range that fits; the peer asks again for the rest (SY5).
        let served = try await SyncBundleRanges.servedBundle(plan, from: bundleProvider, maxBundleBytes: configuration.maxBundleBytes, peerHeads: peerHeads)
        let encrypted: EncryptedBundlePayload
        do {
          // The staged bundle is ours (SyncBundleProvider): once read it is not needed, so a
          // device that only serves pulls never accumulates bundles.
          defer { try? FileManager.default.removeItem(at: served.url) } // best-effort: a bundle file the next sweep removes
          encrypted = try SyncBundleSecurity.encrypt(
            try Data(contentsOf: served.url),
            agreementPrivateKey: keyAgreementPrivateKeyProvider(),
            peerAgreementPublicKeyData: agreementPublicKey,
            repoId: localRepoId,
            fromDeviceId: localDeviceId,
            toDeviceId: peer.id,
            plan: served.plan
          )
        }
        try await streamBundle(signedTransfer(encrypted, plan: served.plan, to: peer), to: peer, over: connection)
        SyncBundleRequests.served(to: peer, branch: plan.branch, peerHeads: peerHeads, by: bundleProvider)
        onBundleServed?(peer.id, served.plan.headCommit)

      case .bundleManifest(let received):
        guard let peer = sessionPeer else { throw SyncProtocolError.invalidEnvelope }
        confirmTagKeyDelivered()
        // One manifest per in-flight bundle (reset at `.bundleDone`): a mid-stream second
        // manifest would reset `chunks` and the chunkCount cap, letting a paired-but-malicious
        // peer restart the bounded-accumulation budget within a single session.
        guard manifest == nil else { throw SyncProtocolError.invalidEnvelope }
        let signingPublicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
        guard received.repoId == localRepoId, received.fromDeviceId == peer.id,
              received.recipientKeyId == nil || received.recipientKeyId == localDeviceId else { throw SyncProtocolError.invalidEnvelope }
        // Enforce the size cap here too (the active receive path already does):
        // without it a signed manifest with a huge byteLength/chunkCount lets a
        // paired-but-malicious peer stream unbounded chunks into memory.
        try Self.validateManifestBounds(received, maxBundleBytes: configuration.maxBundleBytes)
        try received.validateSecurity(publicKey: signingPublicKey)
        try recordNonce(received.nonce)
        // 32h, 32j, S39: the push of a history this device's user declined, including a head that
        // moved on past it and a manifest that names no roots, is refused here, before any chunk
        // is taken (the one push rule, shared with Bluetooth), with its signed reason.
        do {
          try SyncBundleRequests.checkPush(received, provider: bundleProvider)
        } catch let refusal as SyncBundleRequestRefusal {
          _ = await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.mark_authenticated_71587", { try await connection.send(.bundleRefusal(SyncBundleRequests.refusal(refusal, answering: received, from: localDeviceId, with: signingPrivateKeyProvider()))) })
          throw refusal
        }
        manifest = received
        chunks = []
        receivedBytes = 0

      case .bundleChunk(let chunk):
        guard let manifest else { throw SyncProtocolError.invalidEnvelope }
        try faultInjector?.check(.receivedBundleChunk)
        // Never accumulate more chunks (or bytes) than the signed manifest declared.
        try Self.acceptChunk(chunk, manifest: manifest, into: &chunks, receivedBytes: &receivedBytes)

      case .bundleDone(let done):
        guard let peer = sessionPeer, let activeManifest = manifest,
              try done.verifiedBody(from: peer, to: localDeviceId, nonceStore: nonceStore).ends(activeManifest),
              let passiveBundleHandler, let agreementPublicKey = peer.keyAgreementPublicKey else {
          throw SyncProtocolError.invalidEnvelope
        }
        switch state.withLock({ $0.peerActivity.crossing(with: peer.id, localDeviceId: localDeviceId) }) {
        case .none: break
        case .waitsForOwnSync: await waitForOwnSyncToEnd(peer.id)
        case .peerYields:
          await sendPeerDrivesSync(to: peer, on: connection)
          manifest = nil
          chunks = []
          receivedBytes = 0
          continue
        }
        let ciphertext = try BundleReassembler.reassemble(manifest: activeManifest, chunks: chunks)
        let plaintext = try SyncBundleSecurity.decrypt(
          ciphertext: ciphertext,
          manifest: activeManifest,
          agreementPrivateKey: keyAgreementPrivateKeyProvider(),
          peerAgreementPublicKeyData: agreementPublicKey,
          repoId: localRepoId,
          localDeviceId: localDeviceId
        )
        let url = try writeReceivedBundle(plaintext, bundleId: activeManifest.bundleId)
        // The staged file is only needed for the import below; drop it on every
        // exit (success or throw) so the incoming dir doesn't accumulate.
        defer { deleteReceivedBundle(at: url) }
        state.withLock { $0.peerActivity.beginPassiveApply() }
        let result: SyncResult
        do {
          result = try await passiveBundleHandler(url, activeManifest, peer)
        } catch {
          state.withLock { $0.peerActivity.endPassiveApply() }
          sendDueSyncEndedNotices()
          throw error
        }
        state.withLock { $0.peerActivity.endPassiveApply() }
        if result.errorClass == .transient, result.peerDrivesSync != true { await refusedBusy(peer) } else { sendDueSyncEndedNotices() }
        let signed = try result.withBundleContext(manifest: activeManifest)
          .signed(with: signingPrivateKeyProvider(), fromDeviceId: localDeviceId, toDeviceId: peer.id)
        try await connection.send(.syncResult(signed))
        // Exchange complete — clear so the next bundle's manifest is accepted (the one-manifest
        // guard above only blocks a second manifest WITHIN an in-flight exchange).
        manifest = nil
        chunks = []
        receivedBytes = 0

      case .syncEnded(let ended):
        guard let peer = try await pairedPeerProvider?(ended.fromDeviceId) else { throw SyncProtocolError.invalidEnvelope }
        _ = try ended.verifiedBody(from: peer, to: localDeviceId, nonceStore: nonceStore)
        state.withLock { $0.peerActivity.recordEnded(peer.id) }

      case .unpairNotice(let notice):
        guard let peer = try await pairedPeerProvider?(notice.fromDeviceId) else { throw SyncProtocolError.invalidEnvelope }
        let signingPublicKey = try P256.Signing.PublicKey(rawRepresentation: peer.publicKey)
        try notice.validateSignature(publicKey: signingPublicKey)
        try recordNonce(notice.nonce)
        try await unpairNoticeHandler?(notice, peer)

      case .ollamaRequest(let request):
        // LAN Ollama relay: one request per (dedicated) connection, answered and closed.
        try await serveOllamaRequest(request, on: connection)
        return

      case .ping:
        // Keepalive from the connection manager — answer so it can mark us reachable.
        try await connection.send(.pong)

      case .headsChanged(let remote):
        // Push notification: a paired peer committed; validate and notify so the
        // app can trigger an immediate sync instead of waiting for a poll.
        if let peer = try await pairedPeerProvider?(remote.deviceId),
           (SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.mark_authenticated_75308", { try validateRemoteHeads(remote, from: peer) })) != nil {
          registerInboundOnce(peer.id)
          // A validated headsChanged authenticates the connection manager's
          // persistent socket (it sends one on connect, then keepalive pings).
          markAuthenticated()
          onHeadsChanged?(remote.deviceId)
        }

      case .pairingOfferRequest(let request):
        // Advertiser side, first message: answer a locator this device shows with its identity
        // sealed under the code. Anything else gets no reply (a stranger learns nothing).
        guard let offer = pairingOffer(forLocator: request.locator) else { throw BluetoothPairingError.invalidSession }
        try await connection.send(.pairingOffer(PairingOfferReply(locator: request.locator, sealedOffer: offer)))

      case .pairingResponse(let response):
        // Advertiser side of the pairing handshake. Open the code-bound envelope,
        // sign and key-confirm an acceptance, and keep the connection open for the
        // responder's signed completion.
        let acceptance: (signedAcceptance: BluetoothPairingAcceptance, peer: PairedDevice)
        do {
          acceptance = try await handlePairingResponse(response)
        } catch {
          // Say why (signed), so the responder shows "wrong code" / "expired"
          // instead of a dropped connection.
          await sendPairingRejection(for: response, error: error, over: connection)
          throw error
        }
        // Opening the code-bound envelope proves the responder knew the code, so
        // it's safe to hold the connection past the pre-auth window for the
        // completion frame.
        markAuthenticated()
        pendingPairingAcceptance = acceptance
        try await connection.send(.pairingAcceptance(acceptance.signedAcceptance))

      case .pairingCompletion(let completion):
        guard let pending = pendingPairingAcceptance else { throw BluetoothPairingError.invalidPairingCompletion }
        let responderSigningKey = try P256.Signing.PublicKey(rawRepresentation: pending.peer.publicKey)
        try completion.validateSignature(publicKey: responderSigningKey)
        try completion.validateAcceptanceBinding(pending.signedAcceptance)
        // Persist trust only now: the completion is signed by the responder's
        // signing key and bound to our acceptance, so the responder has proved
        // possession of the key we're about to pin. Pinning back in
        // handlePairingResponse would trust a key the peer never proved.
        try await pairingTrustUpdater?(pending.peer, completion.pairingSessionId)
        notePairing(pending.peer.id, as: .hosting)
        pendingPairingAcceptance = nil
        onPaired?(pending.peer, completion.pairingSessionId)
        return // handshake complete

      default:
        continue
      }
    }
  }

  // MARK: - Validation & helpers

  /// This device's tag key for the trust store's current generation.
  private func ownTagKeyData(agreementPrivateKey: P256.KeyAgreement.PrivateKey) throws -> Data {
    LanDiscoveryTag.ownKeyData(agreementPrivateKey: agreementPrivateKey, generation: try tagKeyGenerationProvider())
  }

  /// This device's heads for a `.heads` exchange with `peer`: its name, vault id, wake info,
  /// Ollama sharing and its current tag key sealed for that peer, signed for that peer.
  private func signedHeadsExchange(_ heads: SyncHeadSummary, for peer: PairedDevice) throws -> SyncHeadSummary {
    var outgoing = heads
    outgoing.deviceName = localDeviceName
    outgoing.vaultId = localVaultId
    outgoing.wake = localWakeInfo
    outgoing.sharesOllama = sharesOllama
    if let peerAgreementKey = peer.keyAgreementPublicKey {
      let agreement = try keyAgreementPrivateKeyProvider()
      outgoing.sealedTagKey = try LanDiscoveryTag.sealForPeer(
        try ownTagKeyData(agreementPrivateKey: agreement), agreementPrivateKey: agreement,
        peerAgreementPublicKey: peerAgreementKey, from: localDeviceId, to: peer.id
      )
    }
    return try outgoing.signed(with: signingPrivateKeyProvider(), recipientKeyId: peer.id)
  }

  /// After a signed heads has been validated against the peer's stored key, learn its name
  /// and its tag key from it: the name, and the sealed tag key it rotated, if either changed.
  private func recordAuthenticatedPeerDetails(_ remote: SyncHeadSummary, knownAs device: PairedDevice) {
    recordAuthenticatedPeerName(remote, knownAs: device)
    guard let sealed = remote.sealedTagKey, let peerAgreementKey = device.keyAgreementPublicKey,
          let agreement = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.record_authenticated_peer_details_79442", { try keyAgreementPrivateKeyProvider() }),
          let tagKey = LanDiscoveryTag.openFromPeer(sealed, agreementPrivateKey: agreement, peerAgreementPublicKey: peerAgreementKey,
                                                    from: device.id, to: localDeviceId),
          tagKey != device.tagKey else { return }
    onPeerTagKey?(device.id, tagKey)
  }

  /// Learn a changed name from validated signed heads. Authenticated, so it's safe to persist
  /// (unlike the cleartext Bonjour advertisement). Ignores empty names and the device id.
  private func recordAuthenticatedPeerName(_ remote: SyncHeadSummary, knownAs device: PairedDevice) {
    // Strip control characters and clamp length even though the name is signed:
    // a paired-but-malicious peer could otherwise inject newlines/escapes into
    // our UI/logs or persist an over-long name. Shared with the cleartext
    // discovery path via LanDiscovery.sanitizedDeviceName.
    let newName = LanDiscovery.sanitizedDeviceName(remote.deviceName)
    guard !newName.isEmpty, newName != device.id, newName != device.name else { return }
    onPeerRenamed?(device.id, newName)
  }

  /// Restamp the local vault with the peer's id (`VaultJoinRule.adopt`).
  private func adoptVaultId(_ vaultId: String, joining peer: PairedDevice) throws {
    guard let vaultRoot else { throw SyncProtocolError.vaultMismatch }
    let adoption = VaultIdAdoption(previousVaultId: VaultIdentity.readVaultId(vaultRoot: vaultRoot), vaultId: vaultId)
    // Durable first: an app that never runs the joined event still carries its settings at the next open.
    try VaultIdentity.recordAdoption(adoption, vaultRoot: vaultRoot)
    try VaultIdentity.stamp(vaultRoot: vaultRoot, vaultId: vaultId)
    _ = state.withLock { $0.vaultJoinConsent.remove(peer.id) }
    _ = replacePairingRole(nil, for: peer.id)
    // The TXT tag's vault half hashes the vault id: advertise under the adopted one now, so
    // the vault's other devices find this instance at once, not at the next tag epoch.
    republishAdvertisement()
    onVaultJoin?(peer, .joined, adoption)
  }

  /// Record this device's side of a pairing just made with `peerId`.
  public func notePairing(_ peerId: String, as role: VaultJoinRole) {
    _ = replacePairingRole(role, for: peerId)
  }

  private func pairingRole(of peerId: String) -> VaultJoinRole? {
    state.withLock { $0.pairingRoles[peerId] ?? persistedPairingRoles?.role(of: peerId) }
  }

  /// Sets (nil: forgets) this device's side of the pairing with `peerId`; returns the one before.
  private func replacePairingRole(_ role: VaultJoinRole?, for peerId: String) -> VaultJoinRole? {
    state.withLock { state in
      let previous = state.pairingRoles[peerId] ?? persistedPairingRoles?.role(of: peerId)
      state.pairingRoles[peerId] = role
      // Best-effort: the role still holds in memory when the vault can't be written.
      SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.replace_pairing_role_81999", { try persistedPairingRoles?.set(role, for: peerId) })
      return previous
    }
  }

  /// The user chose Join (merge) for `deviceId` (J4-1): the next handshake with it may adopt
  /// its vault id although this vault holds objects. Used once.
  public func allowVaultJoin(_ deviceId: String) {
    state.withLock { _ = $0.vaultJoinConsent.insert(deviceId) }
  }

  /// Tell a passive-side peer WHY before closing, so its UI shows the reason instead of a
  /// session timeout. Signed like every other error result (an unsigned .error would be a
  /// spoofable abort).
  private func sendSignedRefusal(_ message: String?, to peer: PairedDevice, on connection: LanPeerConnection) async {
    let refusal = SyncResult(status: .error, message: message)
    if let signed = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_signed_refusal_82762", { try refusal.signed(with: signingPrivateKeyProvider(), fromDeviceId: localDeviceId, toDeviceId: peer.id) }) {
      _ = await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_signed_refusal_82875", { try await connection.send(.syncResult(signed)) })
    }
  }

  /// Ids configured on a transport with no vault root (it cannot adopt). Both
  /// absent: nothing was configured, so there is nothing to enforce. Exactly one
  /// absent: `missingVaultId`. Both present and different: `vaultMismatch`.
  private static func fixedVaultIdRefusal(local: String?, remote: String?) -> SyncProtocolError? {
    let localId = (local?.isEmpty == false) ? local : nil
    let remoteId = (remote?.isEmpty == false) ? remote : nil
    switch (localId, remoteId) {
    case (nil, nil):
      return nil
    case (_, nil), (nil, _):
      return .missingVaultId
    case let (lhs?, rhs?) where lhs != rhs:
      return .vaultMismatch
    default:
      return nil
    }
  }

  @discardableResult
  private func validateRemoteHeads(_ remote: SyncHeadSummary, from device: PairedDevice, localHeads: SyncHeadSummary? = nil) throws -> VaultJoinDecision {
    // L31: `pv` is signed in the heads, so a peer on another LAN protocol is refused here even
    // when it was dialed by address and its unsigned Bonjour record was never read.
    if let refusal = VaultFormatGate.lanProtocolRefusal(peer: remote.protocolVersion, peerName: LanDiscovery.sanitizedDeviceName(remote.deviceName)) { throw refusal }
    guard remote.repoId == localRepoId else { throw SyncProtocolError.repositoryMismatch }
    // Vault scoping. With a vault root and our own heads, apply the join rule
    // (a fresh device adopts the established vault's id; both fresh ⇒ smaller
    // id wins; both established ⇒ refuse; a peer with no id is refused when
    // this device has one; a device with no id adopts the peer's).
    // Without a vault root the transport cannot adopt: both ids absent is not
    // enforced (none was configured); a missing id on exactly one side, or two
    // different ids, is refused.
    var decision = VaultJoinDecision.proceed
    let localVaultId = self.localVaultId
    if let vaultRoot, let localHeads {
      // An unreadable settings file may already hold an id. Refuse that before
      // treating a nil read as "no id" (`stamp` is what used to surface this).
      let unstamped = localVaultId == nil || localVaultId?.isEmpty == true
      if unstamped, VaultIdentity.settingsUnreadable(vaultRoot: vaultRoot) {
        throw SyncProtocolError.vaultSettingsUnreadable
      }
      let consented = state.withLock { $0.vaultJoinConsent.contains(device.id) }
      decision = VaultJoinRule.decide(
        localVaultId: localVaultId, localHeads: localHeads, remoteVaultId: remote.vaultId, remoteHeads: remote,
        localHasUserObjects: VaultJoinRule.hasUserObjects(vaultRoot: vaultRoot), joinConsented: consented,
        pairingRole: pairingRole(of: device.id)
      )
      if decision == .mismatch { throw SyncProtocolError.vaultMismatch }
      if decision == .missingVaultId { throw SyncProtocolError.missingVaultId }
    } else if let refusal = Self.fixedVaultIdRefusal(local: localVaultId, remote: remote.vaultId) {
      throw refusal
    }
    guard remote.deviceId == device.id else {
      throw SyncProtocolError.insecureManifest("peer identity mismatch; expected \(device.id), received \(remote.deviceId)")
    }
    // Enforce the signed recipient binding (other message types already do): a
    // heads addressed to another device must not be accepted here, closing a
    // cross-device relay window in 3+ device vaults. nil-tolerant for a peer that
    // hasn't populated it.
    guard remote.recipientKeyId == nil || remote.recipientKeyId == localDeviceId else {
      throw SyncProtocolError.insecureManifest("heads addressed to another device")
    }
    let publicKey = try P256.Signing.PublicKey(rawRepresentation: device.publicKey)
    try remote.validateSignature(publicKey: publicKey)
    try recordNonce(remote.nonce)
    onPeerHeads?(device.id, PeerHeadsFacts(platform: remote.platform, wake: remote.authenticatedWake(publicKey: publicKey), timeZone: remote.timeZone))
    // J4-1: asked only for authenticated heads, so a forged one cannot raise the prompt.
    if decision == .needsConsent {
      onVaultJoin?(device, .needsConsent, nil)
      throw SyncProtocolError.vaultJoinNeedsConsent(device.displayName)
    }
    // Callers act on `.adopt` only after this returns, i.e. after the heads
    // (including the tracking refs the rule reads) were authenticated.
    return decision
  }

  private func validateInboundManifest(_ manifest: BundleManifest, matches plan: SyncBundlePlan, from device: PairedDevice, signingPublicKey: P256.Signing.PublicKey) throws {
    guard manifest.repoId == localRepoId else { throw SyncProtocolError.repositoryMismatch }
    guard manifest.fromDeviceId == device.id else { throw SyncProtocolError.invalidEnvelope }
    guard manifest.recipientKeyId == nil || manifest.recipientKeyId == localDeviceId else { throw SyncProtocolError.invalidEnvelope }
    // The requested head, or one range of a split from the same base (SY5).
    guard plan.isAnswered(byBranch: manifest.branch, baseCommit: manifest.baseCommit, headCommit: manifest.headCommit) else {
      throw SyncProtocolError.invalidEnvelope
    }
    try Self.validateManifestBounds(manifest, maxBundleBytes: configuration.maxBundleBytes)
    try manifest.validateSecurity(publicKey: signingPublicKey)
    try recordNonce(manifest.nonce)
  }

  /// Bounds a peer-declared manifest before any chunk is accepted. `bundleId` names the
  /// staged bundle file, so it must be a UUID (never a path); `byteLength` is capped by
  /// `maxBundleBytes`; `chunkCount` must be 1 for an empty bundle and otherwise at most one
  /// chunk per byte, so a signed manifest can't make us accumulate unboundedly many chunks.
  static func validateManifestBounds(_ manifest: BundleManifest, maxBundleBytes: Int) throws {
    guard UUID(uuidString: manifest.bundleId) != nil else {
      throw SyncProtocolError.insecureManifest("bundle id is not a UUID")
    }
    guard manifest.byteLength >= 0, manifest.byteLength <= maxBundleBytes else {
      throw SyncProtocolError.insecureManifest("bundle exceeds configured size limit")
    }
    guard manifest.chunkCount >= 1, manifest.chunkCount <= max(1, manifest.byteLength) else {
      throw SyncProtocolError.insecureManifest("bundle chunk count out of range")
    }
  }

  /// Accept one chunk of the manifest's bundle: never more chunks than it declared and never
  /// more payload bytes than its `byteLength` (both bound memory before reassembly checks).
  static func acceptChunk(_ chunk: BundleChunk, manifest: BundleManifest, into chunks: inout [BundleChunk], receivedBytes: inout Int) throws {
    guard (SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.accept_chunk_89179", { try manifest.check(chunk) })) != nil, chunks.count < manifest.chunkCount else { throw SyncProtocolError.invalidEnvelope }
    receivedBytes += chunk.payload.count
    guard receivedBytes <= manifest.byteLength else { throw SyncProtocolError.invalidEnvelope }
    chunks.append(chunk)
  }

  /// Persistent replay-nonce guard (survives restarts; see `SyncNonceStore`).
  private func recordNonce(_ nonce: Data) throws {
    try nonceStore.record(nonce)
  }

  /// The connection manager's sockets are not this transport's, but a captured
  /// `headsChanged` is the same signed nonce. Recording it here rejects the replay
  /// on whichever path sees it second.
  public func recordObservedNonce(_ nonce: Data) -> Bool {
    (SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.record_observed_nonce_89902", { try recordNonce(nonce) })) != nil
  }

  private func writeReceivedBundle(_ plaintext: Data, bundleId: String) throws -> URL {
    // The id is peer-supplied and names a file: only a UUID, never a path.
    guard let uuid = UUID(uuidString: bundleId), uuid.uuidString.caseInsensitiveCompare(bundleId) == .orderedSame else {
      throw SyncProtocolError.insecureManifest("bundle id is not a UUID")
    }
    try VaultRuntimeFolder.createDirectory(bundleDirectory)
    let url = bundleDirectory.appendingPathComponent("\(bundleId).bundle")
    try VaultFileAccess.replace(plaintext, at: url)
    return url
  }

  /// Delete a received-bundle file once it has been imported (or failed) — it is
  /// a transient staging artifact, never needed again. Best-effort.
  func deleteReceivedBundle(at url: URL) {
    try? FileManager.default.removeItem(at: url) // best-effort: a bundle file the next sweep removes
  }

  /// Remove all leftover received-bundle files in the incoming directory. Used on
  /// transport start to clear accumulation and crash orphans.
  private func pruneReceivedBundles() {
    guard let files = try? FileManager.default.contentsOfDirectory( // best-effort: a folder that cannot be listed has nothing to sweep
      at: bundleDirectory, includingPropertiesForKeys: nil
    ) else { return }
    for file in files where file.pathExtension == "bundle" {
      try? FileManager.default.removeItem(at: file) // best-effort: a bundle file the next sweep removes
    }
  }

  private func connection(to device: PairedDevice) async throws -> SyncWireConnection {
    // Reuse the connection manager's persistent socket when one is live.
    if let leased = leasedConnectionProvider?(device.id) {
      return leased
    }
    if let cached = state.withLock({ $0.activeConnections[device.id] }) {
      return cached
    }
    guard let endpoint = state.withLock({ $0.peerEndpoints[device.id] }) else {
      throw SyncProtocolError.notConnected
    }
    let connectionParameters = clientParametersForDevice?(device) ?? parameters
    do {
      return try await openSyncConnection(to: endpoint, parameters: connectionParameters, device: device)
    } catch {
      // The peer's listener may have moved to a new ephemeral port since
      // discovery resolved this endpoint (each transport start binds a fresh
      // port) — which surfaces as "connection refused". The stored endpoint is a
      // Bonjour service endpoint, so opening a new NWConnection forces a fresh
      // mDNS resolution to the peer's current port. Retry once before failing.
      let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
      eventSink?(.progress, device.id, "Connection to \(device.name) failed (\(message)); re-resolving the peer and retrying once…")
      dropConnection(device.id)
      guard let current = state.withLock({ $0.peerEndpoints[device.id] }) else { throw SyncProtocolError.notConnected }
      // Rediscovery moved the peer meanwhile: its new endpoint is there to dial now.
      if String(describing: current) == String(describing: endpoint) { try? await Task.sleep(nanoseconds: 500_000_000) } // best-effort: a cancelled wait ends the pause
      return try await openSyncConnection(to: current, parameters: connectionParameters, device: device)
    }
  }

  /// `openConnection` for a sync, whose dial a new endpoint for the peer abandons (`setEndpoint`).
  private func openSyncConnection(to endpoint: NWEndpoint, parameters: NWParameters, device: PairedDevice) async throws -> LanPeerConnection {
    try await openConnection(to: endpoint, parameters: parameters, device: device) { dial in
      self.state.withLock { $0.syncDials[device.id] = dial }
    }
  }

  /// `cached: false` opens a connection of its own (the LAN Ollama relay) that is not
  /// shared with sync sessions.
  private func openConnection(to endpoint: NWEndpoint, parameters: NWParameters, device: PairedDevice, cached: Bool = true, onDial: ((LanPeerConnection) -> Void)? = nil) async throws -> LanPeerConnection {
    let nwConnection = NWConnection(to: endpoint, using: parameters)
    let connection = LanPeerConnection(connection: nwConnection, maxFrameBytes: maxWireFrameBytes, queue: queue)
    connection.waitClock = configuration.waitClock
    connection.frameCipher = makeFrameCipher(peerId: device.id)
    connection.onDiagnostic = { [weak self] msg in self?.eventSink?(.progress, device.id, msg) }
    onDial?(connection)
    defer { state.withLock { state in if state.syncDials[device.id] === connection { state.syncDials[device.id] = nil } } }
    // Establishment uses a short timeout (a healthy LAN connect is sub-second);
    // the longer requestTimeoutSeconds is for waiting on the peer's responses
    // mid-sync. A 30s connect timeout makes an unreachable peer hang far too long
    // (and ×retries) before reporting failure.
    try await connection.start(connectTimeout: min(10, configuration.requestTimeoutSeconds))
    if cached { state.withLock { $0.activeConnections[device.id] = connection } }
    // peerConnected is emitted per active session in exchangeHeadsOnce (covers both
    // fresh and reused connections), so it's intentionally not emitted here — a
    // bare connection open (e.g. an unpair notice) isn't a "connected for sync".
    return connection
  }

  private func dropConnection(_ deviceId: String) {
    let connection = state.withLock { $0.activeConnections.removeValue(forKey: deviceId) }
    connection?.close()
  }

  // MARK: - Pairing (v2: QR code / typed pairing code)

  private var pairingDeviceName: String { localPairingDeviceName.isEmpty ? localDeviceId : localPairingDeviceName }

  /// Initiator: open a single-use pairing session and return its public identity
  /// (including the ephemeral key-agreement key) to embed in the Bonjour TXT record,
  /// plus the code. The code is generated here from the system CSPRNG unless a test
  /// supplies one; it never leaves this device except on its own screen (QR or typed).
  @discardableResult
  public func beginPairing(pairingSessionId: String, nonce: String, pairingCode: String = PairingCode.generate()) throws -> BluetoothPairingIdentity {
    // Re-advertising the live session (the app returning to the foreground) keeps its
    // code and expiry, so the QR and the typed code on screen stay valid.
    if let live = state.withLock({ $0.activePairingSession }),
       live.identity.pairingSessionId == pairingSessionId, live.identity.nonce == nonce {
      return live.identity
    }
    let signingPublicKey = try signingPrivateKeyProvider().publicKey.rawRepresentation
    let syncKeyAgreementPublicKey = try keyAgreementPrivateKeyProvider().publicKey.rawRepresentation
    let identity = BluetoothPairingIdentity(
      deviceId: localDeviceId,
      deviceName: pairingDeviceName,
      pairingSessionId: pairingSessionId,
      pairingCode: pairingCode,
      nonce: nonce,
      publicKey: signingPublicKey,
      syncKeyAgreementPublicKey: syncKeyAgreementPublicKey
    )
    let session = try BluetoothPairingStateMachine.advertiseIdentitySession(identity: identity)
    state.withLock { state in
      state.activePairingSession = session
    }
    // Proactively expire the code after its lifetime: if this session is still the
    // live one (not consumed by a successful pair or replaced/stopped), drop it,
    // re-advertise without the pairing identity, and notify. Shared by all
    // platforms (replaces the per-platform expiry timers). Stale timers no-op via
    // the session-id check, so repeated beginPairing calls are safe.
    queue.asyncAfter(deadline: .now() + Self.pairingSessionLifetime) { [weak self] in
      guard let self else { return }
      let expired = self.state.withLock { state -> Bool in
        guard state.activePairingSession?.identity.pairingSessionId == pairingSessionId else { return false }
        state.activePairingSession = nil
        return true
      }
      guard expired else { return }
      self.advertiseBonjour(deviceName: self.localDeviceName)
      self.onPairingExpired?(pairingSessionId)
    }
    return session.identity
  }

  /// The sealed offer for the live session when `locator` is the one its code makes, else nil.
  private func pairingOffer(forLocator locator: String) -> Data? {
    guard let identity = state.withLock({ $0.activePairingSession })?.identity,
          let code = identity.pairingCode, PairingLocator.token(code: code) == locator else { return nil }
    return SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.pairing_offer_seal", { try PairingOffer.seal(identity, code: code) })
  }

  public func stopPairing() {
    state.withLock { state in
      state.activePairingSession = nil
    }
  }

  /// Advertiser-side handling of an incoming pairing response: decrypt with the
  /// code-derived key and build a signed, key-confirmed acceptance.
  private func handlePairingResponse(_ response: BluetoothPairingResponse) async throws -> (signedAcceptance: BluetoothPairingAcceptance, peer: PairedDevice) {
    enum PairingClaim {
      case session(BluetoothPairingActiveSession)
      case expired
      case invalid
    }
    // Claim the one live code before decrypting. Two connections used to copy the
    // session, both decrypt it, and both get trusted: the nil was stored only
    // after acceptPairingResponse returned, on a copy.
    let claim: PairingClaim = state.withLock { state in
      guard let session = state.activePairingSession else { return .expired }
      guard response.pairingSessionId == session.identity.pairingSessionId else { return .invalid }
      guard !state.pairingAcceptanceInFlight else { return .expired }
      state.pairingAcceptanceInFlight = true
      return .session(session)
    }
    let session: BluetoothPairingActiveSession
    switch claim {
    case .session(let live): session = live
    case .expired: throw BluetoothPairingError.pairingSessionExpired
    case .invalid: throw BluetoothPairingError.invalidSession
    }
    defer { state.withLock { $0.pairingAcceptanceInFlight = false } }
    var mutableSession: BluetoothPairingActiveSession? = session
    let accepted: BluetoothPairingAcceptedResponse
    accepted = try BluetoothPairingStateMachine.acceptPairingResponse(
        response,
        session: &mutableSession,
        sessionLifetime: Self.pairingSessionLifetime
    )
    state.withLock { state in
      // Single use: consumed on success, so a replayed or second response finds no session.
      if state.activePairingSession?.identity.pairingSessionId == session.identity.pairingSessionId {
        state.activePairingSession = mutableSession
      }
    }
    let payload = accepted.payload
    guard let offerCode = session.identity.pairingCode, let offerLocator = PairingLocator.token(code: offerCode),
          let sealedOffer = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.pairing_offer_digest", { try PairingOffer.seal(session.identity, code: offerCode) }) else {
      throw BluetoothPairingError.invalidSession
    }
    let peer = PairedDevice(
      id: response.deviceId,
      name: response.deviceName.isEmpty ? response.deviceId : response.deviceName,
      publicKey: payload.publicKey,
      keyAgreementPublicKey: payload.syncKeyAgreementPublicKey,
      tagKey: payload.tagKey
    )
    // NOTE: trust is persisted by the caller only after .pairingCompletion
    // verifies — see runPassiveSession — so we don't pin an unproven key here.
    guard let advertiserSigningKey = session.identity.publicKey,
          let advertiserSyncKey = session.identity.syncKeyAgreementPublicKey else {
      throw BluetoothPairingError.missingKeyAgreement
    }
    let acceptance = try BluetoothPairingAcceptance(
      pairingSessionId: response.pairingSessionId,
      acceptingDeviceId: localDeviceId,
      acceptingDeviceName: pairingDeviceName,
      acceptingPublicKey: advertiserSigningKey,
      acceptingSyncKeyAgreementPublicKey: advertiserSyncKey,
      acceptedDeviceId: peer.id,
      acceptedDeviceName: peer.name,
      acceptedPublicKey: payload.publicKey,
      acceptedSyncKeyAgreementPublicKey: payload.syncKeyAgreementPublicKey,
      sealedTagKey: try accepted.keys.sealTagKey(ownTagKeyData(agreementPrivateKey: keyAgreementPrivateKeyProvider())),
      locator: offerLocator,
      offerDigest: PairingOffer.digest(sealedOffer)
    ).signed(with: signingPrivateKeyProvider()).confirmed(with: accepted.keys.confirmationKey)
    return (acceptance, peer)
  }

  /// Initiator: tell a responder why its pairing response was refused, signed with
  /// this device's key so the responder shows only a message the advertiser signed.
  /// Best-effort.
  private func sendPairingRejection(for response: BluetoothPairingResponse, error: Error, over connection: LanPeerConnection) async {
    guard let pairingError = error as? BluetoothPairingError else { return }
    let reason: String
    switch pairingError {
    case .invalidPairingEnvelope: reason = "wrong-code"
    case .pairingSessionExpired: reason = "expired"
    default: return
    }
    guard let rejection = SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_pairing_rejection_102515", { try BluetoothPairingRejection(
      pairingSessionId: response.pairingSessionId,
      acceptingDeviceId: localDeviceId,
      rejectedDeviceId: response.deviceId,
      reason: reason,
      message: pairingError.errorDescription ?? "Pairing was rejected."
    ).signed(with: signingPrivateKeyProvider()) }) else { return }
    await SurfacedSyncFailure.optional("sync.lan_tcp_sync_transport.send_pairing_rejection_102843", { try await connection.send(.pairingRejection(rejection)) })
  }

  /// Responder: connect to a discovered advertiser, complete the v2 handshake with a
  /// scanned invitation or typed code, persist mutual trust, and return the peer.
  @discardableResult
  public func pair(credential: PairingCredential) async throws -> PairedDevice {
    guard let locator = PairingLocator.token(code: credential.code) else { throw BluetoothPairingError.invalidPairingEnvelope }
    guard let endpoint = state.withLock({ $0.peerEndpoints[PairingLocator.endpointKey(token: locator)] }) else {
      throw SyncProtocolError.notConnected
    }
    let signingPrivateKey = try signingPrivateKeyProvider()
    let localSigningPublicKey = signingPrivateKey.publicKey.rawRepresentation
    let agreementPrivateKey = try keyAgreementPrivateKeyProvider()

    // Pairing predates any per-pair secret: the pairing frames travel in
    // cleartext (exempt from frame sealing) and the code-keyed envelope plus the
    // acceptance's key confirmation are the real authentication.
    let pairingParameters = parameters
    // Diagnostic: which endpoint are we dialing, and over what params? A pairing that
    // discovers the peer (Bonjour) but can't open the TCP connection (timeout) shows up
    // here vs at send/await — useful for telling reachability from handshake problems.
    eventSink?(.pairingProgress, nil, "Pairing: dialing \(endpoint) (timeout \(Int(configuration.requestTimeoutSeconds))s)…")
    let nwConnection = NWConnection(to: endpoint, using: pairingParameters)
    let connection = LanPeerConnection(connection: nwConnection, maxFrameBytes: maxWireFrameBytes, queue: queue)
    connection.waitClock = configuration.waitClock
    connection.onDiagnostic = { [weak self] msg in self?.eventSink?(.pairingProgress, nil, msg) }
    try await connection.start(connectTimeout: configuration.requestTimeoutSeconds)
    defer { connection.close() }
    eventSink?(.pairingProgress, nil, "Pairing: connection open; asking for the pairing offer…")

    // The advertiser shows no identity in Bonjour: ask for its offer, sealed under the code.
    // Invitation/session and fingerprint checks run on the opened offer, before anything sealed is sent.
    try await connection.send(.pairingOfferRequest(PairingOfferRequest(locator: locator)))
    // No offer (a wrong, expired or already used code names no live session; the advertiser stays
    // silent so it reveals nothing) reads as an expired code.
    let offerReply: PairingOfferReply
    do {
      guard case .pairingOffer(let reply) = try await connection.next(timeout: configuration.requestTimeoutSeconds),
            reply.locator == locator else { throw BluetoothPairingError.pairingSessionExpired }
      offerReply = reply
    } catch { throw BluetoothPairingError.pairingSessionExpired }
    let identity = try PairingOffer.open(offerReply.sealedOffer, code: credential.code)
    guard identity.deviceId != localDeviceId else { throw BluetoothPairingError.selfPairing }
    guard let advertiserSigningKeyData = identity.publicKey else { throw BluetoothPairingError.missingKeyAgreement }
    let offerDigest = PairingOffer.digest(offerReply.sealedOffer)
    let outgoing = try BluetoothPairingStateMachine.createPairingResponse(
      discoveredIdentity: identity,
      responderDeviceId: localDeviceId,
      responderDeviceName: pairingDeviceName,
      responderSigningPublicKey: localSigningPublicKey,
      responderSyncKeyAgreementPublicKey: agreementPrivateKey.publicKey.rawRepresentation,
      responderTagKey: try ownTagKeyData(agreementPrivateKey: agreementPrivateKey),
      credential: credential
    )
    eventSink?(.pairingProgress, identity.deviceId, "Pairing: offer opened; sending pairing request…")
    try await connection.send(.pairingResponse(outgoing.response))
    let reply = try await connection.next(timeout: configuration.requestTimeoutSeconds)
    // Pin the reply to the advertiser we discovered: the signature must be by the
    // advertised signing key, and the bound identities must match.
    let advertiserSigningKey = try P256.Signing.PublicKey(rawRepresentation: advertiserSigningKeyData)
    let acceptance: BluetoothPairingAcceptance
    switch reply {
    case .pairingAcceptance(let value): acceptance = value
    case .pairingRejection(let rejection):
      // Only show a rejection message the advertiser actually signed.
      try rejection.validateSignature(publicKey: advertiserSigningKey)
      throw BluetoothPairingError.pairingRejected(rejection.message)
    default: throw BluetoothPairingError.invalidPairingAcceptance
    }

    try acceptance.validateSignature(publicKey: advertiserSigningKey)
    // Key confirmation: only a device that knows the code and holds the advertised
    // pairing agreement key could have made it.
    try acceptance.validateKeyConfirmation(outgoing.keys.confirmationKey)
    guard acceptance.pairingSessionId == outgoing.response.pairingSessionId,
          acceptance.acceptingDeviceId == identity.deviceId,
          acceptance.acceptingPublicKey == advertiserSigningKeyData,
          acceptance.acceptingSyncKeyAgreementPublicKey == identity.syncKeyAgreementPublicKey,
          acceptance.acceptedDeviceId == localDeviceId,
          acceptance.acceptedPublicKey == localSigningPublicKey,
          acceptance.locator == locator,
          acceptance.offerDigest == offerDigest else {
      throw BluetoothPairingError.invalidPairingAcceptance
    }

    let peer = PairedDevice(
      id: identity.deviceId,
      name: acceptance.acceptingDeviceName.isEmpty ? identity.deviceName : acceptance.acceptingDeviceName,
      publicKey: acceptance.acceptingPublicKey,
      keyAgreementPublicKey: acceptance.acceptingSyncKeyAgreementPublicKey,
      tagKey: try outgoing.keys.openTagKey(acceptance.sealedTagKey)
    )
    try await pairingTrustUpdater?(peer, acceptance.pairingSessionId)
    notePairing(peer.id, as: .joining)

    let completion = try BluetoothPairingCompletion(
      pairingSessionId: acceptance.pairingSessionId,
      acceptingDeviceId: acceptance.acceptingDeviceId,
      acceptedDeviceId: localDeviceId,
      acceptanceSignatureDigest: BluetoothPairingCompletion.acceptanceSignatureDigest(for: acceptance)
    ).signed(with: signingPrivateKey)
    try await connection.send(.pairingCompletion(completion))
    onPaired?(peer, acceptance.pairingSessionId)
    return peer
  }
}
