import Foundation
import Capacitor
import UIKit

/// Native dialog bridge for platform-specific destructive confirmations.
///
/// JS name: "PoutineDialog"
// isolation: identifier, jsName and pluginMethods are written once and never mutated; the class is not final.
@objc(PoutineDialogPlugin)
public class PoutineDialogPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
  @objc public let identifier = "PoutineDialogPlugin"
  @objc public let jsName = "PoutineDialog"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "confirmDestructive", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "approvedConnectOrigins", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "approveConnectOrigin", returnType: CAPPluginReturnPromise),
  ]

  private static let approvedConnectOriginsKey = "poutine.approvedConnectOrigins"

  @objc func confirmDestructive(_ call: CAPPluginCall) {
    let title = call.getString("title") ?? "Delete"
    let message = call.getString("message") ?? "This cannot be undone."
    let confirmTitle = call.getString("confirmTitle") ?? "Delete"
    let cancelTitle = call.getString("cancelTitle") ?? "Cancel"
    let choices = call.getArray("choices", String.self)
    let defaultChoice = call.getInt("defaultChoice")

    DispatchQueue.main.async {
      guard let viewController = UIViewController.topmost(from: self.bridge?.viewController) else {
        call.resolve(["confirmed": false])
        return
      }
      if let choices {
        let labels = choices.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !labels.isEmpty, labels.allSatisfy({ !$0.isEmpty }) else {
          call.resolve(["confirmed": false])
          return
        }
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        let preferred = labels.indices.contains(defaultChoice ?? 0) ? (defaultChoice ?? 0) : 0
        for (index, label) in labels.enumerated() {
          let action = UIAlertAction(title: label, style: .default) { _ in
            call.resolve(["confirmed": true, "choice": index])
          }
          alert.addAction(action)
          if index == preferred { alert.preferredAction = action }
        }
        alert.addAction(UIAlertAction(title: cancelTitle, style: .cancel) { _ in
          call.resolve(["confirmed": false])
        })
        self.present(alert, from: viewController, call: call)
        return
      }
      let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: cancelTitle, style: .cancel) { _ in
        call.resolve(["confirmed": false])
      })
      alert.addAction(UIAlertAction(title: confirmTitle, style: .destructive) { _ in
        call.resolve(["confirmed": true])
      })
      self.present(alert, from: viewController, call: call)
    }
  }

  /// Private-network model hosts the user has allowed. The renderer cannot write this list (SEC-1).
  @objc func approvedConnectOrigins(_ call: CAPPluginCall) {
    let origins = UserDefaults.standard.stringArray(forKey: Self.approvedConnectOriginsKey) ?? []
    call.resolve(["origins": origins])
  }

  /// Asks before storing one private-network origin. A public host is never stored.
  @objc func approveConnectOrigin(_ call: CAPPluginCall) {
    let origin = call.getString("origin") ?? ""
    guard Self.isPrivateConnectOrigin(origin) else {
      call.resolve(["approved": false])
      return
    }
    DispatchQueue.main.async {
      guard let viewController = UIViewController.topmost(from: self.bridge?.viewController) else {
        call.resolve(["approved": false])
        return
      }
      let alert = UIAlertController(
        title: "Allow connections to \(origin)?",
        message: "A model address on your network was saved. Poutine will not connect to it until you allow it. Only continue if you set this address yourself.",
        preferredStyle: .alert
      )
      alert.addAction(UIAlertAction(title: "Don't allow", style: .cancel) { _ in
        call.resolve(["approved": false])
      })
      alert.addAction(UIAlertAction(title: "Allow", style: .default) { _ in
        var origins = UserDefaults.standard.stringArray(forKey: Self.approvedConnectOriginsKey) ?? []
        if !origins.contains(origin) { origins.append(origin) }
        UserDefaults.standard.set(origins, forKey: Self.approvedConnectOriginsKey)
        call.resolve(["approved": true])
      })
      self.present(alert, from: viewController, call: call)
    }
  }

  /// http(s) origin whose host is a private-network name or address. Loopback and public hosts are refused.
  private static func isPrivateConnectOrigin(_ raw: String) -> Bool {
    guard let url = URL(string: raw), let host = url.host?.lowercased(), url.user == nil, url.password == nil else { return false }
    guard url.scheme == "http" || url.scheme == "https" else { return false }
    if host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]" { return false }
    if host.hasSuffix(".local") { return true }
    let parts = host.split(separator: ".").compactMap { Int($0) }
    guard parts.count == 4, parts.allSatisfy({ (0...255).contains($0) }) else { return false }
    if parts[0] == 10 { return true }
    if parts[0] == 192 && parts[1] == 168 { return true }
    if parts[0] == 172 && (16...31).contains(parts[1]) { return true }
    return false
  }

  private func present(_ alert: UIAlertController, from viewController: UIViewController, call: CAPPluginCall) {
    if viewController is UIAlertController {
      viewController.dismiss(animated: true) {
        guard let presenter = UIViewController.topmost(from: self.bridge?.viewController) else {
          call.resolve(["confirmed": false])
          return
        }
        presenter.present(alert, animated: true)
      }
      return
    }
    if viewController.presentedViewController != nil {
      viewController.dismiss(animated: true) {
        guard let presenter = UIViewController.topmost(from: self.bridge?.viewController) else {
          call.resolve(["confirmed": false])
          return
        }
        presenter.present(alert, animated: true)
      }
      return
    }
    viewController.present(alert, animated: true)
  }
}
