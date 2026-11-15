import Testing
@testable import PoutineMobileCore

// C5 on iOS: a locked app (the state a fresh process starts in) posts the generic title only.
@Suite struct NotificationPrivacyOwnerTests {
  private let extra: [String: Any] = ["command": ["id": "open.object"]]

  @Test func lockedShowsNoTextAndNoPayload() {
    let owner = NotificationPrivacyOwner()
    let shown = owner.content(title: "Call the plumber", body: "Q3 budget", extra: extra)
    #expect(shown.title == NotificationPrivacyOwner.genericTitle)
    #expect(shown.body.isEmpty)
    #expect(shown.extra == nil)
  }

  @Test func unlockedShowsTheText() {
    let owner = NotificationPrivacyOwner(locked: false)
    let shown = owner.content(title: "Call the plumber", body: "Q3 budget", extra: extra)
    #expect(shown.title == "Call the plumber")
    #expect(shown.body == "Q3 budget")
    #expect(shown.extra != nil)
  }

  @Test func theLockStateIsTheOwnersNotAWindows() {
    let owner = NotificationPrivacyOwner(locked: false)
    owner.setLocked(true)
    #expect(owner.content(title: "t", body: "b", extra: nil).body.isEmpty)
    owner.setLocked(false)
    #expect(owner.content(title: "t", body: "b", extra: nil).body == "b")
  }
}
