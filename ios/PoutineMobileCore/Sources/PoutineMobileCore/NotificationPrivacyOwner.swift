import Foundation
import os

/// C5 (SEC-9) on iOS: the one native owner of the app-lock state that decides what a local
/// notification may show. A notification sits on the lock screen, outside the app lock, so while
/// the app is locked it carries a generic title only: no body, no command payload.
///
/// The state lives in the process, not in a web view: it starts locked, so a notification posted
/// before any window has reported (a relaunch, a background wake) fails closed, and a window
/// closing never changes it. The web layer only reports changes (`PoutineNotify.setLockState`).
public final class NotificationPrivacyOwner: Sendable {
  public static let shared = NotificationPrivacyOwner()
  public static let genericTitle = "Poutine"

  private let locked: OSAllocatedUnfairLock<Bool>

  public init(locked: Bool = true) {
    self.locked = OSAllocatedUnfairLock(initialState: locked)
  }

  public var isLocked: Bool {
    locked.withLock { $0 }
  }

  public func setLocked(_ value: Bool) {
    locked.withLock { $0 = value }
  }

  /// What to post for `title`/`body`/`extra`: as given when unlocked, the generic title alone when locked.
  public func content(title: String, body: String, extra: [String: Any]?) -> (title: String, body: String, extra: [String: Any]?) {
    isLocked ? (Self.genericTitle, "", nil) : (title, body, extra)
  }
}
