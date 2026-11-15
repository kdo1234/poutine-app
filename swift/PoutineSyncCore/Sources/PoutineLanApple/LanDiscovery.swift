import Crypto
import Foundation
import Network
import dnssd
import PoutineSyncCore
import Synchronization

/// Bonjour/mDNS discovery for the LAN sync transport.
///
/// Each device advertises `_poutine-sync._tcp` with a TXT record carrying only `pv` (the LAN
/// protocol version), a rotating opaque `tag` (`LanDiscoveryTag`, PV5), optional rotation hints
/// (`rh`) and, only while a pairing code is shown, one `pt` (`PairingLocator`): no device id,
/// name, public key, repo, vault id or Ollama port, so nothing stable reaches strangers on the
/// network. A paired peer recognises the tag from the keys in its trust store; the device id,
/// name, vault id and Ollama sharing then travel inside the sealed, signed heads exchange. `pt`
/// is made from the pairing code, so only a device holding the code finds the advertiser, and the
/// identity it needs to answer arrives in a `PairingOffer` sealed under that code. Identity is
/// still proven by the P256-signed handshake; a tag only says where to dial.
public enum LanDiscovery {
  public static let serviceType = "_poutine-sync._tcp"
  /// The LAN sync wire version (`pv`), from shared/contracts/vault-format.json. A peer on
  /// another one is refused (`VaultFormatGate.lanProtocolRefusal`).
  public static let protocolVersion = VaultFormatContract.lanProtocolVersion

