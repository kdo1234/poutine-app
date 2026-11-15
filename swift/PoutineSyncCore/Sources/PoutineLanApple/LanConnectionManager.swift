import Crypto
import Foundation
import Network
import PoutineSyncCore
import Synchronization

/// Maintains always-on control connections to every reachable paired peer.
///
/// One persistent `LanPeerConnection` per peer carries keepalive ping/pong (for
/// reachability) and `headsChanged` push notifications. When a connection drops
/// it reconnects with exponential backoff. Reachability changes are surfaced via
/// `onReachabilityChange` so the UI/auto-sync can react. This is the LAN sibling
/// of Bluetooth reachability tracking — but proactive and low-latency.
///
/// The peer side handles these control envelopes in `LanTcpSyncTransport`'s
/// passive session (`.ping` → `.pong`, `.headsChanged` → `onHeadsChanged`), so
/// the manager's outbound connection terminates at the peer's sync listener.
public final class LanConnectionManager: Sendable {
  public struct Configuration: Sendable {
    public var pingIntervalSeconds: TimeInterval
    public var pongTimeoutSeconds: TimeInterval
    public var initialBackoffSeconds: TimeInterval
    public var maxBackoffSeconds: TimeInterval
    public var maxFrameBytes: Int
    /// How long one dial may take before it fails (an unreachable peer parks NWConnection in
    /// `.waiting`). Default: twice the pong timeout, at least 2 s. Tests of the backoff loop pass
    /// a shorter one so a dead dial fails in a second.
    public var dialTimeoutSeconds: TimeInterval
    /// How the manager's own connections end their waits (dial, send, the next frame, which is
    /// the pong timeout) and how a dial backoff ends (`LanWaitClock`). `.wall`, the default and
    /// the only one production uses, times them out and sleeps a backoff out. Under
    /// `.eventsOnly` a backoff ends only on `reconnectNow`, a new endpoint or `stop`.
    public var waitClock: LanWaitClock
    /// Test seam: when set and it returns an error for a peer, that dial attempt fails with that
    /// error without opening a socket. `nil`, the default and what production uses, dials for real.
    public var injectedDialFailure: (@Sendable (String) -> Error?)?
    public init(
      pingIntervalSeconds: TimeInterval = 10,
      pongTimeoutSeconds: TimeInterval = 5,
      initialBackoffSeconds: TimeInterval = 1,
      maxBackoffSeconds: TimeInterval = 30,
      maxFrameBytes: Int = 1 << 20,
      dialTimeoutSeconds: TimeInterval? = nil,
      waitClock: LanWaitClock = .wall,
      injectedDialFailure: (@Sendable (String) -> Error?)? = nil
    ) {
      self.pingIntervalSeconds = pingIntervalSeconds
      self.pongTimeoutSeconds = pongTimeoutSeconds
      self.initialBackoffSeconds = initialBackoffSeconds
      self.maxBackoffSeconds = maxBackoffSeconds
      self.maxFrameBytes = maxFrameBytes
      self.dialTimeoutSeconds = dialTimeoutSeconds ?? max(2, pongTimeoutSeconds * 2)
      self.waitClock = waitClock
      self.injectedDialFailure = injectedDialFailure
    }
  }

  private let configuration: Configuration
  private let parameters: NWParameters
  private let localDeviceId: String
  private let signingPrivateKeyProvider: @Sendable () throws -> P256.Signing.PrivateKey
  /// The queue each dialed connection runs on. Manager state is `state`, not this queue,
  /// so a connection callback can take the lock and the lock never calls `queue.sync`.
  private let queue = DispatchQueue(label: "app.poutine.lan-sync.connection-manager")

