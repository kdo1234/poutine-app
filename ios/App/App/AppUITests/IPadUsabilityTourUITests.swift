import XCTest

/// iPad usability tour: walks every top-level surface of the real app on an iPad simulator,
/// in portrait and landscape (sidebar, each object list, a new object of each kind, Settings,
/// Learn, Review, Models, Sync, Guides, History, Tabs, Commands, the Notes-style editor while
/// typing and not typing, quick capture, several panels side by side, the Close Tabs menu and
/// the collapsed sidebar) and saves a screenshot of each one, so a person can look at every
/// screen for cramped, overlapping or wasted layout. DOM-level checks of the same screens run
/// in Playwright (tests/playwright/mobile-layout-lint.mobile.spec.ts, iPad viewports); this
/// test asserts that each surface opens (no blank web view), that the side-by-side columns
/// stay usable, and that Close All Tabs and the sidebar toggle work.
///
/// Screenshots go to POUTINE_UI_TEST_SCREENSHOT_DIR (pass TEST_RUNNER_POUTINE_UI_TEST_SCREENSHOT_DIR
/// to xcodebuild), prefixed with POUTINE_UI_TOUR_PREFIX (e.g. `light`, `dark`).
/// POUTINE_UI_TOUR_ONLY (comma-separated: lists, utilities, creates, task, note, capture,
/// columns, close, sidebar) and POUTINE_UI_TOUR_ORIENTATIONS (portrait,landscape) limit it.
/// Owner/lead-run: `POUTINE_SIMULATOR_DEVICE="iPad Air 13-inch (M4)"
/// POUTINE_SIMULATOR_ONLY_TESTING=AppUITests/IPadUsabilityTourUITests npm run mobile:simulator:ui-test`.
final class IPadUsabilityTourUITests: XCTestCase {
  private var app: XCUIApplication!
  private var shot = 0
  private var orientationName = "portrait"

  override func setUpWithError() throws {
    continueAfterFailure = true
    executionTimeAllowance = 1500
    app = XCUIApplication()
    // UIKit animations off for every test of the tour (the app's DEBUG-only UITestLaunchOptions in AppDelegate.swift).
    // On the iOS 27.0 runtime (24A434), tapping the note body after the creates sequence left XCTest's idle counter
    // (XCTAutomationSupport's XCTActiveAnimationsCount) at 1 for good, so every later action waited its full 60 s and
    // the editors tests hung past their allowance. lldb counted 986 animationDidStart against 985 animationDidStop; the
    // unmatched start belonged to UIKit's keyboard assistant-bar presentation (WKContentView focus, reloadInputViews,
    // UITrackingElementWindowController moveFromPlacement, UIInputViewAnimationStyle launchAnimation), with no app code
    // in the path. It is timing-sensitive: it hung 4 of 4 runs and passed whenever lldb slowed the app. A report to
    // Apple is pending. The whole class runs this way so every screen of the tour is taken alike.
    app.launchArguments += ["--poutine-ui-test", "--poutine-ui-test-no-animations"]
  }

  override func tearDownWithError() throws {
    XCUIDevice.shared.orientation = .portrait
    app = nil
  }

  private let lists = ["Chats", "People", "Projects", "Tasks", "Notes", "Transcripts", "Papers", "Sources", "Routines",
                       "Teams", "Calendar", "Search"]
  private let utilities = ["Settings", "Learn", "Models", "Sync", "Guides", "History", "Tabs"]
  // The Commands row's accessible name is "Open command palette".
  private let creates = ["chat", "person", "project", "task", "note", "transcript", "paper", "source", "routine", "team"]

  // Each test stays inside xcodebuild's 10-minute per-test allowance (scripts/lib/runWithTimeout.mjs).
  func testPortraitListsAndUtilities() throws { try tour(.portrait, sections: ["lists", "utilities"]) }
  func testPortraitEditorsAndWorkspace() throws { try tour(.portrait, sections: ["creates", "task", "note", "capture", "columns", "close", "sidebar"]) }
  func testLandscapeListsAndUtilities() throws { try tour(.landscapeLeft, sections: ["lists", "utilities"]) }
  func testLandscapeEditorsAndWorkspace() throws { try tour(.landscapeLeft, sections: ["creates", "task", "note", "capture", "columns", "close", "sidebar"]) }
  func testLandscapeChatMetadataRowWraps() throws { try tour(.landscapeLeft, sections: ["chatwrap"]) }