  /// Strip control characters (incl. newlines/escapes) and clamp to the mDNS TXT
  /// budget so a peer-advertised or signed device name can never inject newlines/
  /// escapes into UI or logs, or persist an over-long value. Shared by the
  /// authenticated rename path and the cleartext discovery path so both sanitize
  /// identically. 63 chars matches the local device-name clamp.
  public static func sanitizedDeviceName(_ raw: String) -> String {
    let stripped = String(raw.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return String(stripped.prefix(63))
  }

  /// Build the advertised TXT record: `pv` + this epoch's `tag`, plus the `pt` locator while a
  /// pairing code is shown (never the code, nor any key or name).
  /// `rotationHints` (`rh`, `LanDiscoveryTag.encodeRotationHints`): present while a paired peer has
  /// not learned this device's rotated tag key yet.
  public static func makeTxtRecord(tag: String, pairingLocator: String? = nil, rotationHints: String? = nil) -> [String: String] {
    var entries: [String: String] = ["pv": protocolVersion, "tag": tag]
    if let rotationHints { entries["rh"] = rotationHints }
    if let pairingLocator { entries["pt"] = pairingLocator }
    return entries
  }

  /// Encode a TXT dictionary to its on-wire `Data` form.
  public static func encodeTxt(_ entries: [String: String]) -> Data {
    NWTXTRecord(entries).data
  }

  /// Parse a TXT record into its raw fields, or nil if it is not a Poutine sync
  /// advertisement (no `pv`, or neither a tag nor a pairing locator).
  public static func parseTxt(_ txt: NWTXTRecord) -> RawAdvertisement? {
    func entry(_ key: String) -> String? {
      if case let .string(value)? = txt.getEntry(for: key), !value.isEmpty { return value }
      return nil
    }
    guard let version = entry("pv") else { return nil }
    let tag = entry("tag")
    let locator = entry("pt")
    guard tag != nil || locator != nil else { return nil }
    return RawAdvertisement(protocolVersion: version, tag: tag, pairingLocator: locator, rotationHints: entry("rh"))
  }

  /// A TXT record as advertised: opaque until matched against the trust store.
  public struct RawAdvertisement: Equatable, Sendable {
    public var protocolVersion: String
    public var tag: String?
    /// `pt`: the pairing locator, present only while the advertiser shows a pairing code.
    public var pairingLocator: String?
    /// `rh`: rotation hints for the paired peers that have not learned the advertiser's rotated tag key.
    public var rotationHints: String?
    public init(protocolVersion: String, tag: String?, pairingLocator: String? = nil, rotationHints: String? = nil) {
      self.rotationHints = rotationHints
      self.protocolVersion = protocolVersion
      self.tag = tag
      self.pairingLocator = pairingLocator
    }
  }

  /// A recognised advertisement: a paired peer (or this device) whose tag matched, or a
  /// device whose pairing locator this device is looking for.
  public struct Advertisement: Equatable, Sendable {
    public var deviceId: String
    public var deviceName: String
    public var protocolVersion: String
    /// The instance serves this device's vault (its tag's vault half matched, or either
    /// side is unstamped). A device advertises one instance per mounted vault.
    public var servesThisVault: Bool
    /// Set when the record is a pairing advertisement whose locator this device asked for;
    /// then `deviceId` is `PairingLocator.endpointKey` and `deviceName` is empty.
    public var pairingLocator: String?
    public init(deviceId: String, deviceName: String, protocolVersion: String, servesThisVault: Bool, pairingLocator: String? = nil) {
      self.deviceId = deviceId
      self.deviceName = deviceName
      self.protocolVersion = protocolVersion
      self.servesThisVault = servesThisVault
      self.pairingLocator = pairingLocator
    }
  }

  /// Match a raw advertisement: a tag made with one of `candidates`' tag keys names that
  /// device (a paired peer from the trust store, or this device itself); else a rotation hint
  /// made with the key this device shares with a candidate (`hintKey`) names that peer, which
  /// rotated its tag key since it last synced with this device; otherwise a pairing locator in
  /// `wantedLocators` (derived from a code this device holds) names the device showing it. nil = a stranger's record.
  public static func recognise(
    _ raw: RawAdvertisement, candidates: [PairedDevice], localVaultId: String?, at date: Date = Date(),
    wantedLocators: Set<String> = [],
    hintKey: (PairedDevice) -> SymmetricKey? = { _ in nil }
  ) -> Advertisement? {
    func advertisement(_ candidate: PairedDevice, _ match: LanDiscoveryTag.Match) -> Advertisement {
      Advertisement(deviceId: candidate.id, deviceName: candidate.name, protocolVersion: raw.protocolVersion,
                    servesThisVault: match.servesVault)
    }
    if let tag = raw.tag {
      for candidate in candidates {
        guard let key = LanDiscoveryTag.key(candidate.tagKey) else { continue }
        if let match = LanDiscoveryTag.match(tag, key: key, localVaultId: localVaultId, at: date) { return advertisement(candidate, match) }
      }
    }
    if let hints = raw.rotationHints {
      for candidate in candidates {
        guard let key = hintKey(candidate) else { continue }
        if let match = LanDiscoveryTag.matchRotationHint(hints, key: key, localVaultId: localVaultId, at: date) { return advertisement(candidate, match) }
      }
    }
    guard let locator = raw.pairingLocator, wantedLocators.contains(locator) else { return nil }
    return Advertisement(deviceId: PairingLocator.endpointKey(token: locator), deviceName: "", protocolVersion: raw.protocolVersion,
                         servesThisVault: false, pairingLocator: locator)
  }
}

/// Browses for `_poutine-sync._tcp` peers and reports each RECOGNISED advertisement
/// (`resolve`: a paired peer's tag or a pairing code) with its connectable endpoint.
/// Strangers' records are skipped.
/// When a removed Bonjour instance counts as its device leaving rather than a tag rotation
/// replacing it. Every advertiser publishes a new instance just after each tag epoch boundary
/// (`LanDiscoveryTag.nextRotation`); a slow re-registration can show the new instance later
/// than the base grace, which reported the device lost and found again (a flicker), so a
/// removal near a boundary waits `rotationGraceSeconds`. Elsewhere `base` keeps a departure prompt.
enum LanRemovalGrace {
  /// How near an epoch boundary (either side: device clocks differ) a removal counts as a rotation.
  static let rotationWindowSeconds: TimeInterval = 60
  static let rotationGraceSeconds: TimeInterval = 20

  static func seconds(removedAt date: Date, base: TimeInterval) -> TimeInterval {
    let sinceBoundary = date.timeIntervalSince1970.truncatingRemainder(dividingBy: LanDiscoveryTag.epochSeconds)
    let nearBoundary = min(sinceBoundary, LanDiscoveryTag.epochSeconds - sinceBoundary) <= rotationWindowSeconds
    return nearBoundary ? max(base, rotationGraceSeconds) : base
  }