  private struct State: Sendable {
    var endpoints: [String: NWEndpoint] = [:]
    var connections: [String: LanPeerConnection] = [:] // outbound (we dialed)
    // Inbound (peer dialed us): possibly several at once — the peer's persistent
    // control connection PLUS transient per-sync connections. Reachability holds
    // while ANY remains, so a finished sync closing doesn't drop "connected".
    var inbound: [String: [ObjectIdentifier: LanPeerConnection]] = [:]
    var leaseChannels: [String: SyncFrameChannel] = [:] // active sync per peer
    var activeLeases: [String: SyncWireConnection] = [:] // leased socket per active sync
    var leaseHeld: Set<String> = [] // peer has an active lease
    var leaseWaiters: [String: [CheckedContinuation<Void, Never>]] = [:]
    var maintaining: Set<String> = [] // peers with a live dial loop
    var reachable: Set<String> = []
    var running = false
    // Per-peer heads-push failure backoff: a failed push closes the socket to force a redial,
    // but without a window a rapid series of changes would close→redial→fail→close in a thrash.
    // We close at most once per growing backoff window and let the maintain loop rebuild in between.
    var headsPushFailures: [String: Int] = [:]
    var headsPushClosedAt: [String: Date] = [:]
    // Per-peer consecutive dial-failure count: log only the FIRST failure of a streak
    // (the repetitive identical timeouts that follow would otherwise spam the event log)
    // and reset it on a successful connect.
    var dialFailureStreak: [String: Int] = [:]
    // Peers that have ever dialed us inbound — they can reach us even when we can't dial
    // them (e.g. one side's outbound Local Network path is blocked), so our futile
    // outbound dials drop straight to max (quiet) backoff and let the peer drive.
    var peerReachedUsInbound: Set<String> = []
    // Bumped by `reconnectNow` / a new endpoint: a maintain loop sleeping out its backoff
    // sees the change and dials at once instead of waiting up to maxBackoffSeconds.
    var reconnectGeneration: [String: Int] = [:]
    // The outbound dial in flight per peer: an immediate redial cancels it (a dial to a
    // refused port parks in NWConnection `.waiting` until its 4 s timeout).
    var dialing: [String: LanPeerConnection] = [:]
    // Observable for tests: dial attempts begun, and times a loop parked in its backoff, per peer.
    var dialAttempts: [String: Int] = [:]
    var backoffParks: [String: Int] = [:]

    var onReachabilityChange: (@Sendable (String, Bool) -> Void)?
    var onHeadsChangedReceived: (@Sendable (String, SyncHeadSummary) -> Void)?
    var localHeadsProvider: (@Sendable () async throws -> SyncHeadSummary)?
    var onDiagnostic: (@Sendable (String) -> Void)?
    var onConnected: (@Sendable (String) -> Void)?
    var clientParametersForPeer: (@Sendable (String) -> NWParameters?)?
    var frameSecurity: LanTcpSyncTransport.SessionSecurity?
    var peerSigningPublicKey: (@Sendable (String) -> Data?)?
    var recordSignedNonce: (@Sendable (Data) -> Bool)?
  }

  private let state = Mutex(State())

  public var onReachabilityChange: (@Sendable (String, Bool) -> Void)? {
    get { state.withLock { $0.onReachabilityChange } }
    set { state.withLock { $0.onReachabilityChange = newValue } }
  }

  /// Fired when a paired peer pushes `headsChanged` over the persistent connection
  /// — the host triggers a pull-sync. This is how the higher-id (passive) device's
  /// local changes reach us without it opening its own connection.
  public var onHeadsChangedReceived: (@Sendable (String, SyncHeadSummary) -> Void)? {
    get { state.withLock { $0.onHeadsChangedReceived } }
    set { state.withLock { $0.onHeadsChangedReceived = newValue } }
  }

  /// Supplies our current local heads. On connect the dialer sends a signed
  /// `headsChanged` so the peer immediately IDENTIFIES us (registers the inbound
  /// connection → reachability on its side) and pulls — the keepalive ping alone
  /// is anonymous, so without this the higher-id peer never sees us connected.
  public var localHeadsProvider: (@Sendable () async throws -> SyncHeadSummary)? {
    get { state.withLock { $0.localHeadsProvider } }
    set { state.withLock { $0.localHeadsProvider = newValue } }
  }

  /// Optional human-readable diagnostics (dialing/connected/dropped) for the event log.
  public var onDiagnostic: (@Sendable (String) -> Void)? {
    get { state.withLock { $0.onDiagnostic } }
    set { state.withLock { $0.onDiagnostic = newValue } }
  }

  /// Fired when we (the dialer/owner) establish an outbound connection — the host
  /// runs a sync over it so both devices' changes exchange immediately. Only the
  /// owner drives syncs; the peer never dials.
  public var onConnected: (@Sendable (String) -> Void)? {
    get { state.withLock { $0.onConnected } }
    set { state.withLock { $0.onConnected = newValue } }
  }

  /// When set, the manager dials each peer with peer-specific parameters (e.g. a
  /// custom transport) instead of the shared `parameters`. Falls
  /// back to `parameters` when nil or when the closure returns nil for a peer.
  public var clientParametersForPeer: (@Sendable (String) -> NWParameters?)? {
    get { state.withLock { $0.clientParametersForPeer } }
    set { state.withLock { $0.clientParametersForPeer = newValue } }
  }