  private func tour(_ orientation: UIDeviceOrientation, sections: [String]) throws {
    guard UIDevice.current.userInterfaceIdiom == .pad else { throw TestSkip.skip("iPad tour") }
    orientationName = orientation == .portrait ? "portrait" : "landscape"
    guard orientations().contains(orientation) else { throw TestSkip.skip("\(orientationName) not requested") }
    tourSections = sections
    XCUIDevice.shared.orientation = orientation
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    settle(2)
    completeFirstRunIfNeeded()
    closeAllTabsOneByOne()
    do {
      save("sidebar")
      dumpTree("sidebar")
      if runs("lists") { sidebarScrollAndSave() }

      if runs("lists") {
        for label in lists {
          guard openFromSidebar(label) else { continue }
          save("list-\(label)")
          scrollPanelAndSave("list-\(label)", pages: 1)
          closeAllTabsOneByOne()
        }
      }

      if runs("utilities") {
        for label in utilities {
          guard openFromSidebar(label) else { continue }
          save("utility-\(label)")
          scrollPanelAndSave("utility-\(label)", pages: label == "Settings" ? 10 : 2)
          // Review and Cards are Learn tabs, not sidebar items.
          if label == "Learn" {
            for tab in ["Review", "Cards"] where tapLearnTab(tab) {
              save("utility-Learn-\(tab)")
              scrollPanelAndSave("utility-Learn-\(tab)", pages: 1)
            }
          }
          closeAllTabsOneByOne()
        }
        if openFromSidebar("Open command palette") {
          save("commands")
          app.typeText(XCUIKeyboardKey.escape.rawValue)
          if app.keyboards.firstMatch.exists { dismissKeyboard() }
          tapOutsideMenus()
        }
      }

      if runs("creates") {
        for kind in creates {
          guard createFromSidebar(kind) else { continue }
          if kind == "source" {
            // New Source opens the Add Source dialog (1e4f12ffe); Import File opens the system Files picker, and Cancel writes nothing.
            let importFile = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Import File")).firstMatch
            XCTAssertTrue(importFile.waitForExistence(timeout: 10), "Expected Import File in the Add Source dialog.")
            importFile.tap()
            XCTAssertTrue(app.cancelSystemFilePicker(), "Expected Import File to open the system file picker.")
            continue
          }
          save("create-\(kind)")
          scrollPanelAndSave("create-\(kind)", pages: 1)
          closeAllTabsOneByOne()
        }
      }

      if runs("task"), createFromSidebar("task") {
        let name = app.webViews.textFields["Name"]
        if name.waitForExistence(timeout: 5) {
          name.tap()
          settle()
          XCTAssertTrue(hasFocus(name), "Tapping Name did not focus it")
          name.typeText("Tour task")
          settle()
          save("task-typing")
        }
        let project = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", "Project")).firstMatch
        if project.waitForExistence(timeout: 3) {
          project.tap()
          settle()
          save("task-project-tapped")
          let target = app.descendants(matching: .any).matching(NSPredicate(format: "hasKeyboardFocus == true")).firstMatch
          if target.exists {
            target.typeText("Pro")
            settle()
            save("task-project-typing")
          }
        }
        dismissKeyboard()
        if tapWebButton(label: "More actions") {
          save("task-more-actions")
          tapOutsideMenus()
        }
        closeAllTabsOneByOne()
      }

      if runs("note"), createFromSidebar("note") {
        save("note-empty")
        let body = app.webViews.textViews.firstMatch
        if body.waitForExistence(timeout: 5) {
          body.tap()
          settle()
          XCTAssertTrue(hasFocus(body), "Tapping the note body did not focus it")
          body.typeText("Tour note\nFirst line of text\n")
          settle()
          save("note-typing")
          dumpTree("note-typing")
          let styles = app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label CONTAINS[c] %@", "Aa", "Text styles")).firstMatch
          if styles.exists && styles.isHittable {
            styles.tap()
            settle()
            save("note-aa-sheet")
            let bodyStyle = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Body")).firstMatch
            if bodyStyle.exists { bodyStyle.tap() }
            settle()
          }
          let checklist = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Checklist")).firstMatch
          if checklist.exists && checklist.isHittable {
            checklist.tap()
            body.typeText("Buy milk")
            settle()
            save("note-checklist")
          }
          let table = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Table")).firstMatch
          if table.exists && table.isHittable {
            table.tap()
            settle()
            save("note-table")
          }
          dismissKeyboard()
          save("note-not-typing")
        }
        if tapWebButton(label: "More actions") {
          save("note-more-actions")
          tapOutsideMenus()
        }
        closeAllTabsOneByOne()
      }

      if runs("capture") {
        let capture = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Quick capture")).firstMatch
        if capture.waitForExistence(timeout: 5) {
          capture.tap()
          settle(1.5)
          save("quick-capture")
          let closeSheet = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Close")).firstMatch
          if closeSheet.exists { closeSheet.tap() } else { app.swipeDown() }
          settle()
        }
      }

      // A chat opened beside other panels is a narrow column: its name field and project field wrap
      // onto separate lines instead of overlapping.
      if runs("chatwrap") {
        for label in ["Tasks", "Notes", "People"] { _ = openFromSidebar(label) }
        if createFromSidebar("chat") {
          save("chatwrap-narrow-chat")
          dumpTree("chatwrap-narrow-chat")
          let name = app.webViews.textFields["Chat name"].firstMatch
          XCTAssertTrue(name.waitForExistence(timeout: 5), "No chat name field.")
          let project = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", "Project")).allElementsBoundByIndex.first { $0.frame.minY >= name.frame.minY - 4 && $0.frame.height > 0 }
          if let project {
            XCTAssertFalse(name.frame.intersects(project.frame), "Chat name \(name.frame) overlaps Project \(project.frame).")
            XCTAssertGreaterThanOrEqual(project.frame.minY, name.frame.maxY - 1, "Project field should wrap below the name field in a narrow chat: \(name.frame) \(project.frame).")
          } else {
            XCTFail("No Project field in the chat row.")
          }
        }
        closeAllTabsOneByOne()
      }

      // Several panels opened from the sidebar: each opens beside the others only while the
      // columns stay wide enough to use; then it opens as a tab in the rightmost column.
      if runs("columns") {
        for label in ["Tasks", "Notes", "People", "Settings"] { _ = openFromSidebar(label) }
        save("columns-four-opened")
        dumpTree("columns-four-opened")
        let groups = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "workspace tab group")).count
        XCTAssertLessThanOrEqual(groups, orientationName == "portrait" ? 2 : 3, "Too many side-by-side columns for the \(orientationName) width.")
      }

