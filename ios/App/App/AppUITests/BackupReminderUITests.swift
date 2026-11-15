import XCTest

/// The "Back up your vault?" reminder (src/app/GitRepoBackupPrompt.tsx) under the app's real policy
/// (src/app/gitBackupReminderPolicy.ts): it stays quiet during onboarding and for the first days of a vault.
/// Every other UI test launches with `--poutine-ui-test`, which silences the native status check; this one adds
/// `--poutine-ui-test-backup-reminder` to opt back in. The first launch finishes onboarding through the UI
/// (a current user, and the commit that adds the person); the second launch adds `--poutine-ui-test-mature-vault`,
/// which ages the vault's creation time past the grace (UITestMatureVaultSeed). No archive exists, so the
/// latest commit is newer than the latest archive and the reminder is due.
/// It closes any tabs an earlier test left open before it looks for the first-run form, so it does not depend on test order.
/// Tapping Later persists a five-day snooze in the vault's app settings (written only by the page), and the simulator
/// keeps it between runs: run this test on a fresh simulator (`mobile:simulator:ui-test -- --fresh-device`).
final class BackupReminderUITests: XCTestCase {
  func testReminderShowsOnAMatureVaultAndLaterDismissesIt() throws {
    continueAfterFailure = false
    executionTimeAllowance = 300
    XCUIDevice.shared.orientation = .portrait
    let base = ["--poutine-ui-test", "--poutine-ui-test-backup-reminder"]

    // Tabs an earlier test left open are restored instead of Welcome: no Add Yourself form, no current user, no reminder.
    // Close them and relaunch: a launch with no tabs shows Welcome. The relaunch is needed: Welcome opens only when a
    // launch has no tabs to restore (src/app/useWorkspaceStartupChrome.ts), so closing the last tab leaves an empty
    // workspace with no form, never Welcome again in the same launch.
    let cleanup = XCUIApplication()
    cleanup.launchArguments += base
    cleanup.launch()
    XCTAssertTrue(cleanup.webViews.firstMatch.waitForExistence(timeout: 30), "Expected Poutine web shell to launch.")
    XCTAssertTrue(cleanup.closeAllOpenTabs(), "Expected every tab an earlier test left open to close.\n\(cleanup.debugDescription)")
    cleanup.terminate()

    let first = XCUIApplication()
    first.launchArguments += base
    first.launch()
    XCTAssertTrue(first.webViews.firstMatch.waitForExistence(timeout: 30), "Expected Poutine web shell to launch.")
    completeFirstRun(first)
    first.terminate()

    let app = XCUIApplication()
    app.launchArguments += base + ["--poutine-ui-test-mature-vault"]
    app.launch()
    XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 30), "Expected Poutine web shell to launch.")
    let title = app.staticTexts["Back up your vault?"]
    XCTAssertTrue(title.waitForExistence(timeout: 60), "The reminder is due on a mature vault with a commit newer than its archive (it stays hidden while onboarding is unfinished, in the first days of a vault, and while a snooze is saved).\n\(app.debugDescription)")
    let later = app.buttons["Later"]
    XCTAssertTrue(later.waitForExistence(timeout: 5), "The reminder offers Later.")
    XCTAssertTrue(app.buttons["Create Backup"].exists, "The reminder offers Create Backup.")
    later.tap()
    XCTAssertTrue(later.waitForNonExistence(timeout: 10), "Later dismisses the reminder.")
  }

  /// Onboarding is part of what this test needs: the form must be there, and the person must show as the current user.
  private func completeFirstRun(_ app: XCUIApplication) {
    XCTAssertTrue(app.firstRunFormShown(timeout: 30), "Expected the Welcome Add Yourself form on a launch with no tabs.\n\(app.debugDescription)")
    let first = app.webViews.textFields.element(boundBy: 0)
    let last = app.webViews.textFields.element(boundBy: 1)
    XCTAssertTrue(first.waitForExistence(timeout: 5), "Expected the First field.")
    first.tap(); first.typeText("Backup")
    last.tap(); last.typeText("Tester")
    XCTAssertTrue(app.tapFirstRunAdd(), "Expected the first-run form to accept the person.\n\(app.debugDescription)")
    XCTAssertTrue(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Hi Backup")).firstMatch.waitForExistence(timeout: 20),
      "Expected the person to be the current user (the Hi Backup greeting).\n\(app.debugDescription)"
    )
  }
}
