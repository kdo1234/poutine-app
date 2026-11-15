import Crypto
import Foundation
import Network
@testable import PoutineLanApple
import Testing
@testable import PoutineSyncCore

/// A platform transport failure without a POSIX code (what `NWError.dns` or `.tls` is).
private struct CodelessTransportFailure: SyncTransportFailure {
  var transportPosixCode: POSIXErrorCode? { nil }
}

@Suite struct SyncErrorDescriptionSuite {
  /// CH19: a transport error states that it is one (`SyncTransportFailure`), with no installed hook.
  @Test func aTransportFailureTypeIsTransientAndNamesTheConnection() {
    #expect(SyncErrorDescription.errorClass(CodelessTransportFailure()) == .transient)
    #expect(SyncErrorDescription.describe(CodelessTransportFailure()).hasPrefix("The sync connection failed."))
    #expect(SyncErrorDescription.describe(NWError.dns(0)).hasPrefix("The sync connection failed."))
  }

  @Test func mapsCanceledPosixToFunctionalMessage() {
    // The exact error seen on-device (errno 89 = ECANCELED) must not surface as
    // "POSIXErrorCode(rawValue: 89): Operation canceled".
    let message = SyncErrorDescription.describe(POSIXError(.ECANCELED))
    #expect(!message.contains("POSIXErrorCode"))
    #expect(!message.contains("89"))
    #expect(message.lowercased().contains("canceled"))
  }

  @Test func mapsNwPosixTimeoutToFunctionalMessage() {
    let message = SyncErrorDescription.describe(NWError.posix(.ETIMEDOUT))
    #expect(!message.contains("POSIXErrorCode"))
    #expect(message.lowercased().contains("timed out"))
  }

  @Test func prefersAppLevelErrorMessage() {
    // SyncProtocolError already has good text — keep it.
    let message = SyncErrorDescription.describe(SyncProtocolError.repositoryMismatch)
    #expect(!message.contains("POSIXErrorCode"))
    #expect(!message.isEmpty)
  }

  /// W1: the class a failure event carries comes from the thrown error, never its text.
  @Test(arguments: [
    (POSIXError(.ECONNREFUSED) as Error, SyncErrorClass.transient),
    (NWError.posix(.ETIMEDOUT), .transient),
    (SyncProtocolError.timedOut, .transient),
    (SyncProtocolError.remoteSyncTransient("Another sync is already running"), .transient),
    (SyncProtocolError.remoteSyncFailed("failed"), .other),
    (SyncProtocolError.pushBaseMoved, .transient),
    (SyncProtocolError.invalidSignature, .security),
    (SyncProtocolError.revokedDevice("peer"), .security),
    (SyncProtocolError.checksumMismatch, .security),
    (SyncProtocolError.insecureManifest("no expiry"), .security),
    (LanFrameSecurityError.malformedFrame, .security),
    (PairingCodeError.checksumMismatch, .pairing),
    (SyncBundleRefused(reason: .staleHead, message: "moved", deviceName: "Mac"), .transient),
    (SyncBundleRefused(reason: .declinedHistory, message: "kept", deviceName: "Mac"), .conflict),
    (SyncProtocolError.vaultMismatch, .other),
  ])
  func classifiesFailuresByTheirErrorType(error: Error, expected: SyncErrorClass) {
    #expect(SyncErrorDescription.errorClass(error) == expected)
  }

  @Test func anUnknownErrorIsOther() {
    struct Weird: Error {}
    #expect(SyncErrorDescription.errorClass(Weird()) == .other)
    #expect(SyncResult.failure(Weird()).failureClass == .other)
  }

  /// W1: a result's failure class: its own, `other` for an unclassified error, `conflict` for
  /// conflicts to review, none on success; the class goes over the wire.
  @Test func resultFailureClassAndWire() throws {
    let refused = SyncResult.failure(LanFrameSecurityError.cleartextRejected)
    #expect(refused.status == .error && refused.failureClass == .security)
    #expect(SyncResult(status: .error).failureClass == .other)
    #expect(SyncResult(status: .conflict).failureClass == .conflict)
    #expect(SyncResult(status: .complete).failureClass == nil)
    let wire = try JSONSerialization.jsonObject(with: JSONEncoder().encode(refused)) as? [String: Any]
    #expect(wire?["errorClass"] as? String == "security")
    #expect(wire?["message"] as? String == refused.message)
    #expect(try JSONDecoder().decode(SyncResult.self, from: JSONEncoder().encode(refused)).errorClass == .security)
  }

  /// FLAKE-AE: the peer's signed class decides its error here: a transient result (another sync
  /// running there) is `remoteSyncTransient`, which reruns; the class is signed, so a result
  /// whose class was changed on the way fails its signature.
  @Test func aPeersSignedTransientResultIsItsOwnError() throws {
    let key = P256.Signing.PrivateKey()
    let busy = try SyncResult(status: .error, message: "Another sync is already running.", errorClass: .transient)
      .signed(with: key, fromDeviceId: "mac", toDeviceId: "ipad")
    try busy.validateSignature(publicKey: key.publicKey)
    #expect(SyncProtocolError.remoteFailure(busy, fallback: "x") == .remoteSyncTransient("Another sync is already running."))
    #expect(SyncProtocolError.remoteFailure(SyncResult(status: .error, errorClass: .security), fallback: "x") == .remoteSyncFailed("x"))
    #expect(SyncProtocolError.remoteFailure(SyncResult(status: .conflict), fallback: "x") == .remoteSyncFailed("x"))
    var forged = busy
    forged.errorClass = .other
    #expect(throws: (any Error).self) { try forged.validateSignature(publicKey: key.publicKey) }
  }

  @Test func unknownErrorGetsGenericMessageNotRawDump() {
    struct Weird: Error {}
    let message = SyncErrorDescription.describe(Weird())
    #expect(!message.contains("Weird"))
    #expect(message.lowercased().contains("sync failed"))
  }
}