  /// Session security (`LanFrameSecurity`): when set, every dialed socket seals
  /// its frames with the per-pair key for that peer.
  public var frameSecurity: LanTcpSyncTransport.SessionSecurity? {
    get { state.withLock { $0.frameSecurity } }
    set { state.withLock { $0.frameSecurity = newValue } }
  }

  /// Supplies a paired peer's pinned signing public key (deviceId → raw key data,
  /// nil if unknown/revoked) so an inbound headsChanged can be signature-verified
  /// before it triggers a sync. Set by the host from the trust store.
  public var peerSigningPublicKey: (@Sendable (String) -> Data?)? {
    get { state.withLock { $0.peerSigningPublicKey } }
    set { state.withLock { $0.peerSigningPublicKey = newValue } }
  }

  /// Records a signed nonce in the transport's replay store. Nil in tests that
  /// don't share a store. A false return is a replay and must not start a sync.
  public var recordSignedNonce: (@Sendable (Data) -> Bool)? {
    get { state.withLock { $0.recordSignedNonce } }
    set { state.withLock { $0.recordSignedNonce = newValue } }
  }

  public init(
    configuration: Configuration = Configuration(),
    parameters: NWParameters = .tcp,
    localRepoId _: String,
    localDeviceId: String,
    signingPrivateKeyProvider: @escaping @Sendable () throws -> P256.Signing.PrivateKey
  ) {
    self.configuration = configuration
    self.parameters = parameters
    self.localDeviceId = localDeviceId
    self.signingPrivateKeyProvider = signingPrivateKeyProvider
  }

  public func setEndpoint(_ endpoint: NWEndpoint, for deviceId: String) {
    // (Re)discovery: the peer is advertising again, so a backed-off dial loop should
    // try right away rather than sleep out the rest of its backoff.
    let dropped: LanPeerConnection? = state.withLock { state in
      let changed = state.endpoints[deviceId].map { String(describing: $0) } != String(describing: endpoint)
      state.endpoints[deviceId] = endpoint
      guard state.connections[deviceId] == nil else { return nil }
      state.reconnectGeneration[deviceId, default: 0] += 1
      // A dial still aimed at the old (stale) endpoint is abandoned for the new one.
      return changed ? state.dialing.removeValue(forKey: deviceId) : nil
    }
    dropped?.close()
    if isRunning { maintain(deviceId) }
  }

  public func setEndpoint(host: String, port: UInt16, for deviceId: String) {
    guard let endpointPort = NWEndpoint.Port(rawValue: port) else { return }
    setEndpoint(.hostPort(host: NWEndpoint.Host(host), port: endpointPort), for: deviceId)
  }

  /// Forget a peer's endpoint (discovery reported it left). Drops any outbound
  /// connection and stops the maintain loop from re-dialing — otherwise the manager
  /// keeps hammering a now-stale port forever. Discovery re-resolving the peer calls
  /// `setEndpoint` again, which restarts maintenance.
  public func removeEndpoint(for deviceId: String) {
    let dropped: LanPeerConnection? = state.withLock { state in
      state.endpoints.removeValue(forKey: deviceId)
      return state.connections.removeValue(forKey: deviceId)
    }
    dropped?.close()
  }

  /// How many dial attempts the loop for `peerId` has begun (tests wait on this count).
  public func dialAttemptCount(for peerId: String) -> Int {
    state.withLock { $0.dialAttempts[peerId, default: 0] }
  }

  /// How many times the loop for `peerId` has parked in its reconnect backoff after a failed
  /// dial. A park without a following attempt is the loop waiting for `reconnectNow`.
  public func backoffParkCount(for peerId: String) -> Int {
    state.withLock { $0.backoffParks[peerId, default: 0] }
  }

  /// Cut short every (or one peer's) reconnect backoff and dial now — for wake from
  /// sleep, a network change, or the app returning to the foreground, when the peer
  /// is probably back on the same endpoint and no discovery event will say so.
  public func reconnectNow(_ peerId: String? = nil) {
    let (peers, dropped): ([String], [LanPeerConnection]) = state.withLock { state in
      let targets = peerId.map { [$0] } ?? Array(state.endpoints.keys)
      var dropped: [LanPeerConnection] = []
      for id in targets {
        state.reconnectGeneration[id, default: 0] += 1
        state.dialFailureStreak[id] = 0
        if let connection = state.dialing.removeValue(forKey: id) { dropped.append(connection) }
      }
      return (targets, dropped)
    }
    for connection in dropped { connection.close() }
    if isRunning { for id in peers { maintain(id) } }
  }

