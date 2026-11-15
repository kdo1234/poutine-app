import Foundation
import Testing
@testable import PoutineBluetoothSyncHelperCore

// The lasting device id copy. These use the test-directory init: a file store, never the login Keychain.
struct MacDeviceIdentityStoreTests {
  private func tempDirectory() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("device-id-\(UUID().uuidString)")
  }

  @Test func deviceIdRoundTripsInTestDirectory() throws {
    let directory = tempDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = MacDeviceIdentityStore(testDirectory: directory)
    #expect(try store.loadDeviceId() == nil)
    try store.saveDeviceId("device-abc")
    #expect(try store.loadDeviceId() == "device-abc")
    #expect(try MacDeviceIdentityStore(testDirectory: directory).loadDeviceId() == "device-abc")
  }

  /// The test init has no Keychain call by design: the id is a file in the directory.
  @Test func storeNeverTouchesKeychain() throws {
    let directory = tempDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    try MacDeviceIdentityStore(testDirectory: directory).saveDeviceId("device-file")
    #expect(FileManager.default.fileExists(atPath: directory.appendingPathComponent("device-id").path))
  }
}
