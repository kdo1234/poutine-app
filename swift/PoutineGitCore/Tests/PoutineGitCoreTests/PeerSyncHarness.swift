import Foundation
import PoutineSyncTestSupport
@testable import PoutineGitCore
@testable import PoutineSyncCore
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
#if canImport(Network)
@testable import PoutineLanApple
#endif

/// The two-device sync tests' devices, and the faults one sync may carry. On Apple platforms
/// `runLanSync` is the LAN transport over loopback (LanConvergenceTests.swift). Elsewhere, where
/// there is no LAN sync, it is the same two coordinators joined in this process (below), so what the
/// tests check about merging, conflicts and their resolution runs on every system.
struct ConvergencePeer {
  let repo: LanTestRepo
  let signing = P256.Signing.PrivateKey()
  let agreement = P256.KeyAgreement.PrivateKey()
  let id: String
  /// The name this peer's pairing (the trust store) gives it; the id when nil.
  var name: String?
  var paired: PairedDevice {
    PairedDevice(id: id, name: name ?? id, publicKey: signing.publicKey.rawRepresentation, keyAgreementPublicKey: agreement.publicKey.rawRepresentation)
  }
}

/// Fault seams for one `runLanSync` (all nil ⇒ a normal sync).
struct LanSyncFaults {
  var active: SyncFaultInjector?
  var passive: SyncFaultInjector?
  /// Faults at the passive side's transfer. In this process only the first chunk of a bundle it
  /// serves is a checkpoint (`midBundleChunk(0)`): what a test uses to see whether one was served.
  var passiveTransport: SyncFaultInjector?
  /// The size cap of one bundle, nil for the shared one.
  var maxBundleBytes: Int?
  #if canImport(Network)
  var activeTransport: SyncFaultInjector?
  /// Every wait ends on an event, not a 30 s timer, so a loaded machine cannot time a sync
  /// out (FLAKE-H); a stalled wait is traced to the test log (`LanWaitClock.eventsOnly`).
  var configuration = LanTcpSyncTransport.Configuration(waitClock: .eventsOnly())
  #endif
}

#if !canImport(Network)
/// The other device, answering each request as the LAN transport's passive side does: it commits
/// its own changes first, serves heads and bundles read under its write lock, refuses what it will
/// not serve, and applies a pushed bundle with a coordinator of its own.
private actor InProcessSyncTransport: SyncTransport {
  private let local: ConvergencePeer
  private let remote: ConvergencePeer
  private let inbox: URL
  private let remoteFaults: SyncFaultInjector?
  private let servingFaults: SyncFaultInjector?
  nonisolated let maxBundleBytes: Int
  private var heads: SyncHeadSummary?

  init(local: ConvergencePeer, remote: ConvergencePeer, inbox: URL, faults: LanSyncFaults) {
    self.local = local
    self.remote = remote
    self.inbox = inbox
    remoteFaults = faults.passive
    servingFaults = faults.passiveTransport
    maxBundleBytes = faults.maxBundleBytes ?? SyncBundleLimits.maxBundleBytes
  }

  func exchangeHeads(_ localHeads: SyncHeadSummary, with _: PairedDevice) async throws -> SyncHeadSummary {
    heads = localHeads
    try await remote.repo.commitLocalChanges(deviceId: remote.id)
    return try await SyncBundleRequests.servedHeads(from: remote.repo, under: NoopRepoWriteLock())
  }

  func receiveBundle(for plan: SyncBundlePlan, from _: PairedDevice) async throws -> URL {
    guard let heads else { throw SyncProtocolError.invalidEnvelope }
    try await remote.repo.commitLocalChanges(deviceId: remote.id)
    do {
      try await SyncBundleRequests.check(plan, peerHeads: heads, provider: remote.repo, under: NoopRepoWriteLock())
    } catch let refusal as SyncBundleRequestRefusal {
      throw SyncBundleRefused(reason: refusal.reason, message: refusal.localizedDescription, deviceName: remote.paired.displayName)
    }
    let served = try await SyncBundleRanges.servedBundle(plan, from: remote.repo, maxBundleBytes: maxBundleBytes, peerHeads: heads)
    defer { try? FileManager.default.removeItem(at: served.url) } // best-effort: a test's staged bundle
    try servingFaults?.check(.midBundleChunk(0))
    let received = try staged(served.url)
    SyncBundleRequests.served(to: local.paired, branch: plan.branch, peerHeads: heads, by: remote.repo)
    return received
  }

  func sendBundle(_ bundleURL: URL, plan: SyncBundlePlan, to _: PairedDevice) async throws {
    let transfer = try SyncBundleSecurity.makeSignedTransfer(
      bundleData: Data(contentsOf: bundleURL), chunkSize: 1 << 20, plan: plan, repoId: "vault",
      fromDeviceId: local.id, toDevice: remote.paired, encryptionNonce: Data(count: 12), signingPrivateKey: local.signing
    )
    let received = try staged(bundleURL)
    defer { try? FileManager.default.removeItem(at: received) } // best-effort: a test's staged bundle
    let coordinator = SyncCoordinator(
      repository: remote.repo,
      transport: UnavailableSyncTransport(),
      draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
      state: PoutineSyncStatePersistence.load(repoPath: remote.repo.repoPath, repoId: "vault", deviceId: remote.id),
      writeSection: NoopRepoWriteLock()
    )
    coordinator.faultInjector = remoteFaults
    let result = await coordinator.applyReceivedBundle(received, manifest: transfer.manifest, from: local.paired)
    switch result.status {
    case .complete: return
    case .conflict: throw SyncProtocolError.remoteSyncFailed(result.message ?? "remote reported conflicts")
    default: throw SyncProtocolError.remoteFailure(result, fallback: "remote sync failed")
    }
  }

  private func staged(_ bundle: URL) throws -> URL {
    try FileManager.default.createDirectory(at: inbox, withIntermediateDirectories: true)
    let copy = inbox.appendingPathComponent("\(UUID().uuidString).bundle")
    try FileManager.default.copyItem(at: bundle, to: copy)
    return copy
  }
}

/// A real sync from `active` to `passive` over real git repositories. Answers the active
/// coordinator's result.
func runLanSync(active: ConvergencePeer, passive: ConvergencePeer, tmp: URL, faults: LanSyncFaults = LanSyncFaults()) async throws -> SyncResult {
  // As the LAN transport's listener does when it starts: the receiving side drops bundles an earlier,
  // killed run left in its inbox.
  let received = tmp.appendingPathComponent("\(passive.id)-in")
  for name in (try? FileManager.default.contentsOfDirectory(atPath: received.path)) ?? [] where name.hasSuffix(".bundle") { // best-effort: no inbox yet, nothing to drop
    try FileManager.default.removeItem(at: received.appendingPathComponent(name))
  }
  let transport = InProcessSyncTransport(local: active, remote: passive, inbox: tmp.appendingPathComponent("\(active.id)-in"), faults: faults)
  let coordinator = SyncCoordinator(
    repository: active.repo,
    transport: transport,
    draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
    state: PoutineSyncStatePersistence.load(repoPath: active.repo.repoPath, repoId: "vault", deviceId: active.id),
    writeSection: NoopRepoWriteLock()
  )
  coordinator.faultInjector = faults.active
  return await coordinator.syncWithDevice(passive.paired)
}
#endif
