import Foundation
import LocalAuthentication
import Security
import Capacitor
import PoutineMobileCore
@preconcurrency import PoutineSyncCore
import UIKit
import WebKit
import PoutineLanApple
import PoutineKeychainApple

private typealias ErrorCode = NativePluginContracts.PoutineSecurity.ErrorCode

/// Capacitor plugin for pairing trust store and secure secret storage.
///
/// JS name: "PoutineSecurity"
@objc(PoutineSecurityPlugin)
public class PoutineSecurityPlugin: CAPPlugin, CAPBridgedPlugin {
@objc public let identifier = "PoutineSecurityPlugin"
@objc public let jsName = "PoutineSecurity"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "generateDeviceKeyPair", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getDevicePublicKey", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listPairedDevices", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "clearPairedDevices", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "pairDevice", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "revokeDevice", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "forgetDevice", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "rotateKey", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "validateChallenge", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "checkBiometricAvailability", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "authenticateWithBiometrics", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared

  // MARK: WebView navigation policy

  /// SEC-1 / SEC-2: the WKWebView stays on the app origin (`WebViewNavigationPolicy`).
  /// Capacitor asks every plugin before its own policy, which would hand any
  /// off-origin top-level URL (any scheme) to the system and allow every frame
  /// navigation. true cancels the load, false allows it.
  override public func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
    guard let url = navigationAction.request.url else { return true }
    let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true
    let origins = bridge?.poutineAppOrigins ?? []
    switch WebViewNavigationPolicy.decide(url: url, isMainFrame: isMainFrame, appOrigins: origins) {
    case .allow:
      return false
    case .openExternally(let external):
      DispatchQueue.main.async {
        if UIApplication.shared.applicationState == .active {
          UIApplication.shared.open(external, options: [:], completionHandler: nil)
        }
      }
      return true
    case .deny:
      return true
    }
  }

  // MARK: Device Key Pair

  @objc func generateDeviceKeyPair(_ call: CAPPluginCall) {
    let store = store
    Task {
      do {
        let (privateKey, agreementPrivateKey) = try Self.deviceKeyStore.replaceKeys()
        let publicKeyData = privateKey.publicKey.rawRepresentation
        let publicKeyB64 = publicKeyData.base64EncodedString()
        let deviceId = await store.deviceId
        let agreementPublicKey = agreementPrivateKey.publicKey.rawRepresentation
        try PairingTrustKeychainStore.update { $0.pair(deviceId: deviceId, publicKey: publicKeyData, keyAgreementPublicKey: agreementPublicKey, keyId: "self") }
        call.resolve([
          "publicKey": publicKeyB64,
          "keyAgreementPublicKey": agreementPrivateKey.publicKey.rawRepresentation.base64EncodedString(),
        ])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  @objc func getDevicePublicKey(_ call: CAPPluginCall) {
    do {
      let privateKey = try Self.loadSigningPrivateKey()
      let agreementPrivateKey = try Self.loadOrCreateAgreementPrivateKey()
      call.resolve([
        "publicKey": privateKey.publicKey.rawRepresentation.base64EncodedString(),
        "keyAgreementPublicKey": agreementPrivateKey.publicKey.rawRepresentation.base64EncodedString(),
      ])
    } catch {
      call.reject(error.localizedDescription, code: ErrorCode.failed)
    }
  }

  // MARK: Paired Devices

  @objc func listPairedDevices(_ call: CAPPluginCall) {
    let store = store
    Task {
      do {
        let trustStore = try PairingTrustKeychainStore.load()
        let localDeviceId = await store.deviceId
        let devices = trustStore.devices.values.map { key -> [String: Any] in
          var device: [String: Any] = [
            "deviceId": key.deviceId,
            "deviceName": key.displayName(forDeviceId: key.deviceId),
            "publicKey": key.publicKey.base64EncodedString(),
            "keyAgreementPublicKey": key.keyAgreementPublicKey.base64EncodedString(),
            "keyId": key.keyId,
            "isRevoked": key.isRevoked,
          ]
          // RD-5: which paired devices are Macs, and when each was last seen.
          if let platform = key.platform { device["platform"] = platform.rawValue }
          if let timeZone = key.timeZone { device["timeZone"] = timeZone }
          if let lastSeenAt = key.lastSeenAt { device["lastSeenAt"] = OsTime(lastSeenAt).iso8601 }
          return device
        }.filter { ($0["deviceId"] as? String) != localDeviceId }
        call.resolve(["devices": devices])
      } catch {
        call.reject(error.localizedDescription, code: PairingTrustKeychainStore.isMissing(error) ? ErrorCode.trustStoreMissing : ErrorCode.failed)
      }
    }
  }

  @objc func pairDevice(_ call: CAPPluginCall) {
    call.reject("Pairing must complete through signed Bluetooth acceptance. Direct trust writes are disabled.", code: ErrorCode.refused)
  }

  @objc func clearPairedDevices(_ call: CAPPluginCall) {
    PairingTrustKeychainStore.delete()
    call.resolve(["ok": true])
  }

  @objc func revokeDevice(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId") else {
      return call.reject("deviceId is required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        // The revoke rotated the tag key: advertise under it now, not at the next epoch.
        try PairingTrustKeychainStore.update { $0.revoke(deviceId: deviceId) }
        PoutineLanSyncRuntime.shared.refreshAdvertisements()
        call.resolve(["ok": true])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Fully remove a device's trust entry (the "Forget" action). Unlike
  /// revokeDevice this leaves no revoked tombstone and sends no peer notice — it's
  /// for clearing a device we no longer want remembered. `removed` reports whether
  /// an entry actually existed.
  @objc func forgetDevice(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId") else {
      return call.reject("deviceId is required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        let removed = try PairingTrustKeychainStore.update { $0.forget(deviceId: deviceId) }
        PoutineLanSyncRuntime.shared.refreshAdvertisements()
        call.resolve(["ok": true, "removed": removed])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Re-pin a paired peer's signing key to a new public key (the "Rotate Key"
  /// action). Old signed challenges from the previous key are no longer trusted.
  /// Parity with the desktop helper's rotate_key command; trust is shared. The WebView is
  /// untrusted, so the rotation must be signed by the peer's CURRENTLY pinned key
  /// (`PairingKeyRotation`): JS alone can never re-pin a peer to a key of its choosing.
  @objc func rotateKey(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId"),
          let newPublicKeyB64 = call.getString("newPublicKey"),
          let publicKey = Data(base64Encoded: newPublicKeyB64),
          let rotationSignatureB64 = call.getString("rotationSignature"),
          let rotationSignature = Data(base64Encoded: rotationSignatureB64) else {
      return call.reject("deviceId, newPublicKey and rotationSignature (base64) are required", code: ErrorCode.invalidRequest)
    }
    let keyId = call.getString("keyId") ?? ""
    Task {
      do {
        try PairingTrustKeychainStore.update { try $0.rotateKey(deviceId: deviceId, publicKey: publicKey, keyId: keyId, oldKeySignature: rotationSignature) }
        call.resolve(["ok": true])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: Challenge Validation

  @objc func validateChallenge(_ call: CAPPluginCall) {
    guard let deviceId = call.getString("deviceId"),
          let nonceB64 = call.getString("nonce"),
          let signatureB64 = call.getString("signature"),
          let nonce = Data(base64Encoded: nonceB64),
          let signature = Data(base64Encoded: signatureB64) else {
      return call.reject("deviceId, nonce, and signature (base64) are required", code: ErrorCode.invalidRequest)
    }
    Task {
      do {
        let valid = try PairingTrustKeychainStore.update { try $0.validateSignedChallenge(deviceId: deviceId, nonce: nonce, signature: signature) }
        call.resolve(["valid": valid])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: Open Settings

  /// Opens Poutine's page in the Settings app: the one "Open Settings" action next to
  /// every denied permission (microphone, speech, camera, Face ID, Local Network,
  /// notifications, location).
  @objc func openSettings(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      guard let url = URL(string: UIApplication.openSettingsURLString) else { return call.resolve(["ok": false]) }
      UIApplication.shared.open(url) { opened in call.resolve(["ok": opened]) }
    }
  }

  // MARK: Biometric Authentication

  @objc func checkBiometricAvailability(_ call: CAPPluginCall) {
    let context = LAContext()
    var error: NSError?
    let canUseBiometrics = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
    let canUsePasscode = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)

    var biometryType = "none"
    if canUseBiometrics {
      switch context.biometryType {
      case .faceID: biometryType = "faceID"
      case .touchID: biometryType = "touchID"
      case .opticID: biometryType = "opticID"
      default: biometryType = "none"
      }
    } else if canUsePasscode {
      biometryType = "passcode"
    }

    call.resolve([
      "available": canUseBiometrics || canUsePasscode,
      "biometryType": biometryType,
      "biometryDenied": PermissionRequests.biometricsDenied(context, error: error),
    ])
  }

  @objc func authenticateWithBiometrics(_ call: CAPPluginCall) {
    let reason = call.getString("reason") ?? "Unlock Poutine"
    let context = LAContext()
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
      DispatchQueue.main.async {
        call.resolve([
          "success": success,
          "error": error?.localizedDescription ?? "",
        ])
      }
    }
  }

  /// The ONE place this device's Keychain key accounts are named (generateDeviceKeyPair
  /// writes them; every signer reads through `loadSigningPrivateKey`). The load-or-create
  /// logic is shared with macOS in PoutineSyncCore.
  static let deviceKeyStore = KeychainDeviceKeyStore(
    signingAccount: "poutine.devicePrivateKey",
    agreementAccount: "poutine.deviceAgreementPrivateKey",
    items: DeviceKeychain.items
  )

  /// This device's signing key (throws when generateDeviceKeyPair never ran).
  static func loadSigningPrivateKey() throws -> P256.Signing.PrivateKey {
    try deviceKeyStore.loadSigningKey()
  }

  static func loadOrCreateAgreementPrivateKey() throws -> P256.KeyAgreement.PrivateKey {
    try deviceKeyStore.loadOrCreateAgreementKey()
  }
}

// MARK: - PairingTrustKeychainStore

/// Keychain-backed persistence for PairingTrustStore. A thin iOS facade over the
/// shared `PairingTrustStoreManager` in PoutineSyncCore (keychain/HMAC + the iOS
/// fresh-install purge now live there, shared with macOS). A store the manager cannot
/// verify or decode is cleared there, reads as no pairings, and is reported through
/// `cleared`: each LAN sync bridge turns it into the `trust_store_cleared` security warning
/// (`CanonicalSyncEvent.trustStoreCleared`), held until the first bridge listens.
enum PairingTrustKeychainStore {
  static let account = "poutine.pairingTrustStore"
  static let macKeyAccount = "poutine.pairingTrustStore.hmacKey"
  static let cleared = TrustStoreClearedRelay()

  /// The single shared manager instance — also handed to the LanSyncEngine so engine
  /// and plugin read/write the same trust store.
  static let manager = PairingTrustStoreManager(
    storeAccount: account,
    hmacKeyAccount: macKeyAccount,
    freshInstallMarker: .userDefaults(key: "poutine.keychainInstallMarker.v1"),
    items: DeviceKeychain.items,
    onUnreadableCleared: { _ in cleared.report() }
  )

  static func load() throws -> PairingTrustStore {
    try manager.load()
  }

  static func save(_ store: PairingTrustStore) throws {
    try manager.save(store)
  }

  /// True when `load()` failed because there is no trust store yet (nothing paired on this
  /// device): the Keychain item is absent, or its data is (Cocoa's value-not-found).
  static func isMissing(_ error: Error) -> Bool {
    if case KeychainStoreError.notFound? = error as? KeychainStoreError { return true }
    let cocoa = error as NSError
    return cocoa.domain == NSCocoaErrorDomain && cocoa.code == NSCoderValueNotFoundError
  }

  /// Load, change and save the trust store as one step under the store's lock (a revoke and a
  /// used nonce are never written back over); returns what `change` returned.
  static func update<T: Sendable>(_ change: (inout PairingTrustStore) throws -> T) throws -> T {
    try manager.update(change)
  }

  static func delete() {
    manager.delete()
  }

  static func findPairedDevice(id: String) throws -> PairedDevice? {
    try load().activePairedDevice(id)
  }
}

// MARK: - KeychainStore

enum KeychainStoreError: Error, LocalizedError {
  case notFound

  var errorDescription: String? { "Keychain item not found" }
}

// Generic secrets (the People directory token) in the app's Keychain items
// (`DeviceKeychain.items`), with this module's throw-on-not-found API (KeychainStoreError). A
// failed Keychain call surfaces as the shared owner's own `KeychainItemStore.KeychainError`.
enum KeychainStore {
  static func save(key: String, data: Data) throws {
    try DeviceKeychain.items.save(account: key, data: data)
  }

  static func load(key: String) throws -> Data {
    guard let data = try DeviceKeychain.items.load(account: key) else { throw KeychainStoreError.notFound }
    return data
  }

  static func delete(key: String) {
    DeviceKeychain.items.delete(account: key)
  }
}

public extension CAPBridgeProtocol {
  /// The app's own origins (`capacitor://localhost`, or the dev server): the one top-level frame
  /// native plugins serve (SEC-1). Navigation policy and every script message handler use it.
  var poutineAppOrigins: [URL] { [config.localURL, config.serverURL] }
}
