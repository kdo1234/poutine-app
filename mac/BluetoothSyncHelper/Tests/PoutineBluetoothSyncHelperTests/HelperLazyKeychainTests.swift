import Foundation
import Synchronization
import Testing
import PoutineSyncCore
@testable import PoutineBluetoothSyncHelperCore

/// Counts every trust-store read and write: in the real helper each one is a Keychain item.
private final class CountingTrustStore: TrustedDeviceStore, Sendable {
  private let count = Mutex(0)
  var touches: Int { count.withLock { $0 } }
  private func touch() { count.withLock { $0 += 1 } }
  func loadTrustStore() async throws -> PairingTrustStore { touch(); return PairingTrustStore() }
  func saveTrustStore(_ store: PairingTrustStore) async throws { touch() }
  func updateTrustStore<T: Sendable>(_ change: @Sendable (inout PairingTrustStore) throws -> T) async throws -> T {
    touch()
    var store = PairingTrustStore()
    return try change(&store)
  }
  func trustStoreSync() throws -> PairingTrustStore { touch(); return PairingTrustStore() }
  func activePairedDevicesSync() -> [PairedDevice] { touch(); return [] }
}

private func command(_ id: String, _ name: SyncHelperCommandName, enabled: Bool? = nil) -> SyncHelperCommand {
  var command = SyncHelperCommand(id: id, command: name)
  command.enabled = enabled
  return command
}

/// KEYCHAIN-LAZY: the long-running helper reads its identity keys and trust store only when a
/// pairing, sync or paired-device request needs them, so the commands a Mac that never set up
/// sync sends at launch touch no Keychain item. The identity is file-backed here (never the
/// Keychain): its key files are minted on first use, so their absence proves no key was loaded.
@Test func theLaunchCommandsLoadNoIdentityKeyAndNoTrustStore() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent("helper-lazy-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: directory) }
  let trustStore = CountingTrustStore()
  let service = MacLanSyncService(
    localDeviceId: "mac_test",
    deviceName: "Test Mac",
    identityStore: MacDeviceIdentityStore(testDirectory: directory),
    trustStore: trustStore,
    backgroundPeers: { trustStore.activePairedDevicesSync() },
    trustStoreSync: { try trustStore.trustStoreSync() },
    wakeInfo: { nil },
    advertisesBonjour: false,
    emit: { _ in }
  )
  let handler = SyncHelperCommandHandler(trustStore: trustStore, service: service)
  let keyFiles = { ["signing.key", "agreement.key"].filter { FileManager.default.fileExists(atPath: directory.appendingPathComponent($0).path) } }

  for launchCommand in [command("auto", .setAutoSync, enabled: true), command("reconnect", .reconnectPeers), command("ollama", .setOllamaShare)] {
    _ = await handler.handle(launchCommand)
  }
  #expect(trustStore.touches == 0, "a launch command read the trust store")
  #expect(keyFiles().isEmpty, "a launch command loaded the identity keys")

  let identity = await handler.handle(command("identity", .getIdentity))
  #expect(identity.first?.kind == .identity)
  #expect(keyFiles() == ["signing.key", "agreement.key"], "the first identity request loads the keys")
  _ = await handler.handle(command("paired", .listPairedDevices))
  #expect(trustStore.touches == 1, "the paired-device request reads the trust store")
}