  public func reachablePeers() -> [String] { state.withLock { Array($0.reachable) } }
  public func isReachable(_ deviceId: String) -> Bool { state.withLock { $0.reachable.contains(deviceId) } }

  /// Lexicographic socket tie-breaker (connection topology only — either side may
  /// INITIATE a sync; the non-owner pushes heads and the owner drives it): only
  /// the lower-id device dials the outbound control connection. The higher-id
  /// device relies on the peer's inbound connection (registered via
  /// `registerInbound`), so a pair keeps a single socket instead of two.
  func shouldDial(_ peerId: String) -> Bool {
    guard !localDeviceId.isEmpty, !peerId.isEmpty, localDeviceId != peerId else { return true }
    return localDeviceId < peerId
  }

  private var isRunning: Bool { state.withLock { $0.running } }

  public func start() {
    let peerIds: [String] = state.withLock { state in
      state.running = true
      return Array(state.endpoints.keys)
    }
    onDiagnostic?("Manager started (local id \(localDeviceId)).")
    for peerId in peerIds { maintain(peerId) }
    startHeartbeat()
  }

  /// Silently re-assert reachability so the UI (which ages reachable/connected
  /// events out on a freshness window) stays in sync with the manager's persistent
  /// state — the connect event alone goes stale while the socket is still up.
  /// sync_peer_connected is deduped in the event log, so this refreshes one entry
  /// rather than flooding. No per-beat log line; meaningful state changes are
  /// logged at connect/disconnect/inbound time.
  private func startHeartbeat() {
    Task { [weak self] in
      while self?.isRunning == true {
        try? await Task.sleep(nanoseconds: 45_000_000_000) // best-effort: a cancelled wait ends the pause
        guard let self, self.isRunning else { return }
        let reachableNow = self.state.withLock { Array($0.reachable).sorted() }
        for peer in reachableNow { self.onReachabilityChange?(peer, true) }
      }
    }
  }

  public func stop() {
    let teardown = state.withLock { state -> (connections: [LanPeerConnection], channels: [SyncFrameChannel], waiters: [CheckedContinuation<Void, Never>], dialing: [LanPeerConnection]) in
      state.running = false
      let connections = Array(state.connections.values)
      state.connections.removeAll()
      let channels = Array(state.leaseChannels.values)
      state.leaseChannels.removeAll()
      state.activeLeases.removeAll()
      let waiters = state.leaseWaiters.values.flatMap { $0 }
      state.leaseWaiters.removeAll()
      state.leaseHeld.removeAll()
      state.inbound.removeAll()
      state.maintaining.removeAll()
      state.reachable.removeAll()
      state.headsPushFailures.removeAll()
      state.headsPushClosedAt.removeAll()
      state.dialFailureStreak.removeAll()
      state.peerReachedUsInbound.removeAll()
      state.reconnectGeneration.removeAll()
      let dialing = Array(state.dialing.values)
      state.dialing.removeAll()
      return (connections, channels, waiters, dialing)
    }
    for connection in teardown.connections { connection.close() }
    for channel in teardown.channels { channel.close() }
    for waiter in teardown.waiters { waiter.resume() }
    for connection in teardown.dialing { connection.close() }
  }

