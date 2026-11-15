import Foundation
import UserNotifications
import Capacitor
import PoutineMobileCore
import PoutineSyncCore

private typealias ErrorCode = NativePluginContracts.PoutineNotify.ErrorCode

/// Capacitor plugin for local notifications.
///
/// JS name: "PoutineNotify"
///
/// Requests UNUserNotificationCenter authorization on first use.
/// Per-vault notification toggles are managed by the JS settings layer.
@objc(PoutineNotifyPlugin)
public class PoutineNotifyPlugin: CAPPlugin, CAPBridgedPlugin {
@objc public let identifier = "PoutineNotifyPlugin"
@objc public let jsName = "PoutineNotify"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getPermissionState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setLockState", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "schedule", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "cancelAll", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listPending", returnType: CAPPluginReturnPromise),
  ]

  // MARK: requestPermission

  @objc func requestPermission(_ call: CAPPluginCall) {
    Task {
      do {
        call.resolve(["granted": try await PermissionRequests.notifications()])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: getPermissionState

  @objc func getPermissionState(_ call: CAPPluginCall) {
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      let granted = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
      call.resolve([
        "status": settings.authorizationStatus.statusString,
        "granted": granted,
      ])
    }
  }

  // MARK: setLockState

  /// The web layer reports the app lock; the native owner (NotificationPrivacyOwner) decides what `schedule` may show.
  @objc func setLockState(_ call: CAPPluginCall) {
    guard let locked = call.getBool("locked") else {
      return call.reject("locked is required", code: ErrorCode.invalidRequest)
    }
    NotificationPrivacyOwner.shared.setLocked(locked)
    call.resolve(["ok": true])
  }

  // MARK: schedule

  @objc func schedule(_ call: CAPPluginCall) {
    guard let title = call.getString("title"),
          let body = call.getString("body") else {
      return call.reject("title and body are required", code: ErrorCode.invalidRequest)
    }

    let id = call.getString("id") ?? UUID().uuidString
    let content = UNMutableNotificationContent()
    let shown = NotificationPrivacyOwner.shared.content(title: title, body: body, extra: call.getObject("extra"))
    content.title = shown.title
    content.body = shown.body
    if let sound = call.getString("sound") {
      content.sound = UNNotificationSound(named: UNNotificationSoundName(sound))
    } else {
      content.sound = .default
    }
    if let badge = call.getInt("badge") {
      content.badge = NSNumber(value: badge)
    }
    if let extra = shown.extra {
      content.userInfo = extra
    }

    var trigger: UNNotificationTrigger?
    if let atISO = call.getString("at"),
       let date = UtcTimestamp.date(from: atISO) {
      let components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
      trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
    }

    let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
    UNUserNotificationCenter.current().add(request) { error in
      if let error {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      } else {
        call.resolve(["id": id])
      }
    }
  }

  // MARK: cancel

  @objc func cancel(_ call: CAPPluginCall) {
    guard let id = call.getString("id") else { return call.reject("id is required", code: ErrorCode.invalidRequest) }
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: [id])
    center.removeDeliveredNotifications(withIdentifiers: [id])
    call.resolve(["ok": true])
  }

  // MARK: cancelAll

  @objc func cancelAll(_ call: CAPPluginCall) {
    let center = UNUserNotificationCenter.current()
    center.removeAllPendingNotificationRequests()
    center.removeAllDeliveredNotifications()
    call.resolve(["ok": true])
  }

  // MARK: listPending

  @objc func listPending(_ call: CAPPluginCall) {
    UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
      let list = requests.map { req in
        ["id": req.identifier, "title": req.content.title, "body": req.content.body] as [String: Any]
      }
      call.resolve(["notifications": list])
    }
  }
}

extension UNAuthorizationStatus {
  var statusString: String {
    switch self {
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .authorized: return "authorized"
    case .provisional: return "provisional"
    case .ephemeral: return "ephemeral"
    @unknown default: return "notDetermined"
    }
  }
}
