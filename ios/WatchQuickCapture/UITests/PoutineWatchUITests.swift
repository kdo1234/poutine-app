import XCTest

/// Apple Watch quick-capture app on the watchOS simulator: the Record screen, a typed capture
/// landing in the Watch list, the complication/intent deep links, the iPhone ↔ Watch paired
/// flow, the Learn Listening screen and an accessibility audit of each Watch surface.
///
/// simctl cannot open URLs or inject text on watchOS, so the app's DEBUG launch arguments
/// (`-PoutineWatchOpenURL`, `-PoutineWatchSaveText`) drive the deep-link and capture paths.
/// Environment-gated tests (set by `npm run native:nightly`, scripts/native-nightly.mjs):
/// - `POUTINE_WATCH_PAIRED=1` + `POUTINE_WATCH_PAIRED_TEXT`: the paired iPhone runs Poutine in
///   the foreground; a typed Watch capture must come back "In Poutine".
/// - `POUTINE_WATCH_MIC_DENIED=1`: the Watch app's microphone access was revoked with
///   `simctl privacy revoke`, so the Record link must fall back to typing without touching a mic.
@MainActor
class PoutineWatchUITestCase: XCTestCase {
  var app: XCUIApplication!

  override func setUpWithError() throws {
    continueAfterFailure = false
    executionTimeAllowance = 180
    app = XCUIApplication()
  }

  override func tearDownWithError() throws {
    app?.terminate()
    app = nil
  }

  func launch(_ arguments: [String] = []) {
    app.launchArguments = arguments
    app.launch()
    XCTAssertTrue(recordButton.waitForExistence(timeout: 30), "Expected the Watch Record screen.\n\(app.debugDescription)")
  }

  var recordButton: XCUIElement { element("watchCaptureRecordButton") }
  var textField: XCUIElement { element("watchCaptureTextField") }

  func element(_ identifier: String) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: identifier).firstMatch
  }

  /// Status lines of the capture list, newest capture first (the outbox lists newest first).
  func statusLabels() -> [String] {
    app.descendants(matching: .any).matching(identifier: "watchCaptureStatus").allElementsBoundByIndex
      .filter(\.exists)
      .sorted { $0.frame.minY < $1.frame.minY }
      .map(\.label)
  }

  func env(_ name: String) -> String? {
    let value = ProcessInfo.processInfo.environment[name]
    return value?.isEmpty == false ? value : nil
  }

  func waitFor(_ timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if condition() { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    } while Date() < deadline
    return false
  }
}

final class WatchCaptureUITests: PoutineWatchUITestCase {
  func testRecordScreenOffersRecordAndTyping() throws {
    launch()
    XCTAssertEqual(recordButton.label, "Record")
    XCTAssertTrue(recordButton.isHittable, "Expected the Record button to be tappable.")
    XCTAssertTrue(textField.waitForExistence(timeout: 5), "Expected the Type or dictate field under Record.\n\(app.debugDescription)")
  }

  func testTypedCaptureIsListedWithItsStatus() throws {
    let text = "Watch UITest \(Int(Date().timeIntervalSince1970))"
    launch(["-PoutineWatchSaveText", text])
    XCTAssertTrue(
      waitFor(10) { !statusLabels().isEmpty },
      "Expected the typed capture in the Watch list.\n\(app.debugDescription)"
    )
    let known = ["Saved on Watch", "Sent to iPhone", "In Poutine", "Needs attention"]
    XCTAssertTrue(known.contains(statusLabels()[0]), "Unexpected status \(statusLabels()[0]).")
  }

  /// The Type link (Siri / Shortcuts "Type a capture") opens the text entry sheet.
  func testTypeLinkOpensTextEntry() throws {
    launch(["-PoutineWatchOpenURL", "poutine-watch://capture/type"])
    let save = app.buttons["Save"].firstMatch
    XCTAssertTrue(save.waitForExistence(timeout: 10), "Expected the text entry sheet's Save button.\n\(app.debugDescription)")
    XCTAssertFalse(save.isEnabled, "Save must stay disabled until something is typed.")
  }