  /// Push the local heads to every connected peer (outbound and inbound) so they
  /// pull immediately. The inbound path is how the higher-id (passive) device's
  /// local changes reach the lower-id device — it writes over the socket the peer
  /// dialed; sends are serialized by NWConnection so this never corrupts framing.
  public func broadcastHeadsChanged(_ heads: SyncHeadSummary) async {
    let peers: [(String, LanPeerConnection)] = state.withLock { state in
      state.connections.map { ($0.key, $0.value) }
        + state.inbound.flatMap { peerId, conns in conns.values.map { (peerId, $0) } }
    }
    for (peerId, connection) in peers {
      guard let signed = SurfacedSyncFailure.optional("sync.lan_connection_manager.broadcast_heads_changed_13290", { try heads.signed(with: signingPrivateKeyProvider(), recipientKeyId: peerId) }) else {
        // Signing can fail transiently (e.g. keychain locked right after a background wake).
        // Don't silently swallow it — the peer would miss this change with no trace. Leave the
        // socket up so the next change / maintain loop retries once signing recovers.
        onDiagnostic?("Couldn't sign heads for \(peerId) (key unavailable); skipping this push, will retry on the next change.")
        continue
      }
      do {
        try await connection.send(.headsChanged(signed))
        // Recovered: clear the failure backoff so the next failure starts fresh.
        state.withLock { state in
          state.headsPushFailures.removeValue(forKey: peerId)
          state.headsPushClosedAt.removeValue(forKey: peerId)
        }
      } catch {
        // A failed heads push means the socket is likely dead. Closing forces the read side to
        // throw so the maintain loop redials (owned) / the peer redials (inbound). But if we just
        // closed this peer inside its current backoff window, don't close again — let the redial
        // settle instead of thrashing close→redial→fail→close on a burst of changes.
        let shouldClose: Bool = state.withLock { state in
          let failures = state.headsPushFailures[peerId] ?? 0
          let backoff = min(configuration.maxBackoffSeconds, configuration.initialBackoffSeconds * pow(2, Double(failures)))
          if let lastClosed = state.headsPushClosedAt[peerId], Date().timeIntervalSince(lastClosed) < backoff {
            return false
          }
          state.headsPushFailures[peerId] = failures + 1
          state.headsPushClosedAt[peerId] = Date()
          return true
        }
        let reason = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        if shouldClose {
          onDiagnostic?("Heads push to \(peerId) failed: \(reason); dropping the connection to reconnect.")
          connection.close()
        } else {
          onDiagnostic?("Heads push to \(peerId) failed again within backoff (\(reason)); leaving reconnect to the maintain loop.")
        }
      }
    }
  }

  // MARK: - Inbound connections (higher-id side)

  /// Register a connection the peer dialed to us (handled by the transport's
  /// passive session). We don't read it — the passive session owns its reads — we
  /// only mark the peer reachable and can write `headsChanged` over it.
  public func registerInbound(_ connection: LanPeerConnection, for peerId: String) {
    state.withLock { state in
      state.inbound[peerId, default: [:]][ObjectIdentifier(connection)] = connection
      state.peerReachedUsInbound.insert(peerId)
    }
    onDiagnostic?("Received connection from \(peerId).")
    setReachable(peerId, true)
  }

  /// Deregister a SPECIFIC inbound connection (it closed). Reachability is only
  /// cleared when no inbound connections remain AND we have no outbound — so a
  /// transient sync connection ending can't drop a live persistent connection.
  public func deregisterInbound(_ connection: LanPeerConnection, for peerId: String) {
    // Decide reachability from a SINGLE consistent snapshot: computing "no inbound left" and
    // "no outbound" in two separate lock snapshots let a connection register in the gap, so
    // a peer that just regained a socket could be wrongly marked unreachable.
    let shouldClear: Bool = state.withLock { state in
      state.inbound[peerId]?.removeValue(forKey: ObjectIdentifier(connection))
      if state.inbound[peerId]?.isEmpty == true { state.inbound.removeValue(forKey: peerId) }
      return state.inbound[peerId] == nil && state.connections[peerId] == nil
    }
    if shouldClear { setReachable(peerId, false) }
  }

  // MARK: - Sync lease (run a sync over the persistent socket)

  /// Run an active sync over the persistent outbound connection: the dispatcher
  /// routes sync frames into a per-sync channel that the supplied connection
  /// drains, so the sync and the keepalive share one socket without racing reads.
  /// Serialized PER PEER — a second concurrent sync waits for the first to finish
  /// rather than corrupting the frame stream. Throws `notConnected` if there's no
  /// live outbound connection.
  public func withConnection<T>(_ peerId: String, _ body: (SyncWireConnection) async throws -> T) async throws -> T {
    await acquireLease(peerId)
    defer { releaseLease(peerId) }
    guard let connection = state.withLock({ $0.connections[peerId] }) else {
      throw SyncProtocolError.notConnected
    }
    let channel = SyncFrameChannel(waitClock: configuration.waitClock)
    state.withLock { $0.leaseChannels[peerId] = channel }
    let leased = LeasedConnection(underlying: connection, channel: channel)
    // Publish the leased connection so the transport's leasedConnectionProvider can
    // reuse this persistent socket for the sync instead of dialing a fresh one.
    state.withLock { $0.activeLeases[peerId] = leased }
    defer {
      state.withLock { state in
        state.leaseChannels.removeValue(forKey: peerId)
        state.activeLeases.removeValue(forKey: peerId)
      }
      channel.close()
    }
    return try await body(leased)
  }

