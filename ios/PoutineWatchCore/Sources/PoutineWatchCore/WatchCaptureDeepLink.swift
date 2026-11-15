import Foundation

/// Links the complications / Smart Stack widget and intents open the Watch app with.
public enum WatchCaptureDeepLink {
  public enum Action: String, Sendable {
    /// Open straight into recording.
    case record
    /// Open the text field (Scribble / dictation).
    case type
  }

  public static let scheme = "poutine-watch"

  public static func url(for action: Action) -> URL {
    var components = URLComponents()
    components.scheme = scheme
    components.host = "capture"
    components.path = "/\(action.rawValue)"
    return components.url ?? URL(fileURLWithPath: "/")
  }

  public static var record: URL { url(for: .record) }
  public static var type: URL { url(for: .type) }

  public static func action(for url: URL) -> Action? {
    guard url.scheme == scheme, url.host == "capture" else { return nil }
    return Action(rawValue: url.lastPathComponent)
  }
}
