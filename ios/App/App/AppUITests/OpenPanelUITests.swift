import XCTest

/// Opens one object link on the iPhone simulator and saves a screenshot, for scripts/dev/ios-open-panel.mjs.
/// The link opens through the system, as a tapped link would (XCUIDevice.system.open). XCUIApplication.open relaunches the
/// app under test with the link as its launch URL, and that cold launch showed Welcome, not the panel.
/// The runner gets POUTINE_UI_TEST_OPEN_URL and POUTINE_UI_TEST_SCREENSHOT_PATH (TEST_RUNNER_ prefix removed).
final class OpenPanelUITests: XCTestCase {
  func testOpenObjectLinkAndSaveScreenshot() throws {
    continueAfterFailure = false
    executionTimeAllowance = 180
    let environment = ProcessInfo.processInfo.environment
    try TestSkip.unless(environment["POUTINE_UI_TEST_OPEN_URL"] != nil, "POUTINE_UI_TEST_OPEN_URL is not set: this test is driven by scripts/dev/ios-open-panel.mjs")
    let link = try XCTUnwrap(environment["POUTINE_UI_TEST_OPEN_URL"].flatMap { URL(string: $0) }, "POUTINE_UI_TEST_OPEN_URL is not set")
    let path = try XCTUnwrap(environment["POUTINE_UI_TEST_SCREENSHOT_PATH"], "POUTINE_UI_TEST_SCREENSHOT_PATH is not set")
    let app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected Poutine web shell to launch.")
    settle(15)
    XCUIDevice.shared.system.open(link)
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let open = springboard.alerts.buttons["Open"]
    // The dialog can show again as the app comes forward: tap Open until none shows for 6 s.
    var taps = 0
    for _ in 0..<4 where open.waitForExistence(timeout: 6) {
      taps += 1
      open.tap()
      _ = open.waitForNonExistence(timeout: 5)
    }
    settle(6)
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = "open-panel"
    attachment.lifetime = .keepAlways
    add(attachment)
    // What the run did, beside the screenshot: a panel that did not open needs to say whether the dialog showed.
    try "taps=\(taps) state=\(app.state.rawValue)\n".write(toFile: path + ".txt", atomically: true, encoding: .utf8)
    try screenshot.pngRepresentation.write(to: URL(fileURLWithPath: path))
  }

  /// The runner stays idle while the app indexes the vault and the panel draws.
  private func settle(_ seconds: TimeInterval) {
    _ = XCTWaiter().wait(for: [XCTestExpectation(description: "settle")], timeout: seconds)
  }
}