  /// A live instance names the removed one's device for the same vault (it replaced it).
  static func isReplaced(_ removed: LanDiscovery.Advertisement, among live: [LanDiscovery.Advertisement]) -> Bool {
    live.contains { $0.deviceId == removed.deviceId && $0.servesThisVault == removed.servesThisVault }
  }
}

public final class LanServiceBrowser: Sendable {
  /// Browse callbacks and public methods run here (`queue.async` only, never `queue.sync`).
  /// Mutable state is `state` under `lock`, so a callback takes the lock and the lock never
  /// calls back onto `queue`.
  private let queue: DispatchQueue
  private enum BrowserPhase { case starting, ready, waiting, failed, cancelled }
  private struct State {
    var browser: LanBrowsing?
    /// Lifecycle phase of the current browser. `starting`/`ready`/`waiting` all
    /// mean an NWBrowser exists and is issuing mDNS queries (or will as soon as
    /// permission/network allows), so it must NOT be torn down by a "re-scan" —
    /// doing so mid-startup aborts the initial query and misses a peer that is
    /// already advertising. Only `failed`/`cancelled` (or no browser) is rebuilt.
    var phase: BrowserPhase = .starting
    /// The most recent result set the browser surfaced, kept so `reresolve()` can
    /// re-resolve the host:port of peers it already sees WITHOUT a teardown.
    var latestResults: [LanBrowseResult] = []
    /// The one pending recheck and the results it looks at: the latest browse change's
    /// unrecognised ones.
    var pendingRecheck: DispatchWorkItem?
    var recheckResults: [LanBrowseResult] = []
    /// The removal-grace checks still to run (`reportRemovalAfterGrace`), by id, so stop() can
    /// cancel them: a stopped discovery reports no peer leaving.
    var pendingRemovals: [UInt64: DispatchWorkItem] = [:]
    var nextRemovalId: UInt64 = 0
    /// Which browser is current: bumped each time one is dropped, so a dropped browser's late
    /// callbacks (queued before its cancel, or its own `.cancelled`) are told apart and ignored.
    var browserGeneration: UInt64 = 0
    /// Makes the browse (`NWLanBrowser` in the app) and runs its delayed work (`queue` in the app).
    var makeBrowser: () -> LanBrowsing
    var scheduler: LanBrowserScheduling
  }

  private let lock = Mutex(())
  // isolation: LanBrowsing, the non-Sendable makeBrowser closure, LanBrowserScheduling and
  // DispatchWorkItem are not Sendable; every read and write holds `lock`.
  nonisolated(unsafe) private var state: State
  private let onResult: @Sendable (LanDiscovery.Advertisement, NWEndpoint) -> Void
  /// Matches a raw TXT record against the trust store (`LanDiscovery.recognise`).
  private let resolve: @Sendable (LanDiscovery.RawAdvertisement) -> LanDiscovery.Advertisement?
  /// A removed instance is reported only if no other live instance names the same device
  /// and vault this long after: an advertiser replaces its instance at every tag rotation.
  private let removalGraceSeconds: TimeInterval
  /// How long after an unrecognised browse result it is looked at once more: just past the
  /// paired-peers cache's lifetime (`LanPairedPeersCache.defaultTtlSeconds`).
  static let recheckDelaySeconds: TimeInterval = LanPairedPeersCache.defaultTtlSeconds + 0.5
  /// A peer left the network (the browser removed its result). Carries the deviceId so the
  /// transport can drop its endpoint and the UI can mark it gone.
  private let onRemoved: (@Sendable (String) -> Void)?
  /// Like `onRemoved`, with the removed instance's whole advertisement (its vault id):
  /// a device advertises one instance per mounted vault, so a removal is per vault.
  private let onAdvertisementRemoved: (@Sendable (LanDiscovery.Advertisement) -> Void)?
  /// Surfaces browser lifecycle for diagnostics: "ready", "found N peer(s)",
  /// "waiting: <reason>" (commonly Local Network permission not yet granted),
  /// or "failed: <reason>". Without this the UI can't explain an empty result.
  private let onStateChange: (@Sendable (String) -> Void)?
  /// Our own deviceId. When set, the browser never surfaces our own advertisement
  /// through `onResult` (Bonjour reflects it back), so neither platform lists
  /// itself as a discoverable peer. nil disables the filter.
  private let localDeviceId: String?
  /// Called when the browser sees our own advertisement (filtered from `onResult`),
  /// so the UI can say "saw our own advertisement" instead of looking empty/stuck.
  private let onSelfDiscovered: (@Sendable (LanDiscovery.Advertisement) -> Void)?
  /// Z13: the browser is waiting because Local Network is off for this app.
  private let onLocalNetworkDenied: (@Sendable () -> Void)?

