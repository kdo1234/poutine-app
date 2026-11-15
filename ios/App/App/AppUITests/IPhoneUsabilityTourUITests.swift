import XCTest

/// iPhone usability tour: walks every top-level surface of the real app in the simulator
/// (slide-out menu, each object list, a new object of each kind, Settings, Learn, Review,
/// Models, Sync, Guides, History, the Notes-style editor while typing and not typing, the
/// quick-capture sheet and the ••• menu) and saves a screenshot of each one, so a person can
/// look at every screen for cramped or overlapping layout. DOM-level checks of the same
/// screens run in Playwright (tests/playwright/mobile-layout-lint.mobile.spec.ts); this test
/// only asserts that each surface opens (no blank web view) and that back/close works.
///
/// Screenshots go to POUTINE_UI_TEST_SCREENSHOT_DIR (pass TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_DIR
/// to xcodebuild), prefixed with POUTINE_UI_TOUR_PREFIX (e.g. `light`, `dark`, `large`).
/// Owner/lead-run: `POUTINE_SIMULATOR_ONLY_TESTING=AppUITests/IPhoneUsabilityTourUITests npm run mobile:simulator:ui-test`.
final class IPhoneUsabilityTourUITests: XCTestCase {
  private var app: XCUIApplication!
  private var shot = 0

  override func setUpWithError() throws {
    continueAfterFailure = true
    executionTimeAllowance = 900
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
  }

  override func tearDownWithError() throws {
    app = nil
  }

  private let lists = ["Chats", "People", "Projects", "Tasks", "Notes", "Transcripts", "Papers", "Sources", "Routines",
                       "Teams", "Calendar", "Search", "Learn", "Models", "Guides", "History"]
  private let creates = ["New chat", "New person", "New project", "New task", "New note", "New transcript", "New paper", "New source",
                         "New routine"]

