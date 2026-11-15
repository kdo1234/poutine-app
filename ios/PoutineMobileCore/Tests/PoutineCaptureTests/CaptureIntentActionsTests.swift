import Foundation
import Testing
@testable import PoutineCapture

// The App Intents (Action button, Control Center / Lock Screen controls,
// widgets, Siri/Shortcuts) are thin wrappers over CaptureIntentActions; these
// tests drive the same calls the intents' perform() makes.

@MainActor
private final class FakeCaptureHandler: CaptureIntentHandling {
  var isRecording = false
  var started: [String] = []
  var stops = 0
  var composers: [CaptureTarget] = []
  var pendingShown = 0
  var texts: [(String, CaptureTarget, String)] = []
  var startError: Error?

  func startRecording(source: String) async throws {
    if let startError { throw startError }
    started.append(source)
    isRecording = true
  }

  func stopRecording() async {
    stops += 1
    isRecording = false
  }

  func presentComposer(target: CaptureTarget) { composers.append(target) }
  func presentPending() { pendingShown += 1 }

  var finishes: [Double] = []
  func finishCaptures(waitingAtMost seconds: Double) async {
    finishes.append(seconds)
  }

  func captureText(_ text: String, target: CaptureTarget, source: String) throws -> CaptureItem {
    texts.append((text, target, source))
    return CaptureItem(source: source, target: target, text: text)
  }
}

@MainActor
@Suite(.serialized) struct CaptureIntentActionsTests {
  @Test func recordIsPressToStartAndPressToStop() async throws {
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    #expect(try await CaptureIntentActions.toggleRecording(source: "action_button") == .started)
    #expect(handler.started == ["action_button"])
    #expect(try await CaptureIntentActions.toggleRecording(source: "action_button") == .stopped)
    #expect(handler.stops == 1)
  }

  @Test func theLiveActivityStopButtonStopsOnlyARunningRecording() async throws {
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    await CaptureIntentActions.stopRecording()
    #expect(handler.stops == 0)
    handler.isRecording = true
    await CaptureIntentActions.stopRecording()
    #expect(handler.stops == 1)
  }

  @Test func microphoneDeniedFallsBackToTyping() async throws {
    let handler = FakeCaptureHandler()
    handler.startError = CaptureOutboxError.microphoneDenied
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    await #expect(throws: CaptureOutboxError.microphoneDenied) {
      _ = try await CaptureIntentActions.toggleRecording(source: "control")
    }
    #expect(handler.composers == [.task], "the typed composer opens instead")
  }

  @Test func typeACaptureOpensTheComposerForATaskByDefault() throws {
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    try CaptureIntentActions.typeCapture()
    try CaptureIntentActions.typeCapture(target: .note)
    #expect(handler.composers == [.task, .note])
  }

  @Test func siriDictatedTextIsSavedThroughTheOutbox() throws {
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    let item = try CaptureIntentActions.quickCapture(text: "  Pick up the dry cleaning. Before six.  ", kind: nil, source: nil)
    #expect(item.target == .task)
    #expect(handler.texts.first?.0 == "Pick up the dry cleaning. Before six.")
    #expect(handler.texts.first?.2 == "siri")
    #expect(try CaptureIntentActions.quickCapture(text: "Note this", kind: .note, source: "shortcut_text_note").target == .note)
  }

  @Test func aBackgroundIntentWaitsForItsCaptureBeforeReturning() async throws {
    // CreateTask / CreateNote / QuickCapture run with openAppWhenRun = false: returning right
    // after the outbox add let iOS suspend the app before the vault write.
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    let item = try await CaptureIntentActions.quickCaptureInBackground(text: "Renew the permit", kind: .task, source: "shortcut_create_task")

    #expect(item.text == "Renew the permit")
    #expect(handler.texts.count == 1)
    #expect(handler.finishes == [CaptureIntentActions.backgroundFinishWait])
  }

  @Test func emptyDictationIsRefusedWithAMessage() {
    CaptureIntentActions.handler = FakeCaptureHandler()
    defer { CaptureIntentActions.handler = nil }
    #expect(throws: CaptureIntentError.emptyText) {
      _ = try CaptureIntentActions.quickCapture(text: "   ", kind: .task, source: "siri")
    }
  }

  @Test func withoutTheAppRuntimeTheIntentsExplainThemselves() async {
    CaptureIntentActions.handler = nil
    await #expect(throws: CaptureIntentError.appUnavailable) {
      _ = try await CaptureIntentActions.toggleRecording(source: "widget")
    }
    #expect(CaptureIntentError.appUnavailable.errorDescription?.isEmpty == false)
  }

  @Test func thePendingListOpensInTheApp() throws {
    let handler = FakeCaptureHandler()
    CaptureIntentActions.handler = handler
    defer { CaptureIntentActions.handler = nil }

    try CaptureIntentActions.showPending()
    #expect(handler.pendingShown == 1)
  }
}