  public convenience init(queue: DispatchQueue = DispatchQueue(label: "app.poutine.lan-sync.browser"),
                          localDeviceId: String? = nil,
                          onStateChange: (@Sendable (String) -> Void)? = nil,
                          onRemoved: (@Sendable (String) -> Void)? = nil,
                          onAdvertisementRemoved: (@Sendable (LanDiscovery.Advertisement) -> Void)? = nil,
                          onSelfDiscovered: (@Sendable (LanDiscovery.Advertisement) -> Void)? = nil,
                          onLocalNetworkDenied: (@Sendable () -> Void)? = nil,
                          removalGraceSeconds: TimeInterval = 3,
                          resolve: @escaping @Sendable (LanDiscovery.RawAdvertisement) -> LanDiscovery.Advertisement?,
                          onResult: @escaping @Sendable (LanDiscovery.Advertisement, NWEndpoint) -> Void) {
    self.init(queue: queue, makeBrowser: { NWLanBrowser() }, scheduler: DispatchLanBrowserScheduler(queue: queue),
              localDeviceId: localDeviceId, onStateChange: onStateChange, onRemoved: onRemoved,
              onAdvertisementRemoved: onAdvertisementRemoved, onSelfDiscovered: onSelfDiscovered,
              onLocalNetworkDenied: onLocalNetworkDenied, removalGraceSeconds: removalGraceSeconds,
              resolve: resolve, onResult: onResult)
  }

  /// The seam: a test passes its own browser and scheduler (`LanBrowsing`, `LanBrowserScheduling`).
  init(queue: DispatchQueue,
       makeBrowser: @escaping () -> LanBrowsing,
       scheduler: LanBrowserScheduling,
       localDeviceId: String? = nil,
       onStateChange: (@Sendable (String) -> Void)? = nil,
       onRemoved: (@Sendable (String) -> Void)? = nil,
       onAdvertisementRemoved: (@Sendable (LanDiscovery.Advertisement) -> Void)? = nil,
       onSelfDiscovered: (@Sendable (LanDiscovery.Advertisement) -> Void)? = nil,
       onLocalNetworkDenied: (@Sendable () -> Void)? = nil,
       removalGraceSeconds: TimeInterval = 3,
       resolve: @escaping @Sendable (LanDiscovery.RawAdvertisement) -> LanDiscovery.Advertisement?,
       onResult: @escaping @Sendable (LanDiscovery.Advertisement, NWEndpoint) -> Void) {
    self.queue = queue
    self.state = State(makeBrowser: makeBrowser, scheduler: scheduler)
    self.resolve = resolve
    self.removalGraceSeconds = removalGraceSeconds
    self.localDeviceId = localDeviceId
    self.onStateChange = onStateChange
    self.onRemoved = onRemoved
    self.onAdvertisementRemoved = onAdvertisementRemoved
    self.onSelfDiscovered = onSelfDiscovered
    self.onLocalNetworkDenied = onLocalNetworkDenied
    self.onResult = onResult
  }

  public func start() {
    queue.async { self.startLocked() }
  }

