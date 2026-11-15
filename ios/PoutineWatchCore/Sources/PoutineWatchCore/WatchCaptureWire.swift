import Foundation

public enum WatchCaptureWireError: Error, Equatable, LocalizedError {
  case invalidFormat(String)
  case missingField(String)

  public var errorDescription: String? {
    switch self {
    case .invalidFormat(let format): "Unsupported Watch capture format: \(format)"
    case .missingField(let field): "The Watch capture is missing \(field)."
    }
  }
}

/// What the Watch sends with each capture: the `metadata` of a
/// `WCSession.transferFile` (voice, with the audio file) or the whole
/// `transferUserInfo` payload (text). Property-list values only.
public struct WatchCaptureTransferEnvelope: Equatable, Sendable {
  public static let format = "poutine.watch_capture.v2"
  public static let messageKey = "poutineMessage"
  public static let messageValue = "watchCapture"

  public var captureId: String
  public var createdAt: Date
  public var mode: WatchCaptureMode
  public var text: String?
  public var durationSeconds: Double?
  public var sourceDeviceId: String

  public init(captureId: String, createdAt: Date, mode: WatchCaptureMode, text: String? = nil, durationSeconds: Double? = nil, sourceDeviceId: String) {
    self.captureId = captureId
    self.createdAt = createdAt
    self.mode = mode
    self.text = text
    self.durationSeconds = durationSeconds
    self.sourceDeviceId = sourceDeviceId
  }

  public init(item: WatchCaptureItem, sourceDeviceId: String) {
    self.init(captureId: item.captureId, createdAt: item.createdAt, mode: item.mode, text: item.text, durationSeconds: item.durationSeconds, sourceDeviceId: sourceDeviceId)
  }

  public var payload: [String: Any] {
    var payload: [String: Any] = [
      Self.messageKey: Self.messageValue,
      "format": Self.format,
      "captureId": captureId,
      "createdAt": createdAt.timeIntervalSince1970,
      "mode": mode.rawValue,
      "sourceDeviceId": sourceDeviceId,
    ]
    if let text { payload["text"] = text }
    if let durationSeconds { payload["durationSeconds"] = durationSeconds }
    return payload
  }

  public static func isEnvelope(_ payload: [String: Any]) -> Bool {
    payload[messageKey] as? String == messageValue
  }

  public static func decode(_ payload: [String: Any]) throws -> WatchCaptureTransferEnvelope {
    let format = payload["format"] as? String ?? ""
    guard format == Self.format else { throw WatchCaptureWireError.invalidFormat(format) }
    guard let captureId = payload["captureId"] as? String, !captureId.isEmpty else { throw WatchCaptureWireError.missingField("captureId") }
    guard let createdAt = payload["createdAt"] as? Double else { throw WatchCaptureWireError.missingField("createdAt") }
    guard let mode = (payload["mode"] as? String).flatMap(WatchCaptureMode.init(rawValue:)) else { throw WatchCaptureWireError.missingField("mode") }
    guard let sourceDeviceId = payload["sourceDeviceId"] as? String, !sourceDeviceId.isEmpty else { throw WatchCaptureWireError.missingField("sourceDeviceId") }
    let text = payload["text"] as? String
    if mode == .text, (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      throw WatchCaptureWireError.missingField("text")
    }
    return WatchCaptureTransferEnvelope(
      captureId: captureId,
      createdAt: Date(timeIntervalSince1970: createdAt),
      mode: mode,
      text: text,
      durationSeconds: payload["durationSeconds"] as? Double,
      sourceDeviceId: sourceDeviceId
    )
  }
}

/// The iPhone's receipt for a Watch capture, sent back with `transferUserInfo`.
public struct WatchCaptureAck: Equatable, Sendable {
  public enum Stage: String, Sendable {
    /// Durably in the iPhone's capture outbox — the Watch may delete its audio.
    case received
    /// Transcribed (voice) and written into the vault as a task.
    case inPoutine
    /// Rejected for good (malformed); never sent for a retryable failure.
    case failed
  }

  public static let messageKey = "poutineMessage"
  public static let messageValue = "watchCaptureAck"

  public var captureId: String
  public var stage: Stage
  public var title: String?
  public var error: String?

  public init(captureId: String, stage: Stage, title: String? = nil, error: String? = nil) {
    self.captureId = captureId
    self.stage = stage
    self.title = title
    self.error = error
  }

  public var payload: [String: Any] {
    var payload: [String: Any] = [Self.messageKey: Self.messageValue, "captureId": captureId, "stage": stage.rawValue]
    if let title { payload["title"] = title }
    if let error { payload["error"] = error }
    return payload
  }

  public static func decode(_ payload: [String: Any]) -> WatchCaptureAck? {
    guard payload[messageKey] as? String == messageValue,
          let captureId = payload["captureId"] as? String,
          let stage = (payload["stage"] as? String).flatMap(Stage.init(rawValue:))
    else { return nil }
    return WatchCaptureAck(captureId: captureId, stage: stage, title: payload["title"] as? String, error: payload["error"] as? String)
  }
}
