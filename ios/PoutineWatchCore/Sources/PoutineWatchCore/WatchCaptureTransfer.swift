import Foundation
import Synchronization

/// What the coordinator needs from WatchConnectivity (a fake in tests).
public protocol WatchCaptureTransport: AnyObject, Sendable {
  /// The session is activated and the counterpart app is installed.
  var canSend: Bool { get }
  /// Capture ids WatchConnectivity is still delivering (it keeps these queued across disconnects and relaunches).
  func outstandingCaptureIds() -> Set<String>
  func sendFile(_ url: URL, metadata: [String: Any])
  func sendUserInfo(_ userInfo: [String: Any])
  /// The counterpart app is running and reachable for a live message right now.
  var isReachable: Bool { get }
  /// A live message (`WCSession.sendMessage`); exactly one handler is called.
  func sendMessage(_ payload: [String: Any], replyHandler: @escaping @Sendable ([String: Any]) -> Void, errorHandler: @escaping @Sendable (Error) -> Void)
}

public extension WatchCaptureTransport {
  var isReachable: Bool { false }

  func sendMessage(_ payload: [String: Any], replyHandler: @escaping @Sendable ([String: Any]) -> Void, errorHandler: @escaping @Sendable (Error) -> Void) {
    errorHandler(CocoaError(.featureUnsupported))
  }
}

/// Sends the iPhone's receipts to the Watch: live when the Watch app is
/// reachable (instant status), else — or if that fails — queued with
/// `transferUserInfo`. Receipts are idempotent, so a duplicate is harmless.
public enum WatchCaptureReceiptSender {
  public static func send(_ ack: WatchCaptureAck, over transport: WatchCaptureTransport) {
    let payload = ack.payload
    guard transport.isReachable else {
      transport.sendUserInfo(payload)
      return
    }
    let queued = QueuedPayload(payload: payload)
    transport.sendMessage(payload, replyHandler: { _ in }, errorHandler: { [weak transport] _ in
      transport?.sendUserInfo(queued.payload)
    })
  }
}

/// Moves captures from the Watch outbox to the iPhone: voice with
/// `transferFile` (audio + envelope metadata), text with `transferUserInfo`.
/// Both are queued by the system and survive disconnects; the iPhone dedupes
/// by capture id, so re-sending is always safe. The Watch keeps the audio
/// until the iPhone's `received` receipt.
public final class WatchCaptureTransferCoordinator: Sendable {
  /// A `.sending` capture WatchConnectivity no longer lists (lost across a kill) is re-sent after this.
  public static let sendingGracePeriod: TimeInterval = 30
  /// A delivered capture with no receipt from the iPhone is re-sent after this.
  public static let ackTimeout: TimeInterval = 10 * 60

  private let outbox: WatchCaptureOutbox
  private let transport: WatchCaptureTransport
  private let sourceDeviceId: String
  private let now: @Sendable () -> Date

  private struct State: Sendable {
    /// Called when a live reply changed a capture's status (refresh the UI).
    var onChange: (@Sendable () -> Void)?
    /// Queued text captures already offered live while the iPhone has been reachable.
    var liveOffered: Set<String> = []
  }

  private let state = Mutex(State())

  /// Called when a live reply changed a capture's status (refresh the UI).
  public var onChange: (@Sendable () -> Void)? {
    get { state.withLock { $0.onChange } }
    set { state.withLock { $0.onChange = newValue } }
  }

  public init(outbox: WatchCaptureOutbox, transport: WatchCaptureTransport, sourceDeviceId: String, now: @escaping @Sendable () -> Date = { Date() }) {
    self.outbox = outbox
    self.transport = transport
    self.sourceDeviceId = sourceDeviceId
    self.now = now
  }

  /// Queues every capture that is not already on its way. Returns the capture ids sent.
  @discardableResult
  public func flush() -> [String] {
    state.withLock { state in flushLocked(&state) }
  }

  private func flushLocked(_ state: inout State) -> [String] {
    guard transport.canSend else { return [] }
    let outstanding = transport.outstandingCaptureIds()
    let current = now()
    var sent: [String] = []
    for item in outbox.items().reversed() where needsSending(item, outstanding: outstanding, now: current) {
      let envelope = WatchCaptureTransferEnvelope(item: item, sourceDeviceId: sourceDeviceId)
      switch item.mode {
      case .voice:
        guard let audioURL = outbox.audioURL(for: item) else { continue }
        transport.sendFile(audioURL, metadata: envelope.payload)
      case .text:
        if transport.isReachable { state.liveOffered.insert(item.captureId) }
        sendText(envelope.payload, live: transport.isReachable, fallbackToQueue: true)
      }
      outbox.markSending(captureId: item.captureId)
      sent.append(item.captureId)
    }
    offerQueuedTextLive(&state)
    return sent
  }