  /// Force a fresh re-scan for peers (the "Find Device on Network" action).
  ///
  /// A passive NWBrowser reliably catches services that *announce after* it
  /// starts, but does NOT re-surface a peer that was already advertising before
  /// it pressed Find Device unless it issues a new query — which is exactly the
  /// "Device 1 shows its pairing code, THEN Device 2 taps Find Device, and
  /// nothing appears" failure. So a live (`ready`/`waiting`) browser is torn
  /// down and rebuilt to emit a fresh mDNS query; the rebuilt browser is also
  /// continuous, so it keeps catching peers that appear later and re-queries on
  /// mDNS backoff until the already-advertising peer answers.
  ///
  /// The one case we must NOT rebuild is a browser that is still `starting`: it
  /// has not finished its initial query yet, and cancelling it mid-flight aborts
  /// that query. (The plugin also avoids calling restart() immediately after
  /// first creating the browser.)
  public func restart() {
    queue.async {
      let starting = self.lock.withLock { _ in
        self.state.browser != nil && self.state.phase == .starting
      }
      if starting {
        self.onStateChange?("discovery starting up; watching for peers")
        return
      }
      self.dropBrowserLocked()
      self.lock.withLock { _ in self.state.phase = .starting }
      self.onStateChange?("re-scanning the network for peers…")
      self.startLocked()
    }
  }

  /// Re-resolve the host:port of every peer the browser currently sees, WITHOUT
  /// tearing the browser down.
  ///
  /// NWBrowser does NOT re-notify when a same-named service changes only its port
  /// (the peer restarted on a new ephemeral port): `browseResultsChangedHandler`
  /// stays silent and the previously-resolved endpoint goes stale, so dials get
  /// refused. A fresh `DNSServiceResolve` of the still-present service yields the
  /// live port. This is the safe counterpart to `restart()`, which cancels the
  /// browser — a cold one rarely repopulates within a dial window, so it would
  /// lose a peer it had already found (the exact "press Sync, never dials" bug).
  public func reresolve() {
    queue.async {
      let results = self.lock.withLock { _ in self.state.latestResults }
      guard !results.isEmpty else {
        self.onStateChange?("re-resolving peers: none currently visible")
        return
      }
      for result in results {
        guard let advertisement = self.advertisement(of: result) else { continue }
        if let localDeviceId = self.localDeviceId, advertisement.deviceId == localDeviceId { continue }
        self.onStateChange?("re-resolving current port for \(advertisement.deviceName)")
        self.deliverResolved(advertisement, result.endpoint)
      }
    }
  }

  /// Must be called on `queue`. Creates the browser (`makeBrowser`) if one isn't already live.
  private func startLocked() {
    let generation: UInt64? = lock.withLock { _ in
      guard state.browser == nil else { return nil }
      state.phase = .starting
      return state.browserGeneration
    }
    guard let generation else { return }
    let browser = lock.withLock { _ in state.makeBrowser }()
    browser.stateUpdateHandler = { [weak self] update in
      guard let self, let change = self.phaseChange(for: update, generation: generation) else { return }
      self.onStateChange?(change.message)
      if change.localNetworkDenied { self.onLocalNetworkDenied?() }
    }
    browser.resultsChangedHandler = { [weak self] results, removed in
      guard let self else { return }
      let current = self.lock.withLock { _ -> Bool in
        guard self.state.browserGeneration == generation else { return false }
        self.state.latestResults = results
        return true
      }
      guard current else { return }
      for result in removed {
        if let advertisement = self.advertisement(of: result) { self.reportRemovalAfterGrace(advertisement) }
      }
      self.onStateChange?("found \(results.count) service(s)")
      self.recheckLater(results.filter { !self.handle($0) })
    }
    browser.start(queue: queue)
    lock.withLock { _ in state.browser = browser }
  }

  /// The lifecycle message for `update`, when `generation` is still the current browser.
  private func phaseChange(for update: NWBrowser.State, generation: UInt64) -> (message: String, localNetworkDenied: Bool)? {
    lock.withLock { _ in
      guard state.browserGeneration == generation else { return nil }
      switch update {
      case .ready:
        state.phase = .ready
        return ("ready", false)
      case .waiting(let error):
        state.phase = .waiting
        return ("waiting: \(error.localizedDescription)", isLocalNetworkDenied(error))
      case .failed(let error):
        state.phase = .failed
        return ("failed: \(error.localizedDescription)", false)
      case .cancelled:
        state.phase = .cancelled
        return ("cancelled", false)
      default:
        return nil
      }
    }
  }