  /// The leased connection currently in use for `peerId`, if a sync is running over
  /// the persistent socket. Wire `transport.leasedConnectionProvider` to this so the
  /// active sync reuses the managed connection. Shared by iOS + the Mac helper.
  public func leasedConnection(for peerId: String) -> SyncWireConnection? {
    state.withLock { $0.activeLeases[peerId] }
  }

  /// Outcome of `managedSync`.
  public enum ManagedSyncOutcome: Sendable {
    /// We don't own a connection but the peer does (we only have its inbound), so we
    /// pushed our heads over the live socket for the owner to pull. No dialing, and
    /// nothing changed in our working tree.
    case pushedHeads
    /// A full sync ran — over the leased persistent socket if we own an outbound
    /// connection, otherwise over a freshly dialed one.
    case synced(SyncResult)
  }

  /// Sync with a paired peer according to the persistent-connection topology, in one
  /// place shared by iOS and the Mac helper:
  ///  - peer owns the only connection (we have inbound, no outbound) → push our heads
  ///    so the owner pulls; never dial (dialing the non-listening side times out).
  ///  - we own an outbound connection → run the sync over the leased socket (reuse).
  ///  - no managed connection → dial a fresh socket for this sync (fallback).
  public func managedSync(with device: PairedDevice, using coordinator: SyncCoordinator) async throws -> ManagedSyncOutcome {
    let peerId = device.id
    if !hasOutboundConnection(peerId), hasInboundConnection(peerId) {
      if let heads = try await localHeadsProvider?() { await broadcastHeadsChanged(heads) }
      return .pushedHeads
    }
    if hasOutboundConnection(peerId) {
      return .synced(try await withConnection(peerId) { _ in await coordinator.syncWithDevice(device) })
    }
    return .synced(await coordinator.syncWithDevice(device))
  }

