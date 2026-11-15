import Foundation
import Network
import PoutineSyncCore
import Synchronization

private final class LanPeerSendState: Sendable {
  private let resumed = Mutex(false)
  /// The first caller wins. A send completion and its timeout can both arrive.
  func claim() -> Bool {
    resumed.withLock { resumed in
      if resumed { return false }
      resumed = true
      return true
    }
  }
  var isResumed: Bool { resumed.withLock { $0 } }
}

/// Async wrapper around a single `NWConnection` that speaks the sync wire
/// protocol: length-prefixed frames carrying JSON `SyncEnvelope`s.
///
/// TCP is reliable and ordered, so framing is just `LengthPrefixedFramer` and
/// there is no per-chunk ACK bookkeeping (unlike the BLE transport). One
/// connection carries a full sync session (heads exchange, then bundle
/// transfer in either direction).
public final class LanPeerConnection: Sendable {
  /// What a `.waiting` dial does once the lock is released.
  private struct DialWaitStep: Sendable {
    var logWaiting = false
    var restartAfter: TimeInterval?
    var failDial = false
  }

  private struct State {
    var decoder: LengthPrefixedFramer.Decoder
    var started = false
    var startResumed = false
    var loggedWaiting = false
    /// Dial restarts after `.waiting(EADDRINUSE / EADDRNOTAVAIL)` (`localAddressRestartDelay`).
    var localAddressRestarts = 0
    var loggedPath = false
    var onDiagnostic: (@Sendable (String) -> Void)?
    var frameCipher: LanFrameCipher?
    /// The last frame's kind each way, for the stall trace.
    var lastReceivedKind = "none"
    var lastSentKind = "none"
  }

  private let connection: NWConnection
  /// Handlers run here. Peer state is `state` under `lock`, so a handler can take the lock
  /// and the lock never calls `queue.sync`.
  private let queue: DispatchQueue
  private let codec = SyncEnvelopeCodec()
  private let lock = Mutex(())
  /// The inbound FIFO, the parked `next` waiters and the stored failure.
  private let frames = SyncFrameChannel()
  // isolation: the state holds an Error existential, which is not Sendable; every read and write holds `lock`.
  nonisolated(unsafe) private var state: State

  /// Optional human-readable dial diagnostics (endpoint + NWConnection state/error).
  /// Set by the dialer (connection manager / transport) to surface WHY an outbound
  /// connection can't establish — `.waiting(error)` carries the real reason (refused /
  /// no-route / policy denial) that a bare connect-timeout otherwise hides.
  public var onDiagnostic: (@Sendable (String) -> Void)? {
    get { lock.withLock { _ in state.onDiagnostic } }
    set { lock.withLock { _ in state.onDiagnostic = newValue } }
  }

  /// Session encryption (`LanFrameSecurity`). Set before `start()`; nil ⇒
  /// cleartext frames (pairing-only / security-off transports).
  public var frameCipher: LanFrameCipher? {
    get { lock.withLock { _ in state.frameCipher } }
    set { lock.withLock { _ in state.frameCipher = newValue } }
  }

  /// How a dial, a send and a wait for the next frame end (`LanWaitClock`). Set before `start()`.
  public var waitClock: LanWaitClock {
    get { frames.waitClock }
    set { frames.waitClock = newValue }
  }

  public init(connection: NWConnection, maxFrameBytes: Int, queue: DispatchQueue) {
    self.connection = connection
    self.queue = queue
    self.state = State(decoder: LengthPrefixedFramer.Decoder(maxFrameBytes: maxFrameBytes))
  }