  /// Must be called on `queue`. Surfaces one browse result; false if its advertisement was not
  /// recognised (a stranger, or a paired peer the trust-store read behind `resolve` did not yet list).
  private func handle(_ result: LanBrowseResult) -> Bool {
    guard case let .bonjour(txtRecord) = result.metadata else {
      // A _poutine-sync._tcp instance with no TXT metadata. Surface it so an
      // empty/odd result set is explainable rather than silently dropped.
      onStateChange?("saw a service with no TXT record (skipped)")
      return true
    }
    guard let raw = LanDiscovery.parseTxt(txtRecord) else {
      onStateChange?("saw a service with an unrecognized TXT record (skipped)")
      return true
    }
    guard let advertisement = resolve(raw) else {
      onStateChange?("saw an unpaired device's advertisement (skipped)")
      return false
    }
    onStateChange?("resolved advertisement from \(advertisement.deviceName) (pv \(advertisement.protocolVersion), pairing \(advertisement.pairingLocator != nil ? "yes" : "no"))")
    // Bonjour reflects our own advertisement back to us; never surface self as
    // a peer. Filtered here so both platforms share the behavior.
    if let localDeviceId, advertisement.deviceId == localDeviceId {
      onSelfDiscovered?(advertisement)
      return true
    }
    deliverResolved(advertisement, result.endpoint)
    return true
  }

  /// Must be called on `queue`. Looks again, once, at results `resolve` did not recognise, after
  /// the paired-peers cache has expired: a trust change another process made (not through the
  /// engine, which clears the cache itself) is otherwise unseen until the next browse change.
  /// One recheck is pending at a time: a later browse change only replaces the results it looks
  /// at (the browser's current unrecognised ones, so a gone instance is not looked at), and a
  /// change with none left cancels it.
  private func recheckLater(_ unrecognised: [LanBrowseResult]) {
    enum Plan { case cancel, keep, schedule }
    let plan: Plan = lock.withLock { _ in
      state.recheckResults = unrecognised
      if unrecognised.isEmpty { return .cancel }
      if state.pendingRecheck != nil { return .keep }
      return .schedule
    }
    switch plan {
    case .cancel:
      cancelRecheck()
    case .keep:
      return
    case .schedule:
      let scheduler = lock.withLock { _ in state.scheduler }
      let item = scheduler.schedule(after: Self.recheckDelaySeconds) { [weak self] in
        guard let self else { return }
        let results = self.lock.withLock { _ in self.state.recheckResults }
        self.cancelRecheck()
        for result in results { _ = self.handle(result) }
      }
      lock.withLock { _ in state.pendingRecheck = item }
    }
  }

  /// Must be called on `queue`.
  private func cancelRecheck() {
    let pending = lock.withLock { _ -> DispatchWorkItem? in
      let pending = state.pendingRecheck
      state.pendingRecheck = nil
      state.recheckResults = []
      return pending
    }
    pending?.cancel()
  }

  /// Must be called on `queue`. The recognised advertisement of a browse result, if any.
  private func advertisement(of result: LanBrowseResult) -> LanDiscovery.Advertisement? {
    guard case let .bonjour(txtRecord) = result.metadata, let raw = LanDiscovery.parseTxt(txtRecord) else { return nil }
    return resolve(raw)
  }

  /// Must be called on `queue`. Reports `advertisement` gone unless, after the grace
  /// (`LanRemovalGrace`), a live instance still names the same device for the same vault.
  private func reportRemovalAfterGrace(_ advertisement: LanDiscovery.Advertisement) {
    let grace = LanRemovalGrace.seconds(removedAt: Date(), base: removalGraceSeconds)
    let (id, scheduler) = lock.withLock { _ in
      let id = state.nextRemovalId
      state.nextRemovalId += 1
      return (id, state.scheduler)
    }
    let item = scheduler.schedule(after: grace) { [weak self] in
      guard let self else { return }
      let latest = self.lock.withLock { _ in
        self.state.pendingRemovals[id] = nil
        return self.state.latestResults
      }
      let live = latest.compactMap { self.advertisement(of: $0) }
      guard !LanRemovalGrace.isReplaced(advertisement, among: live) else { return }
      self.onStateChange?("\(advertisement.deviceName) left the network")
      self.onRemoved?(advertisement.deviceId)
      self.onAdvertisementRemoved?(advertisement)
    }
    lock.withLock { _ in state.pendingRemovals[id] = item }
  }

