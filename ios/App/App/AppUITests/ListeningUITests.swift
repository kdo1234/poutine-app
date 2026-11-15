import XCTest

/// Learn listening mode on the iPhone with the real bundled audio (docs/learn/listening-mode-design.md,
/// wave 3): the walk is built in the web view and handed to the native `PoutineListeningPlayer`, which
/// plays `public/learn-audio/<audioHash>.m4a` through AVPlayer. The DEBUG probe
/// (`--poutine-ui-test-listening-probe`, PoutineBridgeViewController) shows what the player is really
/// playing — status, chapter, segment, driver mode, file, AVPlayer clock — and sends headphone-style
/// commands. `--poutine-ui-test-listening-muted` keeps the run silent; the clock still runs.
///
/// "I already know this" on the first concept creates its cards, due now, so the walk starts with
/// review chapters: quizzes to answer.
final class ListeningUITests: XCTestCase {
  private var app: XCUIApplication!

  override func setUpWithError() throws {
    continueAfterFailure = false
    app = XCUIApplication()
    app.launchArguments = ["--poutine-ui-test", "--poutine-ui-test-listening-probe", "--poutine-ui-test-listening-muted"]
  }

  override func tearDownWithError() throws {
    app = nil
  }

  func testWalkPlaysBundledAudioOnTheNativePlayerAndAnswersAQuiz() throws {
    guard UIDevice.current.userInterfaceIdiom == .phone else { throw TestSkip.skip("iPhone navigation (slide-out menu, nav-bar ⋯)") }
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected the web view.")
    XCTAssertTrue(probe.waitForExistence(timeout: 10), "Expected the listening probe.\n\(app.debugDescription)")
    completeFirstRunIfNeeded()

    // The first concept's cards, due now.
    XCTAssertTrue(openFromMenu("Learn"), "Expected Learn in the slide-out menu.")
    // Learn shows only installed packs (docs/learn/pack-contract.md section 6): a fresh vault opens on the library, and the
    // bundled pack installs from there without network.
    let install = app.webViews.buttons["Install"].firstMatch
    if install.waitForExistence(timeout: 10) {
      install.tap()
      settle(2)
    }
    // Path rows are buttons labelled "<status> <title>", e.g. "Not started The whole GPT in one picture".
    let concept = app.webViews.buttons.matching(NSPredicate(format: "label ENDSWITH %@", "The whole GPT in one picture")).firstMatch
    XCTAssertTrue(concept.waitForExistence(timeout: 20), "Expected the first concept on the Learn path.\n\(app.debugDescription)")
    var swipes = 0
    while !concept.isHittable && swipes < 4 {
      app.webViews.firstMatch.swipeUp(velocity: .slow)
      swipes += 1
    }
    concept.tap()
    let more = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "More actions")).firstMatch
    XCTAssertTrue(more.waitForExistence(timeout: 10), "Expected More actions on the concept's nav bar.\n\(app.debugDescription)")
    more.tap()
    let known = webElement(labelBeginningWith: "I already know this")
    XCTAssertTrue(known.waitForExistence(timeout: 5), "Expected I already know this in the concept's menu.\n\(app.debugDescription)")
    known.tap()
    settle(2)

    // Back on the Learn panel: Listen, 15 min, start.
    let back = webElement(labelBeginningWith: "← Path")
    if back.waitForExistence(timeout: 3) { back.tap() }
    // The Learn nav's Listen button (a tap can land while the panel re-renders after going back: retry).
    let listen = webButton("Listen")
    XCTAssertTrue(listen.waitForExistence(timeout: 10), "Expected Listen in the Learn panel.\n\(app.debugDescription)")
    let fifteen = webButton("15 min")
    for _ in 0 ..< 3 where !fifteen.exists {
      listen.tap()
      _ = fifteen.waitForExistence(timeout: 10)
    }
    XCTAssertTrue(fifteen.exists, "Expected the walk lengths.\n\(app.debugDescription)")
    fifteen.tap()
    let start = webButton("Start a 15 min walk")
    XCTAssertTrue(waitForEnabled(start, timeout: 20), "Expected Start a 15 min walk.\n\(app.debugDescription)")
    start.tap()

    // The native player plays a bundled file: a review card's question first.
    XCTAssertTrue(waitForProbe(timeout: 20) { $0.contains("status playing") && $0.contains("mode file") && $0.contains(".m4a") && $0.contains("kind review") },
                  "Expected the native player to play a bundled .m4a.\n\(probe.label)")
    let firstFile = probeValue("audio")
    XCTAssertTrue(firstFile?.hasSuffix(".m4a") == true, "Expected a bundled <audioHash>.m4a, got \(probe.label)")
    let firstTime = Int(probeValue("timeMs") ?? "") ?? 0
    XCTAssertTrue(waitForProbe(timeout: 10) { _ in (Int(self.probeValue("timeMs") ?? "") ?? 0) > firstTime + 300 || self.probe.label.contains("awaiting true") },
                  "Expected the AVPlayer clock to advance (or the question to finish).\n\(probe.label)")
    XCTAssertTrue(webButton("Got it").exists, "Expected Got it while a question plays.\n\(app.debugDescription)")

    // Next track (as the headphones send it) moves to the next chapter: another review card.
    XCTAssertEqual(probeValue("chapter"), "0")
    tapProbe("listening-test-next")
    XCTAssertTrue(waitForProbe(timeout: 10) { $0.contains("chapter 1 of") && $0.contains("segment quizFront") && $0.contains("mode file") },
                  "Expected Next to move to chapter 2, a question from a bundled file.\n\(probe.label)")
    let questionFile = probeValue("audio")
    XCTAssertNotEqual(questionFile, firstFile, "Expected chapter 2 to play its own file.")

    // Got it (on screen) grades the card and plays its answer from its own bundled file.
    let graded = Int(probeValue("graded") ?? "") ?? 0
    let gotIt = webButton("Got it")
    XCTAssertTrue(gotIt.waitForExistence(timeout: 5), "Expected Got it.\n\(app.debugDescription)")
    gotIt.tap()
    XCTAssertTrue(waitForProbe(timeout: 10) { $0.contains("segment quizBack") && $0.contains("status playing") && $0.contains("mode file") },
                  "Expected Got it to play the answer.\n\(probe.label)")
    XCTAssertNotEqual(probeValue("audio"), questionFile, "Expected the answer's own file.")
    // The grade was logged for the web view to apply (`graded` counts every graded event, drained or not, so it can't be missed between polls).
    XCTAssertTrue(waitForProbe(timeout: 5) { _ in (Int(self.probeValue("graded") ?? "") ?? 0) > graded },
                  "Expected the graded event.\n\(probe.label)")

    // A later question (the answer may already have moved on): the probe's Got it, as the
    // headphones' next track sends it in the quiz pause, answers it too.
    if probeValue("chapter") == "1" { tapProbe("listening-test-next") }
    XCTAssertTrue(waitForProbe(timeout: 15) { _ in (Int(self.probeValue("chapter") ?? "") ?? 0) >= 2 && self.probeValue("segment") == "quizFront" },
                  "Expected a later question.\n\(probe.label)")
    let chapter = probeValue("chapter")
    tapProbe("listening-test-got-it")
    XCTAssertTrue(waitForProbe(timeout: 10) { _ in self.probeValue("chapter") == chapter && self.probeValue("segment") == "quizBack" && self.probeValue("mode") == "file" },
                  "Expected the probe's Got it to play the answer.\n\(probe.label)")

    let end = webButton("End walk")
    if end.waitForExistence(timeout: 3) { end.tap() }
    XCTAssertTrue(waitForProbe(timeout: 10) { $0.contains("status idle") }, "Expected End walk to stop the player.\n\(probe.label)")
  }

  // MARK: - Probe

  private var probe: XCUIElement {
    app.descendants(matching: .any)["listening-test-state"]
  }

  /// The word after `key` in the probe's line ("chapter 1 of 9" → "1").
  private func probeValue(_ key: String) -> String? {
    let words = probe.label.split(separator: " ").map(String.init)
    guard let index = words.firstIndex(of: key), index + 1 < words.count else { return nil }
    return words[index + 1]
  }

  private func waitForProbe(timeout: TimeInterval, _ matches: (String) -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if probe.exists, matches(probe.label) { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    } while Date() < deadline
    return false
  }

  private func tapProbe(_ identifier: String) {
    let button = app.buttons[identifier]
    XCTAssertTrue(button.waitForExistence(timeout: 5), "Expected the probe button \(identifier).")
    button.tap()
  }

  // MARK: - Navigation

  private func settle(_ seconds: TimeInterval = 0.8) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
  }

  private func webElement(labelBeginningWith label: String) -> XCUIElement {
    app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d OR elementType == %d OR elementType == %d) AND (label ==[c] %@ OR label BEGINSWITH[c] %@)",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.other.rawValue, XCUIElement.ElementType.staticText.rawValue,
                            XCUIElement.ElementType.menuItem.rawValue,
                            label, label))
      .firstMatch
  }

  /// A web button by its exact label; toggle buttons (`aria-pressed`, the walk lengths) are switches.
  private func webButton(_ label: String) -> XCUIElement {
    app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND label ==[c] %@",
                            XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.switch.rawValue, label))
      .firstMatch
  }

  private func waitForEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if element.exists, element.isEnabled { return true }
      RunLoop.current.run(until: Date().addingTimeInterval(0.2))
    } while Date() < deadline
    return false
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
    guard item.waitForExistence(timeout: 5) else { return false }
    var swipes = 0
    while !app.menuItemIsClearOfFooter(item) && swipes < 4 {
      app.webViews.firstMatch.swipeUp()
      swipes += 1
    }
    item.tap()
    settle(1.5)
    return true
  }

  private func completeFirstRunIfNeeded() {
    guard app.firstRunFormShown(timeout: 3) else { return }
    let first = app.webViews.textFields.element(boundBy: 0)
    let last = app.webViews.textFields.element(boundBy: 1)
    if first.waitForExistence(timeout: 3) { first.tap(); first.typeText("Listen") }
    if last.exists { last.tap(); last.typeText("Tester") }
    app.tapFirstRunAdd()
    settle(1.5)
  }
}
