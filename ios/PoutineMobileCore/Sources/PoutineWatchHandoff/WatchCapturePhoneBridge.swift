#if canImport(WatchConnectivity) && os(iOS)
import Foundation
import os
import PoutineCapture
import PoutineSyncCore
import PoutineWatchCore
import WatchConnectivity

/// The iPhone app's WatchConnectivity endpoint for Watch captures. A capture
/// arriving from the Watch (in the background too — iOS wakes the app) is
/// stored in the shared capture outbox before its receipt goes back; the Q1
/// pipeline then transcribes it and writes the task, and the "in Poutine"
/// receipts follow.
public final class WatchCapturePhoneBridge: Sendable {
  public static let shared = WatchCapturePhoneBridge()
  /// Posted after a Watch capture is stored, so the capture pipeline can run.
  public static let captureStoredNotification = Notification.Name("PoutineWatchCaptureStored")
  static let receiptPollInterval: TimeInterval = 3
  static let log = PoutineNativeLogger(category: "watch-capture")

  private struct State {
    var transport: WCSessionCaptureTransport?
    var outbox: CaptureOutbox?
    var receipts: WatchCaptureReceiptLog?
    var pollTimer: Timer?
    var otherMessageHandler: (@Sendable ([String: Any]) -> [String: Any]?)?
    /// The Learn listening player's latest state for the Watch (`ListeningWatchState.payload`).
    var listeningState: [String: Any]?
  }

  private let state = OSAllocatedUnfairLock(uncheckedState: State())

  private init() {}

  /// Handles Watch messages that are not captures — the Learn listening
  /// player's `ListeningCommand`s (`ListeningPlayerRuntime.handleWatchMessage`).
  /// Returns the reply, or nil when the message is not its kind. This bridge
  /// stays the process's one `WCSession` delegate; set the handler before `start`.
  public func setOtherMessageHandler(_ handler: @escaping @Sendable ([String: Any]) -> [String: Any]?) {
    state.withLockUnchecked { $0.otherMessageHandler = handler }
  }

  private func handleOtherMessage(_ payload: [String: Any]) -> [String: Any]? {
    let handler = state.withLockUnchecked { $0.otherMessageHandler }
    return handler?(payload)
  }

  public func start(appGroupId: String) {
    state.withLockUnchecked { s in
    guard WCSession.isSupported(), s.transport == nil else { return }
    let outbox = CaptureOutbox.shared(appGroupId: appGroupId)
    let receipts = WatchCaptureReceiptLog(outbox: outbox)
    let sink = WatchCaptureOutboxSink(outbox: outbox, receipts: receipts)
    let transport = WCSessionCaptureTransport()
    transport.onFile = { [weak self] file, metadata in
      // Synchronous: WatchConnectivity deletes `file` when this returns.
      guard WatchCaptureTransferEnvelope.isEnvelope(metadata) else { return }
      _ = self?.handle(payload: metadata, file: file, sink: sink, replyLive: false)
    }
    transport.onUserInfo = { [weak self] userInfo in
      Self.log.info("native.watch_capture.user_info.received", .safe(["message": .string(userInfo["poutineMessage"].map { String(describing: $0) } ?? "none")]))
      guard WatchCaptureTransferEnvelope.isEnvelope(userInfo) else {
        _ = self?.handleOtherMessage(userInfo)
        return
      }
      _ = self?.handle(payload: userInfo, file: nil, sink: sink, replyLive: false)
    }
    transport.onMessage = { [weak self] payload in
      guard let self else { return [:] }
      guard WatchCaptureTransferEnvelope.isEnvelope(payload) else { return handleOtherMessage(payload) ?? [:] }
      // The reply is the receipt; nothing is replied when it could not be stored (the Watch re-queues it).
      return handle(payload: payload, file: nil, sink: sink, replyLive: true)?.payload ?? [:]
    }
    transport.onCanSendChanged = { [weak self] in
      self?.sendPendingReceipts()
      self?.sendListeningState()
    }
    s.outbox = outbox
    s.receipts = receipts
    s.transport = transport
    transport.activate()
    Self.log.info("native.watch_capture.bridge.started", .safe(["outbox": .string(outbox.directory.lastPathComponent)]))
    }
  }

  /// Sends the Learn listening player's state to the Watch Listening screen
  /// (a `ListeningWatchState` payload; the player sends one whenever what the
  /// Watch shows changes). It becomes this session's application context, so
  /// the Watch gets the newest one even when its app is not running, and is
  /// also sent live while the Watch app is reachable. Kept and re-sent when
  /// the session activates, so it may be called before `start`.
  public func sendListeningState(_ payload: [String: Any]) {
    state.withLockUnchecked { $0.listeningState = payload }
    sendListeningState()
  }

  private func sendListeningState() {
    let (transport, payload) = state.withLockUnchecked { ($0.transport, $0.listeningState) }
    guard let transport, let payload, transport.canSend else { return }
    do {
      try transport.updateApplicationContext(payload)
    } catch {
      Self.log.error("native.watch_listening.context.failed", .safe(["error": .string(String(describing: type(of: error)))]))
    }
    if transport.isReachable {
      transport.sendMessage(payload, replyHandler: { _ in }, errorHandler: { _ in })
    }
  }

  /// Sends "in Poutine" receipts for Watch captures the pipeline has saved.
  /// Call after a capture-processing pass; also polled while any are pending.
  public func sendPendingReceipts() {
    let (transport, outbox, receipts) = state.withLockUnchecked { ($0.transport, $0.outbox, $0.receipts) }
    guard let transport, let outbox, let receipts, transport.canSend else { return }
    let acks = receipts.pendingInPoutineAcks(outbox: outbox)
    for ack in acks {
      WatchCaptureReceiptSender.send(ack, over: transport)
    }
    receipts.markSent(acks.map(\.captureId))
    schedulePollIfNeeded(outbox: outbox)
  }

  /// Stores the capture, then sends its receipt (or, for a live message, returns it as the reply).
  @discardableResult
  private func handle(payload: [String: Any], file: URL?, sink: WatchCaptureOutboxSink, replyLive: Bool) -> WatchCaptureAck? {
    guard let ack = WatchCaptureInbound.handle(payload: payload, file: file, sink: sink) else {
      // Not stored (e.g. disk full): no receipt, so the Watch keeps it and re-sends.
      Self.log.error("native.watch_capture.store.failed", .safe(["captureId": .string(payload["captureId"] as? String ?? "unknown")]))
      return nil
    }
    Self.log.info("native.watch_capture.stage", .safe(["captureId": .string(ack.captureId), "stage": .string(ack.stage.rawValue)]))
    if !replyLive, let transport = state.withLockUnchecked({ $0.transport }) {
      WatchCaptureReceiptSender.send(ack, over: transport)
    }
    if ack.stage == .received {
      NotificationCenter.default.post(name: Self.captureStoredNotification, object: ack.captureId)
    }
    sendPendingReceipts()
    return ack
  }

  private func schedulePollIfNeeded(outbox: CaptureOutbox) {
    let waiting = outbox.outstandingItems().contains { $0.source == WatchCaptureOutboxSink.source }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      state.withLockUnchecked { s in
        if waiting, s.pollTimer == nil {
          s.pollTimer = Timer.scheduledTimer(withTimeInterval: Self.receiptPollInterval, repeats: true) { [weak self] _ in
            self?.sendPendingReceipts()
          }
        } else if !waiting {
          s.pollTimer?.invalidate()
          s.pollTimer = nil
        }
      }
    }
  }
}
#endif
