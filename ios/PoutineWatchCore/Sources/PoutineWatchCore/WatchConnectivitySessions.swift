#if canImport(WatchConnectivity)
import Foundation
import os
@_exported import PoutineLogging
import PoutineLoggingOSLog
import WatchConnectivity

/// `WCSession` behind `WatchCaptureTransport`, plus the delegate callbacks the
/// capture flow needs. One per process: it becomes `WCSession.default`'s delegate.
// isolation: NSObject and WCSession are not Sendable; every handler is read and written under `handlers`.
public final class WCSessionCaptureTransport: NSObject, WatchCaptureTransport, WCSessionDelegate, @unchecked Sendable {
  private struct Handlers {
    var onCanSendChanged: (@Sendable () -> Void)?
    var onTransferFinished: (@Sendable (_ captureId: String, _ error: Error?) -> Void)?
    var onUserInfo: (@Sendable (_ userInfo: [String: Any]) -> Void)?
    var onMessage: (@Sendable (_ payload: [String: Any]) -> [String: Any])?
    var onFile: (@Sendable (_ file: URL, _ metadata: [String: Any]) -> Void)?
    var onApplicationContext: (@Sendable (_ context: [String: Any]) -> Void)?
  }

  private let handlers = OSAllocatedUnfairLock(uncheckedState: Handlers())

  /// Activation finished, reachability or the counterpart install changed — time to flush.
  public var onCanSendChanged: (@Sendable () -> Void)? {
    get { handlers.withLockUnchecked { $0.onCanSendChanged } }
    set { handlers.withLockUnchecked { $0.onCanSendChanged = newValue } }
  }
  public var onTransferFinished: (@Sendable (_ captureId: String, _ error: Error?) -> Void)? {
    get { handlers.withLockUnchecked { $0.onTransferFinished } }
    set { handlers.withLockUnchecked { $0.onTransferFinished = newValue } }
  }
  public var onUserInfo: (@Sendable (_ userInfo: [String: Any]) -> Void)? {
    get { handlers.withLockUnchecked { $0.onUserInfo } }
    set { handlers.withLockUnchecked { $0.onUserInfo = newValue } }
  }
  /// A live message that wants a reply (the iPhone answers a capture with its receipt).
  public var onMessage: (@Sendable (_ payload: [String: Any]) -> [String: Any])? {
    get { handlers.withLockUnchecked { $0.onMessage } }
    set { handlers.withLockUnchecked { $0.onMessage = newValue } }
  }
  /// iPhone only: a file arrived. The file is deleted when this returns, so store it synchronously.
  public var onFile: (@Sendable (_ file: URL, _ metadata: [String: Any]) -> Void)? {
    get { handlers.withLockUnchecked { $0.onFile } }
    set { handlers.withLockUnchecked { $0.onFile = newValue } }
  }
  /// The counterpart replaced its application context (the Learn listening
  /// player's state, iPhone → Watch). Latest wins; also read at launch through
  /// `receivedApplicationContext`.
  public var onApplicationContext: (@Sendable (_ context: [String: Any]) -> Void)? {
    get { handlers.withLockUnchecked { $0.onApplicationContext } }
    set { handlers.withLockUnchecked { $0.onApplicationContext = newValue } }
  }

  private let session: WCSession
  private static let log = PoutineNativeLogger(category: "watch-capture-session")

  public init(session: WCSession = .default) {
    PoutineOSLog.install()
    self.session = session
    super.init()
  }

  public func activate() {
    guard WCSession.isSupported() else { return }
    session.delegate = self
    session.activate()
  }

  public var canSend: Bool {
    guard WCSession.isSupported(), session.activationState == .activated else { return false }
    #if os(watchOS)
    return session.isCompanionAppInstalled
    #else
    return session.isPaired && session.isWatchAppInstalled
    #endif
  }

  public func outstandingCaptureIds() -> Set<String> {
    let files = session.outstandingFileTransfers.compactMap { $0.file.metadata?["captureId"] as? String }
    let infos = session.outstandingUserInfoTransfers.compactMap { $0.userInfo["captureId"] as? String }
    return Set(files + infos)
  }