  /// Queued text already on its way still waits for WatchConnectivity; once
  /// the iPhone app is reachable, offer it live too for an instant receipt.
  private func offerQueuedTextLive(_ state: inout State) {
    guard transport.isReachable else {
      state.liveOffered.removeAll()
      return
    }
    for item in outbox.items() where item.mode == .text && (item.status == .sending || item.status == .delivered) {
      guard state.liveOffered.insert(item.captureId).inserted else { continue }
      let envelope = WatchCaptureTransferEnvelope(item: item, sourceDeviceId: sourceDeviceId)
      sendText(envelope.payload, live: true, fallbackToQueue: false)
    }
  }

  /// Text goes live when the iPhone app is reachable (its reply is the
  /// receipt), queued otherwise; a failed or unanswered live message falls
  /// back to the queue.
  private func sendText(_ payload: [String: Any], live: Bool, fallbackToQueue: Bool) {
    guard live else {
      transport.sendUserInfo(payload)
      return
    }
    let queued = QueuedPayload(payload: payload)
    transport.sendMessage(payload, replyHandler: { [weak self] reply in
      guard let self else { return }
      if self.receive(reply) {
        self.onChange?()
      } else if fallbackToQueue {
        self.transport.sendUserInfo(queued.payload)
      }
    }, errorHandler: { [weak self] _ in
      guard let self else { return }
      if fallbackToQueue { self.transport.sendUserInfo(queued.payload) }
    })
  }

  /// WatchConnectivity finished (or failed) a file / user-info transfer.
  public func transferFinished(captureId: String, error: Error?) {
    if let error {
      outbox.markTransferFailed(captureId: captureId, error: error.localizedDescription)
    } else {
      outbox.markDelivered(captureId: captureId)
    }
  }

  /// Applies a receipt from the iPhone. Returns false for anything that is not one.
  @discardableResult
  public func receive(_ userInfo: [String: Any]) -> Bool {
    guard let ack = WatchCaptureAck.decode(userInfo) else { return false }
    outbox.apply(ack)
    return true
  }

  private func needsSending(_ item: WatchCaptureItem, outstanding: Set<String>, now: Date) -> Bool {
    switch item.status {
    case .saved:
      !outstanding.contains(item.captureId)
    case .sending:
      !outstanding.contains(item.captureId) && now.timeIntervalSince(item.updatedAt) >= Self.sendingGracePeriod
    case .delivered:
      !outstanding.contains(item.captureId) && now.timeIntervalSince(item.updatedAt) >= Self.ackTimeout
    case .recording, .sent, .inPoutine, .failed:
      false
    }
  }
}

/// The iPhone's durable capture outbox, seen from the Watch handoff.
public protocol WatchCaptureSink: Sendable {
  /// Stores the capture durably before returning (copying `audioFile`, which
  /// WatchConnectivity deletes afterwards). Must be idempotent by capture id.
  func accept(_ envelope: WatchCaptureTransferEnvelope, audioFile: URL?) throws
}

/// iPhone side of the handoff: decode, store, and answer with a receipt.
public enum WatchCaptureInbound {
  /// Returns the receipt to send back, or nil when the capture could not be
  /// stored right now (disk full, …): the Watch keeps it and re-sends later.
  public static func handle(payload: [String: Any], file: URL?, sink: WatchCaptureSink) -> WatchCaptureAck? {
    let envelope: WatchCaptureTransferEnvelope
    do {
      envelope = try WatchCaptureTransferEnvelope.decode(payload)
    } catch {
      return WatchCaptureAck(captureId: payload["captureId"] as? String ?? "", stage: .failed, error: error.localizedDescription)
    }
    if envelope.mode == .voice, file == nil {
      return WatchCaptureAck(captureId: envelope.captureId, stage: .failed, error: WatchCaptureWireError.missingField("audio").localizedDescription)
    }
    do {
      try sink.accept(envelope, audioFile: envelope.mode == .voice ? file : nil)
      return WatchCaptureAck(captureId: envelope.captureId, stage: .received)
    } catch {
      return nil
    }
  }
}

// isolation: a message kept for a transport's callback, which may run on another thread. Its values are
// property-list values, never changed after this is made, so sharing it is safe.
private struct QueuedPayload: @unchecked Sendable {
  let payload: [String: Any]
}
