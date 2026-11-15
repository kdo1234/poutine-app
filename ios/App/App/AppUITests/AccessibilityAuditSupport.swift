import XCTest

/// The one way an iOS or watchOS UI test skips (the twin of PoutineTestSkip for SwiftPM packages and
/// src/test/skipPolicy.ts). It lives in this file because the AppUITests and PoutineWatchUITests
/// targets both already compile it, so no project-file change links it. The concern-owners check
/// `ci-no-silent-skip` fails on a raw `XCTSkip` anywhere else. These suites run only in
/// `npm run native:nightly`, never in CI, so a skip here is always visible and never a CI failure.
enum TestSkip {
  /// The error to throw when the simulator or device lacks what the test needs.
  static func skip(_ reason: String) -> Error { XCTSkip(reason) }

  /// Skips unless `condition` holds.
  static func unless(_ condition: @autoclosure () -> Bool, _ reason: String) throws {
    if !condition() { throw skip(reason) }
  }
}

extension XCUIApplication {
  /// True when a slide-out menu row is on screen and not under the menu's pinned footer (build label, vault, sync).
  /// On iOS 27 `isHittable` does not answer false for a row the footer covers: it records "Failed to determine
  /// hittability ... Activation point invalid" and fails the test, so a scroll loop cannot ask it. The frame says the same.
  func menuItemIsClearOfFooter(_ item: XCUIElement) -> Bool {
    let frame = item.frame
    guard item.exists, !frame.isEmpty else { return false }
    let footer = staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Dev Bundled")).firstMatch
    let limit = footer.exists ? footer.frame.minY : self.frame.height
    return frame.minY >= 0 && frame.maxY <= limit
  }

  /// Taps the first-run "Add" button once it can take the tap, and returns when "Add Yourself" has closed.
  /// The button is disabled until the name fields hold text, and the open keyboard can cover it (always in landscape,
  /// where the page is 400 pt high): a tap on a covered or disabled button goes nowhere and the screen stays on Add Yourself.
  /// So: hide the keyboard when it offers a way, scroll the page until the button is hittable, wait on its state, then tap.
  /// True when the first-run "Add Yourself" form is up. The web view exists well before the page has drawn (slowest on
  /// a freshly erased simulator), so a short wait on the heading alone reads a page that is still loading as "no first run"
  /// and leaves the person unset. This waits for the workspace panel first, then looks for the heading.
  func firstRunFormShown(timeout: TimeInterval = 3) -> Bool {
    _ = otherElements["Workspace panel, region"].waitForExistence(timeout: 30)
    return staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Add Yourself")).firstMatch.waitForExistence(timeout: timeout)
  }

  @discardableResult
  func tapFirstRunAdd(timeout: TimeInterval = 10) -> Bool {
    let add = webViews.buttons.matching(NSPredicate(format: "label ==[c] %@", "Add")).firstMatch
    guard add.waitForExistence(timeout: timeout) else { return false }
    let hide = keyboards.buttons["Hide keyboard"]
    if hide.exists && hide.isHittable { hide.tap() }
    let ready = NSPredicate(format: "isEnabled == true AND isHittable == true")
    var scrolls = 0
    while XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: ready, object: add)], timeout: 2) != .completed && scrolls < 4 {
      webViews.firstMatch.swipeUp()
      scrolls += 1
    }
    guard add.isEnabled, add.isHittable else { return false }
    add.tap()
    return staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Add Yourself")).firstMatch.waitForNonExistence(timeout: timeout)
  }
}

extension XCUIApplication {
  /// New Source opens the system Files picker over the app (docs/design/sources-replace-attachments.md); it stays up, and hides
  /// everything under it, until it is cancelled. True when a picker was up and closed; false when none opened within `timeout`.
  /// The picker is "Browse View (Picker)" on iPad and iPhone alike; its cancel control is a Cancel or Close button.
  @discardableResult
  func cancelSystemFilePicker(timeout: TimeInterval = 15) -> Bool {
    // The picker is "Browse View (Picker)" when it opens on Browse, and "UIDocumentPickerView" with a Recents tab
    // (iOS 26.5 simulator) when it opens on Recents.
    let browse = otherElements["Browse View (Picker)"]
    let recents = navigationBars["UIDocumentPickerView"]
    let deadline = Date().addingTimeInterval(timeout)
    while !browse.exists && !recents.exists && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.5)) }
    let picker = browse.exists ? browse : recents
    guard picker.exists else { return false }
    let cancel = (browse.exists ? browse : self).buttons.matching(NSPredicate(format: "label IN {'Close', 'Cancel'}")).firstMatch
    guard cancel.waitForExistence(timeout: 10) else { return false }
    cancel.tap()
    return picker.waitForNonExistence(timeout: 10)
  }

  /// Closes every open tab, so the next launch starts on the first-run Welcome panel (the workspace's tabs persist on the
  /// simulator between tests): the iPhone toolbar's "Close Tab", or on the iPad the "Close tab <title>" ✕ in each tab of the
  /// strip. True when no such button is left.
  @discardableResult
  func closeAllOpenTabs(limit: Int = 40) -> Bool {
    let closeButtons = buttons.matching(NSPredicate(format: "label == 'Close Tab' OR label BEGINSWITH 'Close tab '"))
    for _ in 0..<limit {
      let close = closeButtons.firstMatch
      guard close.waitForExistence(timeout: 2), close.isHittable else { return true }
      closeTabDiscardingLostEdits(close)
    }
    return !closeButtons.firstMatch.exists
  }

  /// Closes a tab with its ✕ the way a user does. A tab whose edits cannot be saved (a field that needs fixing) asks
  /// "Close without saving?" (src/app/closeWithLostEdits.ts, A5); this answers Close and discard. Left unanswered, the
  /// question is answered by XCTest's default interruption handler at the next tap with its cancel button, Keep editing:
  /// the tab stays open and its field takes focus back, which hides the Quick capture button (QuickCaptureLauncher).
  /// True when the app asked and the question closed.
  @discardableResult
  func closeTabDiscardingLostEdits(_ close: XCUIElement, timeout: TimeInterval = 2) -> Bool {
    close.tap()
    let question = alerts["Close without saving?"]
    guard question.waitForExistence(timeout: timeout) else { return false }
    question.buttons["Close and discard"].tap()
    return question.waitForNonExistence(timeout: 5)
  }
}