  /// The complications / Smart Stack widget open the Record link. Without microphone access
  /// the app must say so and offer typing instead of failing silently.
  func testRecordLinkWithoutMicrophoneFallsBackToTyping() throws {
    guard env("POUTINE_WATCH_MIC_DENIED") == "1" else {
      throw TestSkip.skip("Needs the Watch app's microphone access revoked (npm run native:nightly does this).")
    }
    launch(["-PoutineWatchOpenURL", "poutine-watch://capture/record"])
    XCTAssertTrue(app.buttons["Save"].firstMatch.waitForExistence(timeout: 15), "Expected the typing fallback sheet.\n\(app.debugDescription)")
    XCTAssertEqual(recordButton.label, "Record", "Recording must not have started without microphone access.")
  }
}

/// Learn listening (slice E): the Watch Listening screen. No iPhone plays a walk on the
/// simulator, so `-PoutineWatchListeningFixture playing|quiz` seeds the state the iPhone would
/// send and answers commands locally; `watchListeningLastCommand` shows each command the screen
/// sent, as the iPhone player would receive it.
final class WatchListeningUITests: PoutineWatchUITestCase {
  var playPause: XCUIElement { element("watchListeningPlayPause") }
  var lastCommand: XCUIElement { element("watchListeningLastCommand") }

  func button(_ command: String) -> XCUIElement { element("watchListening.\(command)") }

  /// A walk in progress opens the app on Listening (not the Record screen).
  func launchListening(_ fixture: String) {
    app.launchArguments = ["-PoutineWatchListeningFixture", fixture]
    app.launch()
    XCTAssertTrue(playPause.waitForExistence(timeout: 30), "Expected the Listening screen.\n\(app.debugDescription)")
  }

  func tap(_ element: XCUIElement) {
    if !element.isHittable { app.swipeUp() }
    element.tap()
  }

  func expectSent(_ command: String, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(
      waitFor(5) { lastCommand.label == "Sent: \(command)" },
      "Expected the screen to send \(command); last: \(lastCommand.label).\n\(app.debugDescription)",
      file: file, line: line
    )
  }

  func testPlayingWalkShowsChapterSectionAndButtons() throws {
    launchListening("playing")
    XCTAssertEqual(element("watchListeningChapter").label, "Softmax")
    XCTAssertEqual(element("watchListeningSection").label, "How it works")
    XCTAssertEqual(playPause.label, "Pause")
    for command in ["repeatSentence", "didntGetIt", "addToQueue"] {
      XCTAssertTrue(button(command).exists, "Expected the \(command) button.\n\(app.debugDescription)")
    }
    XCTAssertFalse(button("gotIt").exists, "Got it is only for the quiz pause.")
    XCTAssertFalse(button("missedIt").exists, "Missed it is only for the quiz pause.")
  }

  func testButtonsSendListeningCommands() throws {
    launchListening("playing")
    tap(playPause)
    expectSent("pause")
    XCTAssertTrue(waitFor(5) { playPause.label == "Play" }, "Expected Play after pausing.")
    tap(playPause)
    expectSent("play")
    tap(button("repeatSentence"))
    expectSent("repeatSentence")
    tap(button("didntGetIt"))
    expectSent("didntGetIt")
    tap(button("addToQueue"))
    expectSent("addToQueue")
  }

  func testQuizPauseShowsGotItAndMissedIt() throws {
    launchListening("quiz")
    XCTAssertEqual(element("watchListeningChapter").label, "Review: Softmax")
    XCTAssertEqual(element("watchListeningSection").label, "Your answer?")
    XCTAssertTrue(button("gotIt").exists, "Expected Got it in the quiz pause.\n\(app.debugDescription)")
    XCTAssertTrue(button("missedIt").exists, "Expected Missed it in the quiz pause.\n\(app.debugDescription)")
    tap(button("gotIt"))
    expectSent("gotIt")
    XCTAssertTrue(waitFor(5) { !button("gotIt").exists }, "The answer ends the quiz pause.")
  }

