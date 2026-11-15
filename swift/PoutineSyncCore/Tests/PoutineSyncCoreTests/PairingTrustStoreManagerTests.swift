import Crypto
import Foundation
import Synchronization
import Testing
@testable import PoutineKeychainApple
@testable import PoutineSyncCore

/// Tests the unified `PairingTrustStoreManager` (the single keychain-backed trust store
/// shared by macOS + iOS): round-trip + active-device lookup (sync and async), the clear of an
/// unreadable store (fail-closed, reported once), and the iOS fresh-install purge hook. Every manager
/// stores its items in an in-memory Keychain (`MemoryKeychainBackend`) and its install marker
/// in memory (`FreshInstallMarker.memory()`), never the real Keychain or UserDefaults.

private func samplePeer(id: String = "B") -> PairedDevice {
  PairedDevice(id: id, name: id,
               publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation,
               keyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation)
}

/// Holds the first caller until a second arrives or `timeout` passes: two changes that can overlap
/// do so on every run, and two that can't run one after the other. `finish()` and
/// `awaitFinish(timeout:)` order one caller's save after the other's.
private final class Rendezvous: @unchecked Sendable {
  private let condition = NSCondition()
  private var arrived = 0
  private var finished = false

  func arrive(timeout: TimeInterval = 0.3) {
    condition.lock()
    arrived += 1
    condition.broadcast()
    let deadline = Date().addingTimeInterval(timeout)
    while arrived < 2, condition.wait(until: deadline) {}
    condition.unlock()
  }

  func finish() {
    condition.lock()
    finished = true
    condition.broadcast()
    condition.unlock()
  }

  func awaitFinish(timeout: TimeInterval = 0.3) {
    condition.lock()
    let deadline = Date().addingTimeInterval(timeout)
    while !finished, condition.wait(until: deadline) {}
    condition.unlock()
  }
}

/// A Keychain that dies after `writesLeft` more writes: every later add, update or delete fails,
/// as a crash between two Keychain writes leaves it.
private final class CrashingKeychainBackend: KeychainBackend, Sendable {
  private let base = MemoryKeychainBackend()
  private let writesLeft = Mutex(Int.max)

  func crash(afterWrites count: Int) { writesLeft.withLock { $0 = count } }
  func recover() { writesLeft.withLock { $0 = Int.max } }

  private func write(_ body: () -> OSStatus) -> OSStatus {
    let allowed = writesLeft.withLock { left -> Bool in
      guard left > 0 else { return false }
      left -= 1
      return true
    }
    return allowed ? body() : errSecIO
  }

  func copy(account: String) -> (status: OSStatus, data: Data?) { base.copy(account: account) }
  func update(account: String, data: Data) -> OSStatus { write { base.update(account: account, data: data) } }
  func add(account: String, data: Data) -> OSStatus { write { base.add(account: account, data: data) } }
  func delete(account: String) -> OSStatus { write { base.delete(account: account) } }
}

@Suite(.serialized) struct PairingTrustStoreManagerSuite {
  private let items = KeychainItemStore(backend: MemoryKeychainBackend())

  /// Save → load round-trip; active lookup (async + sync); revoked ⇒ nil; delete clears.
  @Test func roundTripsAndResolvesActiveDevices() throws {
    let base = "poutine.test.\(UUID().uuidString)"
    let mgr = PairingTrustStoreManager(accountBase: base, items: items)
    defer { mgr.delete() }
    let peer = samplePeer()

    var store = PairingTrustStore()
    _ = store.applyProvenPairing(peer, keyId: "k")
    try mgr.save(store)

    #expect(try mgr.load().activePairedDevice("B")?.id == "B")
    #expect(mgr.activePairedDevicesSync().map(\.id) == ["B"])
    #expect(try mgr.activePairedDevice("missing") == nil)

    var revoked = try mgr.load()
    revoked.revoke(deviceId: "B")
    try mgr.save(revoked)
    #expect(try mgr.activePairedDevice("B") == nil) // revoked ⇒ not active
    #expect(mgr.activePairedDevicesSync().isEmpty)

    mgr.delete()
    #expect(try mgr.load().devices.isEmpty) // delete clears the blob
  }

  /// The ways the saved item can be unreadable: a MAC that does not verify (tampering, or a lost
  /// HMAC key), an item that is only a blob (no MAC in front), and a verified blob another
  /// build's shape wrote.
  enum Unreadable: CaseIterable { case badMac, missingMac, otherShape }