      // Close Tabs → Close All Tabs closes every tab (its menu rows used to sit under the menu's backdrop).
      if runs("close") {
        if !runs("columns") { for label in ["Tasks", "Notes"] { _ = openFromSidebar(label) } }
        if tapSidebar("Close Tabs") {
          save("close-tabs-menu")
          let closeAll = app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", "Close All Tabs")).firstMatch
          if closeAll.waitForExistence(timeout: 3) {
            closeAll.tap()
            settle(1.5)
            save("close-tabs-after")
            XCTAssertEqual(closeTabButtons().count, 0, "Close All Tabs left tabs open.")
          } else {
            XCTFail("No Close All Tabs row")
          }
        }
        closeAllTabsOneByOne()
      }

      if runs("sidebar") {
        let hide = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Hide left sidebar")).firstMatch
        if hide.waitForExistence(timeout: 3) {
          hide.tap()
          settle()
          save("sidebar-hidden")
          let show = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Show left sidebar")).firstMatch
          XCTAssertTrue(show.waitForExistence(timeout: 3), "Expected a Show left sidebar button.")
          if show.exists { show.tap() }
          settle()
          save("sidebar-shown")
        }
      }
    }
  }

  // MARK: - Helpers

  private var tourSections: [String] = []

  private func runs(_ section: String) -> Bool {
    guard tourSections.contains(section) else { return false }
    guard let only = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_ONLY"], !only.isEmpty else { return true }
    return only.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.contains(section)
  }

  private func orientations() -> [UIDeviceOrientation] {
    let raw = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_ORIENTATIONS"] ?? "portrait,landscape"
    return raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) == "landscape" ? .landscapeLeft : .portrait }
  }

  private func settle(_ seconds: TimeInterval = 0.8) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  /// Taps a tab of the open Learn panel ("Review" also matches "Review · 3").
  private func tapLearnTab(_ label: String) -> Bool {
    let tab = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, label, "\(label) ·"))
      .firstMatch
    guard tab.waitForExistence(timeout: 5) else {
      XCTFail("No Learn tab \(label)")
      return false
    }
    tab.tap()
    settle(1.5)
    return true
  }

  private func sidebarButton(_ label: String) -> XCUIElement {
    app.webViews.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label BEGINSWITH[c] %@", label, "\(label) ")).firstMatch
  }

  /// Taps a sidebar row, scrolling the sidebar when it is below the fold (landscape).
  @discardableResult
  private func tapSidebar(_ label: String) -> Bool {
    let item = sidebarButton(label)
    guard item.waitForExistence(timeout: 3) else {
      XCTFail("No sidebar item \(label)")
      return false
    }
    let sidebar = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.6))
    var swipes = 0
    while !item.isHittable && swipes < 4 {
      sidebar.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.2)))
      swipes += 1
    }
    item.tap()
    settle(1.2)
    return true
  }

  @discardableResult
  private func openFromSidebar(_ label: String) -> Bool {
    guard tapSidebar(label) else { return false }
    XCTAssertTrue(app.webViews.firstMatch.exists, "Web view gone after opening \(label)")
    return true
  }

  @discardableResult
  private func createFromSidebar(_ kind: String) -> Bool {
    let button = app.webViews.buttons["Create \(kind) from sidebar"]
    guard button.waitForExistence(timeout: 3) else {
      XCTFail("No create button for \(kind)")
      return false
    }
    button.tap()
    settle(1.5)
    XCTAssertTrue(app.webViews.firstMatch.exists, "Web view gone after creating \(kind)")
    return true
  }

  private func closeTabButtons() -> [XCUIElement] {
    app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Close tab ")).allElementsBoundByIndex.filter { $0.exists && $0.isHittable }
  }

  /// Closes every open tab with its own ✕ (independent of the Close Tabs menu under test).
  private func closeAllTabsOneByOne() {
    dismissKeyboard()
    for _ in 0..<24 {
      guard let close = closeTabButtons().first else { return }
      app.closeTabDiscardingLostEdits(close)
      settle(0.5)
    }
    XCTFail("Tabs still open after closing each one: \(closeTabButtons().map { $0.label })")
  }

  private func tapWebButton(label: String) -> Bool {
    let button = app.webViews.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).allElementsBoundByIndex.last { $0.isHittable }
    guard let button else { return false }
    button.tap()
    settle()
    return true
  }

  private func tapOutsideMenus() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.97)).tap()
    settle()
  }

  private func hasFocus(_ element: XCUIElement) -> Bool {
    (element.value(forKey: "hasKeyboardFocus") as? Bool) ?? false
  }

  /// Ends on a state: the keyboard is gone, or it has no hide control to tap. The keyboard can leave
  /// on its own (focus moves, the page blurs) between looking and tapping, so the button is looked up
  /// on the keyboard itself and tapped only while it is there; then the keyboard's absence is awaited.
  private func dismissKeyboard() {
    let keyboard = app.keyboards.firstMatch
    guard keyboard.exists else { return }
    let hide = keyboard.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label ==[c] %@ OR label ==[c] %@", "Hide keyboard", "Dismiss keyboard", "Done")).firstMatch
    if hide.exists && hide.isHittable { hide.tap() }
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: keyboard)
    _ = XCTWaiter().wait(for: [gone], timeout: 5)
    settle()
  }

  private func sidebarScrollAndSave() {
    let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.8))
    top.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.2)))
    settle(0.6)
    save("sidebar-scrolled")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.2)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.9)))
    settle(0.4)
  }

  private func scrollPanelAndSave(_ name: String, pages: Int = 2) {
    let panel = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.75))
    for page in 1...pages {
      panel.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.3)))
      settle(0.6)
      save("\(name)~\(page)")
    }
  }

  private func completeFirstRunIfNeeded() {
    guard app.firstRunFormShown(timeout: 3) else { return }
    let first = app.webViews.textFields.element(boundBy: 0)
    let last = app.webViews.textFields.element(boundBy: 1)
    if first.waitForExistence(timeout: 3) { first.tap(); first.typeText("Tour") }
    if last.exists { last.tap(); last.typeText("Person") }
    app.tapFirstRunAdd()
    settle(1.5)
  }

  private func save(_ name: String) {
    shot += 1
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = "\(orientationName)-\(name)"
    attachment.lifetime = .keepAlways
    add(attachment)
    guard let directory = ProcessInfo.processInfo.environment["POUTINE_UI_TEST_SCREENSHOT_DIR"], !directory.isEmpty else { return }
    let prefix = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_PREFIX"] ?? "tour"
    let url = URL(fileURLWithPath: directory).appendingPathComponent(String(format: "%@-%03d-%@-%@.png", prefix, shot, orientationName, name))
    try? screenshot.pngRepresentation.write(to: url)
  }

  private func dumpTree(_ name: String) {
    guard let directory = ProcessInfo.processInfo.environment["POUTINE_UI_TEST_SCREENSHOT_DIR"], !directory.isEmpty else { return }
    let prefix = ProcessInfo.processInfo.environment["POUTINE_UI_TOUR_PREFIX"] ?? "tour"
    let url = URL(fileURLWithPath: directory).appendingPathComponent("\(prefix)-tree-\(orientationName)-\(name).txt")
    try? app.debugDescription.write(to: url, atomically: true, encoding: .utf8)
  }
}
