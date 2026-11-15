import AppIntents
import Foundation
import PoutineCapture

// Quick-capture App Intents (Q1). Compiled into BOTH the app and the widget
// extension so Controls, widgets and the Live Activity can reference them;
// the system runs them in the app process (audio recording, open-app and
// Live Activity intents), where CaptureIntentActions.handler is installed at
// launch. Behaviour lives in PoutineCapture's CaptureIntentActions (unit tested).

/// Action button / Control Center / Lock Screen / widget: press to start
/// recording without opening Poutine, press again to stop. The recording
/// shows as a Live Activity with a Stop button.
struct RecordCaptureIntent: AudioRecordingIntent {
  static let title: LocalizedStringResource = "Record a Capture"
  static let description = IntentDescription("Start recording a quick capture; run it again to stop. It becomes a task in Poutine.")
  static let isDiscoverable = true

  @MainActor
  func perform() async throws -> some IntentResult {
    _ = try await CaptureIntentActions.toggleRecording(source: "intent_record")
    return .result()
  }
}

/// The Live Activity's Stop button.
struct StopCaptureRecordingIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Stop Recording the Capture"
  static let isDiscoverable = false

  @MainActor
  func perform() async throws -> some IntentResult {
    await CaptureIntentActions.stopRecording()
    return .result()
  }
}

/// Opens Poutine straight into a focused text field for a typed capture.
struct TypeCaptureIntent: AppIntent {
  static let title: LocalizedStringResource = "Type a Capture"
  static let description = IntentDescription("Open Poutine straight into a text field to type a quick capture.")
  static let openAppWhenRun = true

  @MainActor
  func perform() async throws -> some IntentResult {
    try CaptureIntentActions.typeCapture()
    return .result()
  }
}

/// Opens the pending captures list.
struct OpenPendingCapturesIntent: AppIntent {
  static let title: LocalizedStringResource = "Pending Captures"
  static let description = IntentDescription("Show captures that are not in Poutine yet.")
  static let openAppWhenRun = true

  @MainActor
  func perform() async throws -> some IntentResult {
    try CaptureIntentActions.showPending()
    return .result()
  }
}
