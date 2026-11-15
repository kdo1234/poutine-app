import Foundation
import Testing
@testable import PoutineLanApple
@testable import PoutineMobileCore
import PoutineGitCore
import PoutineSyncCore

// STORE-9, SYNC-3 on iOS: a LAN or Bluetooth sync holds the vault write queue exclusively only
// while it writes (its commit, the bundle's import and merge, its results), never while it
// waits on the network, so a web-view save during a slow exchange runs at once.

private actor NetworkGate {
  private var open = false
  private var entered = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func enterAndWait() async {
    entered = true
    if open { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  var isWaiting: Bool { entered && !open }

  func release() {
    open = true
    for waiter in waiters { waiter.resume() }
    waiters = []
  }
}

/// A new peer that answers the head exchange only when released, with no heads (nothing to
/// receive), and takes whatever we send.
private struct SlowPeerTransport: SyncTransport {
  let gate: NetworkGate

  func exchangeHeads(_ localHeads: SyncHeadSummary, with device: PairedDevice) async throws -> SyncHeadSummary {
    await gate.enterAndWait()
    var remote = localHeads
    remote.deviceId = device.id
    remote.heads = [:]
    return remote
  }

  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to device: PairedDevice) async throws {}

  func receiveBundle(for plan: SyncBundlePlan, from device: PairedDevice) async throws -> URL {
    throw SyncProtocolError.unavailable
  }
}

@Test func aSyncHoldsTheWriteQueueOnlyWhileItWritesNeverAcrossANetworkWait() async throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-sync-section-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: "vault_sync_section", deviceId: "iphone_sync", deviceName: "iPhone")
  _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: "vault_sync_section", deviceId: "iphone_sync")
  let queue = VaultWriteQueue.forVault(root)
  let gate = NetworkGate()
  let coordinator = SyncCoordinator(
    repository: vault.repository,
    transport: SlowPeerTransport(gate: gate),
    draftState: EmptyMobileDraftStateProvider(),
    statusSink: RecordingMobileStatusSink(),
    state: MobilePersistentSyncState.load(repoPath: root, repoId: "vault_sync_section", deviceId: "iphone_sync"),
    // What LanSyncEngine.sync wires: the queue's exclusive sync job is the write section.
    writeSection: VaultWriteQueueRepoLock(repoPath: root, reason: .sync)
  )

  let syncing = Task { await coordinator.syncWithDevice(PairedDevice(id: "ipad_peer", name: "iPad")) }
  try await waitUntil { await gate.isWaiting }
  // Mid exchange: the sync holds neither the queue nor the repo write lock.
  #expect(queue.runningJob == nil)
  #expect(!InProcessRepoWriteLock(repoPath: root).isHeld)

  // A web-view save made now runs at once instead of waiting out the exchange.
  let savedPath = root.appendingPathComponent("note/note_during_sync.md").path
  let save = Task { try await queue.write("note/note_during_sync.md", text: "saved while the sync waited\n", source: .localNative) }
  try await waitUntil { FileManager.default.fileExists(atPath: savedPath) }
  #expect(await gate.isWaiting, "the save ran while the sync was still waiting on the network")

  await gate.release()
  #expect(try await save.value.isWritten)
  let result = await syncing.value
  #expect(result.status == .complete, "\(result.message ?? "")")
  #expect(queue.runningJob == nil)
}
