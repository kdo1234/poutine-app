import Foundation
import PoutineJSHostJSC
import PoutineSyncCore
import Synchronization
import Testing
@testable import PoutineBluetoothSyncHelperCore

// Multi-vault runtime (M1): the helper keeps one sync context per mounted vault repo
// (its own LAN engine / Bonjour instance, write lock, draft flush, remote relay) instead
// of one process-global repo path. Repo-scoped commands route by `repoPath`, the events a
// context emits are tagged with its repoPath + vaultId, and removing a repo stops only
// its context.

private final class RegistryEventSink: Sendable {
  private let events = Mutex<[SyncHelperEvent]>([])
  var emit: @Sendable (SyncHelperEvent) -> Void { { event in self.events.withLock { $0.append(event) } } }
  func collected() -> [SyncHelperEvent] { events.withLock { $0 } }
  func wait(until predicate: ([SyncHelperEvent]) -> Bool, timeout: TimeInterval = 2) async -> [SyncHelperEvent] {
    for _ in 0..<Int(timeout * 50) {
      if predicate(collected()) { break }
      try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return collected()
  }
}

private actor RepoService: MacSyncServing {
  let repoPath: String
  let scope: String?
  let emit: @Sendable (SyncHelperEvent) -> Void
  var startedTransport = false
  var synced: [String] = []
  var listedConflicts = 0
  var advertised = 0
  var cancelled = false
  var localName = ""
  var autoSync: Bool?
  var wakeSyncs: [String] = []

  init(repoPath: String, scope: String?, emit: @escaping @Sendable (SyncHelperEvent) -> Void) {
    self.repoPath = repoPath
    self.scope = scope
    self.emit = emit
  }

  func setLocalDeviceName(_ name: String) async { localName = name }
  func setAutoSyncEnabled(_ enabled: Bool) async { autoSync = enabled }
  func syncAllPeers(trigger: String) async { wakeSyncs.append(trigger) }
  func startTransport() async throws { startedTransport = true }
  func startDiscovery() async throws {}
  func advertisePairing(pairingSessionId: String, nonce: String) async throws -> PairingInvitation {
    advertised += 1
    return PairingInvitation(code: PairingCode.generate(), pairingSessionId: pairingSessionId, nonce: nonce, deviceId: "d", deviceName: "D", fingerprint: "fp")
  }
  func stopPairing() async {}
  func pair(pairingCode: String) async throws -> PairedDevice { PairedDevice(id: "peer", name: "peer") }
  func sync(with device: PairedDevice) async throws -> MacSyncOutcome {
    synced.append(device.id)
    // A passive completion the engine broadcasts through the context's sink.
    emit(SyncHelperEvent(kind: .syncComplete, status: .complete, passive: true, changedPaths: []))
    return MacSyncOutcome(result: SyncResult(status: .complete), changedPaths: [SyncChangedPath(path: "task/a.md", status: "M")])
  }
  func publicIdentity() async throws -> PairedDevice { PairedDevice(id: "local", name: "Local") }
  func sendUnpairNotice(to device: PairedDevice, reason: String) async throws {}
  func completeDraftFlush(requestId: String) async {}
  func cancel() async { cancelled = true }
  func listConflicts() async throws -> [EnrichedConflictEntry] { listedConflicts += 1; return [] }
  func resolveConflict(id: String, decision: String) async throws -> [ConflictResolutionEvent] { [] }
  func resolveConflictGroup(_ inputs: [ConflictResolutionInput]) async throws -> [ConflictResolutionEvent] { [] }
  func promoteConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { [] }
  func discardConflictCopy(id: String) async throws -> [ConflictResolutionEvent] { [] }
  func listHeldDeletions() async throws -> [HeldDeletion] { [] }
  func resolveHeldDeletion(id: String, decision: String) async throws -> [String] { [] }
  func listUnrelatedHistories() async throws -> [UnrelatedHistoryQuestion] { [] }
  func resolveUnrelatedHistory(id: String, decision: String) async throws {}
}

private final class ServiceBox: Sendable {
  private struct State: Sendable {
    var byPath: [String: RepoService] = [:]
    var pairingOnlyCount = 0
  }
  private let state = Mutex(State())
  var pairingOnlyCount: Int { state.withLock { $0.pairingOnlyCount } }
  func put(_ service: RepoService) { state.withLock { $0.byPath[service.repoPath] = service } }
  func service(_ path: String) -> RepoService? { state.withLock { $0.byPath[path] } }
  func madePairingOnly() { state.withLock { $0.pairingOnlyCount += 1 } }
}

private func makeVault(_ name: String, vaultId: String?) throws -> String {
  VaultIdentity.installRuntime(JSCBundleRuntime.factory)
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("helper-repo-\(name)-\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: root.appendingPathComponent("settings"), withIntermediateDirectories: true)
  if let vaultId { try VaultIdentity.stamp(vaultRoot: root, vaultId: vaultId) }
  return root.path
}

private func makeRegistry(initial: String?, box: ServiceBox, sink: RegistryEventSink) -> HelperRepoRegistry {
  HelperRepoRegistry(
    initialRepoPath: initial,
    makeContext: { repoPath, scope, emit in
      let service = RepoService(repoPath: repoPath, scope: scope, emit: emit)
      box.put(service)
      return HelperRepoServices(service: service, remoteService: nil)
    },
    makePairingOnly: { emit in
      box.madePairingOnly()
      return RepoService(repoPath: "", scope: nil, emit: emit)
    },
    emit: sink.emit
  )
}

private let trustedPeer = PairedDevice(id: "ipad", name: "iPad", publicKey: Data([1]), keyAgreementPublicKey: Data([2]))

private func trustStoreWithPeer() -> InMemoryTrustedDeviceStore {
  var store = PairingTrustStore()
  _ = store.applyProvenPairing(trustedPeer, keyId: "k1")
  return InMemoryTrustedDeviceStore(store: store)
}

@Test func helperAddRepoBuildsAPerVaultContextAndRoutesRepoScopedCommands() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let home = try makeVault("home", vaultId: "vault_home")
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let registry = makeRegistry(initial: work, box: box, sink: sink)
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: registry, emit: sink.emit)
  _ = await handler.handle(SyncHelperCommand(id: "start", command: .startSyncTransport))

