import XCTest

/// Apple's accessibility audit (`XCUIApplication.performAccessibilityAudit`, iOS 17+) over the
/// main iPhone and iPad surfaces (A11-15: Chat, Learn Review and Calendar too, and an iPad run
/// of the same audit types): contrast, element detection, hit regions, element descriptions, Dynamic
/// Type, clipped text and traits. Every issue fails the test unless it matches one of the
/// narrowly scoped `AccessibilityAuditExclusions` (AccessibilityAuditSupport.swift), each with its reason.
/// Each audited surface also gets a screenshot and an issue list attached to the result bundle.
///
/// Run by `npm run native:nightly` (scripts/native-nightly.mjs); on its own:
/// `POUTINE_SIMULATOR_ONLY_TESTING=AppUITests/AccessibilityAuditUITests npm run mobile:simulator:ui-test`.
@MainActor
final class AccessibilityAuditUITests: XCTestCase {
  private var app: XCUIApplication!

  private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

  override func setUpWithError() throws {
    continueAfterFailure = true
    executionTimeAllowance = 300
    // An earlier test may leave the phone rotated; the audits and the first-run form are laid out for portrait.
    if UIDevice.current.userInterfaceIdiom == .phone { XCUIDevice.shared.orientation = .portrait }
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
  }

  override func tearDownWithError() throws {
    app?.terminate()
    app = nil
  }

  /// Whatever the app opens on: Welcome / Add Yourself on a fresh install, else the shell.
  func testLaunchSurfacePassesAudit() throws {
    launch()
    try audit("launch")
  }

  func testHomeShellPassesAudit() throws {
    launch()
    completeFirstRunIfNeeded()
    try audit("home")
  }

  func testSlideOutMenuPassesAudit() throws {
    try requirePhone()
    launch()
    completeFirstRunIfNeeded()
    openMenu()
    try audit("menu")
  }

  func testChatsPassesAudit() throws {
    try auditMenuSurface("Chats")
  }

  func testLearnReviewPassesAudit() throws {
    // Review is a tab of the Learn panel (it is not in the sidebar or the menu).
    try auditMenuSurface("Learn") {
      let tab = self.app.webViews.descendants(matching: .any)
        .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                              XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, "Review", "Review ·"))
        .firstMatch
      XCTAssertTrue(tab.waitForExistence(timeout: 5), "Unable to find the Learn Review tab.")
      tab.tap()
      self.settle(1.5)
    }
  }

  func testCalendarPassesAudit() throws {
    try auditMenuSurface("Calendar")
  }

  func testTasksListPassesAudit() throws {
    try auditMenuSurface("Tasks")
  }

  func testNotesListPassesAudit() throws {
    try auditMenuSurface("Notes")
  }

  func testSettingsPassesAudit() throws {
    try auditMenuSurface("Settings")
  }

  func testNewNoteEditorPassesAudit() throws {
    try auditMenuSurface("New note")
  }

  func testNewTaskPassesAudit() throws {
    try auditMenuSurface("New task")
  }

  func testQuickCaptureSheetPassesAudit() throws {
    try requirePhone()
    launch()
    completeFirstRunIfNeeded()
    let capture = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Quick capture")).firstMatch
    XCTAssertTrue(capture.waitForExistence(timeout: 10), "Expected the Quick capture button.\n\(app.debugDescription)")
    capture.tap()
    settle(1.5)
    try audit("quick-capture-sheet")
  }

  func testNativeCaptureComposerPassesAudit() throws {
    try requirePhone()
    launch()
    app.open(try XCTUnwrap(URL(string: "poutine://capture/type")))
    XCTAssertTrue(app.textViews["quick-capture-composer-text"].waitForExistence(timeout: 10), "Expected the native capture composer.")
    settle()
    try audit("capture-composer")
  }

  // MARK: - Audit

  /// Opens a surface from the iPhone slide-out menu or the iPad sidebar, then audits it.
  private func auditMenuSurface(_ label: String, then showSurface: (() -> Void)? = nil) throws {
    launch()
    completeFirstRunIfNeeded()
    if isPad { closeAllTabs() }
    let opened = isPad ? openFromSidebar(label) : openFromMenu(label)
    XCTAssertTrue(opened, "Unable to open \(label) from the \(isPad ? "sidebar" : "menu").")
    showSurface?()
    try audit(label.lowercased().replacingOccurrences(of: " ", with: "-"))
  }

  private func audit(_ surface: String) throws {
    try auditAccessibility(of: app, surface: isPad ? "ipad-\(surface)" : surface)
  }

  private func requirePhone() throws {
    if isPad { throw TestSkip.skip("iPhone-only surface (the slide-out menu and the native capture sheet)") }
  }

  /// iPad: a sidebar row, scrolling the sidebar when the row is below the fold. The sidebar's
  /// New buttons are named "Create note from sidebar" (sidebarCreateLabel), the menu's "New note".
  private func openFromSidebar(_ label: String) -> Bool {
    let name = label.hasPrefix("New ") ? "Create \(label.dropFirst(4).lowercased()) from sidebar" : label
    let item = app.webViews.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label BEGINSWITH[c] %@", name, "\(name) ")).firstMatch
    guard item.waitForExistence(timeout: 3) else { return false }
    var swipes = 0
    while !item.isHittable && swipes < 4 {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.6))
        .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.2)))
      swipes += 1
    }
    item.tap()
    settle(1.5)
    return true
  }

  /// iPad: the workspace keeps the tabs an earlier test opened (the app is installed once per
  /// run), so each surface starts from no tabs and its audit sees only that surface.
  private func closeAllTabs() {
    let close = app.webViews.buttons["Close Tabs"]
    guard close.waitForExistence(timeout: 3), close.isEnabled else { return }
    close.tap()
    let all = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", "Close All Tabs")).firstMatch
    if all.waitForExistence(timeout: 2) { all.tap() } else { app.typeKey(XCUIKeyboardKey.escape, modifierFlags: []) }
    settle()
  }

  // MARK: - Navigation (same affordances as IPhoneUsabilityTourUITests)

  private func launch() {
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    settle(2)
  }

  private func settle(_ seconds: TimeInterval = 0.8) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  private func completeFirstRunIfNeeded() {
    guard app.firstRunFormShown(timeout: 3) else { return }
    let first = app.webViews.textFields.element(boundBy: 0)
    let last = app.webViews.textFields.element(boundBy: 1)
    if first.waitForExistence(timeout: 3) { first.tap(); first.typeText("Audit") }
    if last.exists { last.tap(); last.typeText("Person") }
    app.tapFirstRunAdd()
    settle(1.5)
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

  private func openFromMenu(_ label: String) -> Bool {
    openMenu()
    let item = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, label, "\(label) ("))
      .firstMatch
    guard item.waitForExistence(timeout: 3) else { return false }
    // The menu scrolls on its own, left of the dimmed page: drag inside it, not at the web
    // view's centre (which is the scrim, so Calendar below the fold was never reached).
    var swipes = 0
    while !app.menuItemIsClearOfFooter(item) && swipes < 4 {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7))
        .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.3)))
      swipes += 1
    }
    item.tap()
    settle(1.5)
    return true
  }
}
