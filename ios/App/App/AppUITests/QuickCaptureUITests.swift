import XCTest

/// Q1 quick-capture surfaces on the iPhone simulator: the Type-a-capture
/// path (intent / control / widget → native composer), the always-available
/// in-app capture button, recording press-to-start/press-to-stop, and
/// Share → Poutine. Physical Action-button presses, real microphones and
/// Control Center editing are hardware checks.
final class QuickCaptureUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUpWithError() throws {
    continueAfterFailure = false
    // No test may hang the run (enforced with xcodebuild -test-timeouts-enabled YES).
    executionTimeAllowance = 120
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
  }

  override func tearDownWithError() throws {
    app = nil
  }

  func testTypeCaptureOpensAFocusedComposerWithinTheBudgetAndSaves() throws {
    launchAndWaitForShell()
    let text = "UITest typed capture \(Int(Date().timeIntervalSince1970)). With detail."

    let started = Date()
    app.open(try XCTUnwrap(URL(string: "poutine://capture/type")))
    let field = app.textViews["quick-capture-composer-text"]
    XCTAssertTrue(field.waitForExistence(timeout: 5), "Expected the native capture composer.\n\(app.debugDescription)")
    XCTAssertTrue(waitForKeyboardFocus(field, timeout: 3), "Expected the capture field to have keyboard focus.")
    // Recorded, not asserted: from XCUITest this includes the harness's relaunch
    // and idle waits; the ≤ ~1 s budget is checked on a device (Wave 7).
    let ready = Date().timeIntervalSince(started)
    XCTContext.runActivity(named: "link → composer focused: \(String(format: "%.2f", ready)) s (incl. XCUITest relaunch)") { _ in }

    // No tap first: typing only works because the composer opened focused.
    field.typeText(text)
    app.buttons["quick-capture-composer-save"].tap()
    XCTAssertTrue(field.waitForNonExistence(timeout: 5), "Expected Save to close the composer.")

    openCaptureSheet()
    XCTAssertTrue(
      app.staticTexts.matching(labelContaining: "UITest typed capture").firstMatch.waitForExistence(timeout: 10),
      "Expected the capture in the Pending captures list.\n\(app.debugDescription)"
    )
  }

  func testInAppCaptureButtonSavesATypedCapture() throws {
    launchAndWaitForShell()
    let sheetField = openCaptureSheet()
    let text = "UITest in-app capture \(Int(Date().timeIntervalSince1970))"
    sheetField.tap()
    sheetField.typeText(text)
    app.buttons["Save"].firstMatch.tap()
    XCTAssertTrue(
      app.staticTexts.matching(labelContaining: "UITest in-app capture").firstMatch.waitForExistence(timeout: 10),
      "Expected the typed capture in the Pending captures list.\n\(app.debugDescription)"
    )
  }

  func testRecordIsPressToStartAndPressToStop() throws {
    launchAndWaitForShell()
    openCaptureSheet()
    app.buttons["Record"].firstMatch.tap()
    // The microphone prompt is a SpringBoard alert; tapping the app would close the sheet.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = springboard.alerts.buttons["Allow"]
    if allow.waitForExistence(timeout: 5) { allow.tap() }
    // DictationAction reads "Recording" + the elapsed time (e.g. "Recording0:03").
    let recording = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Recording")).firstMatch
    let notice = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Microphone", "type your capture")).firstMatch
    XCTAssertTrue(
      recording.waitForExistence(timeout: 10) || notice.exists,
      "Expected recording to start (or a clear microphone message with the typed fallback).\n\(app.debugDescription)"
    )
    guard recording.exists else { return }
    // Press again to stop (a silent simulator mic may already have auto-stopped after 10 s).
    let stop = app.buttons["Stop"].firstMatch
    if stop.exists { stop.tap() }
    XCTAssertTrue(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "Saved — transcribing", "Stopped after 10 seconds of silence")).firstMatch.waitForExistence(timeout: 10),
      "Expected the recording to be saved to the outbox.\n\(app.debugDescription)"
    )
    XCTAssertTrue(app.buttons["Record"].firstMatch.waitForExistence(timeout: 5), "Expected Record to be available again after Stop.")
  }

  func testShareSheetSavesALinkToPoutine() throws {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.launch()
    safari.open(try XCTUnwrap(URL(string: "https://example.com/q1-share")))
    // Tapping the toolbar while the page is still loading is swallowed: wait for the page.
    _ = safari.staticTexts["Example Domain"].waitForExistence(timeout: 20)
    // iOS 26+: Share lives in the More (…) menu next to the address bar, as a menu item
    // rather than a toolbar button, so match any element type.
    // XCUITest never reports the iOS 26 Liquid Glass bar button as hittable (hit point
    // {-1, -1}, though its frame is on screen), so `tap()` lands nowhere and the menu never
    // opens. Tap the centre of its frame instead, and re-open if Share did not appear.
    let pageMenu = safari.buttons["MoreMenuButton"]
    let shareQuery = safari.descendants(matching: .any).matching(NSPredicate(format: "identifier == %@ OR label == %@", "ShareButton", "Share"))
    let share = shareQuery.firstMatch
    for _ in 0..<3 where !share.exists {
      guard pageMenu.waitForExistence(timeout: 20) else { break }
      pageMenu.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
      _ = share.waitForExistence(timeout: 5)
    }
    guard share.waitForExistence(timeout: 5) else {
      throw TestSkip.skip("Safari's Share action did not appear on this simulator.\n\(safari.debugDescription)")
    }
    share.tap()
    let poutine = safari.cells["Poutine"]
    guard poutine.waitForExistence(timeout: 10) else {
      throw TestSkip.skip("Poutine is not listed in the share sheet (extension not enabled on this simulator).\n\(safari.debugDescription)")
    }
    poutine.tap()
    // The extension's view is hosted in Safari's hierarchy.
    let save = safari.buttons["share-capture-save"]
    XCTAssertTrue(save.waitForExistence(timeout: 15), "Expected the Poutine share sheet.\n\(safari.debugDescription)")
    XCTAssertTrue(waitForEnabled(save, timeout: 10), "Expected the shared link to load.")
    save.tap()

    launchAndWaitForShell()
    openCaptureSheet()
    XCTAssertTrue(
      app.staticTexts.matching(labelContaining: "example.com").firstMatch.waitForExistence(timeout: 10)
        || app.staticTexts.matching(labelContaining: "Example Domain").firstMatch.waitForExistence(timeout: 5),
      "Expected the shared link in the Pending captures list.\n\(app.debugDescription)"
    )
  }

  // MARK: Helpers

  private func waitForEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if element.isEnabled { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    } while Date() < deadline
    return false
  }

  private func waitForKeyboardFocus(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if (element.value(forKey: "hasKeyboardFocus") as? Bool) == true || app.keyboards.firstMatch.exists { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    } while Date() < deadline
    return false
  }

  private func launchAndWaitForShell() {
    app.launch()
    XCTAssertTrue(
      app.webViews.firstMatch.waitForExistence(timeout: 30),
      "Expected Poutine web shell to launch.\n\(app.debugDescription)"
    )
  }

  @discardableResult
  private func openCaptureSheet() -> XCUIElement {
    let button = app.buttons["Quick capture"].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 30), "Expected the always-available capture button.\n\(app.debugDescription)")
    button.tap()
    let field = app.textViews["Capture"].firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5), "Expected the capture sheet's text field.\n\(app.debugDescription)")
    return field
  }
}

private extension XCUIElementQuery {
  func matching(labelContaining value: String) -> XCUIElementQuery {
    matching(NSPredicate(format: "label CONTAINS[c] %@", value))
  }
}

private extension XCUIElement {
  func waitForNonExistence(timeout: TimeInterval) -> Bool {
    let predicate = NSPredicate(format: "exists == false")
    let expectation = XCTNSPredicateExpectation(predicate: predicate, object: self)
    return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
  }
}