  func testMissedItIsSent() throws {
    launchListening("quiz")
    tap(button("missedIt"))
    expectSent("missedIt")
  }

  /// Back from Listening is the Record screen, and the corner button returns in one tap.
  func testCaptureStaysOneTapAway() throws {
    launchListening("playing")
    let back = app.navigationBars.buttons.firstMatch
    if back.exists { back.tap() } else { app.swipeRight() }
    XCTAssertTrue(recordButton.waitForExistence(timeout: 10), "Expected the Record screen under Listening.\n\(app.debugDescription)")
    let open = element("watchListeningOpenButton")
    XCTAssertTrue(open.waitForExistence(timeout: 5), "Expected the Listening button on the Record screen.\n\(app.debugDescription)")
    open.tap()
    XCTAssertTrue(playPause.waitForExistence(timeout: 10), "Expected Listening again.")
  }

  /// The Record link (complication) wins over an open walk: quick capture is never blocked.
  func testRecordLinkStillOpensCapture() throws {
    app.launchArguments = ["-PoutineWatchListeningFixture", "playing", "-PoutineWatchOpenURL", "poutine-watch://capture/type"]
    app.launch()
    XCTAssertTrue(app.buttons["Save"].firstMatch.waitForExistence(timeout: 15), "Expected the text entry sheet.\n\(app.debugDescription)")
  }

  func testListeningScreenPassesAccessibilityAudit() throws {
    launchListening("quiz")
    try auditAccessibility(of: app, surface: "watch-listening")
  }
}

final class WatchAccessibilityAuditUITests: PoutineWatchUITestCase {
  func testRecordScreenPassesAccessibilityAudit() throws {
    launch()
    try auditAccessibility(of: app, surface: "watch-record")
  }

  func testCaptureListPassesAccessibilityAudit() throws {
    launch(["-PoutineWatchSaveText", "Audit capture \(Int(Date().timeIntervalSince1970))"])
    XCTAssertTrue(waitFor(10) { !statusLabels().isEmpty }, "Expected a capture in the list.")
    app.swipeUp()
    try auditAccessibility(of: app, surface: "watch-capture-list")
  }

  func testTextEntrySheetPassesAccessibilityAudit() throws {
    launch(["-PoutineWatchOpenURL", "poutine-watch://capture/type"])
    XCTAssertTrue(app.buttons["Save"].firstMatch.waitForExistence(timeout: 10), "Expected the text entry sheet.")
    try auditAccessibility(of: app, surface: "watch-text-entry")
  }
}

final class WatchPairedCaptureUITests: PoutineWatchUITestCase {
  /// Watch → iPhone: a typed capture goes over WatchConnectivity (live sendMessage), the iPhone
  /// stores it in the capture outbox, its pipeline writes the task, and the "In Poutine" receipt
  /// comes back to the Watch list.
  func testTypedWatchCaptureComesBackInPoutine() throws {
    guard env("POUTINE_WATCH_PAIRED") == "1" else {
      throw TestSkip.skip("Needs Poutine running on the paired iPhone (npm run native:nightly sets this up).")
    }
    executionTimeAllowance = 300
    let text = env("POUTINE_WATCH_PAIRED_TEXT") ?? "Watch paired capture \(Int(Date().timeIntervalSince1970))"
    launch(["-PoutineWatchSaveText", text])
    XCTAssertTrue(waitFor(10) { !statusLabels().isEmpty }, "Expected the capture in the Watch list.\n\(app.debugDescription)")
    let delivered = waitFor(120) { statusLabels().first == "In Poutine" }
    XCTContext.runActivity(named: "newest capture status: \(statusLabels().first ?? "none")") { _ in }
    XCTAssertTrue(delivered, "Expected the newest Watch capture to come back In Poutine; statuses: \(statusLabels()).\n\(app.debugDescription)")
  }
}