  private func acquireLease(_ peerId: String) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let resumeNow = state.withLock { state -> Bool in
        if state.leaseHeld.contains(peerId) {
          state.leaseWaiters[peerId, default: []].append(continuation)
          return false
        }
        state.leaseHeld.insert(peerId)
        return true
      }
      if resumeNow { continuation.resume() }
    }
  }

  private func releaseLease(_ peerId: String) {
    let next = state.withLock { state -> CheckedContinuation<Void, Never>? in
      if var waiters = state.leaseWaiters[peerId], !waiters.isEmpty {
        let next = waiters.removeFirst()
        state.leaseWaiters[peerId] = waiters.isEmpty ? nil : waiters
        return next
      }
      state.leaseHeld.remove(peerId)
      return nil
    }
    next?.resume()
  }

  public func hasOutboundConnection(_ peerId: String) -> Bool { state.withLock { $0.connections[peerId] != nil } }
  public func hasInboundConnection(_ peerId: String) -> Bool { state.withLock { $0.inbound[peerId]?.isEmpty == false } }

  // MARK: - Per-peer maintenance loop

  private func maintain(_ peerId: String) {
    // Dedup: the higher-id device does not dial; it relies on the peer's inbound
    // connection so the pair keeps a single socket.
    if !shouldDial(peerId) { return }
    // Exactly one maintenance loop per peer, even across reconnect retries
    // (where `connections[peerId]` is briefly nil).
    let startNew: Bool = state.withLock { state in
      if state.maintaining.contains(peerId) { return false }
      state.maintaining.insert(peerId)
      return true
    }
    if !startNew { return }
    Task { [weak self] in
      guard let self else { return }
      defer { _ = self.state.withLock { $0.maintaining.remove(peerId) } }
      var backoff = self.configuration.initialBackoffSeconds
      while self.isRunning {
        guard let endpoint = self.state.withLock({ $0.endpoints[peerId] }) else { return }
        // Single socket: if the peer already holds a live inbound connection to us, an
        // outbound one is redundant — reachability + our heads pushes ride the inbound,
        // and the peer drives syncs over it. Dialing anyway (e.g. the peer can reach us
        // but we can't reach it) just times out on a loop. Idle until the inbound drops.
        if self.hasInboundConnection(peerId) {
          self.setReachable(peerId, true)
          self.state.withLock { $0.dialFailureStreak[peerId] = 0 }
          backoff = self.configuration.initialBackoffSeconds
          try? await Task.sleep(nanoseconds: UInt64(self.configuration.pingIntervalSeconds * 1_000_000_000)) // best-effort: a cancelled wait ends the pause
          continue
        }
        let (streak, generation) = self.state.withLock { ($0.dialFailureStreak[peerId] ?? 0, $0.reconnectGeneration[peerId, default: 0]) }
        do {
          self.state.withLock { $0.dialAttempts[peerId, default: 0] += 1 }
          if streak == 0 { self.onDiagnostic?("Connecting to \(peerId)…") }
          if let failure = self.configuration.injectedDialFailure?(peerId) { throw failure }
          let nw = NWConnection(to: endpoint, using: self.clientParametersForPeer?(peerId) ?? self.parameters)
          let connection = LanPeerConnection(connection: nw, maxFrameBytes: self.configuration.maxFrameBytes, queue: self.queue)
          connection.waitClock = self.configuration.waitClock
          if let security = self.frameSecurity {
            connection.frameCipher = LanFrameCipher(localDeviceId: self.localDeviceId, security: security, peerId: peerId)
          }
          connection.onDiagnostic = { [weak self] msg in self?.onDiagnostic?("\(peerId): \(msg)") }
          self.state.withLock { $0.dialing[peerId] = connection }
          do {
            try await connection.start(connectTimeout: self.configuration.dialTimeoutSeconds)
          } catch {
            self.state.withLock { state in if state.dialing[peerId] === connection { state.dialing[peerId] = nil } }
            throw error
          }
          self.state.withLock { state in
            if state.dialing[peerId] === connection { state.dialing[peerId] = nil }
            state.connections[peerId] = connection
            state.dialFailureStreak[peerId] = 0
          }
          self.setReachable(peerId, true)
          self.onDiagnostic?("Connected to \(peerId).")
          backoff = self.configuration.initialBackoffSeconds
          // Identify ourselves so the peer registers this inbound connection (its
          // reachability) before any sync — the ping alone is anonymous.
          if let provider = self.localHeadsProvider,
             let heads = await SurfacedSyncFailure.optional("sync.lan_connection_manager.maintain_24509", { try await provider() }),
             let signed = SurfacedSyncFailure.optional("sync.lan_connection_manager.maintain_24558", { try heads.signed(with: self.signingPrivateKeyProvider(), recipientKeyId: peerId) }) {
            _ = await SurfacedSyncFailure.optional("sync.lan_connection_manager.maintain_24654", { try await connection.send(.headsChanged(signed)) })
          }
          // We own this connection — drive a sync over it (exchanges both ways).
          self.onConnected?(peerId)
          try await self.controlSession(peerId, connection)
        } catch {
          // A sync leased on this connection fails now, not after its full read timeout
          // (it holds the repo write lock meanwhile — multi-device soak).
          let (dropped, lease) = self.state.withLock { state -> (LanPeerConnection?, SyncFrameChannel?) in
            (state.connections.removeValue(forKey: peerId), state.leaseChannels[peerId])
          }
          dropped?.close()
          lease?.close(SyncProtocolError.notConnected)
          // A failed/dropped OUTBOUND dial says nothing about whether the peer can reach
          // US — only clear reachability when there's also no live inbound connection.
          // Otherwise a futile outbound dial (e.g. we can't dial the peer, but it dialed
          // in fine) flips a genuinely-connected peer to "unreachable": it drops the peer
          // from `reachable`, the heartbeat stops re-asserting sync_peer_connected, the
          // renderer ages it out, and the emitted sync_peer_disconnected clears Connected.
          if !self.hasInboundConnection(peerId) { self.setReachable(peerId, false) }
          // Log only the first failure of a streak; the identical timeouts that follow
          // would otherwise spam the event log every backoff cycle.
          if streak == 0 {
            self.onDiagnostic?("Disconnected from \(peerId): \((error as? LocalizedError)?.errorDescription ?? error.localizedDescription)")
          }
          // If the peer has reached us inbound before, it CAN talk to us even though we
          // can't dial it — drop to max (quiet) backoff and let it drive, rather than
          // hammering futile dials.
          let reachedUsBefore = self.state.withLock { state -> Bool in
            state.dialFailureStreak[peerId, default: 0] += 1
            return state.peerReachedUsInbound.contains(peerId)
          }
          if reachedUsBefore { backoff = self.configuration.maxBackoffSeconds }
          if !self.isRunning { return }
          if await self.sleepBackoff(backoff, peerId: peerId, since: generation) {
            backoff = self.configuration.initialBackoffSeconds
          } else {
            backoff = min(self.configuration.maxBackoffSeconds, backoff * 2)
          }
        }
      }
    }
  }

  /// Sleep out a reconnect backoff in short slices; returns true (early) when
  /// `reconnectNow` or a new endpoint asked for an immediate redial — including one
  /// that arrived while the failed dial was still in flight (`generation` is sampled
  /// before the dial). Under `.eventsOnly` no deadline passes: only that wake or `stop` ends it.
  private func sleepBackoff(_ seconds: TimeInterval, peerId: String, since generation: Int) async -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    state.withLock { $0.backoffParks[peerId, default: 0] += 1 }
    while Date() < deadline || !configuration.waitClock.timesOut, isRunning {
      try? await Task.sleep(nanoseconds: 100_000_000) // best-effort: a cancelled wait ends the pause
      if state.withLock({ $0.reconnectGeneration[peerId, default: 0] }) != generation { return true }
    }
    return false
  }

  /// One dispatcher read loop + a periodic ping, run concurrently. The read loop
  /// is the SOLE reader of the socket: it routes `.pong` (keepalive), `.headsChanged`
  /// (pull trigger), and sync frames (to the active lease channel). If either task
  /// throws (drop / no-pong timeout / mid-sync error) the session ends and the
  /// peer reconnects with backoff.
  private func controlSession(_ peerId: String, _ connection: LanPeerConnection) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
      // Reader: one frame at a time. A silently-dead socket trips readTimeout
      // because pings stop producing pongs.
      let readTimeout = configuration.pingIntervalSeconds * 2 + configuration.pongTimeoutSeconds
      group.addTask { [weak self] in
        guard let self else { return }
        while self.isRunning {
          let envelope = try await connection.next(timeout: readTimeout)
          self.dispatch(peerId, envelope)
        }
      }
      // Pinger: provokes traffic so a dead link is detected promptly.
      group.addTask { [weak self] in
        guard let self else { return }
        while self.isRunning {
          try await Task.sleep(nanoseconds: UInt64(self.configuration.pingIntervalSeconds * 1_000_000_000))
          try await connection.send(.ping)
        }
      }
      // Close the socket BEFORE cancelAll: `connection.next` is backed by a timer continuation
      // that does NOT observe task cancellation, so cancelAll alone would leave the reader
      // awaiting up to readTimeout (~25s) and `withThrowingTaskGroup` would block on it that
      // whole time — stalling the maintain loop's redial. Closing makes the pending read fail
      // immediately so the group returns at once.
      defer { connection.close(); group.cancelAll() }
      try await group.next()
    }
  }

  private func dispatch(_ peerId: String, _ envelope: SyncEnvelope) {
    switch envelope {
    case .pong:
      break // keepalive; arrival is the liveness signal
    case .ping:
      Task { [weak self] in
        guard let self, let connection = self.state.withLock({ $0.connections[peerId] }) else { return }
        do { try await connection.send(.pong) }
        catch { self.onDiagnostic?("Pong to \(peerId) failed: \((error as? LocalizedError)?.errorDescription ?? error.localizedDescription).") }
      }
    case .headsChanged(let summary):
      // Validate the signature against the dialed peer's pinned key before acting
      // — otherwise (on a plaintext wire) an on-path attacker could inject a
      // headsChanged to drive spurious syncs. Bind it to this peer too.
      guard summary.deviceId == peerId,
            let pubData = peerSigningPublicKey?(peerId),
            let pub = SurfacedSyncFailure.optional("sync.lan_connection_manager.dispatch_30627", { try P256.Signing.PublicKey(rawRepresentation: pubData) }),
            (SurfacedSyncFailure.optional("sync.lan_connection_manager.dispatch_30697", { try summary.validateSignature(publicKey: pub) })) != nil else { return }
      // Direction keys are long-term and a new connection's sequence starts at 0,
      // so a captured first frame still opens. The nonce is what makes it one-shot.
      if let recordSignedNonce, !recordSignedNonce(summary.nonce) { return }
      onHeadsChangedReceived?(peerId, summary)
    default:
      // Sync frame — route to the active lease if one is running, else drop
      // (peers don't send unsolicited sync frames).
      state.withLock { $0.leaseChannels[peerId] }?.deliver(envelope)
    }
  }

  private func setReachable(_ peerId: String, _ value: Bool) {
    let changed: Bool = state.withLock { state in
      let was = state.reachable.contains(peerId)
      if value { state.reachable.insert(peerId) } else { state.reachable.remove(peerId) }
      return was != value
    }
    if changed { onReachabilityChange?(peerId, value) }
  }
}
