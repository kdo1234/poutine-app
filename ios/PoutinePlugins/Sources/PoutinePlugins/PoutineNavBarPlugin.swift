import Foundation
import Capacitor
import UIKit

/// Capacitor plugin that lets JS drive the native iPhone navigation bar:
/// the leading title/menu cluster (`navigationItem.leftBarButtonItem`) and the left
/// `line.3.horizontal` menu button (`navigationItem.leftBarButtonItem`).
///
/// All calls are routed to the active `PoutineNativeChromeController`
/// (the root navigation controller on iPhone). On iPad / layouts without a
/// native chrome controller these calls are no-ops, since the web layer
/// renders its own chrome there.
///
/// JS name: "PoutineNavBar"
// isolation: identifier, jsName and pluginMethods are written once and never mutated; the class is not final. Chrome is read on the main queue.
@objc(PoutineNavBarPlugin)
public class PoutineNavBarPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineNavBarPlugin"
  @objc public let jsName = "PoutineNavBar"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "setTitle", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setMenuButton", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearMenuButton", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setEllipsisButton", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearEllipsisButton", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setActionButtons", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setAppearance", returnType: CAPPluginReturnPromise),
  ]

  @MainActor
  private var chrome: PoutineNativeChromeController? {
    bridge?.viewController?.poutineChromeController
  }

  // isolation: the button list is an immutable snapshot applied once on the main queue.
  private struct ActionButtonSnapshot: @unchecked Sendable {
    let actions: [[String: Any]]
  }

  private func onMain(_ body: @escaping @MainActor (PoutineNativeChromeController?) -> Void) {
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        body(self.chrome)
      }
    }
  }

  @objc func setTitle(_ call: CAPPluginCall) {
    let title = call.getString("title") ?? ""
    let systemImage = call.getString("systemImage")
    onMain { $0?.poutineSetTitle(title, systemImageName: systemImage) }
    call.resolve()
  }

  @objc func setMenuButton(_ call: CAPPluginCall) {
    let label = call.getString("label") ?? "Menu"
    onMain { $0?.poutineSetMenuButton(label) }
    call.resolve()
  }

  @objc func clearMenuButton(_ call: CAPPluginCall) {
    onMain { $0?.poutineClearMenuButton() }
    call.resolve()
  }

  @objc func setEllipsisButton(_ call: CAPPluginCall) {
    onMain { $0?.poutineSetEllipsisButton() }
    call.resolve()
  }

  @objc func clearEllipsisButton(_ call: CAPPluginCall) {
    onMain { $0?.poutineClearEllipsisButton() }
    call.resolve()
  }

  @objc func setActionButtons(_ call: CAPPluginCall) {
    let actions = ActionButtonSnapshot(actions: call.getArray("actions", JSObject.self) ?? [])
    onMain { $0?.poutineSetActionButtons(actions.actions) }
    call.resolve()
  }

  @objc func setAppearance(_ call: CAPPluginCall) {
    let theme = call.getString("theme") ?? "light"
    onMain { $0?.poutineSetAppearance(theme) }
    call.resolve()
  }
}
