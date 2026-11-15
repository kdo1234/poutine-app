import Foundation

public enum CaptureIntentError: Error, Equatable, LocalizedError {
  case appUnavailable
  case emptyText

  public var errorDescription: String? {
    switch self {
    case .appUnavailable: "Poutine couldn't start capturing. Open Poutine once, then try again."
    case .emptyText: "There was nothing to capture."
    }
  }
}

public enum CaptureToggleResult: Equatable, Sendable {
  case started
  case stopped
}

/// What the app process provides to the capture App Intents. The app
/// installs one at launch (before any intent can run).
@MainActor
public protocol CaptureIntentHandling: AnyObject {
  var isRecording: Bool { get }
  func startRecording(source: String) async throws
  func stopRecording() async
  /// The native typed-capture composer (opens with the keyboard up).
  func presentComposer(target: CaptureTarget)
  func presentPending()
  func captureText(_ text: String, target: CaptureTarget, source: String) throws -> CaptureItem
  /// Processes the outbox (inside its keep-alive window) for at most `seconds`: an intent
  /// that does not open the app waits here before it returns, so iOS does not suspend the
  /// app between the outbox add and the vault write.
  func finishCaptures(waitingAtMost seconds: Double) async
}

/// The behaviour behind every quick-capture App Intent (Action button,
/// Control Center / Lock Screen controls, Home Screen widget, the recording
/// Live Activity's Stop button, Siri and Shortcuts). The intents themselves
/// only forward here, so this is where they are unit tested.
@MainActor
public enum CaptureIntentActions {
  public static var handler: (any CaptureIntentHandling)?

  /// Press to start / press to stop. With the microphone off the typed
  /// composer opens instead (and the error explains why).
  public static func toggleRecording(source: String) async throws -> CaptureToggleResult {
    let handler = try requireHandler()
    if handler.isRecording {
      await handler.stopRecording()
      return .stopped
    }
    do {
      try await handler.startRecording(source: source)
      return .started
    } catch CaptureOutboxError.microphoneDenied {
      handler.presentComposer(target: .captureDefault)
      throw CaptureOutboxError.microphoneDenied
    }
  }

  public static func stopRecording() async {
    guard let handler, handler.isRecording else { return }
    await handler.stopRecording()
  }

  public static func typeCapture(target: CaptureTarget = .captureDefault) throws {
    try requireHandler().presentComposer(target: target)
  }

  public static func showPending() throws {
    try requireHandler().presentPending()
  }

  /// Siri / Shortcuts capture with dictated or typed text: straight into the outbox.
  @discardableResult
  public static func quickCapture(text: String?, kind: QuickCaptureObjectKind?, source: String?) throws -> CaptureItem {
    let trimmed = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { throw CaptureIntentError.emptyText }
    let target: CaptureTarget = switch kind {
    case .note?: .note
    case .task?: .task
    case nil: .captureDefault
    default: .captureDefault
    }
    return try requireHandler().captureText(trimmed, target: target, source: source ?? "siri")
  }

  /// How long a background intent waits for its capture to reach the vault before returning
  /// (the keep-alive window and the BG fallback cover the rest).
  public static let backgroundFinishWait: Double = 10

  /// Siri / Shortcuts capture from an intent that does not open the app: into the outbox,
  /// then processed before the intent returns (bounded), never left for the next launch.
  @discardableResult
  public static func quickCaptureInBackground(text: String?, kind: QuickCaptureObjectKind?, source: String?) async throws -> CaptureItem {
    let item = try quickCapture(text: text, kind: kind, source: source)
    await handler?.finishCaptures(waitingAtMost: backgroundFinishWait)
    return item
  }

  private static func requireHandler() throws -> any CaptureIntentHandling {
    guard let handler else { throw CaptureIntentError.appUnavailable }
    return handler
  }
}