  /// An unreadable item is never trusted and never blocks: load answers no pairings, deletes the
  /// item, reports why once (a second load finds nothing to clear), and the next save
  /// writes an item that load reads back.
  @Test(arguments: Unreadable.allCases)
  func unreadableStoreIsClearedAndReportedOnce(_ unreadable: Unreadable) throws {
    let base = "poutine.test.\(UUID().uuidString)"
    let reported = Mutex<[PairingTrustStoreUnreadable]>([])
    let mgr = PairingTrustStoreManager(accountBase: base, items: items, onUnreadableCleared: { reason in
      reported.withLock { $0.append(reason) }
    })
    defer { mgr.delete() }
    var store = PairingTrustStore()
    _ = store.applyProvenPairing(samplePeer(), keyId: "k")
    try mgr.save(store)

    let saved = try #require(try items.load(account: base))
    switch unreadable {
    case .badMac:
      try items.save(account: base, data: Data(repeating: 0xDE, count: 32) + saved.dropFirst(32))
    case .missingMac:
      try items.save(account: base, data: saved.dropFirst(32))
    case .otherShape:
      // A shape this build cannot decode, under a MAC that verifies.
      let blob = Data(#"{"devices":{"B":{"publicKey":7}}"#.utf8)
      let key = SymmetricKey(data: try #require(try items.load(account: "\(base).hmacKey")))
      try items.save(account: base, data: Data(HMAC<SHA256>.authenticationCode(for: blob, using: key)) + blob)
    }

    #expect(try mgr.load().devices.isEmpty)
    #expect(try items.load(account: base) == nil)
    #expect(mgr.activePairedDevicesSync().isEmpty)
    let expected: PairingTrustStoreUnreadable = unreadable == .otherShape ? .undecodable : .integrityCheckFailed
    #expect(reported.withLock { $0 } == [expected])

    var repaired = PairingTrustStore()
    _ = repaired.applyProvenPairing(samplePeer(id: "C"), keyId: "k")
    try mgr.save(repaired)
    #expect(try mgr.load().activePairedDevice("C")?.id == "C")
    #expect(reported.withLock { $0 } == [expected])
  }

  /// A paired peer "B" whose signing key the test holds, saved under a fresh account base.
  private func pairedManager() throws -> (PairingTrustStoreManager, P256.Signing.PrivateKey) {
    let mgr = PairingTrustStoreManager(accountBase: "poutine.test.\(UUID().uuidString)", items: items)
    let key = P256.Signing.PrivateKey()
    let peer = PairedDevice(id: "B", name: "B", publicKey: key.publicKey.rawRepresentation,
                            keyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation)
    var store = PairingTrustStore()
    _ = store.applyProvenPairing(peer, keyId: "k")
    try mgr.save(store)
    return (mgr, key)
  }

  /// A revoke racing a challenge validation survives it: the validation's save never writes back
  /// the copy it loaded before the revoke (one lock around load, change and save).
  @Test func aRevokeRacingAValidationSurvives() throws {
    let (mgr, key) = try pairedManager()
    defer { mgr.delete() }
    let nonce = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
    let signature = try key.signature(for: nonce).derRepresentation
    let meet = Rendezvous()
    DispatchQueue.concurrentPerform(iterations: 2) { index in
      if index == 0 {
        _ = try? mgr.update { store in meet.arrive(); store.revoke(deviceId: "B") }
        meet.finish()
      } else {
        // Saves after the revoke when the two overlap.
        _ = try? mgr.update { store in
          meet.arrive()
          meet.awaitFinish()
          return try store.validateSignedChallenge(deviceId: "B", nonce: nonce, signature: signature)
        }
      }
    }
    #expect(try mgr.load().devices["B"]?.isRevoked == true)
    #expect(try mgr.activePairedDevice("B") == nil)
  }

  /// Two validations of one signed nonce, at once: exactly one passes, the other is a replay.
  @Test func oneNonceValidatesOnceUnderConcurrentUse() throws {
    let (mgr, key) = try pairedManager()
    defer { mgr.delete() }
    let nonce = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
    let signature = try key.signature(for: nonce).derRepresentation
    let meet = Rendezvous()
    let passed = Mutex(0)
    DispatchQueue.concurrentPerform(iterations: 2) { _ in
      let valid = (try? mgr.update { store in
        meet.arrive()
        return try store.validateSignedChallenge(deviceId: "B", nonce: nonce, signature: signature)
      }) ?? false
      if valid { passed.withLock { $0 += 1 } }
    }
    #expect(passed.withLock { $0 } == 1)
    #expect(try mgr.load().usedNonces.filter { $0 == nonce }.count == 1)
  }

  /// A save that dies after its first Keychain write never costs the pairings: the next load reads
  /// the old store or the new one, never a blob under another blob's MAC (one item holds both).
  @Test func aSaveCutShortKeepsAReadableStore() throws {
    let backend = CrashingKeychainBackend()
    let reported = Mutex<[PairingTrustStoreUnreadable]>([])
    let mgr = PairingTrustStoreManager(accountBase: "poutine.test.\(UUID().uuidString)", items: KeychainItemStore(backend: backend),
                                       onUnreadableCleared: { reason in reported.withLock { $0.append(reason) } })
    var old = PairingTrustStore()
    _ = old.applyProvenPairing(samplePeer(id: "B"), keyId: "k")
    try mgr.save(old)
    var new = old
    _ = new.applyProvenPairing(samplePeer(id: "C"), keyId: "k")

    backend.crash(afterWrites: 1)
    _ = try? mgr.save(new)
    backend.recover()

    let loaded = try mgr.load()
    // (Compared by device ids: the stored dates are whole seconds.)
    #expect([Set(old.devices.keys), Set(new.devices.keys)].contains(Set(loaded.devices.keys)))
    #expect(loaded.activePairedDevice("B") != nil)
    #expect(reported.withLock { $0 }.isEmpty)
  }

  /// iOS wires its store to a `TrustStoreClearedRelay`: a clear at launch, before any window
  /// listens, is held and reaches the first listener once, as the canonical `security_warning`
  /// with errorCode `trust_store_cleared` the Mac helper sends.
  @Test func aClearedStoreReachesTheFirstListenerOnce() throws {
    let relay = TrustStoreClearedRelay()
    let base = "poutine.test.\(UUID().uuidString)"
    let mgr = PairingTrustStoreManager(accountBase: base, items: items, onUnreadableCleared: { _ in relay.report() })
    defer { mgr.delete() }
    var store = PairingTrustStore()
    _ = store.applyProvenPairing(samplePeer(), keyId: "k")
    try mgr.save(store)
    try items.save(account: base, data: Data(repeating: 0xAB, count: 64))

    #expect(try mgr.load().devices.isEmpty)
    let heard = Mutex(0)
    let first = relay.listen { heard.withLock { $0 += 1 } }
    #expect(heard.withLock { $0 } == 1)
    _ = relay.listen { heard.withLock { $0 += 1 } }
    #expect(heard.withLock { $0 } == 1)
    relay.remove(first)
    try items.save(account: base, data: Data(repeating: 0xCD, count: 64))
    #expect(try mgr.load().devices.isEmpty)
    #expect(heard.withLock { $0 } == 2)

    let event = CanonicalSyncEvent.trustStoreCleared.asJSONObject()
    #expect(event["kind"] as? String == "security_warning")
    #expect(event["errorCode"] as? String == "trust_store_cleared")
    #expect((event["message"] as? String)?.contains("Pair your devices again") == true)
  }

  /// The iOS fresh-install purge: a leftover keychain blob with the install marker absent
  /// (UserDefaults cleared by an app delete) is purged on first load, and the marker is
  /// then set so later loads don't re-purge.
  @Test func freshInstallPurgeClearsLeftoverKeychain() throws {
    let base = "poutine.test.\(UUID().uuidString)"
    let marker = FreshInstallMarker.memory()

    // Seed a valid store under `base` WITHOUT the marker (a leftover from a prior install).
    let seeder = PairingTrustStoreManager(accountBase: base, items: items)
    var store = PairingTrustStore()
    _ = store.applyProvenPairing(samplePeer(), keyId: "k")
    try seeder.save(store)

    // A manager WITH the marker purges the leftover on its first load.
    let mgr = PairingTrustStoreManager(accountBase: base, freshInstallMarker: marker, items: items)
    #expect(try mgr.load().devices.isEmpty) // purged
    #expect(marker.isSet()) // marker now set

    // A second save+load now persists (marker present ⇒ no re-purge).
    var store2 = PairingTrustStore()
    _ = store2.applyProvenPairing(samplePeer(id: "C"), keyId: "k")
    try mgr.save(store2)
    #expect(try mgr.load().activePairedDevice("C")?.id == "C")
  }
}
