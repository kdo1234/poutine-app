import XCTest

final class AppUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUpWithError() throws {
    continueAfterFailure = false
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
  }

  override func tearDownWithError() throws {
    app = nil
  }

  func testMobileAppLaunchesToUsableShell() throws {
    launchAndWaitForShell()

    XCTAssertTrue(
      app.staticTexts.matching(labelContaining: "Welcome").firstMatch.exists
        || app.staticTexts.matching(labelContaining: "Add Yourself").firstMatch.exists
        || app.buttons.matching(labelContaining: "Chats").firstMatch.exists
        || app.buttons.matching(labelContaining: "Menu").firstMatch.exists
        || app.staticTexts.matching(labelContaining: "Hi ").firstMatch.exists,
      "Expected the launched app to expose the Welcome screen or the main sidebar.\n\(app.debugDescription)"
    )
  }

  func testWelcomeAddYourselfFlowWhenCurrentUserIsMissing() throws {
    launchAndWaitForShell()

    guard app.firstRunFormShown() else {
      XCTAssertTrue(
        app.staticTexts.matching(labelContaining: "Hi ").firstMatch.exists
          || firstElement(labelContaining: "People", timeout: 2).exists
          || firstElement(labelContaining: "Main navigation", timeout: 2).exists
          || app.buttons.matching(labelContaining: "Menu").firstMatch.exists
          || app.textFields.matching(labelContaining: "Source Name").firstMatch.exists,
        "Expected either the first-run Add Yourself flow or an already configured user.\n\(app.debugDescription)"
      )
      return
    }

    typeIntoFirstMatchingTextField(labels: ["First", "First name"], text: "UITest")
    typeIntoFirstMatchingTextField(labels: ["Last", "Last name"], text: "Person")

    app.tapFirstRunAdd()

    XCTAssertTrue(
      app.staticTexts.matching(labelContaining: "Hi UITest").firstMatch.waitForExistence(timeout: 10)
        || app.buttons.matching(labelContaining: "People").firstMatch.waitForExistence(timeout: 10),
      "Expected first-run person setup to complete."
    )
  }

  func testSourcesSidebarCreateOpensSourcePanel() throws {
    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSidebarIfNeeded()

    let createSource = app.buttons.matching(labelContaining: "Create source from sidebar").firstMatch
    if createSource.waitForExistence(timeout: 20) {
      createSource.tap()
    } else {
      let sourcesRow = firstElement(labelContaining: "Sources", timeout: 20)
      XCTAssertTrue(sourcesRow.exists, "Expected Sources row in sidebar.\n\(app.debugDescription)")
      sourcesRow.tap()

      let newSource = app.buttons.matching(labelContaining: "New source").firstMatch
      XCTAssertTrue(newSource.waitForExistence(timeout: 20), "Expected New source button after opening Sources.\n\(app.debugDescription)")
      newSource.tap()
    }

    // New Source opens the Add Source dialog (1e4f12ffe); Import File opens the system Files picker, and Cancel writes nothing.
    let importFile = app.buttons.matching(labelContaining: "Import File").firstMatch
    XCTAssertTrue(importFile.waitForExistence(timeout: 20), "Expected Import File in the Add Source dialog.\n\(app.debugDescription)")
    importFile.tap()
    XCTAssertTrue(app.cancelSystemFilePicker(), "Expected creating a source to open the system file picker, and Cancel to close it.\n\(app.debugDescription)")
    XCTAssertTrue(app.webViews.firstMatch.exists, "Expected the web shell after cancelling the picker.")
  }

  /// U5 regression: on iPhone, two fast ~700 pt flicks used to scroll the whole Settings body out
  /// of view (a hidden second scroll container around the panel scroller). Web-side coverage lives
  /// in tests/playwright/settings-scroll.mobile.spec.ts; this test drives the real WKWebView and
  /// saves a screenshot for `scripts/ios-smoke.mjs` (settings-after-flick.png).
  func testIPhoneSettingsStaysRenderedAfterFastFlicks() throws {
    try requirePhoneLayout()
    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSettingsFromPhoneMenu()
    let webView = app.webViews.firstMatch
    XCTAssertTrue(firstElement(labelContaining: "Backups", timeout: 10).exists, "Expected the Settings panel to open.")

    webView.swipeUp(velocity: .fast)
    webView.swipeUp(velocity: .fast)
    Thread.sleep(forTimeInterval: 1.5)
    saveScreenshot(named: "settings-after-flick")

    // The U5 bug blanked the whole body, so assert that Settings text is still on screen below
    // the nav bar rather than naming sections: which ones are in view after two flicks depends
    // on how long Settings is, and it keeps growing (a fixed section list went stale).
    let visibleTexts = webView.staticTexts.allElementsBoundByIndex.filter { text in
      text.exists && text.isHittable && text.frame.minY > webView.frame.minY && !text.label.isEmpty
    }
    XCTAssertGreaterThanOrEqual(
      visibleTexts.count, 5,
      "Expected Settings content on screen after two fast flicks, not a blank body.\n\(app.debugDescription)"
    )
  }

  /// OB4: on iOS, Settings > Recovery > Export Diagnostics hands the one diagnostic bundle
  /// (diagnosticBundleText, runtimeDiagnostics.exportRuntimeDiagnosticLog) to the share sheet as text
  /// (shareText). The old Export Debug Log, which shared a vault file URL, is gone.
  func testExportDiagnosticsOpensTheShareSheet() throws {
    try requirePhoneLayout()
    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSettingsFromPhoneMenu()
    let webView = app.webViews.firstMatch
    let export = app.buttons.matching(labelContaining: "Export Diagnostics").firstMatch
    XCTAssertTrue(export.waitForExistence(timeout: 10), "Expected Export Diagnostics in Settings.\n\(app.debugDescription)")
    for _ in 0..<12 where !export.isHittable { webView.swipeUp() }
    XCTAssertTrue(export.isHittable, "Unable to scroll to Export Diagnostics.")
    export.tap()

    let sheet = app.otherElements["ActivityListView"]
    XCTAssertTrue(sheet.waitForExistence(timeout: 15), "Expected the share sheet after Export Diagnostics.\n\(app.debugDescription)")
    saveScreenshot(named: "diagnostics-share-sheet")
    XCTAssertTrue(sheet.cells.matching(labelContaining: "Copy").firstMatch.exists, "Expected Copy for the shared diagnostic text.\n\(app.debugDescription)")
  }

  func testIPadPowerDimToggleIsExposedInSidebar() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim is an iPad-only control."
    )

    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSidebarIfNeeded()

    let toggle = powerDimToggle()
    XCTAssertTrue(
      toggle.waitForExistence(timeout: 10),
      "Expected the iPad sidebar to expose the Power Dim toggle.\n\(app.debugDescription)"
    )
    XCTAssertTrue(
      toggle.label.localizedCaseInsensitiveContains("Power Dim"),
      "Expected the sidebar control to be labeled as Power Dim."
    )
  }

  func testNonIPadDoesNotExposePowerDimToggle() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom != .pad,
      "Power Dim should be hidden on non-iPad idioms."
    )

    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSidebarIfNeeded()

    XCTAssertFalse(
      powerDimToggle().waitForExistence(timeout: 3),
      "Expected the Power Dim toggle to remain hidden outside iPad.\n\(app.debugDescription)"
    )
  }

  func testIPadPowerDimProbeDimsAndRestoresOnInteraction() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim idle behavior is iPad-only."
    )

    launchWithPowerDimProbe()
    tapPowerDimProbeButton("power-dim-test-enable-fast")

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "state dimmed", timeout: 4),
      "Expected Power Dim to enter dimmed state with the test idle delay.\n\(app.debugDescription)"
    )
    XCTAssertTrue(
      powerDimProbeLabel().label.localizedCaseInsensitiveContains("brightnessManaged true"),
      "Expected dimmed state to manage brightness."
    )

    tapPowerDimProbeButton("power-dim-test-interact")

    let restored = waitForPowerDimProbeText(containing: "state active", timeout: 4)
    XCTAssertNotNil(restored, "Expected interaction to restore Power Dim to active state.\n\(app.debugDescription)")
    XCTAssertTrue(
      restored?.localizedCaseInsensitiveContains("brightnessManaged false") ?? false,
      "Expected restored state to release brightness management: \(restored ?? "no probe text")"
    )
  }

  func testIPadPowerDimProbeSuppressionBlocksDimmingUntilReleased() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim idle behavior is iPad-only."
    )

    launchWithPowerDimProbe()
    tapPowerDimProbeButton("power-dim-test-enable-fast")
    tapPowerDimProbeButton("power-dim-test-acquire-drawing")

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "suppressions drawing", timeout: 3),
      "Expected drawing suppression to be visible in Power Dim state.\n\(app.debugDescription)"
    )
    sleep(2)
    XCTAssertTrue(
      powerDimProbeLabel().label.localizedCaseInsensitiveContains("state active"),
      "Expected drawing suppression to keep Power Dim active until released.\n\(app.debugDescription)"
    )

    tapPowerDimProbeButton("power-dim-test-release-suppression")

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "state dimmed", timeout: 4),
      "Expected Power Dim to dim after releasing suppression.\n\(app.debugDescription)"
    )
  }

  func testIPadPowerDimProbePausePreferenceControlsDrawingSuppression() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim idle behavior is iPad-only."
    )

    launchWithPowerDimProbe()
    tapPowerDimProbeButton("power-dim-test-disable-pause")
    tapPowerDimProbeButton("power-dim-test-acquire-drawing")

    XCTAssertFalse(
      waitForPowerDimProbe(containing: "suppressions drawing", timeout: 2),
      "Expected drawing suppression to be ignored when pause-while-drawing is disabled.\n\(app.debugDescription)"
    )
    XCTAssertTrue(
      waitForPowerDimProbe(containing: "state dimmed", timeout: 4),
      "Expected Power Dim to dim when drawing suppression is disabled by preference.\n\(app.debugDescription)"
    )
  }

  func testIPadPowerDimSettingsPersistAcrossRelaunch() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim settings persistence is exercised on iPad."
    )

    launchWithPowerDimProbe()
    completeFirstRunIfNeeded()
    tapPowerDimProbeButton("power-dim-test-persist-on")

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "settingsEnabled true", timeout: 10),
      "Expected Power Dim settings to be written before relaunch.\n\(app.debugDescription)"
    )

    app.terminate()
    launchWithPowerDimProbe()

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "settingsEnabled true", timeout: 8),
      "Expected Power Dim settings to persist across relaunch.\n\(app.debugDescription)"
    )

    app.terminate()
    resetPersistedPowerDimToOff()
  }

  func testIPadSidebarPowerDimTogglePersistsAcrossRelaunch() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim sidebar toggle is iPad-only."
    )

    resetPersistedPowerDimToOff()

    app.launchArguments = ["--poutine-ui-test", "--poutine-ui-test-power-dim-force-available"]
    launchAndWaitForShell()
    completeFirstRunIfNeeded()
    openSidebarIfNeeded()

    let toggle = powerDimToggle()
    XCTAssertTrue(toggle.waitForExistence(timeout: 10), "Expected the iPad sidebar Power Dim toggle.\n\(app.debugDescription)")
    XCTAssertTrue(waitForElementEnabled(toggle, timeout: 10), "Expected the iPad sidebar Power Dim toggle to be enabled.\n\(app.debugDescription)")
    XCTAssertTrue(
      waitForPowerDimToggle(containing: "Enable", timeout: 8),
      "Expected the sidebar toggle to start off (Enable Power Dim) after the reset.\n\(app.debugDescription)"
    )
    toggle.tap()
    XCTAssertTrue(
      waitForPowerDimToggle(containing: "Disable", timeout: 8),
      "Expected tapping the sidebar toggle to enable Power Dim.\n\(app.debugDescription)"
    )

    app.terminate()
    launchWithPowerDimProbe()
    XCTAssertTrue(
      waitForPowerDimProbe(containing: "settingsEnabled true", timeout: 8),
      "Expected the real sidebar toggle change to persist across relaunch.\n\(app.debugDescription)"
    )

    app.terminate()
    resetPersistedPowerDimToOff()
  }

  func testIPadPowerDimSettingsFileJSONIsWrittenInSimulatorContainer() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "Power Dim settings file is exercised on iPad."
    )

    // The request goes out after the shell is up: a request posted during launch reaches no web listener yet.
    launchWithPowerDimProbe()
    completeFirstRunIfNeeded()
    tapPowerDimProbeButton("power-dim-test-persist-on")

    XCTAssertTrue(
      waitForPowerDimProbe(containing: "'enabled': true", timeout: 10),
      "Expected the web view to save the requested setting and native to read the file again.\n\(app.debugDescription)"
    )
    let label = powerDimProbeLabel().label
    XCTAssertTrue(label.contains("'ipadPowerDim'"), "Expected app-settings JSON to contain ipadPowerDim object.\n\(label)")
    XCTAssertTrue(label.contains("'enabled': true"), "Expected app-settings JSON to persist enabled true.\n\(label)")
    XCTAssertTrue(
      label.contains("settingsEnabled true pause true"),
      "Expected native to read the saved file again and keep the default pause preference.\n\(label)"
    )

    app.terminate()
    resetPersistedPowerDimToOff()
  }

  func testIPadNativePaperEditorExposesPowerDimToolbarButton() throws {
    try TestSkip.unless(
      UIDevice.current.userInterfaceIdiom == .pad,
      "The native page editor is iPad-only."
    )

    app.launchArguments = ["--poutine-ui-test", "--poutine-ui-test-power-dim-paper-editor"]
    app.launch()

    let toolbarButton = app.buttons.matching(labelContaining: "Power Dim").firstMatch
    XCTAssertTrue(
      toolbarButton.waitForExistence(timeout: 15),
      "Expected the native page editor toolbar to expose the Power Dim button.\n\(app.debugDescription)"
    )
    XCTAssertTrue(
      toolbarButton.label.localizedCaseInsensitiveContains("Power Dim"),
      "Expected the native page editor toolbar button to be labeled as Power Dim."
    )
  }

  private func launchAndWaitForShell() {
    app.launch()
    XCTAssertTrue(
      app.webViews.firstMatch.waitForExistence(timeout: 30)
        || app.staticTexts.matching(labelContaining: "Welcome").firstMatch.waitForExistence(timeout: 30)
        || app.staticTexts.matching(labelContaining: "Add Yourself").firstMatch.waitForExistence(timeout: 30)
        || app.buttons.matching(labelContaining: "Menu").firstMatch.waitForExistence(timeout: 30),
      "Expected Poutine web shell to launch.\n\(app.debugDescription)"
    )
  }

  private func launchWithPowerDimProbe(extraArguments: [String] = []) {
    app.launchArguments = ["--poutine-ui-test", "--poutine-ui-test-power-dim-probe"] + extraArguments
    launchAndWaitForShell()
    XCTAssertTrue(
      powerDimProbeLabel().waitForExistence(timeout: 10),
      "Expected the Power Dim UI test probe to be installed.\n\(app.debugDescription)"
    )
  }

  /// Launches with the probe, taps its persist-off button once the shell is up (a request posted during
  /// launch reaches no web listener) and waits until the settings FILE reads
  /// `enabled: false`. The probe's `settingsEnabled false` is also the default before the write lands,
  /// so a terminate right after it can kill the write and leave an earlier test's `true` behind for the
  /// next test (the sidebar toggle test then taps a switch that already reads Disable).
  private func resetPersistedPowerDimToOff() {
    launchWithPowerDimProbe()
    completeFirstRunIfNeeded()
    tapPowerDimProbeButton("power-dim-test-persist-off")
    XCTAssertTrue(
      waitForPowerDimProbe(containing: "'enabled': false", timeout: 10),
      "Expected the persisted Power Dim setting file to read enabled false.\n\(powerDimProbeLabel().label)"
    )
    app.terminate()
  }

  private func completeFirstRunIfNeeded() {
    guard app.firstRunFormShown() else {
      return
    }

    typeIntoFirstMatchingTextField(labels: ["First", "First name"], text: "UITest")
    typeIntoFirstMatchingTextField(labels: ["Last", "Last name"], text: "Person")

    app.tapFirstRunAdd()
  }

  /// The iPhone Settings tests: on the iPad, Settings opens from the sidebar, not the slide-out menu.
  private func requirePhoneLayout() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw TestSkip.skip("iPhone layout: Settings opens from the slide-out menu") }
  }

  /// iPhone: Settings opens from the slide-out menu. The menu is opened whatever the restored
  /// panel shows (a restored Settings panel has a "Sources" label, which openSidebarIfNeeded
  /// takes for an open sidebar).
  private func openSettingsFromPhoneMenu() {
    let settings = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Settings")).firstMatch
    if !settings.exists {
      let menu = app.buttons.matching(labelContaining: "Menu").firstMatch
      XCTAssertTrue(menu.waitForExistence(timeout: 5), "Expected the Menu button.\n\(app.debugDescription)")
      menu.tap()
    }
    XCTAssertTrue(settings.waitForExistence(timeout: 8), "Expected Settings in the slide-out menu.\n\(app.debugDescription)")
    // The menu rows scroll above a fixed footer (build label, sync status, model; tests/playwright/phone-menu-footer.mobile.spec.ts
    // proves the footer covers no row). On an iPhone Settings is below the fold of that scroller, and the accessibility tree
    // reports a clipped row hittable while a tap at its frame lands on the footer. Scroll the menu, as a person does, until
    // Settings is above the footer (top three quarters of the screen), dragging inside the menu, left of the dimmed page.
    var drags = 0
    while (!settings.isHittable || settings.frame.maxY > app.frame.height * 0.75) && drags < 4 {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7))
        .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.3)))
      drags += 1
    }
    settings.tap()
  }

  private func openSidebarIfNeeded() {
    if app.buttons.matching(labelContaining: "Create source from sidebar").firstMatch.exists { return }
    // The label must be exactly "Sources": the Welcome panel's copy ("Create Tasks, Notes, ..., Sources, and more")
    // contains the word and is on screen with the sidebar closed.
    if app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Sources")).firstMatch.waitForExistence(timeout: 3) { return }

    let menu = app.buttons.matching(labelContaining: "Menu").firstMatch
    if menu.waitForExistence(timeout: 5) {
      menu.tap()
      return
    }

    let showSidebar = app.buttons.matching(labelContaining: "Show left sidebar").firstMatch
    if showSidebar.waitForExistence(timeout: 2) {
      showSidebar.tap()
      return
    }

    // Native iPhone chrome occasionally exposes only the custom UIButton image
    // to XCUITest. Tapping the upper-left nav cluster exercises the same public
    // UI affordance without depending on a transient accessibility bridge label.
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.11, dy: 0.10)).tap()
  }

  /// Attaches a screenshot to the test result and, when the runner has
  /// POUTINE_UI_TEST_SCREENSHOT_DIR (set by scripts/ios-smoke.mjs), writes it there as PNG.
  private func saveScreenshot(named name: String) {
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    guard let directory = ProcessInfo.processInfo.environment["POUTINE_UI_TEST_SCREENSHOT_DIR"], !directory.isEmpty else {
      return
    }
    let url = URL(fileURLWithPath: directory).appendingPathComponent("\(name).png")
    XCTAssertNoThrow(try screenshot.pngRepresentation.write(to: url), "Unable to write \(url.path)")
  }

  private func firstElement(labelContaining value: String, timeout: TimeInterval) -> XCUIElement {
    let queries = [
      app.buttons.matching(labelContaining: value),
      app.otherElements.matching(labelContaining: value),
      app.staticTexts.matching(labelContaining: value),
    ]
    for query in queries {
      let element = query.firstMatch
      if element.waitForExistence(timeout: timeout) {
        return element
      }
    }
    return queries[0].firstMatch
  }

  private func powerDimToggle() -> XCUIElement {
    app.switches.matching(labelContaining: "Power Dim").firstMatch
  }

  private func waitForPowerDimToggle(containing value: String, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      let toggle = powerDimToggle()
      if toggle.exists, toggle.label.localizedCaseInsensitiveContains(value) {
        return true
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    } while Date() < deadline
    return false
  }

  private func waitForElementEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if element.exists, element.isEnabled {
        return true
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    } while Date() < deadline
    return false
  }

  private func powerDimProbeLabel() -> XCUIElement {
    app.descendants(matching: .any)["power-dim-test-state"]
  }

  private func tapPowerDimProbeButton(_ identifier: String) {
    let button = app.buttons[identifier]
    XCTAssertTrue(button.waitForExistence(timeout: 5), "Expected Power Dim probe button \(identifier).")
    button.tap()
  }

  private func waitForPowerDimProbe(containing value: String, timeout: TimeInterval) -> Bool {
    waitForPowerDimProbeText(containing: value, timeout: timeout) != nil
  }

  /// The probe text that matched, so a caller asserts on that one reading: with the 1 s test idle delay the
  /// state can dim again between two separate label reads.
  private func waitForPowerDimProbeText(containing value: String, timeout: TimeInterval) -> String? {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      let label = powerDimProbeLabel()
      if label.exists {
        let text = label.label
        if text.localizedCaseInsensitiveContains(value) { return text }
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
    } while Date() < deadline
    return nil
  }

  private func typeIntoFirstMatchingTextField(labels: [String], text: String) {
    for label in labels {
      let field = app.textFields[label]
      if field.waitForExistence(timeout: 2) {
        field.tap()
        field.typeText(text)
        return
      }
    }
    let field = app.textFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 5), "Expected a text field for \(labels.joined(separator: "/")).")
    field.tap()
    field.typeText(text)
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
    return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
  }
}