  func testTourEveryIPhoneSurface() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw TestSkip.skip("iPhone tour") }
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    settle(2)
    save("welcome")
    dumpTree("welcome")
    completeFirstRunIfNeeded()
    save("welcome-after-first-run")

    if runs("menu") {
      openMenu()
      save("menu")
      dumpTree("menu")
      app.webViews.firstMatch.swipeUp()
      settle()
      save("menu-scrolled")
      closeMenu()
    }

    if runs("lists") {
      for label in lists {
        guard openFromMenu(label) else { continue }
        save("list-\(label)")
        if label == "Tasks" || label == "Notes" || label == "People" || label == "Projects" {
          dumpTree("list-\(label)")
        }
        scrollAndSave("list-\(label)")
        closeCurrentTab()
      }
    }

    // Review and Cards are Learn tabs, and New card is that Cards tab's button. They are not sidebar items.
    if runs("learn"), openFromMenu("Learn") {
      for tab in ["Review", "Cards"] {
        if tapLearnControl(tab) {
          save("learn-\(tab)")
          scrollAndSave("learn-\(tab)")
        }
      }
      if tapLearnControl("New card") {
        save("create-New-card")
        scrollAndSave("create-New-card", pages: 3)
      }
      closeCurrentTab()
    }

    // Settings, including a fast flick (U5) and every section page by page.
    if runs("settings"), openFromMenu("Settings") {
      save("settings")
      dumpTree("settings")
      scrollAndSave("settings", pages: 14)
      closeCurrentTab()
    }
    if runs("settings"), openFromMenu("Sync") {
      save("sync")
      scrollAndSave("sync")
      closeCurrentTab()
    }

    if runs("creates") {
      for label in creates {
        guard openFromMenu(label) else { continue }
        save("create-\(label.replacingOccurrences(of: " ", with: "-"))")
        scrollAndSave("create-\(label.replacingOccurrences(of: " ", with: "-"))", pages: 3)
        dismissSystemFilePicker()
        closeCurrentTab()
      }
    }

    // A new task: type in the name field — the keyboard must not cover it — then the
    // Project reference field (which should take focus and offer projects).
    if runs("task"), openFromMenu("New task") {
      let name = app.webViews.textFields["Name"]
      if name.waitForExistence(timeout: 5) {
        name.tap()
        settle()
        if hasFocus(name) { name.typeText("Tour task") } else { XCTFail("Tapping Name did not focus it") }
        settle()
        save("task-typing")
      }
      let project = app.webViews.textFields["Project"]
      if project.waitForExistence(timeout: 3) {
        project.tap()
        settle()
        save("task-project-tapped")
        // On iPhone the reference field opens the picker sheet, whose search field takes focus.
        let target = app.descendants(matching: .any).matching(NSPredicate(format: "hasKeyboardFocus == true")).firstMatch
        if target.exists {
          target.typeText("Gar")
          settle()
          save("task-project-typing")
        } else {
          XCTFail("Tapping Project neither focused it nor opened a focused picker")
        }
      }
      dismissKeyboardIfShown()
      tapNavButton(containing: "More actions")
      save("task-more-actions")
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
      settle()
      closeCurrentTab()
    }

    // The Notes-style editor: typing (pill above the keyboard), Aa sheet, not typing (bottom bar).
    if runs("note"), openFromMenu("New note") {
      save("note-empty")
      dumpTree("note-empty")
      if app.navigationBars.buttons["Close menu"].exists {
        XCTFail("The slide-out menu stayed open after New note")
        closeMenu()
        save("note-empty-menu-closed")
      }
      let body = app.webViews.textViews.firstMatch
      if body.waitForExistence(timeout: 5) {
        body.tap()
        settle()
        if !hasFocus(body) {
          XCTFail("Tapping the note body did not focus it")
          save("note-body-tap-no-focus")
          dumpTree("note-body-tap-no-focus")
          app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.2)).tap()
          settle()
        }
        body.typeText("Tour note\nFirst line of text\n")
        settle()
        save("note-typing")
        dumpTree("note-typing")
        let styles = app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label CONTAINS[c] %@", "Aa", "Text style")).firstMatch
        if styles.waitForExistence(timeout: 3) {
          styles.tap()
          settle()
          save("note-aa-sheet")
          let body = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Body")).firstMatch
          if body.exists { body.tap() }
          settle()
          save("note-aa-sheet-closed")
        }
        let checklist = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Checklist")).firstMatch
        if checklist.exists && checklist.isHittable {
          checklist.tap()
          body.typeText("Buy milk")
          settle()
          save("note-checklist")
        }
        let table = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Table")).firstMatch
        if table.exists && table.isHittable {
          table.tap()
          settle()
          save("note-table")
        }
        let dismiss = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Dismiss keyboard")).firstMatch
        if dismiss.exists { dismiss.tap() }
        settle()
        save("note-not-typing")
      }
      tapNavButton(containing: "More actions")
      save("note-more-actions")
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
      settle()
      closeCurrentTab()
    }

    // Quick capture sheet.
    let capture = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Quick capture")).firstMatch
    if runs("capture"), capture.waitForExistence(timeout: 5) {
      capture.tap()
      settle(1.5)
      save("quick-capture")
      dumpTree("quick-capture")
      let closeSheet = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Close")).firstMatch
      if closeSheet.exists { closeSheet.tap() } else { app.swipeDown() }
      settle()
      save("quick-capture-dismissed")
    }

    // Tabs overview with two tabs open.
    guard runs("tabs") else { return }
    _ = openFromMenu("New task")
    _ = openFromMenu("New note")
    if openFromMenu("Show tabs") {
      save("tabs-overview")
    }
  }

  /// A note has a Share button on the nav bar; Close must still be there (the native bar used
  /// to keep only the first two buttons, Share and More, so a note could not be closed).
  func testNoteNavigationBarKeepsCloseNextToShare() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw TestSkip.skip("iPhone nav bar") }
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    completeFirstRunIfNeeded()
    XCTAssertTrue(openFromMenu("New note"))
    // A unique title, so the check does not depend on which tab shows after Close.
    let title = "Close test \(Int(Date().timeIntervalSince1970))"
    let body = app.webViews.textViews.firstMatch
    if body.waitForExistence(timeout: 5) {
      body.tap()
      settle()
      body.typeText(title)
      settle()
    }
    dismissKeyboardIfShown()
    let bar = app.navigationBars.firstMatch
    XCTAssertTrue(bar.buttons["Share"].waitForExistence(timeout: 5), "Expected Share on the note's nav bar.\n\(bar.debugDescription)")
    XCTAssertTrue(bar.buttons["More actions"].exists, "Expected More actions on the note's nav bar.")
    let close = bar.buttons["Close Tab"]
    XCTAssertTrue(close.exists, "Expected Close on the note's nav bar.\n\(bar.debugDescription)")
    XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch.waitForExistence(timeout: 5), "Expected the typed title on screen before Close.")
    save("note-close-before")
    close.tap()
    settle(1.5)
    save("note-close-after")
    dumpTree("note-close-after")
    let titled = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    XCTAssertTrue(titled.waitForNonExistence(timeout: 5), "Expected Close to close the note titled \(title).")
  }

  // MARK: - Helpers

  /// POUTINE_UI_TOUR_ONLY (comma-separated: menu, lists, settings, creates, task, note, capture, tabs) limits the tour.
  private func runs(_ section: String) -> Bool {
    guard let only = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_ONLY"], !only.isEmpty else { return true }
    return only.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.contains(section)
  }

  /// K4: the phone never runs a routine. "Run on Mac now" reaches the Mac only through the routine's
  /// file, so the request must be written, not just shown from the panel's draft.
  func testRunOnMacNowWritesTheRoutineFile() throws {
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    settle(2)
    completeFirstRunIfNeeded()
    let vault = try XCTUnwrap(appVaultRoot(), "No vault with a person file in the app's container.")
    let file = vault.appendingPathComponent("routine/routine_simcheck.toml")
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try routineOnAnotherMac.write(to: file, atomically: true, encoding: .utf8)
    // The file reaches the vault while the app is closed; the launch indexes it after its boot.
    app.terminate()
    app.launch()
    settle(5)

    XCTAssertTrue(openFromMenu("Routines"))
    let row = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS[c] %@", "Sim request routine")).firstMatch
    XCTAssertTrue(row.waitForExistence(timeout: 30), "Expected the seeded routine in the list.")
    row.tap()
    let request = app.webViews.buttons["Run on Mac now"]
    XCTAssertTrue(request.waitForExistence(timeout: 15), "Expected Run on Mac now on the routine's panel.")
    var swipes = 0
    while !request.isHittable && swipes < 6 {
      app.webViews.firstMatch.swipeUp()
      swipes += 1
    }
    request.tap()
    save("run-on-mac-asked")

    let written = expectation(for: NSPredicate { _, _ in
      FileManager.default.contents(atPath: file.path).map { String(decoding: $0, as: UTF8.self).contains("runRequestedAt") } ?? false
    }, evaluatedWith: nil)
    wait(for: [written], timeout: 20)
  }

  private let routineOnAnotherMac = """
    format = "poutine.routine.v1"
    id = "routine_simcheck"
    createdAt = 2026-11-01T10:00:00.000Z
    updatedAt = 2026-11-01T10:00:00.000Z
    pinned = false
    archived = false
    name = "Sim request routine"
    cron = "0 5 * * *"
    enabled = false
    actionType = "prompt"
    prompt = "Say hello."
    model = ""
    modelBaseUrl = ""
    runsOnDeviceId = "device_other_mac"
    writeApproval = "queue"
    missedRun = "run"

    """

  /// The vault's folder, from the simulator's file system: the app container beside this runner's
  /// that holds a `person` folder (first run wrote one).
  private func appVaultRoot() -> URL? {
    let containers = URL(fileURLWithPath: NSHomeDirectory()).deletingLastPathComponent()
    let walk = FileManager.default.enumerator(at: containers, includingPropertiesForKeys: nil)
    while let url = walk?.nextObject() as? URL {
      if url.lastPathComponent == "person", url.path.contains("/Library/Caches") == false {
        return url.deletingLastPathComponent()
      }
    }
    return nil
  }

  private func settle(_ seconds: TimeInterval = 0.8) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  private func openMenu() {
    let menu = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Menu")).firstMatch
    if menu.waitForExistence(timeout: 5) {
      menu.tap()
    } else {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.11, dy: 0.085)).tap()
    }
    settle()
  }

  private func closeMenu() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
    settle()
  }

  @discardableResult
  private func openFromMenu(_ label: String) -> Bool {
    openMenu()
    // Menu rows are buttons; match any element type so the query does not depend on the role VoiceOver sees.
    let item = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, label, "\(label) ("))
      .firstMatch
    if !item.waitForExistence(timeout: 3) {
      save("missing-\(label.replacingOccurrences(of: " ", with: "-"))")
      XCTFail("No menu item \(label)")
      closeMenu()
      return false
    }
    var swipes = 0
    while !app.menuItemIsClearOfFooter(item) && swipes < 4 {
      app.webViews.firstMatch.swipeUp()
      swipes += 1
    }
    item.tap()
    settle(1.5)
    XCTAssertTrue(app.webViews.firstMatch.exists, "Web view gone after opening \(label)")
    return true
  }

  private func hasFocus(_ element: XCUIElement) -> Bool {
    (element.value(forKey: "hasKeyboardFocus") as? Bool) ?? false
  }

  private func dismissKeyboardIfShown() {
    guard app.keyboards.firstMatch.exists else { return }
    let done = app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label CONTAINS[c] %@", "Done", "Dismiss keyboard")).firstMatch
    if done.exists { done.tap() } else { app.webViews.firstMatch.swipeDown(velocity: .slow) }
    settle()
  }

  /// Taps a control of the open Learn panel (a tab such as "Review · 3", or the Cards tab's button).
  private func tapLearnControl(_ label: String) -> Bool {
    let control = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, label, "\(label) ·"))
      .firstMatch
    guard control.waitForExistence(timeout: 5) else {
      XCTFail("No Learn control \(label)")
      return false
    }
    control.tap()
    settle(1.5)
    return true
  }

  /// New source opens the Add Source dialog (Import File, Take Photo, Scan Document) in the web view; it stays up
  /// until its Close is tapped. A Files picker, once Import File is chosen, stays up (and hides the menu for every
  /// later step) until its X is tapped.
  private func dismissSystemFilePicker() {
    let addSource = app.webViews.otherElements["Add Source, web dialog"]
    if addSource.waitForExistence(timeout: 2) {
      let closeDialog = addSource.buttons["Close"]
      if closeDialog.exists { closeDialog.tap(); settle() }
    }
    let close = app.buttons.matching(NSPredicate(format: "label IN {'Close', 'Cancel'}")).firstMatch
    guard app.buttons["Recents"].waitForExistence(timeout: 2), close.exists else { return }
    close.tap()
    settle()
  }

  private func tapNavButton(containing label: String) {
    let button = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
    if button.waitForExistence(timeout: 2) {
      button.tap()
      settle()
    }
  }

  private func closeCurrentTab() {
    let close = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Close", "Back")).firstMatch
    if close.waitForExistence(timeout: 2) {
      close.tap()
      settle()
    }
  }

  private func scrollAndSave(_ name: String, pages: Int = 2) {
    let webView = app.webViews.firstMatch
    for page in 1...pages {
      webView.swipeUp(velocity: .slow)
      settle(0.6)
      save("\(name)~\(page)")
    }
  }

  private func completeFirstRunIfNeeded() {
    guard app.firstRunFormShown(timeout: 3) else { return }
    let first = app.webViews.textFields.element(boundBy: 0)
    let last = app.webViews.textFields.element(boundBy: 1)
    if first.waitForExistence(timeout: 3) { first.tap(); first.typeText("Tour") }
    save("welcome-typing")
    if last.exists { last.tap(); last.typeText("Person") }
    app.tapFirstRunAdd()
    settle(1.5)
  }

  private func save(_ name: String) {
    shot += 1
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    guard let directory = ProcessInfo.processInfo.environment["POUTINE_UI_TEST_SCREENSHOT_DIR"], !directory.isEmpty else { return }
    let prefix = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_PREFIX"] ?? "tour"
    let url = URL(fileURLWithPath: directory).appendingPathComponent(String(format: "%@-%03d-%@.png", prefix, shot, name))
    try? screenshot.pngRepresentation.write(to: url)
  }

  /// Writes the accessibility tree next to the screenshots (inventory of controls and labels).
  private func dumpTree(_ name: String) {
    guard let directory = ProcessInfo.processInfo.environment["POUTINE_UI_TEST_SCREENSHOT_DIR"], !directory.isEmpty else { return }
    let prefix = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_PREFIX"] ?? "tour"
    let url = URL(fileURLWithPath: directory).appendingPathComponent("\(prefix)-tree-\(name).txt")
    try? app.debugDescription.write(to: url, atomically: true, encoding: .utf8)
  }
}

private extension XCUIElement {
  func waitForNonExistence(timeout: TimeInterval) -> Bool {
    let expectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: self)
    return XCTWaiter.wait(for: [expectation], timeout: timeout) == .completed
  }
}