  public func sendFile(_ url: URL, metadata: [String: Any]) {
    _ = session.transferFile(url, metadata: metadata)
  }

  public func sendUserInfo(_ userInfo: [String: Any]) {
    _ = session.transferUserInfo(userInfo)
  }

  public var isReachable: Bool {
    WCSession.isSupported() && session.activationState == .activated && session.isReachable
  }

  public func sendMessage(_ payload: [String: Any], replyHandler: @escaping @Sendable ([String: Any]) -> Void, errorHandler: @escaping @Sendable (Error) -> Void) {
    session.sendMessage(payload, replyHandler: replyHandler, errorHandler: errorHandler)
  }

  /// The newest application context from the counterpart (empty before activation).
  public var receivedApplicationContext: [String: Any] {
    guard WCSession.isSupported(), session.activationState == .activated else { return [:] }
    return session.receivedApplicationContext
  }

  /// Replaces this side's application context (latest wins; delivered in the background).
  public func updateApplicationContext(_ context: [String: Any]) throws {
    try session.updateApplicationContext(context)
  }

  // MARK: WCSessionDelegate

  public func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    if let error {
      Self.log.exception("native.watch.session.activation_failed", error, .safe(["activationState": .int(activationState.rawValue)]))
    } else {
      Self.log.info("native.watch.session.activated", .safe(["activationState": .int(activationState.rawValue)]))
    }
    handlers.withLockUnchecked { $0.onCanSendChanged }?()
  }

  public func sessionReachabilityDidChange(_ session: WCSession) {
    handlers.withLockUnchecked { $0.onCanSendChanged }?()
  }

  public func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
    if let error { Self.log.exception("native.watch.session.file_transfer_failed", error) } else { Self.log.info("native.watch.session.file_transfer_finished") }
    guard let captureId = fileTransfer.file.metadata?["captureId"] as? String else { return }
    handlers.withLockUnchecked { $0.onTransferFinished }?(captureId, error)
  }

  public func session(_ session: WCSession, didFinish userInfoTransfer: WCSessionUserInfoTransfer, error: Error?) {
    if let error { Self.log.exception("native.watch.session.user_info_transfer_failed", error) } else { Self.log.info("native.watch.session.user_info_transfer_finished") }
    guard let captureId = userInfoTransfer.userInfo["captureId"] as? String else { return }
    handlers.withLockUnchecked { $0.onTransferFinished }?(captureId, error)
  }

  public func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    Self.log.info("native.watch.session.user_info_received")
    handlers.withLockUnchecked { $0.onUserInfo }?(userInfo)
  }

  public func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
    Self.log.info("native.watch.session.message_received")
    handlers.withLockUnchecked { $0.onUserInfo }?(message)
  }

  public func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    Self.log.info("native.watch.session.message_with_reply_received")
    let current = handlers.withLockUnchecked { $0 }
    if let onMessage = current.onMessage {
      replyHandler(onMessage(message))
    } else {
      // The Watch has nothing to answer: a live receipt is handled like a queued one.
      current.onUserInfo?(message)
      replyHandler([:])
    }
  }

  public func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    Self.log.info("native.watch.session.application_context_received")
    handlers.withLockUnchecked { $0.onApplicationContext }?(applicationContext)
  }

  public func session(_ session: WCSession, didReceive file: WCSessionFile) {
    Self.log.info("native.watch.session.file_received")
    handlers.withLockUnchecked { $0.onFile }?(file.fileURL, file.metadata ?? [:])
  }

  #if os(watchOS)
  public func sessionCompanionAppInstalledDidChange(_ session: WCSession) {
    handlers.withLockUnchecked { $0.onCanSendChanged }?()
  }
  #endif

  #if os(iOS)
  public func sessionDidBecomeInactive(_ session: WCSession) {}

  public func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }

  public func sessionWatchStateDidChange(_ session: WCSession) {
    handlers.withLockUnchecked { $0.onCanSendChanged }?()
  }
  #endif
}
#endif
