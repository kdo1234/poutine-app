import Crypto
import Foundation
import Security
import Synchronization
import Testing
@testable import PoutineKeychainApple

/// PV12: an item store over an in-memory backend (never the real Keychain). A save updates the
/// item in place and adds it only when there is none, so a failed write never loses the key.
@Suite struct KeychainItemsSuite {
  @Test func keychainItemsAreThisDeviceOnlyAndNeverSynced() {
    let query = keychainItemQuery(account: "apiKey_anthropic")
    let attributes = keychainItemAttributes(data: Data([0x01]))
    #expect(query[kSecAttrSynchronizable] as? Bool == false)
    #expect(attributes[kSecAttrSynchronizable] as? Bool == false)
    #expect(attributes[kSecAttrAccessible] as? String == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String))
    #expect(query[kSecClass] as? String == (kSecClassGenericPassword as String))
  }

  @Test func aSaveUpdatesAnExistingItemInPlaceAndNeverDeletesIt() throws {
    let backend = MemoryKeychainBackend()
    let store = KeychainItemStore(backend: backend)
    try store.save(account: "device.signing", data: Data([0x01]))
    try store.save(account: "device.signing", data: Data([0x02]))

    #expect(try store.load(account: "device.signing") == Data([0x02]))
    #expect(backend.calls == ["update device.signing", "add device.signing", "update device.signing"])
    #expect(try KeychainItemStore(backend: backend).load(account: "device.signing") == Data([0x02]))
  }

  @Test(arguments: ["update", "add"])
  func aFailedWriteKeepsTheStoredItem(failing: String) throws {
    let backend = MemoryKeychainBackend()
    let store = KeychainItemStore(backend: backend)
    if failing == "update" { try store.save(account: "device.signing", data: Data([0x01])) }
    backend.failing = [failing: errSecAuthFailed]

    #expect(throws: KeychainItemStore.KeychainError.unexpectedStatus(errSecAuthFailed)) {
      try store.save(account: "device.signing", data: Data([0x02]))
    }
    let kept: Data? = failing == "update" ? Data([0x01]) : nil
    #expect(try store.load(account: "device.signing") == kept)
    #expect(try KeychainItemStore(backend: backend).load(account: "device.signing") == kept)
    #expect(!backend.calls.contains { $0.hasPrefix("delete") })
  }

  @Test func aFailedCallDescribesItsStatusForCallersThatOnlyShowTheError() {
    let error: Error = KeychainItemStore.KeychainError.unexpectedStatus(errSecAuthFailed)
    #expect(error.localizedDescription == "Keychain call failed: \(errSecAuthFailed)")
  }

  @Test func concurrentLoadsPlusOneDeleteLeaveTheFollowingLoadNil() throws {
    let store = KeychainItemStore(backend: MemoryKeychainBackend())
    try store.save(account: "pairing.trust", data: Data("saved".utf8))

    DispatchQueue.concurrentPerform(iterations: 32) { index in
      if index == 0 {
        store.delete(account: "pairing.trust")
      } else {
        _ = try? store.load(account: "pairing.trust")
      }
    }
    #expect(try store.load(account: "pairing.trust") == nil)
  }

  @Test func concurrentLoadOrCreateReturnsOneKeyEqualToTheFollowingLoad() throws {
    let items = KeychainItemStore(backend: MemoryKeychainBackend())
    let store = KeychainDeviceKeyStore(signingAccount: "device.signing", agreementAccount: "device.agreement", items: items)
    let box = ResultBox()
    DispatchQueue.concurrentPerform(iterations: 12) { _ in
      box.append(Result { try store.loadOrCreateSigningKey().rawRepresentation })
    }
    let raws = try box.snapshot().map { try $0.get() }
    let stored = try #require(try items.load(account: "device.signing"))
    #expect(raws.count == 12)
    #expect(raws.allSatisfy { $0 == stored })
  }

  /// The iOS plugin's "generate device key pair" goes through the shared store: both keys under
  /// one lock, so a load-or-create racing it never leaves an agreement key of its own beside the
  /// new signing key; a signer's load never creates a key.
  @Test func replaceKeysStoresBothKeysThatTheLoadsReturn() throws {
    let items = KeychainItemStore(backend: MemoryKeychainBackend())
    let store = KeychainDeviceKeyStore(signingAccount: "device.signing", agreementAccount: "device.agreement", items: items)
    #expect(throws: KeychainDeviceKeyStoreError.missingSigningKey) { _ = try store.loadSigningKey() }
    #expect(try items.load(account: "device.signing") == nil)

    let old = try store.loadOrCreateAgreementKey()
    let replaced = try store.replaceKeys()
    #expect(replaced.agreement.rawRepresentation != old.rawRepresentation)
    #expect(try store.loadSigningKey().rawRepresentation == replaced.signing.rawRepresentation)
    #expect(try store.loadOrCreateAgreementKey().rawRepresentation == replaced.agreement.rawRepresentation)
  }

  @Test func concurrentReplaceAndLoadOrCreateLeaveOneStoredPair() throws {
    let items = KeychainItemStore(backend: MemoryKeychainBackend())
    let store = KeychainDeviceKeyStore(signingAccount: "device.signing", agreementAccount: "device.agreement", items: items)
    let box = ResultBox()
    DispatchQueue.concurrentPerform(iterations: 12) { index in
      if index == 0 {
        box.append(Result { try store.replaceKeys().agreement.rawRepresentation })
      } else {
        _ = try? store.loadOrCreateAgreementKey()
      }
    }
    // A load-or-create never overwrites a stored key, so the replaced pair is what stays.
    let replaced = try #require(try box.snapshot().first?.get())
    #expect(try items.load(account: "device.agreement") == replaced)
    #expect(try store.loadOrCreateAgreementKey().rawRepresentation == replaced)
  }
}

