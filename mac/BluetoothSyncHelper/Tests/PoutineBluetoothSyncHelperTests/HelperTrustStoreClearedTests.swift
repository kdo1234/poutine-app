import CryptoKit
import Foundation
import Security
import Synchronization
import Testing
import PoutineKeychainApple
import PoutineSyncCore
@testable import PoutineBluetoothSyncHelperCore

/// An in-memory Keychain (the real one is never touched): SecItem's statuses for the four calls.
private final class InMemoryKeychain: KeychainBackend, Sendable {
  private let items = Mutex<[String: Data]>([:])
  func copy(account: String) -> (status: OSStatus, data: Data?) {
    items.withLock { $0[account].map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil) }
  }
  func update(account: String, data: Data) -> OSStatus {
    items.withLock { stored in
      guard stored[account] != nil else { return errSecItemNotFound }
      stored[account] = data
      return errSecSuccess
    }
  }
  func add(account: String, data: Data) -> OSStatus {
    items.withLock { stored in
      guard stored[account] == nil else { return errSecDuplicateItem }
      stored[account] = data
      return errSecSuccess
    }
  }
  func delete(account: String) -> OSStatus {
    items.withLock { $0.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess }
  }
}

/// LAN-TRUST-RECOVER: a trust store another build wrote in a shape this build cannot decode is
/// cleared, and the helper sends one readable re-pair notice the window's Sync status shows,
/// instead of failing every paired-device read with "corrupted".
@Test func anUndecodableTrustStoreIsClearedWithOneReadableNotice() throws {
  let items = KeychainItemStore(backend: InMemoryKeychain())
  let base = "com.poutine.lan-sync.trusted-devices.test"
  let sent = Mutex<[SyncHelperEvent]>([])
  let manager = PairingTrustStoreManager(
    accountBase: base, items: items,
    onUnreadableCleared: KeychainTrustedDeviceStore.reportCleared(to: { event in sent.withLock { $0.append(event) } }))
  try manager.save(PairingTrustStore())
  // Another build's blob: re-MAC it with the stored key so only the decode fails.
  let blob = Data(#"{"devices":{"B":{"publicKey":7}}"#.utf8)
  let key = SymmetricKey(data: try #require(try items.load(account: "\(base).hmacKey")))
  try items.save(account: base, data: Data(HMAC<SHA256>.authenticationCode(for: blob, using: key)) + blob)

  #expect(try manager.load().devices.isEmpty)
  #expect(manager.activePairedDevicesSync().isEmpty)
  #expect(sent.withLock { $0 } == [.trustStoreCleared])

  let line = try #require(String(data: try SyncHelperJSONCodec().encodeEvent(.trustStoreCleared), encoding: .utf8))
  let json = try #require(try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
  #expect(json["kind"] as? String == "security_warning")
  #expect(json["errorCode"] as? String == "trust_store_cleared")
  #expect(json["message"] as? String == "This Mac's LAN pairings could not be read and were cleared. Pair your devices again.")
}
