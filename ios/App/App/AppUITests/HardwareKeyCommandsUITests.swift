import XCTest

/// Every iPad hardware key command the shortcuts registry generates (HardwareKeyChords.generated.swift,
/// written by `npm run rules:generate` from the same rows as the app's menu bar) is pressed with
/// typeKey on an iPad simulator, and the app's DEBUG key-command log ("key-command-log", on with
/// `--poutine-ui-test-key-log`) must show that command fired exactly once.
final class HardwareKeyCommandsUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUpWithError() throws {
    continueAfterFailure = false
    // 40 chords, each followed by an app-idle wait while the page opens tabs and panels.
    executionTimeAllowance = 600
    XCUIDevice.shared.orientation = .landscapeLeft
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test", "--poutine-ui-test-key-log"]
  }

  override func tearDownWithError() throws {
    // The orientation outlives the test on the simulator: a phone left in landscape hides the next test's first-run form.
    XCUIDevice.shared.orientation = .portrait
    // The chords open tabs and panels, and the workspace keeps them: the next test must find the Welcome panel, not a tab overview.
    if app.state == .runningForeground { app.closeAllOpenTabs() }
    app = nil
  }

  func testEveryRegistryKeyCommandFiresExactlyOnce() throws {
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the Poutine web shell.\n\(app.debugDescription)")
    // The shell is ready when its first button exists: WKWebView hands a key to UIKit only after the page answers.
    XCTAssertTrue(app.webViews.buttons.firstMatch.waitForExistence(timeout: 60), "Expected the app shell's buttons.\n\(app.debugDescription)")
    XCTAssertGreaterThan(hardwareKeyChords.count, 0)
    XCTAssertTrue(keysReachTheApp(timeout: 120), "No key reached the app's key commands.\n\(logText())")
    var silent: [String] = []
    for chord in orderedChords {
      app.typeKey(chord.input, modifierFlags: chord.modifiers)
      if !waitForFired(chord.commandId, timeout: 5) { silent.append("\(chord.commandId) (\(chord.input) \(chord.modifiers.rawValue))") }
    }
    XCTAssertEqual(silent, [], "Key commands that did not fire; log: \(logText())")
    // A command that fired twice shows =2; settle on the full log, not a delay.
    let all = hardwareKeyChords.filter { $0.commandId != probe.commandId }.map { "\($0.commandId)=1" }.sorted().joined(separator: ";")
    XCTAssertTrue(waitForLog(equalTo: all, timeout: 10), "Expected each command exactly once.\nwanted: \(all)\ngot: \(logText())")
    // The sidebar visibility persists with the workspace; leave it as the next test finds it.
    if let toggle = hardwareKeyChords.first(where: { $0.commandId == "view.toggleSidebar" }) { app.typeKey(toggle.input, modifierFlags: toggle.modifiers) }
  }

  /// New Source opens the system file picker, a modal the app's key commands cannot reach, so its chord runs last.
  private var orderedChords: [HardwareKeyChord] {
    hardwareKeyChords.filter { $0.commandId != "new.source" && $0.commandId != probe.commandId } + hardwareKeyChords.filter { $0.commandId == "new.source" }
  }

  private var log: XCUIElement { app.descendants(matching: .any).matching(identifier: "key-command-log").firstMatch }

  private func logText() -> String {
    guard log.exists else { return "<no log>" }
    return log.label.split(separator: ";").filter { !$0.hasPrefix("\(probe.commandId)=") }.joined(separator: ";")
  }

  /// The first registry chord, pressed once to prove keys reach the app. Its own entry is left out of logText and its chord out of the exactly-once run.
  private var probe: HardwareKeyChord { hardwareKeyChords[0] }

  /// The app holds first responder once it is foreground and its shell has buttons, so one press of the probe
  /// chord must be logged; this waits for that log, it does not press again.
  private func keysReachTheApp(timeout: TimeInterval) -> Bool {
    guard app.wait(for: .runningForeground, timeout: 30) else { return false }
    app.typeKey(probe.input, modifierFlags: probe.modifiers)
    let predicate = NSPredicate { _, _ in self.log.exists && self.log.label.contains("\(self.probe.commandId)=") }
    return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: nil)], timeout: timeout) == .completed
  }

  private func counts() -> [String: Int] {
    var result: [String: Int] = [:]
    for entry in logText().split(separator: ";") {
      let parts = entry.split(separator: "=")
      if parts.count == 2, let count = Int(parts[1]) { result[String(parts[0])] = count }
    }
    return result
  }

  private func waitForFired(_ commandId: String, timeout: TimeInterval) -> Bool {
    let predicate = NSPredicate { _, _ in self.counts()[commandId] == 1 }
    return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: nil)], timeout: timeout) == .completed
  }

  private func waitForLog(equalTo text: String, timeout: TimeInterval) -> Bool {
    let predicate = NSPredicate { _, _ in self.logText() == text }
    return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: nil)], timeout: timeout) == .completed
  }
}