  let added = await handler.handle(SyncHelperCommand(id: "add", command: .addRepo, repoPath: home))
  #expect(added.map(\.kind) == [.repoAdded])
  #expect(added.first?.repoPath == home && added.first?.vaultId == "vault_home")
  // The launch repo keeps the single-vault Bonjour name; the added one is scoped.
  #expect(await box.service(work)?.scope == nil)
  #expect(await box.service(home)?.scope == "vault_home")
  // Added while the transport runs: started at once.
  #expect(await box.service(home)?.startedTransport == true)
  // Idempotent.
  let again = await handler.handle(SyncHelperCommand(id: "add2", command: .addRepo, repoPath: "\(home)/"))
  #expect(again.map(\.kind) == [.repoAdded])

  // Repo-scoped commands route by repoPath; absent = the launch repo.
  _ = await handler.handle(SyncHelperCommand(id: "sync_home", command: .sync, deviceId: "ipad", repoPath: home))
  let events = await sink.wait { events in events.contains { $0.commandId == "sync_home" } }
  #expect(await box.service(home)?.synced == ["ipad"])
  #expect(await box.service(work)?.synced == [])
  let terminal = events.first { $0.commandId == "sync_home" }
  #expect(terminal?.kind == .syncComplete && terminal?.repoPath == home && terminal?.vaultId == "vault_home")
  let passive = events.first { $0.passive == true }
  #expect(passive?.repoPath == home && passive?.vaultId == "vault_home")

  let conflicts = await handler.handle(SyncHelperCommand(id: "list", command: .listConflicts))
  #expect(await box.service(work)?.listedConflicts == 1)
  #expect(await box.service(home)?.listedConflicts == 0)
  #expect(conflicts.first?.repoPath == work && conflicts.first?.vaultId == "vault_work")
}

