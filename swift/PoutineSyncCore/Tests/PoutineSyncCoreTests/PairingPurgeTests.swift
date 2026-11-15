import Foundation
import Testing
@testable import PoutineSyncCore

@Suite struct PairingPurgeTests {
  @Test func pairingPurgesStaleSameKeyIdentity() {
    var store = PairingTrustStore()
    let signingKey = Data([1, 2, 3, 4])
    let agreement = Data([9, 9])
    // The physical device's old identity.
    store.pair(deviceId: "old-id", deviceName: "iPad", publicKey: signingKey, keyAgreementPublicKey: agreement)
    // It reinstalled → new deviceId, SAME signing key.
    store.pair(deviceId: "new-id", deviceName: "iPad", publicKey: signingKey, keyAgreementPublicKey: agreement)

    #expect(store.devices["new-id"] != nil)
    #expect(store.devices["old-id"] == nil) // stale same-key identity purged
    #expect(store.devices.count == 1)
  }

  @Test func repairingTheSameKeyKeepsPlatformAndWake() {
    var store = PairingTrustStore()
    let key = Data([5, 5])
    store.pair(deviceId: "a", publicKey: key, keyAgreementPublicKey: Data([2]))
    _ = store.recordSeen(deviceId: "a", platform: .ios, timeZone: "Europe/Paris")
    store.devices["a"]?.wake = DeviceWakeInfo(apnsToken: "tok")
    store.pair(deviceId: "a", publicKey: key, keyAgreementPublicKey: Data([2]))
    #expect(store.devices["a"]?.platform == .ios)
    #expect(store.devices["a"]?.wake?.apnsToken == "tok")
    #expect(store.devices["a"]?.timeZone == "Europe/Paris")
    // A different key is a new identity: nothing carries over.
    store.pair(deviceId: "a", publicKey: Data([6, 6]), keyAgreementPublicKey: Data([2]))
    #expect(store.devices["a"]?.platform == nil)
    #expect(store.devices["a"]?.wake == nil)
  }

  @Test func pairingKeepsDistinctKeyDevices() {
    var store = PairingTrustStore()
    store.pair(deviceId: "a", publicKey: Data([1]), keyAgreementPublicKey: Data([2]))
    store.pair(deviceId: "b", publicKey: Data([3]), keyAgreementPublicKey: Data([4]))
    #expect(store.devices.count == 2)
  }

  @Test func pairingDoesNotPurgeARevokedSameKeyTombstone() {
    var store = PairingTrustStore()
    let signingKey = Data([7, 7, 7])
    store.pair(deviceId: "old", publicKey: signingKey, keyAgreementPublicKey: Data([2]))
    store.revoke(deviceId: "old") // keeps a revoked tombstone
    store.pair(deviceId: "new", publicKey: signingKey, keyAgreementPublicKey: Data([2]))

    #expect(store.devices["new"] != nil)
    #expect(store.devices["old"]?.isRevoked == true) // revoke record preserved
  }
}
