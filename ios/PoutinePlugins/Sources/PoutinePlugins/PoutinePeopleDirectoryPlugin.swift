import Capacitor
import Foundation
import PoutineMobileCore
import PoutineSyncCore
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutinePeopleDirectory.ErrorCode

/// People directory lookups on iOS (PHASES-1-9-PLAN.md H2): the device token
/// is kept in the Keychain bound to the origin it was saved for and is never
/// handed back to the web view; `lookup` runs the GET natively
/// (PoutineSyncCore `PeopleDirectoryLookup`: shared URL policy, no redirects,
/// 1 MB cap) and returns the answer text for the TS side to map. The web view
/// only calls it after the user consented to the host, and only when an email
/// is entered.
@objc(PoutinePeopleDirectoryPlugin)
public class PoutinePeopleDirectoryPlugin: CAPPlugin, CAPBridgedPlugin {
  @objc public let identifier = "PoutinePeopleDirectoryPlugin"
  @objc public let jsName = "PoutinePeopleDirectory"
  @objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "tokenStatus", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "setToken", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "deleteToken", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "lookup", returnType: CAPPluginReturnPromise),
  ]

  private static let logger = PoutineNativeLogger(category: "people-directory")
  private static let maxTokenLength = 8 * 1024
  private let directory = PeopleDirectoryLookup(runtime: PoutineMobileJSRuntime.factory)

  private static func keychainKey(_ vaultKey: String) -> String? {
    VaultKeychainKey.key("poutine.peopleDirectoryToken", vaultKey: vaultKey)
  }

  private static func storedToken(_ vaultKey: String) -> PeopleDirectoryStoredToken? {
    guard let key = keychainKey(vaultKey), let data = SurfacedMobileFailure.optional("plugin.poutine_people_directory_plugin.load_35", { try KeychainStore.load(key: key) })else { return nil }
    return PeopleDirectoryStoredToken.decode(data)
  }

  @objc func tokenStatus(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), Self.keychainKey(vaultKey) != nil else {
      return call.reject("vaultKey is required", code: ErrorCode.invalidRequest)
    }
    if let stored = Self.storedToken(vaultKey) {
      call.resolve(["saved": true, "origin": stored.origin])
    } else {
      call.resolve(["saved": false])
    }
  }

  @objc func setToken(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), let key = Self.keychainKey(vaultKey) else {
      return call.reject("vaultKey is required", code: ErrorCode.invalidRequest)
    }
    let token = (call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !token.isEmpty, token.count <= Self.maxTokenLength, !token.contains("\n"), !token.contains("\r") else {
      return call.reject("Token is not valid.", code: ErrorCode.invalidRequest)
    }
    // The origin must be one the shared URL policy accepts (https, or
    // loopback / private LAN), exactly as the vault's template yields it.
    let origin = call.getString("origin") ?? ""
    // iOS loads https only (no ATS exception): a plain-http directory is refused.
    guard !origin.isEmpty, !origin.lowercased().hasPrefix("http://"), PeopleDirectoryRequestPolicy.origin(ofTemplate: "\(origin)/{email}") == origin else {
      return call.reject("Set a valid directory URL before saving a token.", code: ErrorCode.invalidRequest)
    }
    do {
      try KeychainStore.save(key: key, data: PeopleDirectoryStoredToken(origin: origin, token: token).encoded())
      call.resolve(["ok": true, "origin": origin])
    } catch {
      Self.logger.error("people_directory.token_save_failed")
      call.reject("Unable to save the token in the Keychain.", code: ErrorCode.failed)
    }
  }

  @objc func deleteToken(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), let key = Self.keychainKey(vaultKey) else {
      return call.reject("vaultKey is required", code: ErrorCode.invalidRequest)
    }
    KeychainStore.delete(key: key)
    call.resolve(["ok": true])
  }

  @objc func lookup(_ call: CAPPluginCall) {
    guard let vaultKey = call.getString("vaultKey"), Self.keychainKey(vaultKey) != nil else {
      return call.reject("vaultKey is required", code: ErrorCode.invalidRequest)
    }
    var headers: [String: String] = [:]
    for (name, value) in call.getObject("headers") ?? [:] {
      if let text = value as? String { headers[name] = text }
    }
    let request = PeopleDirectoryLookupRequest(
      urlTemplate: call.getString("urlTemplate") ?? "",
      email: call.getString("email") ?? "",
      headers: headers,
      authHeader: call.getString("authHeader") ?? "Authorization",
      authScheme: call.getString("authScheme") ?? "Bearer",
      timeoutMs: call.getDouble("timeoutMs") ?? 8000
    )
    // iOS loads https only (no ATS exception): a plain-http directory is refused, as the TS policy refuses it.
    if request.urlTemplate.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("http://") {
      return call.resolve(["ok": false, "reason": PeopleDirectoryRequestPolicy.Rejection.insecureHTTP.rawValue])
    }
    let token = Self.storedToken(vaultKey)
    let directory = directory
    Task {
      let result = await directory.lookup(request, token: token)
      var payload: [String: Any] = ["ok": result.ok]
      if let reason = result.reason { payload["reason"] = reason }
      if let status = result.status { payload["status"] = status }
      if let origin = result.origin { payload["origin"] = origin }
      if let bodyText = result.bodyText { payload["bodyText"] = bodyText }
      call.resolve(payload)
    }
  }
}
