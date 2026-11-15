import XCTest

/// Agent QA on the real app in the simulator: a short seeded random walk (the simulator leg of
/// tests/support/agentWalk.ts). Each step taps a random hittable button in the web view, types
/// random text into a random text field, or goes back (the nav bar's Close/Back); after every
/// step the app must still run in the foreground with its web view, and no workspace error
/// boundary ("Something went wrong") may show. The app's invariant monitors log to the
/// diagnostics log, which `npm run invariants:check -- --simulator <udid>` reads after the run.
///
/// Seed and steps: POUTINE_UI_WALK_SEED / POUTINE_UI_WALK_STEPS (pass them as
/// TEST_RUNNER_POUTINE_UI_WALK_SEED / TEST_RUNNER_POUTINE_UI_WALK_STEPS to xcodebuild).
/// A failure names the seed and prints the step trace.
/// Run: `POUTINE_SIMULATOR_ONLY_TESTING=AppUITests/AgentWalkUITests npm run mobile:simulator:ui-test`.
@MainActor
final class AgentWalkUITests: XCTestCase {
  private var app: XCUIApplication!
  private var trace: [String] = []

  override func setUpWithError() throws {
    continueAfterFailure = false
    executionTimeAllowance = 600
    app = XCUIApplication()
    app.launchArguments += ["--poutine-ui-test"]
  }

  override func tearDownWithError() throws {
    // The walk opens tabs and the workspace keeps them: the next launch would restore them instead of showing Welcome.
    if app.state == .runningForeground { app.closeAllOpenTabs() }
    app = nil
  }

  /// mulberry32, the same generator as the Playwright walks.
  private struct Rng {
    var state: UInt32
    mutating func next() -> Double {
      state &+= 0x6D2B_79F5
      var t = state
      t = (t ^ (t >> 15)) &* (t | 1)
      t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
      return Double(t ^ (t >> 14)) / 4_294_967_296
    }

    mutating func int(_ max: Int) -> Int { min(max - 1, Int(next() * Double(max))) }
  }

  private let texts = ["Walk note", "Ünïcødé ✓ 日本語", "[[Product launch]]", "- [ ] a walked checkbox", "<b>", "0"]
  /// Never pressed: destructive, OS-permission, network, clipboard and vault-switching controls.
  private let skip = try? NSRegularExpression(
    pattern: "delete|remove|discard|clear|reset|restore|revert|unpair|forget|unmount|erase|archive|record|dictat|microphone|transcribe|camera|photo|scan|notification|download|install|load model|send|sync now|pair|connect|sign in|share|export|copy|paste|vault|lock|theme|text size|attach|import",
    options: [.caseInsensitive]
  )

  func testSeededRandomWalk() throws {
    let environment = ProcessInfo.processInfo.environment
    let seed = UInt32(environment["POUTINE_UI_WALK_SEED"] ?? "") ?? 7
    let steps = Int(environment["POUTINE_UI_WALK_STEPS"] ?? "") ?? 20
    var rng = Rng(state: seed)
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    settle(2)
    for step in 1...steps {
      let roll = rng.next()
      if roll < 0.15 {
        goBack(step)
      } else if roll < 0.3, let field = pick(app.webViews.textFields, rng: &rng) {
        let text = texts[rng.int(texts.count)]
        record(step, "type \"\(text)\" into \(field.label.isEmpty ? field.placeholderValue ?? "field" : field.label)")
        field.tap()
        settle(0.4)
        if hasFocus(field) { field.typeText(text) }
        dismissKeyboardIfShown()
      } else if let button = pick(app.webViews.buttons, rng: &rng) {
        record(step, "tap \"\(button.label)\"")
        button.tap()
      } else {
        goBack(step)
      }
      settle(0.8)
      check(step, seed: seed)
    }
  }

  private func record(_ step: Int, _ action: String) {
    trace.append("\(step): \(action)")
  }

  /// A random hittable, named, allowed element of `query` (nil when there is none).
  private func pick(_ query: XCUIElementQuery, rng: inout Rng) -> XCUIElement? {
    let window = app.windows.firstMatch.frame
    var candidates: [XCUIElement] = []
    for element in query.allElementsBoundByIndex.prefix(80) {
      // A transient element (an Undo toast mid-animation or just gone) has no frame; `snapshot()` throws
      // for it where `isHittable` would record a test failure, so read the frame from a snapshot; `isSettled` asks for hittability once the frame holds still.
      let snapshot: any XCUIElementSnapshot
      do { snapshot = try element.snapshot() } catch { continue }
      guard snapshot.isEnabled,
            snapshot.frame.width > 1, snapshot.frame.height > 1,
            window.contains(CGPoint(x: snapshot.frame.midX, y: snapshot.frame.midY)) else { continue }
      let label = snapshot.label
      guard !label.isEmpty else { continue }
      let range = NSRange(label.startIndex..., in: label)
      if skip?.firstMatch(in: label, range: range) == nil { candidates.append(element) }
    }
    guard !candidates.isEmpty else { return nil }
    let chosen = candidates[rng.int(candidates.count)]
    return isSettled(chosen) ? chosen : nil
  }

  /// A notice's Undo button slides out while it times out: its frame is on screen in one snapshot and has
  /// no activation point in the next. Only an element whose frame holds still across a short pause is tapped.
  private func isSettled(_ element: XCUIElement) -> Bool {
    let before: CGRect
    let after: CGRect
    do { before = try element.snapshot().frame } catch { return false }
    settle(0.3)
    do { after = try element.snapshot().frame } catch { return false }
    return before == after && element.isHittable
  }

  private func goBack(_ step: Int) {
    dismissKeyboardIfShown()
    let back = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Close", "Back")).firstMatch
    if back.exists, back.isHittable {
      record(step, "back (\(back.label))")
      back.tap()
    } else {
      record(step, "back (tap outside)")
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
    }
  }

  private func check(_ step: Int, seed: UInt32) {
    let context = "seed \(seed), step \(step)\n" + trace.joined(separator: "\n")
    XCTAssertEqual(app.state, .runningForeground, "The app left the foreground (crash?) — \(context)")
    XCTAssertTrue(app.webViews.firstMatch.exists, "The web view is gone — \(context)")
    let boundary = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Something went wrong")).firstMatch
    if boundary.exists {
      let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      shot.name = "walk-failure-seed\(seed)-step\(step)"
      shot.lifetime = .keepAlways
      add(shot)
    }
    XCTAssertFalse(boundary.exists, "An error boundary is showing — \(context)")
  }

  private func settle(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  private func hasFocus(_ element: XCUIElement) -> Bool {
    (element.value(forKey: "hasKeyboardFocus") as? Bool) ?? false
  }

  private func dismissKeyboardIfShown() {
    guard app.keyboards.firstMatch.exists else { return }
    let done = app.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label CONTAINS[c] %@", "Done", "Dismiss keyboard")).firstMatch
    if done.exists { done.tap() } else { app.webViews.firstMatch.swipeDown(velocity: .slow) }
    settle(0.4)
  }
}