  /// Resolve the browser's raw Bonjour `.service` endpoint to a concrete
  /// `.hostPort` (the `.local.` hostname + port) before handing it to the
  /// transport, then deliver via `onResult`.
  ///
  /// WHY: dialing the raw `.service` endpoint with `NWConnection` stalls when the
  /// peer is IPv6-only and advertises a non-LAN-routable global IPv6 — the
  /// connection's path goes `.satisfied` but it never reaches `.ready` and times
  /// out, with the resolved address never surfacing. `nc <host> <port>` to the same
  /// service succeeds because it connects to the resolved `.local.` hostname and the
  /// OS Happy-Eyeballs to the reachable (link-local) address. Connecting to a
  /// `.hostPort(.name("…​.local"))` endpoint mirrors that. On resolve failure we fall
  /// back to the raw `.service` endpoint (prior behavior), so this can only help.
  private func deliverResolved(_ advertisement: LanDiscovery.Advertisement, _ endpoint: NWEndpoint) {
    guard case let .service(name, type, domain, _) = endpoint else {
      onResult(advertisement, endpoint)
      return
    }
    onStateChange?("resolving address for \(advertisement.deviceName): name=\(name) type=\(type) domain=\(domain)")
    resolveBonjourHostPort(name: name, type: type, domain: domain, on: queue, timeout: 4) { [weak self] host, port, errorCode in
      guard let self else { return }
      if let host, let nwPort = NWEndpoint.Port(rawValue: port) {
        self.onStateChange?("dial address for \(advertisement.deviceName): \(host):\(port)")
        self.onResult(advertisement, .hostPort(host: .name(host, nil), port: nwPort))
      } else {
        self.onStateChange?("address resolve failed for \(advertisement.deviceName) (dnssd err \(errorCode)); using service endpoint")
        self.onResult(advertisement, endpoint)
      }
    }
  }

  /// Must be called on `queue`. Cancels the browser and forgets what it reported, its results and
  /// the recheck of them, so nothing only it saw is delivered, re-resolved or keeps a peer present
  /// after a restart. A removal it reported still runs its grace, against the next browser's results.
  private func dropBrowserLocked() {
    cancelRecheck()
    let browser = lock.withLock { _ in state.browser }
    browser?.cancel()
    lock.withLock { _ in
      state.browser = nil
      state.browserGeneration += 1
      state.latestResults = []
    }
  }

  /// Ends discovery: no browse result, recheck or "peer left" is reported after it.
  public func stop() {
    queue.async {
      self.dropBrowserLocked()
      let removals = self.lock.withLock { _ -> [DispatchWorkItem] in
        let removals = Array(self.state.pendingRemovals.values)
        self.state.pendingRemovals = [:]
        return removals
      }
      for removal in removals { removal.cancel() }
    }
  }
}

/// Holder for an in-flight `DNSServiceResolve` that returns the FRESHEST answer,
/// not the first. The DNS callback and the settle timer both touch the answer, so
/// that state is under a lock.
///
/// WHY take the freshest: `DNSServiceResolve` can deliver a cached SRV first (which,
/// after a peer restarts on a new port, carries the STALE port) and a live update a
/// moment later. Finishing on the first answer would dial the dead port (refused). So
/// each answer is recorded as the current best and a short `settle` timer fires after
/// the first answer; whatever is newest when it fires wins. The overall `timeout`
/// bounds the wait when no answer ever arrives.
private final class BonjourResolveOp: Sendable {
  private struct State {
    var sdRef: DNSServiceRef?
    var context: UnsafeMutableRawPointer?
    var done = false
    var bestHost: String?
    var bestPort: UInt16 = 0
    var settleScheduled = false
  }

  private let lock = Mutex(())
  // isolation: DNSServiceRef and the unmanaged context are not Sendable; every read and write holds `lock`.
  nonisolated(unsafe) private var state = State()
  private let queue: DispatchQueue
  private let settle: TimeInterval
  private let completion: @Sendable (String?, UInt16, Int32) -> Void

  init(on queue: DispatchQueue, settle: TimeInterval, completion: @escaping @Sendable (String?, UInt16, Int32) -> Void) {
    self.queue = queue
    self.settle = settle
    self.completion = completion
  }

  func setContext(_ context: UnsafeMutableRawPointer) {
    lock.withLock { _ in state.context = context }
  }

