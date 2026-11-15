import Foundation

#if canImport(ActivityKit) && os(iOS)
import ActivityKit

/// The Live Activity shown while a quick-capture recording runs (required
/// for an `AudioRecordingIntent`: Action button / Control Center / Lock
/// Screen start recording without opening the app). Shared by the app, which
/// starts it, and the widget extension, which renders it with a Stop button.
public struct CaptureRecordingAttributes: ActivityAttributes {
  public struct ContentState: Codable, Hashable, Sendable {
    /// recording | paused | saving | saved
    public var phase: String
    /// When recording started (drives the live timer).
    public var startedAt: Date
    /// The auto-stop deadline (2-minute cap).
    public var endsAt: Date
    public var message: String?

    public init(phase: String, startedAt: Date, endsAt: Date, message: String? = nil) {
      self.phase = phase
      self.startedAt = startedAt
      self.endsAt = endsAt
      self.message = message
    }
  }

  public var captureId: String
  public var target: String

  public init(captureId: String, target: String) {
    self.captureId = captureId
    self.target = target
  }
}
#endif

/// Cross-process "the outbox changed" ping (Share/Safari extensions → app).
/// A Darwin notification carries no data; the app re-reads the outbox.
public enum CaptureSignals {
  public static let outboxChanged = "app.poutine.capture.outboxChanged"

  public static func postOutboxChanged() {
    CFNotificationCenterPostNotification(
      CFNotificationCenterGetDarwinNotifyCenter(),
      CFNotificationName(outboxChanged as CFString),
      nil,
      nil,
      true
    )
  }
}