@Test func helperRefusesCommandsForAVaultThatIsNotMounted() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: makeRegistry(initial: work, box: box, sink: sink), emit: sink.emit)

  let events = await handler.handle(SyncHelperCommand(id: "sync_x", command: .sync, deviceId: "ipad", repoPath: "/not/mounted"))
  #expect(events.map(\.kind) == [.error])
  #expect(events.first?.message?.contains("not mounted") == true)
  #expect(await box.service(work)?.synced == [])
  let remote = await handler.handle(SyncHelperCommand(id: "remote_x", command: .remoteSyncNow, repoPath: "/not/mounted"))
  #expect(remote.first?.kind == .remoteSyncStatus && remote.first?.errorCode == "not_configured")
}

@Test func helperRemoveRepoStopsOnlyThatContextAndHandsOverTheDeviceRole() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let home = try makeVault("home", vaultId: "vault_home")
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let registry = makeRegistry(initial: work, box: box, sink: sink)
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: registry, emit: sink.emit)
  _ = await handler.handle(SyncHelperCommand(id: "add", command: .addRepo, repoPath: home))

  let removed = await handler.handle(SyncHelperCommand(id: "rm", command: .removeRepo, repoPath: work))
  #expect(removed.map(\.kind) == [.repoRemoved])
  #expect(removed.first?.repoPath == work)
  #expect(await box.service(work)?.cancelled == true)
  #expect(await box.service(home)?.cancelled == false)

  // Pairing (device-level) now runs on the remaining vault's engine.
  _ = await handler.handle(SyncHelperCommand(id: "adv", command: .advertise, pairingSessionId: "s1", nonce: "nonce-1234567"))
  #expect(await box.service(home)?.advertised == 1)
  // An absent repoPath now means the remaining repo.
  _ = await handler.handle(SyncHelperCommand(id: "list", command: .listConflicts))
  #expect(await box.service(home)?.listedConflicts == 1)

  // Removing the last repo falls back to a pairing-only context (no repo, still pairable).
  _ = await handler.handle(SyncHelperCommand(id: "rm2", command: .removeRepo, repoPath: home))
  #expect(await box.service(home)?.cancelled == true)
  #expect(box.pairingOnlyCount == 1)
  let refused = await handler.handle(SyncHelperCommand(id: "sync", command: .sync, deviceId: "ipad", repoPath: home))
  #expect(refused.map(\.kind) == [.error])
}

@Test func helperForgetRepoUnmountsTheVaultAndRemovesItsDeviceLocalVaultId() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let record = URL(fileURLWithPath: work).appendingPathComponent(".poutine/sync/vault-id.yaml")
  #expect(FileManager.default.fileExists(atPath: record.path))
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let registry = makeRegistry(initial: work, box: box, sink: sink)
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: registry, emit: sink.emit)

  let forgotten = await handler.handle(SyncHelperCommand(id: "fg", command: .forgetRepo, repoPath: work))
  #expect(forgotten.map(\.kind) == [.repoForgotten])
  #expect(await box.service(work)?.cancelled == true)
  #expect(!FileManager.default.fileExists(atPath: record.path))
  // A vault with no record is no change.
  let again = await handler.handle(SyncHelperCommand(id: "fg2", command: .forgetRepo, repoPath: work))
  #expect(again.map(\.kind) == [.repoForgotten])
}

@Test func helperReplaysDeviceSettingsIntoANewlyMountedVault() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let home = try makeVault("home", vaultId: nil)
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: makeRegistry(initial: work, box: box, sink: sink), emit: sink.emit)

  _ = await handler.handle(SyncHelperCommand(id: "name", command: .setLocalDeviceName, localDeviceName: "Alex's Mac"))
  _ = await handler.handle(SyncHelperCommand(id: "auto", command: .setAutoSync, enabled: false))
  _ = await handler.handle(SyncHelperCommand(id: "add", command: .addRepo, repoPath: home))

  #expect(await box.service(home)?.localName == "Alex's Mac")
  #expect(await box.service(home)?.autoSync == false)
  // An unstamped vault is scoped by its path (never collides with the launch repo's name).
  #expect(await box.service(home)?.scope == home)
  #expect(await box.service(work)?.localName == "Alex's Mac")
}

