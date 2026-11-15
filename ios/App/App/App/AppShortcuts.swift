import AppIntents
import Foundation
import PoutineCapture
import UIKit

// MARK: - Poutine App Intents

/// Creates a task from spoken or typed text (Siri asks for it). Q1: goes
/// through the zero-loss capture outbox — the old version opened a
/// `poutine://new/task` link that no URL scheme or web handler served.
struct CreateTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Create Task"
  static let description = IntentDescription("Create a new task in Poutine.")
  static let openAppWhenRun = false

  @Parameter(title: "Title", description: "The task title.", requestValueDialog: "What's the task?")
  var title: String

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let item = try await CaptureIntentActions.quickCaptureInBackground(text: title, kind: .task, source: "shortcut_create_task")
    return .result(dialog: "Added \(CaptureTitle.firstSentence(of: item.text)).")
  }
}

/// Creates a note from spoken or typed text, through the capture outbox.
struct CreateNoteIntent: AppIntent {
  static let title: LocalizedStringResource = "Create Note"
  static let description = IntentDescription("Create a new note in Poutine.")
  static let openAppWhenRun = false

  @Parameter(title: "Title", description: "The note text.", requestValueDialog: "What's the note about?")
  var title: String

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    try await CaptureIntentActions.quickCaptureInBackground(text: title, kind: .note, source: "shortcut_create_note")
    return .result(dialog: "Noted.")
  }
}

/// Opens Poutine to today's tasks.
struct TodayTasksIntent: AppIntent {
  static let title: LocalizedStringResource = "Today's Tasks"
  static let description = IntentDescription("Open today's tasks in Poutine.")
  static let openAppWhenRun = true

  @MainActor
  func perform() async throws -> some IntentResult {
    if let url = URL(string: "poutine://tasks?filter=today") {
      await UIApplication.shared.open(url)
    }
    return .result()
  }
}

/// Opens Poutine filtered to urgent tasks.
struct UrgentTasksIntent: AppIntent {
  static let title: LocalizedStringResource = "Urgent Tasks"
  static let description = IntentDescription("Open urgent tasks in Poutine.")
  static let openAppWhenRun = true

  @MainActor
  func perform() async throws -> some IntentResult {
    if let url = URL(string: "poutine://tasks?filter=urgent") {
      await UIApplication.shared.open(url)
    }
    return .result()
  }
}

enum CaptureObjectKind: String, AppEnum {
  case note
  case task

  static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Capture Type")
  static let caseDisplayRepresentations: [CaptureObjectKind: DisplayRepresentation] = [
    .note: DisplayRepresentation(title: "Note"),
    .task: DisplayRepresentation(title: "Task"),
  ]

  var coreKind: QuickCaptureObjectKind {
    switch self {
    case .note: return .note
    case .task: return .task
    }
  }
}

/// Captures a durable inbox note or task without opening the full Poutine interface.
struct QuickCaptureIntent: AppIntent {
  static let title: LocalizedStringResource = "Quick Capture"
  static let description = IntentDescription("Quickly save a note or task to the Poutine inbox.")
  static let openAppWhenRun = false

  @Parameter(title: "Text", description: "The text to capture.", requestValueDialog: "What do you want to capture?")
  var text: String?

  @Parameter(title: "Source", description: "Where this capture came from.")
  var source: String?

  @Parameter(title: "Capture Type", description: "Whether to capture a note or task.")
  var objectKind: CaptureObjectKind

  init() {
    self.text = nil
    self.source = nil
    self.objectKind = .task
  }

  init(objectKind: CaptureObjectKind, source: String) {
    self.text = nil
    self.source = source
    self.objectKind = objectKind
  }

  /// Dictated or typed text goes straight into the capture outbox (durable
  /// first; processed into the Capture vault by the app). Q1: no longer
  /// writes a vault directly, and never to the app-group container.
  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw $text.needsValueError("What do you want to capture?")
    }
    let item = try await CaptureIntentActions.quickCaptureInBackground(text: text, kind: objectKind.coreKind, source: source ?? "shortcut")
    let label = item.target == .note ? "note" : "task"
    return .result(dialog: "Saved as a \(label): \(CaptureTitle.firstSentence(of: item.text)).")
  }
}

// MARK: - App Shortcuts Provider

struct PoutineAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: RecordCaptureIntent(),
      phrases: ["Capture with \(.applicationName)", "Record a capture in \(.applicationName)", "Start a capture in \(.applicationName)"],
      shortTitle: "Record Capture",
      systemImageName: "mic.circle"
    )
    AppShortcut(
      intent: TypeCaptureIntent(),
      phrases: ["Type a capture in \(.applicationName)", "Write a capture in \(.applicationName)"],
      shortTitle: "Type Capture",
      systemImageName: "square.and.pencil"
    )
    AppShortcut(
      intent: QuickCaptureIntent(objectKind: .task, source: "siri_add_task"),
      phrases: ["Add a task in \(.applicationName)", "Capture a task in \(.applicationName)", "Remind me in \(.applicationName)"],
      shortTitle: "Add Task",
      systemImageName: "checkmark.square"
    )
    AppShortcut(
      intent: QuickCaptureIntent(objectKind: .note, source: "siri_add_note"),
      phrases: ["Add a note in \(.applicationName)", "Capture a note in \(.applicationName)", "Note in \(.applicationName)"],
      shortTitle: "Add Note",
      systemImageName: "note.text"
    )
    AppShortcut(
      intent: CreateTaskIntent(),
      phrases: ["Create a task in \(.applicationName)", "New task in \(.applicationName)"],
      shortTitle: "Create Task",
      systemImageName: "checkmark.circle"
    )
    AppShortcut(
      intent: CreateNoteIntent(),
      phrases: ["Create a note in \(.applicationName)", "New note in \(.applicationName)"],
      shortTitle: "Create Note",
      systemImageName: "note.text.badge.plus"
    )
    AppShortcut(
      intent: OpenPendingCapturesIntent(),
      phrases: ["Show pending captures in \(.applicationName)"],
      shortTitle: "Pending Captures",
      systemImageName: "tray.full"
    )
    AppShortcut(
      intent: TodayTasksIntent(),
      phrases: ["Show today's tasks in \(.applicationName)", "What's due today in \(.applicationName)"],
      shortTitle: "Today's Tasks",
      systemImageName: "calendar.day.timeline.left"
    )
    AppShortcut(
      intent: UrgentTasksIntent(),
      phrases: ["Show urgent tasks in \(.applicationName)"],
      shortTitle: "Urgent Tasks",
      systemImageName: "exclamationmark.circle"
    )
  }
}
