import Foundation
import Synchronization
import Testing
@testable import PoutineMobileCore

private final class VendorId: Sendable {
  private struct State {
    var value: String?
  }
  private let state = Mutex(State())
  var current: String? {
    get { state.withLock { s in s.value } }
    set { state.withLock { s in s.value = newValue } }
  }
}

/// Finding: the web layer's device info stored a random UUID as the device id when the
/// identifier for vendor was not available yet (before the first unlock), against the rule the
/// sync runtime keeps for the same key: a random id no peer paired against stayed for good.
@Suite struct MobileDeviceIdentitySuite {
  private func defaults() throws -> UserDefaults {
    let suite = "poutine-device-identity-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defaults.removePersistentDomain(forName: suite)
    return defaults
  }

  @Test func anIdIsStoredOnlyOnceTheIdentifierForVendorIsKnown() throws {
    let store = try defaults()
    let vendor = VendorId()
    let early = MobileDeviceIdentity(defaults: store, vendorId: { vendor.current })
    // Before the first unlock: stable for this process, never stored.
    let transient = early.current()
    #expect(early.current() == transient)
    #expect(store.string(forKey: MobileDeviceIdentity.defaultsKey) == nil)
    // The next launch, unlocked: the real id is stored and kept.
    vendor.current = "IDFV-1"
    let later = MobileDeviceIdentity(defaults: store, vendorId: { vendor.current })
    #expect(later.current() == "IDFV-1")
    #expect(store.string(forKey: MobileDeviceIdentity.defaultsKey) == "IDFV-1")
    vendor.current = "IDFV-2"
    #expect(MobileDeviceIdentity(defaults: store, vendorId: { vendor.current }).current() == "IDFV-1")
  }
}

private final class MemoryDurableId: DurableDeviceIdStore, Sendable {
  private struct State {
    var id: String?
  }
  private let state = Mutex(State())
  func load() -> String? { state.withLock { s in s.id } }
  func save(_ id: String) { state.withLock { s in s.id = id } }
}

private final class MemoryAccounts: Sendable {
  private struct State {
    var accounts: [String]
  }
  private let state: Mutex<State>
  init(_ accounts: [String]) { state = Mutex(State(accounts: accounts)) }
  var all: [String] { state.withLock { s in s.accounts } }
  func remove(_ account: String) { state.withLock { s in s.accounts.removeAll { $0 == account } } }
}

/// IN12: a reinstall wipes UserDefaults but not the Keychain.
@Suite struct MobileReinstallSuite {
  private func defaults() throws -> UserDefaults {
    let suite = "poutine-reinstall-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defaults.removePersistentDomain(forName: suite)
    return defaults
  }

  @Test func aReinstallKeepsTheDeviceIdentityThatPeersPairedAgainst() throws {
    let durable = MemoryDurableId()
    let first = MobileDeviceIdentity(defaults: try defaults(), vendorId: { "IDFV-1" }, durable: durable)
    #expect(first.current() == "IDFV-1")
    // Deleted and reinstalled: fresh UserDefaults, a new identifier for vendor, the Keychain kept.
    let fresh = try defaults()
    let again = MobileDeviceIdentity(defaults: fresh, vendorId: { "IDFV-2" }, durable: durable)
    #expect(again.current() == "IDFV-1")
    #expect(fresh.string(forKey: MobileDeviceIdentity.defaultsKey) == "IDFV-1")
  }

  /// Restored from a backup: UserDefaults came back, the ThisDeviceOnly Keychain item did not.
  @Test func restoredDefaultsValueIsSavedBackToDurable() throws {
    let durable = MemoryDurableId()
    let restored = try defaults()
    restored.set("IDFV-RESTORED", forKey: MobileDeviceIdentity.defaultsKey)
    let identity = MobileDeviceIdentity(defaults: restored, vendorId: { "IDFV-2" }, durable: durable)
    #expect(identity.current() == "IDFV-RESTORED")
    #expect(durable.load() == "IDFV-RESTORED")
  }

  @Test func aFirstInstallWritesTheMarkerAndAReinstallAsksKeepOrRemoveUntilResolved() throws {
    let accounts = MemoryAccounts([])
    let first = try defaults()
    let marker = { (store: UserDefaults) in MobileInstallMarker(defaults: store, existingAccounts: { accounts.all }, removeAccount: accounts.remove) }
    #expect(marker(first).evaluate() == .firstInstall)
    #expect(marker(first).evaluate() == .continuing)

    let accountsAfter = MemoryAccounts(["poutine.hf", "poutine.other"])
    let wiped = try defaults()
    let reinstalled = MobileInstallMarker(defaults: wiped, existingAccounts: { accountsAfter.all }, removeAccount: accountsAfter.remove)
    #expect(reinstalled.evaluate() == .reinstalled(leftoverAccounts: ["poutine.hf", "poutine.other"]))
    #expect(reinstalled.evaluate() == .reinstalled(leftoverAccounts: ["poutine.hf", "poutine.other"]))
    reinstalled.resolve(removing: ["poutine.hf"])
    #expect(accountsAfter.all == ["poutine.other"])
    #expect(reinstalled.evaluate() == .continuing)
  }

  @Test func keepingEveryKeyRemovesNothing() throws {
    let accounts = MemoryAccounts(["poutine.hf"])
    let marker = MobileInstallMarker(defaults: try defaults(), existingAccounts: { accounts.all }, removeAccount: accounts.remove)
    marker.resolve()
    #expect(accounts.all == ["poutine.hf"])
    #expect(marker.evaluate() == .continuing)
  }
}