  func setSdRef(_ sdRef: DNSServiceRef?) {
    lock.withLock { _ in state.sdRef = sdRef }
  }

  /// Record an answer; the latest one seen wins. Arms the settle timer on the first.
  func record(host: String, port: UInt16) {
    let arm = lock.withLock { _ -> Bool in
      if state.done { return false }
      state.bestHost = host
      state.bestPort = port
      if state.settleScheduled { return false }
      state.settleScheduled = true
      return true
    }
    if arm {
      queue.asyncAfter(deadline: .now() + settle) { [weak self] in self?.finish(errorCode: 0) }
    }
  }

  /// Complete with the freshest recorded answer, or `errorCode` if none arrived.
  func finish(errorCode: Int32) {
    let outcome: (host: String?, port: UInt16, error: Int32)? = lock.withLock { _ in
      if state.done { return nil }
      state.done = true
      if let sdRef = state.sdRef { DNSServiceRefDeallocate(sdRef); state.sdRef = nil }
      let outcome: (host: String?, port: UInt16, error: Int32) = if let host = state.bestHost {
        (host, state.bestPort, 0)
      } else {
        (nil, 0, errorCode)
      }
      if let context = state.context {
        Unmanaged<BonjourResolveOp>.fromOpaque(context).release()
        state.context = nil
      }
      return outcome
    }
    if let outcome { completion(outcome.host, outcome.port, outcome.error) }
  }
}

/// Resolve a Bonjour service instance (`name`/`type`/`domain`) to its `.local.`
/// hostname + host-order port via the dnssd C API, dispatched on `queue`. Calls
/// `completion(nil, 0, err)` on error or after `timeout` (err -1 = timed out). The
/// dispatch-queue variant is used (not `NetService`) so it works without a run loop
/// on the Mac CLI helper. The C API wants a bare regtype/domain, so any trailing dot
/// the NWEndpoint carries is stripped.
private func resolveBonjourHostPort(name: String, type: String, domain: String,
                                    on queue: DispatchQueue, timeout: TimeInterval,
                                    settle: TimeInterval = 0.6,
                                    completion: @escaping @Sendable (String?, UInt16, Int32) -> Void) {
  let regType = type.hasSuffix(".") ? String(type.dropLast()) : type
  let regDomain = domain.isEmpty ? "local" : (domain.hasSuffix(".") ? String(domain.dropLast()) : domain)
  let op = BonjourResolveOp(on: queue, settle: settle, completion: completion)
  let context = Unmanaged.passRetained(op).toOpaque()
  op.setContext(context)
  let reply: DNSServiceResolveReply = { _, _, _, errorCode, _, hosttarget, port, _, _, ctx in
    guard let ctx else { return }
    let op = Unmanaged<BonjourResolveOp>.fromOpaque(ctx).takeUnretainedValue()
    // Record every successful answer (the freshest wins via the settle window). Ignore
    // a non-fatal error code — a live answer may still arrive before the timeout.
    if errorCode == kDNSServiceErr_NoError, let hosttarget {
      op.record(host: String(cString: hosttarget), port: UInt16(bigEndian: port))
    }
  }
  var sdRef: DNSServiceRef?
  // ForceMulticast: re-query the link instead of trusting a possibly-stale cached SRV,
  // so a peer that moved to a new ephemeral port resolves to its CURRENT port.
  let err = DNSServiceResolve(&sdRef, DNSServiceFlags(kDNSServiceFlagsForceMulticast), 0,
                              name, regType, regDomain, reply, context)
  guard err == kDNSServiceErr_NoError, let sdRef else {
    queue.async { op.finish(errorCode: err) }
    return
  }
  op.setSdRef(sdRef)
  DNSServiceSetDispatchQueue(sdRef, queue)
  queue.asyncAfter(deadline: .now() + timeout) { op.finish(errorCode: -1) }
}

/// Z13: Local Network is off for this app. A listener or browser then waits with the DNS-SD
/// policy denial; any other wait (no Wi-Fi) is not a permission problem.
func isLocalNetworkDenied(_ error: NWError) -> Bool {
  if case .dns(let code) = error { return code == DNSServiceErrorType(kDNSServiceErr_PolicyDenied) }
  return false
}