// L2 sync on wake: `sync_all_peers` reaches every mounted vault's sync context.
@Test func helperSyncAllPeersReachesEveryMountedVault() async throws {
  let work = try makeVault("work", vaultId: "vault_work")
  let home = try makeVault("home", vaultId: "vault_home")
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let handler = SyncHelperCommandHandler(trustStore: trustStoreWithPeer(), registry: makeRegistry(initial: work, box: box, sink: sink), emit: sink.emit)
  _ = await handler.handle(SyncHelperCommand(id: "add", command: .addRepo, repoPath: home))

  let reply = await handler.handle(SyncHelperCommand(id: "wake", command: .syncAllPeers, reason: "system_resume"))

  #expect(reply.first?.commandId == "wake")
  #expect(await box.service(work)?.wakeSyncs == ["system_resume"])
  #expect(await box.service(home)?.wakeSyncs == ["system_resume"])
}

@Test func devicePairingProgressStaysUntaggedWhileVaultProgressIsTagged() async throws {
  let work = try makeVault("pairtag", vaultId: "vault_pairtag")
  let box = ServiceBox()
  let sink = RegistryEventSink()
  let registry = makeRegistry(initial: work, box: box, sink: sink)
  let context = registry.deviceContext()
  #expect(context.repoPath == work)
  // The first vault's context plays the device role: the engine's pairing progress is device-level.
  // The typed source decides, never the text: a sync line worded like pairing still names the vault.
  let message = "Pairing: dialing endpoint (timeout 10s)…"
  let mapped = RegistryEventSink()
  for source in [SyncProgressSource.pairing, .sync] {
    MacLanSyncService.map(.progress(status: nil, message: message, deviceId: nil, deviceName: nil, source: source), emit: mapped.emit)
  }
  let tagged = mapped.collected().map(context.tag)
  #expect(tagged.map(\.pairingProgress) == [true, nil])
  #expect(tagged.map(\.repoPath) == [nil, work])
  #expect(tagged.map(\.vaultId) == [nil, "vault_pairtag"])
  // A pairing identity on a progress event is not the marker: only `pairingProgress` says so.
  let identity = SyncHelperPairingIdentity(publicKey: Data([1]), syncKeyAgreementPublicKey: Data([2]), keyAgreementPublicKey: Data([3]), pairingSessionId: "s", nonce: "n")
  #expect(!HelperRepoRegistry.isPairingProgress(SyncHelperEvent(kind: .progress, pairing: identity)))
  #expect(HelperRepoRegistry.isPairingProgress(SyncHelperEvent(kind: .progress, pairingProgress: true)))
}

/// A vault that took a peer's id: the helper's joined event names the vault and both ids, so Electron
/// main moves the vault's device-local settings to the adopted id (src/domain/vaultIdAdoption.ts).
@Test func joinedVaultJoinIsTaggedAndCarriesTheAdoption() async throws {
  let work = try makeVault("jointag", vaultId: "vault_peer")
  let registry = makeRegistry(initial: work, box: ServiceBox(), sink: RegistryEventSink())
  let mapped = RegistryEventSink()
  let adoption = VaultIdAdoption(previousVaultId: "vault_mine", vaultId: "vault_peer")
  MacLanSyncService.map(.vaultJoin(device: PairedDevice(id: "iphone", name: "iPhone"), outcome: .joined, adoption: adoption), emit: mapped.emit)
  let tagged = mapped.collected().map(registry.deviceContext().tag)
  #expect(tagged.map(\.kind) == [.vaultJoin])
  #expect(tagged.first?.errorCode == "joined")
  #expect(tagged.first?.repoPath == work)
  #expect(tagged.first?.vaultIdAdoption == adoption)
}
