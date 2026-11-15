import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct PeerRenameSuite {

  /// The device name is part of the signed payload, so a verified heads summary
  /// authenticates the sender's current name (a tampered name fails validation).
  @Test func deviceNameIsAuthenticatedBySignature() throws {
    let key = P256.Signing.PrivateKey()
    let summary = SyncHeadSummary(repoId: "vault", deviceId: "A", deviceName: "Alex's iPad", heads: ["refs/heads/main": "abc"])
    let signed = try summary.signed(with: key, recipientKeyId: "B")

    // Untampered: verifies.
    try signed.validateSignature(publicKey: key.publicKey)

    // Tampered name with the original signature: must fail.
    var forged = signed
    forged.deviceName = "Attacker's iPad"
    #expect(throws: SyncProtocolError.self) {
      try forged.validateSignature(publicKey: key.publicKey)
    }
  }

  /// rename updates a paired device's name, is a no-op for unknown/revoked
  /// devices or an unchanged name, and reports whether it changed anything.
  @Test func renameUpdatesOnlyKnownActiveDevices() {
    var store = PairingTrustStore(devices: [:])
    store.pair(deviceId: "A", deviceName: "iPad", publicKey: Data([1]), keyAgreementPublicKey: Data([2]), keyId: "k")

    #expect(store.rename(deviceId: "A", to: "Alex's iPad") == true)
    #expect(store.devices["A"]?.deviceName == "Alex's iPad")

    // Unchanged → no-op.
    #expect(store.rename(deviceId: "A", to: "Alex's iPad") == false)
    // Unknown device → no-op.
    #expect(store.rename(deviceId: "ghost", to: "X") == false)

    // Revoked device → no-op (name stays).
    store.revoke(deviceId: "A")
    #expect(store.rename(deviceId: "A", to: "Renamed") == false)
    #expect(store.devices["A"]?.deviceName == "Alex's iPad")
  }
}
