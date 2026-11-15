import Capacitor
import Foundation
import PoutineMobileCore
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineProvider.ErrorCode

/// The device's bytes for provider keys: the one Keychain the iOS app names
/// (`DeviceKeychain.items`). Accounts are `apiKey_<provider>`.
private struct KeychainSecretBytes: ProviderSecretBytes {
  func load(account: String) throws -> Data? {
    try DeviceKeychain.items.load(account: account)
  }

  func save(account: String, data: Data) throws {
    try DeviceKeychain.items.save(account: account, data: data)
  }

  func delete(account: String) {
    DeviceKeychain.items.delete(account: account)
  }
}

/// Capacitor bridge for the iOS provider secret store and its direct transport.
/// JS name: "PoutineProvider". The web view can save, delete and ask which keys
/// exist, and can ask for one request. No method returns a key. A reinstall's
/// leftover provider keys are listed and settled only through `reinstallProviderKeys`.
/// Chat does not call `send` until R24.
@objc(PoutineProviderPlugin)
public class PoutineProviderPlugin: CAPPlugin, CAPBridgedPlugin {
  @objc public let identifier = "PoutineProviderPlugin"
  @objc public let jsName = "PoutineProvider"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "providerKeyStatus", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setProviderKey", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteProviderKey", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "reinstallProviderKeys", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
  ]

  private let transport = ProviderDirectTransport(store: ProviderSecretStore(bytes: KeychainSecretBytes()), client: RefusingRedirectSession())
  private let reinstall = ReinstallProviderKeys(defaults: .standard, bytes: KeychainSecretBytes())

  public override func load() {
    // A first install records the marker. A reinstall leaves it unset until Keep or Remove.
    _ = SurfacedMobileFailure.optional("plugin.poutine_provider_plugin.call_45", { try reinstall.list() })
  }

  @objc func providerKeyStatus(_ call: CAPPluginCall) {
    do {
      let presence = try transport.store.presence()
      var saved: [String: Bool] = [:]
      var unreadable: [String] = []
      for id in ProviderKeyId.allCases {
        switch presence[id] {
        case .saved: saved[id.rawValue] = true
        case .unreadable:
          saved[id.rawValue] = false
          unreadable.append(id.rawValue)
        case .absent, nil: saved[id.rawValue] = false
        }
      }
      call.resolve(["saved": saved, "unreadable": unreadable])
    } catch {
      call.reject(Self.message(for: error), code: ErrorCode.failed)
    }
  }

  @objc func setProviderKey(_ call: CAPPluginCall) {
    guard let id = Self.providerId(call) else { return }
    guard let value = call.getString("value") else { return call.reject("value is required", code: ErrorCode.invalidRequest) }
    do {
      try transport.store.save(id: id, secret: value, destination: call.getString("destination"))
      call.resolve(["saved": true])
    } catch {
      call.reject(Self.message(for: error), code: ErrorCode.failed)
    }
  }

  @objc func deleteProviderKey(_ call: CAPPluginCall) {
    guard let id = Self.providerId(call) else { return }
    transport.store.delete(id: id)
    call.resolve(["deleted": true])
  }

  /// List leftover provider-key accounts, or settle them. Omit `removing` to list.
  /// An empty `removing` keeps every key. No account but `apiKey_<provider>` is accepted.
  @objc func reinstallProviderKeys(_ call: CAPPluginCall) {
    do {
      if call.options["removing"] != nil {
        guard let removing = call.getArray("removing", String.self) else {
          call.reject("removing must be a list of keys.", code: ErrorCode.invalidRequest)
          return
        }
        try reinstall.resolve(removing: removing)
        call.resolve(["prompt": false, "accounts": [String]()])
      } else {
        let answer = try reinstall.list()
        call.resolve(["prompt": answer.prompt, "accounts": answer.accounts])
      }
    } catch {
      call.reject(Self.reinstallMessage(for: error), code: ErrorCode.failed)
    }
  }

  @objc func send(_ call: CAPPluginCall) {
    guard let id = Self.providerId(call) else { return }
    guard let path = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    var extra: [String: String] = [:]
    if let contentType = call.getString("contentType") { extra["content-type"] = contentType }
    if let accept = call.getString("accept") { extra["accept"] = accept }
    if let version = call.getString("anthropicVersion") { extra["anthropic-version"] = version }
    if let beta = call.getString("anthropicBeta") { extra["anthropic-beta"] = beta }
    let body = call.getString("body")
    let method = call.getString("method") ?? "POST"
    let transport = transport
    Task {
      do {
        let result = try await transport.send(id: id, path: path, body: body.flatMap { Data($0.utf8) }, method: method, extraHeaders: extra)
        guard let text = String(data: result.body, encoding: .utf8) else {
          call.reject("The provider response was not text.", code: ErrorCode.failed)
          return
        }
        call.resolve(["status": result.status, "body": text])
      } catch {
        call.reject(Self.message(for: error), code: ErrorCode.failed)
      }
    }
  }

  private static func providerId(_ call: CAPPluginCall) -> ProviderKeyId? {
    guard let raw = call.getString("provider"), let id = ProviderKeyId(rawValue: raw) else {
      call.reject("Unknown API key provider.", code: ErrorCode.invalidRequest)
      return nil
    }
    return id
  }

  private static func reinstallMessage(for error: Error) -> String {
    switch error as? ReinstallProviderKeysError {
    case .unknownAccount: return "That key is not one left from a previous install."
    case .notPending: return "Those keys were already kept or removed."
    case nil: return "The saved keys could not be read."
    }
  }

  private static func message(for error: Error) -> String {
    switch error as? ProviderSecretError {
    case .emptySecret: return "API key is empty."
    case .secretTooLong: return "API key is too long."
    case .destinationRequired: return "A destination is required for this key."
    case .invalidDestination: return "That destination is not allowed for this key. iOS connects over https only; use an https:// address."
    case .unboundDestination: return "No key is saved for that provider."
    case .unreadable: return "The saved key could not be read. Enter it again."
    case .pathRefused: return "That request path is not allowed."
    case .methodRefused: return "That request method is not allowed."
    case .bodyTooLarge: return "The provider response is too large."
    case .transportFailed, nil: return "The provider request failed."
    }
  }
}
