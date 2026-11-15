import AppIntents
import Foundation
import PoutineWatchCore

/// Action button (Apple Watch Ultra), Siri and Shortcuts: opens the app
/// straight into recording. The Watch records; the iPhone transcribes.
struct StartWatchCaptureIntent: AppIntent {
  static let title: LocalizedStringResource = "Record Poutine Capture"
  static let description = IntentDescription("Start recording a voice capture. It becomes a task in Poutine on your iPhone.")
  static let openAppWhenRun = true

  @MainActor
  func perform() async throws -> some IntentResult {
    WatchCaptureController.shared.startRecording()
    return .result()
  }
}

/// Siri / Shortcuts with dictated text: saved to the Watch outbox and sent to the iPhone.
struct CaptureWatchTextIntent: AppIntent {
  static let title: LocalizedStringResource = "Capture Poutine Task"
  static let description = IntentDescription("Save text as a Poutine task. It is sent to your iPhone.")
  static let openAppWhenRun = false

  @Parameter(title: "Text", requestValueDialog: "What do you want to capture?")
  var text: String

  init() {
    self.text = ""
  }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let controller = WatchCaptureController.shared
    controller.saveText(text)
    if let message = controller.message, !message.isEmpty {
      return .result(dialog: IntentDialog(stringLiteral: message))
    }
    return .result(dialog: "Saved on Watch. It'll be in Poutine shortly.")
  }
}

struct WatchPoutineAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartWatchCaptureIntent(),
      phrases: ["Record in \(.applicationName)", "Capture in \(.applicationName)"],
      shortTitle: "Record",
      systemImageName: "mic.fill"
    )
    AppShortcut(
      intent: CaptureWatchTextIntent(),
      phrases: ["Add a task in \(.applicationName)", "Capture a task in \(.applicationName)"],
      shortTitle: "Add Task",
      systemImageName: "checkmark.circle"
    )
  }
}
