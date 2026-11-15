import Foundation
import Testing
@testable import PoutineMobileCore

// SYNC-3, BT-PULL-LOCK: the Bluetooth serve reads heads and plans a pull under the vault write
// queue's sync lock, never under a no-op lock that lets a save move the head mid-serve.

#if canImport(CoreBluetooth) && !targetEnvironment(simulator)
@Test func bluetoothTransportServesUnderTheVaultWriteQueueSyncLock() throws {
  let repoPath = FileManager.default.temporaryDirectory.appendingPathComponent("runtime-factory-wiring-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: repoPath, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: repoPath) }

  let runtime = PoutineMobileRuntimeFactory.makeRuntime(repoPath: repoPath, repoId: "repo-wiring", deviceId: "device-wiring")

  let transport = try #require(runtime.transport as? CoreBluetoothSyncTransport)
  let lock = try #require(transport.writeLock as? VaultWriteQueueRepoLock)
  #expect(lock.reason == .sync)
  #expect(lock.queue === VaultWriteQueue.forVault(repoPath))
}
#endif
