import Capacitor
import PoutineMobileCore

// isolation: a call is one invoke's result; resolve and reject run from the task that finishes it.
extension CAPPluginCall: @retroactive @unchecked Sendable {}

extension CAPPluginCall {
  /// Rejects with a code the plugin's contract declares (`errors` in
  /// shared/contracts/native/plugins/<Plugin>.json, generated as
  /// `NativePluginContracts.<Plugin>.ErrorCode`). JS reads it as `error.code` and switches on it,
  /// never on the message (W2-TS); `npm run native-contracts:check` fails on a rejection without one.
  func reject(_ message: String, code: some PoutineErrorCode) {
    reject(message, code.rawValue)
  }
}

extension PoutineErrorCode {
  /// The `permission-<name>` code for the OS permission `error` says is denied, when this plugin
  /// declares it.
  static func deniedPermission(_ error: Error) -> Self? {
    AppPermission.denied(by: error).flatMap { Self(rawValue: $0.code) }
  }
}