/// Shared by AppUITests (iPhone) and PoutineWatchUITests (Apple Watch): runs Apple's
/// accessibility audit (`performAccessibilityAudit`, iOS 17 / watchOS 10) on the current screen,
/// fails the test for every issue not in `AccessibilityAuditExclusions`, and attaches a
/// screenshot plus an `audit-<surface>-issues` list (ISSUE / EXCLUDED lines) that
/// scripts/native-nightly.mjs folds into its summary.
extension XCTestCase {
  /// The audit API is `@MainActor`. The UI test classes that call this are too, so the issue
  /// handler is not sent across actors. The Swift overlay does not keep that handler `noescape`.
  @MainActor
  func auditAccessibility(of app: XCUIApplication, surface: String, types: XCUIAccessibilityAuditType = .all) throws {
    // An open keyboard is translucent: the rows of the sidebar under it show through, and the
    // audit's text detection reports that text as missing from the tree (elementDetection, found
    // on the iPad new-task form, whose Name field takes focus). Close it before auditing.
    let hideKeyboard = app.keyboards.buttons["Hide keyboard"]
    if hideKeyboard.exists && hideKeyboard.isHittable {
      hideKeyboard.tap()
      RunLoop.current.run(until: Date().addingTimeInterval(1))
    }
    let screenshot = XCTAttachment(screenshot: app.screenshot())
    screenshot.name = "audit-\(surface)"
    screenshot.lifetime = .keepAlways
    add(screenshot)
    var lines: [String] = []
    try app.performAccessibilityAudit(for: types) { issue in
      let type = AccessibilityAuditExclusions.name(issue.auditType)
      let element = AccessibilityAuditExclusions.describe(issue.element)
      if let exclusion = AccessibilityAuditExclusions.match(issue) {
        lines.append("EXCLUDED [\(type)] \(issue.compactDescription) — \(element) — \(exclusion.reason)")
        return true
      }
      lines.append("ISSUE [\(type)] \(issue.compactDescription) — \(element) — \(issue.detailedDescription)")
      return false
    }
    let report = XCTAttachment(string: lines.isEmpty ? "no issues" : lines.joined(separator: "\n"))
    report.name = "audit-\(surface)-issues"
    report.lifetime = .keepAlways
    add(report)
    if lines.contains(where: { $0.hasPrefix("ISSUE") }) {
      // The element tree, to match an element-less issue (e.g. elementDetection) against the screenshot.
      let tree = XCTAttachment(string: app.debugDescription)
      tree.name = "audit-\(surface)-tree"
      tree.lifetime = .keepAlways
      add(tree)
    }
  }
}

/// Audit issues excluded on purpose. Keep each entry as narrow as possible (one audit type,
/// one element) and give the reason it is not a real problem, or where it is tracked.
@MainActor
enum AccessibilityAuditExclusions {
  struct Exclusion {
    let reason: String
  }

  /// Element types that carry no action: never interactive, so a hit-area issue on one is noise.
  static let nonHittableTypes: Set<XCUIElement.ElementType> = [
    .staticText, .other, .image, .icon, .group, .activityIndicator, .progressIndicator,
  ]

  // The rule: a "Hit area is too small" issue is ignored when the element is not
  // hittable, whatever its size. Web text (WebKit's StaticText), Other, Image and Group
  // elements have no action of their own, yet the audit measures each run and calls any under
  // 20 pt tall "too small to interact" (a 12 or 13 px caption is 18 or 19 pt whatever its box).
  // Every interactive type (Button, Link, TextField, Switch, Slider, Cell, ...) is still
  // checked at every size; the element's button or link trait is exposed by WebKit as the
  // Button or Link type, so a control never takes this path.
  // Not a stored `(XCUIElement?) -> Bool`: that array is not Sendable, and its initializer is main-actor isolated.
  static func match(_ issue: XCUIAccessibilityAuditIssue) -> Exclusion? {
    guard issue.auditType.contains(.hitRegion), let element = issue.element else { return nil }
    guard nonHittableTypes.contains(element.elementType) else { return nil }
    return Exclusion(reason: "not hittable")
  }

  static func name(_ type: XCUIAccessibilityAuditType) -> String {
    let names: [(XCUIAccessibilityAuditType, String)] = [
      (.contrast, "contrast"), (.elementDetection, "elementDetection"), (.hitRegion, "hitRegion"),
      (.sufficientElementDescription, "sufficientElementDescription"), (.dynamicType, "dynamicType"),
      (.textClipped, "textClipped"), (.trait, "trait"),
    ]
    let matched = names.filter { type.contains($0.0) }.map(\.1)
    return matched.isEmpty ? "type \(type.rawValue)" : matched.joined(separator: "+")
  }

  static func describe(_ element: XCUIElement?) -> String {
    guard let element, element.exists else { return "no element" }
    return "type \(element.elementType.rawValue) label='\(element.label)' id='\(element.identifier)' frame=\(element.frame)"
  }
}