  public func start(connectTimeout: TimeInterval = 12) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        let began = self.lock.withLock { _ -> Bool in
          if self.state.started { return false }
          self.state.started = true
          return true
        }
        if !began {
          continuation.resume()
          return
        }
        let endpointLabel = String(describing: self.connection.endpoint)
        self.diagnose("dialing \(endpointLabel) (timeout \(Int(max(1, connectTimeout)))s)")
        // NWConnection to a refused/unreachable host parks in `.waiting` and
        // retries indefinitely; bound establishment so unreachable peers fail
        // fast instead of hanging.
        let clock = self.lock.withLock { _ in self.frames.waitClock }
        clock.after(max(1, connectTimeout), on: self.queue, waitingFor: "dial \(endpointLabel)", pending: {
          !self.lock.withLock { _ in self.state.startResumed }
        }) {
          let shouldFail = self.lock.withLock { _ -> Bool in
            if self.state.startResumed { return false }
            self.state.startResumed = true
            return true
          }
          guard shouldFail else { return }
          // Capture the address NWConnection actually resolved + tried — this is the
          // concrete evidence of WHICH endpoint it dialed (e.g. a non-LAN-routable
          // global IPv6 vs a reachable link-local), since `.preparing` → silent timeout
          // otherwise hides it.
          let resolved = self.connection.currentPath?.remoteEndpoint.map { String(describing: $0) } ?? "unresolved"
          self.diagnose("dial timed out after \(Int(max(1, connectTimeout)))s — \(endpointLabel) — resolved remote \(resolved)")
          self.connection.cancel()
          continuation.resume(throwing: SyncProtocolError.timedOut)
        }
        // NWConnection can emit .failed then .cancelled; resume the start
        // continuation at most once (guarded by `startResumed`) and route any later failure to `fail`.
        // Path diagnostics: did a network path to the endpoint ever become satisfied
        // (TCP-reachable) and over which interface? "satisfied via [wifi]" but still a
        // timeout ⇒ app-level (listener not accepting); never satisfied ⇒ routing /
        // resolution (e.g. only an AWDL path the dialer can't use). Logged once.
        self.connection.pathUpdateHandler = { path in
          let first = self.lock.withLock { _ -> Bool in
            if self.state.loggedPath { return false }
            self.state.loggedPath = true
            return true
          }
          guard first else { return }
          let interfaces = path.availableInterfaces.map { "\($0.type)" }.joined(separator: ",")
          let remote = path.remoteEndpoint.map { String(describing: $0) } ?? "unresolved"
          self.diagnose("dial path \(path.status) via [\(interfaces)] → \(remote) — \(endpointLabel)")
        }
        self.connection.stateUpdateHandler = { nwState in
          self.handleDialState(nwState, endpointLabel: endpointLabel, continuation: continuation)
        }
        self.connection.start(queue: self.queue)
      }
    }
  }

  /// Apply one `NWConnection` state event. Continuations resume and the connection is
  /// cancelled or restarted only after `lock` is released.
  private func handleDialState(
    _ nwState: NWConnection.State,
    endpointLabel: String,
    continuation: CheckedContinuation<Void, Error>
  ) {
    switch nwState {
    case .preparing:
      diagnose("dial preparing — \(endpointLabel)")
    case .waiting(let error):
      // The real reason the connect can't proceed (refused / no route / policy
      // denial). Log once — NWConnection re-emits .waiting as it retries.
      let step = lock.withLock { _ -> DialWaitStep in
        var step = DialWaitStep()
        if !state.loggedWaiting {
          state.loggedWaiting = true
          step.logWaiting = true
        }
        if let delay = Self.localAddressRestartDelay(after: error, restarts: state.localAddressRestarts) {
          // No local port to dial from: NWConnection stays `.waiting` and never tries again
          // by itself, so restart it once the backoff passes, on either clock.
          state.localAddressRestarts += 1
          step.restartAfter = delay
          return step
        }
        // Under `.eventsOnly` no dial deadline ends the retries, so this event is the failure.
        if !frames.waitClock.timesOut, !state.startResumed {
          state.startResumed = true
          step.failDial = true
        }
        return step
      }
      if step.logWaiting { diagnose("dial waiting — \(describeNWError(error)) — \(endpointLabel)") }
      if let delay = step.restartAfter {
        queue.asyncAfter(deadline: .now() + delay) {
          let resumed = self.lock.withLock { _ in self.state.startResumed }
          if !resumed { self.connection.restart() }
        }
        return
      }
      if step.failDial {
        connection.cancel()
        continuation.resume(throwing: error)
      }
    case .ready:
      let resume = lock.withLock { _ -> Bool in
        let resume = !state.startResumed
        if resume { state.startResumed = true }
        return resume
      }
      diagnose("dial ready — \(endpointLabel)")
      if resume { continuation.resume() }
      receiveLoop()
    case .failed(let error):
      let resumeStart = lock.withLock { _ -> Bool in
        if state.startResumed { return false }
        state.startResumed = true
        return true
      }
      diagnose("dial failed — \(describeNWError(error)) — \(endpointLabel)")
      if resumeStart { continuation.resume(throwing: error) } else { fail(error) }
    case .cancelled:
      let resumeStart = lock.withLock { _ -> Bool in
        if state.startResumed { return false }
        state.startResumed = true
        return true
      }
      if resumeStart {
        continuation.resume(throwing: SyncProtocolError.notConnected)
      } else {
        fail(SyncProtocolError.notConnected)
      }
    default:
      break
    }
  }

  /// How long a dial waits before it restarts after `error`, or nil when `error` is not a busy
  /// local address. EADDRINUSE and EADDRNOTAVAIL mean the dialer has no local port to dial from:
  /// when loopback churn (a gate's local servers) holds the whole ephemeral range in TIME_WAIT, a
  /// dial gets EADDRNOTAVAIL, or EADDRINUSE on the local port of its own earlier connection to the
  /// same peer, whose 4-tuple is still in TIME_WAIT (FLAKE-Y3: 9 of 9 captured collisions; every
  /// fresh dial got that port again). Ports free as TIME_WAIT ends (2 MSL, 30 s), but NWConnection waits for a path
  /// change that never comes, so the dial restarts itself: at once on the first, then backing off
  /// to 1 s. The dial deadline (`.wall`) still ends it.
  static func localAddressRestartDelay(after error: NWError, restarts: Int) -> TimeInterval? {
    guard case .posix(let code) = error, code == .EADDRINUSE || code == .EADDRNOTAVAIL else { return nil }
    return restarts == 0 ? 0 : min(1, 0.05 * pow(2, Double(restarts - 1)))
  }

  public func send(_ envelope: SyncEnvelope) async throws {
    let timeout: TimeInterval = 30
    let payload = try codec.encode(envelope)
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        // Don't attempt a send on an already-failed connection.
        if let failure = self.frames.storedFailure {
          continuation.resume(throwing: failure)
          return
        }
        // Seal on the connection queue (the cipher's sequence state lives here), not under the lock.
        let cipher = self.lock.withLock { _ in self.state.frameCipher }
        let frame: Data
        do {
          frame = LengthPrefixedFramer.encode(try cipher?.outbound(payload, envelope: envelope) ?? payload)
        } catch {
          continuation.resume(throwing: error)
          return
        }
        let sendState = LanPeerSendState()
        let finish: @Sendable (Error?) -> Void = { error in
          guard sendState.claim() else { return }
          if let error { continuation.resume(throwing: error) } else { continuation.resume() }
        }
        // Bound the send: a stalled/half-dead socket can leave `contentProcessed`
        // un-called (e.g. backpressure after the peer vanished), which would otherwise
        // hang the entire sync session forever — there was no timeout here, unlike
        // start()/next().
        let kind = Self.kind(of: envelope)
        let clock = self.lock.withLock { _ -> LanWaitClock in
          self.state.lastSentKind = kind
          return self.frames.waitClock
        }
        clock.after(max(1, timeout), on: self.queue, waitingFor: "send \(kind) to \(self.connection.endpoint)", pending: { !sendState.isResumed }) {
          finish(SyncProtocolError.timedOut)
        }
        self.connection.send(content: frame, completion: .contentProcessed { error in finish(error) })
      }
    }
  }

  /// Await the next inbound envelope (FIFO). Throws on connection failure or
  /// after `timeout` seconds with no envelope. Frames that arrived before the
  /// connection failed are still delivered first (`SyncFrameChannel`): a peer's
  /// final signed refusal is typically followed by its close.
  public func next(timeout: TimeInterval) async throws -> SyncEnvelope {
    try await frames.next(timeout: timeout, waitingFor: { [self] in
      lock.withLock { _ in "next frame from \(connection.endpoint) (last received \(state.lastReceivedKind), last sent \(state.lastSentKind))" }
    })
  }

  public func close() {
    queue.async {
      self.connection.cancel()
      // Resolves any pending waiter so no CheckedContinuation leaks at teardown
      // (the .cancelled state callback may not arrive before the owning Task/process tears down).
      self.frames.close()
    }
  }

  private func diagnose(_ message: String) {
    let sink = lock.withLock { _ in state.onDiagnostic }
    sink?(message)
  }

  private func receiveLoop() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
      guard let self else { return }
      if let error {
        self.fail(error)
        return
      }
      if let data, !data.isEmpty {
        let payloads: [Data]
        do {
          payloads = try self.lock.withLock { _ in try self.state.decoder.append(data) }
        } catch {
          self.fail(error)
          return
        }
        for payload in payloads {
          let cipher = self.lock.withLock { _ in self.state.frameCipher }
          do {
            let envelope: SyncEnvelope
            if let cipher {
              envelope = try cipher.inbound(payload, decodeCleartext: { try self.codec.decode($0) })
            } else {
              envelope = try self.codec.decode(payload)
            }
            self.deliver(envelope)
          } catch {
            self.fail(error)
            return
          }
        }
      }
      if isComplete {
        self.fail(SyncProtocolError.notConnected)
        return
      }
      self.receiveLoop()
    }
  }

  /// An envelope's case name (`heads`, `bundleChunk`), never its contents.
  private static func kind(of envelope: SyncEnvelope) -> String {
    Mirror(reflecting: envelope).children.first?.label ?? String(describing: envelope)
  }

  private func deliver(_ envelope: SyncEnvelope) {
    lock.withLock { _ in state.lastReceivedKind = Self.kind(of: envelope) }
    frames.deliver(envelope)
  }

  private func fail(_ error: Error) {
    frames.close(error)
  }
}

/// Human-readable NWError with the underlying code, so dial diagnostics distinguish
/// connection-refused (peer not listening) from no-route/host-unreachable (wrong
/// endpoint / different subnet) from a policy denial (Local Network not granted).
func describeNWError(_ error: NWError) -> String {
  switch error {
  case .posix(let code): return "posix \(code.rawValue) \(code)"
  case .dns(let code): return "dns \(code)"
  case .tls(let status): return "tls \(status)"
  case .wifiAware(let code): return "wifiAware \(code)"
  @unknown default: return String(describing: error)
  }
}