/// A Keychain in memory: SecItem's statuses, plus a call log and forced failures per operation.
/// An in-memory Keychain for every test that stores keychain items (the real one is never touched).
final class MemoryKeychainBackend: KeychainBackend, Sendable {
  private struct State: Sendable {
    var items: [String: Data] = [:]
    var log: [String] = []
    var failures: [String: OSStatus] = [:]
  }

  private let state = Mutex(State())

  var calls: [String] { state.withLock { $0.log } }
  var failing: [String: OSStatus] {
    get { state.withLock { $0.failures } }
    set { state.withLock { $0.failures = newValue } }
  }

  func copy(account: String) -> (status: OSStatus, data: Data?) {
    state.withLock { state in
      state.items[account].map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil)
    }
  }

  func update(account: String, data: Data) -> OSStatus {
    write("update", account) { state in
      guard state.items[account] != nil else { return errSecItemNotFound }
      state.items[account] = data
      return errSecSuccess
    }
  }

  func add(account: String, data: Data) -> OSStatus {
    write("add", account) { state in
      guard state.items[account] == nil else { return errSecDuplicateItem }
      state.items[account] = data
      return errSecSuccess
    }
  }

  func delete(account: String) -> OSStatus {
    write("delete", account) { state in
      state.items.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess
    }
  }

  private func write(_ operation: String, _ account: String, _ body: (inout State) -> OSStatus) -> OSStatus {
    state.withLock { state in
      state.log.append("\(operation) \(account)")
      if let failure = state.failures[operation] { return failure }
      return body(&state)
    }
  }
}

private final class ResultBox: Sendable {
  private let lock = Mutex(())
  // isolation: Error is not Sendable, so each Result stays beside the lock and is copied out by assignment.
  nonisolated(unsafe) private var results: [Result<Data, Error>] = []

  func append(_ result: Result<Data, Error>) {
    lock.withLock { _ in results.append(result) }
  }

  func snapshot() -> [Result<Data, Error>] {
    var copy: [Result<Data, Error>] = []
    lock.withLock { _ in copy = results }
    return copy
  }
}
