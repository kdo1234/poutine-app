import Foundation
import Network
import Synchronization
import Testing
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineGitCore
@testable import PoutineSyncCore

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
  var activeTransport: SyncFaultInjector?
  var passiveTransport: SyncFaultInjector?
  /// Every wait ends on an event, not a 30 s timer, so a loaded machine cannot time a sync
  /// out (FLAKE-H); a stalled wait is traced to the test log (`LanWaitClock.eventsOnly`).
  var configuration = LanTcpSyncTransport.Configuration(waitClock: .eventsOnly())
}

/// Drive a real sync from `active` to `passive` over loopback TCP using two
/// SyncCoordinators + LanTcpSyncTransports against real git repos. Returns the
/// active coordinator's SyncResult.
func runLanSync(active: ConvergencePeer, passive: ConvergencePeer, tmp: URL,
                        activeVaultId: String? = nil, passiveVaultId: String? = nil,
                        vaultRoots: Bool = false,
                        joinConsent: (active: Bool, passive: Bool) = (false, false),
                        pairing: (active: VaultJoinRole?, passive: VaultJoinRole?) = (nil, nil),
                        onVaultJoin: (@Sendable (String, VaultJoinOutcome, VaultIdAdoption?) -> Void)? = nil,
                        faults: LanSyncFaults = LanSyncFaults()) async throws -> SyncResult {
  let passiveTransport = LanTcpSyncTransport(
    configuration: faults.configuration,
    // Bound to 127.0.0.1, so no server another process starts takes its port (LoopbackSyncListener.swift).
    parameters: loopbackListenerParameters(),
    bundleDirectory: tmp.appendingPathComponent("\(passive.id)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localVaultId: passiveVaultId,
    vaultRoot: vaultRoots ? passive.repo.repoPath : nil, localDeviceId: passive.id,
    headProvider: passive.repo, bundleProvider: passive.repo,
    pairedPeerProvider: { id in id == active.id ? active.paired : nil },
    passiveLocalChangePreflight: { try await passive.repo.commitLocalChanges(deviceId: passive.id) },
    writeLock: NoopRepoWriteLock(),
    passiveBundleHandler: { url, manifest, device in
      let coordinator = SyncCoordinator(
        repository: passive.repo,
        transport: UnavailableSyncTransport(),
        draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
        // Production parity (LanSyncEngine.loadSyncState): the vault's own sync state.
        state: PoutineSyncStatePersistence.load(repoPath: passive.repo.repoPath, repoId: "vault", deviceId: passive.id),
        writeSection: NoopRepoWriteLock()
      )
      coordinator.faultInjector = faults.passive
      return await coordinator.applyReceivedBundle(url, manifest: manifest, from: device)
    },
    signingPrivateKeyProvider: { passive.signing },
    keyAgreementPrivateKeyProvider: { passive.agreement }
  )
  passiveTransport.faultInjector = faults.passiveTransport
  if joinConsent.passive { passiveTransport.allowVaultJoin(active.id) }
  if let role = pairing.passive { passiveTransport.notePairing(active.id, as: role) }
  passiveTransport.onVaultJoin = { _, outcome, adoption in onVaultJoin?(passive.id, outcome, adoption) }
  let port = try await passiveTransport.startListener()

  let activeTransport = LanTcpSyncTransport(
    configuration: faults.configuration,
    bundleDirectory: tmp.appendingPathComponent("\(active.id)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localVaultId: activeVaultId,
    vaultRoot: vaultRoots ? active.repo.repoPath : nil, localDeviceId: active.id,
    headProvider: active.repo, bundleProvider: active.repo,
    pairedPeerProvider: { id in id == passive.id ? passive.paired : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { active.signing },
    keyAgreementPrivateKeyProvider: { active.agreement }
  )
  activeTransport.setEndpoint(host: "127.0.0.1", port: port, for: passive.id)
  activeTransport.faultInjector = faults.activeTransport
  if joinConsent.active { activeTransport.allowVaultJoin(passive.id) }
  if let role = pairing.active { activeTransport.notePairing(passive.id, as: role) }
  activeTransport.onVaultJoin = { _, outcome, adoption in onVaultJoin?(active.id, outcome, adoption) }

  let coordinator = SyncCoordinator(
    repository: active.repo,
    transport: activeTransport,
    draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
    // Production parity (LanSyncEngine.loadSyncState): the vault's own sync state.
    state: PoutineSyncStatePersistence.load(repoPath: active.repo.repoPath, repoId: "vault", deviceId: active.id),
    writeSection: NoopRepoWriteLock()
  )
  coordinator.faultInjector = faults.active
  let result = await coordinator.syncWithDevice(passive.paired)
  activeTransport.stop()
  passiveTransport.stop()
  return result
}

private func makeThreePeerConvergenceFixture(prefix: String) -> (tmp: URL, a: ConvergencePeer, b: ConvergencePeer, c: ConvergencePeer) {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  let c = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("c"), deviceId: "C"), id: "C")
  a.repo.writeFile("a.txt", "A\n")
  b.repo.writeFile("b.txt", "B\n")
  c.repo.writeFile("c.txt", "C\n")
  return (tmp, a, b, c)
}

/// Serialized so the multiple concurrent NWListeners/connections these tests
/// spin up don't contend across parallel test execution.
@Suite(.serialized) struct LanConvergenceSuite {
  init() {
    TestJSRuntime.install()
  }

@Test func lanTwoDeviceConvergenceOverGitAndLoopback() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("conv-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")

  a.repo.writeFile("a.txt", "hello from A\n")
  b.repo.writeFile("b.txt", "hello from B\n")

  let result = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(result.status == .complete)

  // Both repos now contain both devices' files — they converged.
  #expect(a.repo.fileContents("b.txt") == "hello from B\n")
  #expect(b.repo.fileContents("a.txt") == "hello from A\n")
  try? FileManager.default.removeItem(at: tmp)
}

/// PENDING-REF: two overlapping syncs. B plans its push to A from A's heads, then A's own sync
/// with B takes B's head first (imported, merged, finalized); B's push of that same head lands
/// after. Its import brings nothing new, and its merge read a pending ref the import never wrote:
/// "No imported head was recorded for refs/poutine/pending-remotes/B/main" (FLAKE-AE, 1/30).
@Test func aPushOfAHeadThisDeviceAlreadyTookAppliesAsANoOp() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("conv-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: tmp) }
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  b.repo.writeFile("b.txt", "hello from B\n")
  try await b.repo.commitLocalChanges(deviceId: b.id)
  let plan = try await b.repo.commits(remoteNeeds: GitRefPolicy.mainBranch, remoteHeads: try await a.repo.readLocalRefs())
  let push = try await b.repo.createBundle(plan: plan)

  #expect(try await runLanSync(active: a, passive: b, tmp: tmp).status == .complete)
  let manifest = BundleManifest(
    bundleId: "late-push", repoId: "vault", fromDeviceId: b.id, branch: plan.branch,
    baseCommit: plan.baseCommit, headCommit: plan.headCommit, byteLength: 0, chunkCount: 0, sha256: ""
  )
  let late = await SyncCoordinator.applyPassiveBundle(
    repository: a.repo, draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
    state: PoutineSyncStatePersistence.load(repoPath: a.repo.repoPath, repoId: "vault", deviceId: a.id),
    bundleURL: push, manifest: manifest, from: b.paired
  )

  #expect(late.status == .complete, "\(late.message ?? "")")
  #expect(a.repo.fileContents("b.txt") == "hello from B\n")
  #expect(runGit(["for-each-ref", GitRefPolicy.pendingRemotesRefPrefix], cwd: a.repo.repoPath).out.isEmpty)
}

@Test func lanSyncPropagatesUpdatesToExistingObjects() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("update-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")

  // Create + sync an object so both devices have it.
  a.repo.writeFile("shared.txt", "v1\n")
  let first = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(first.status == .complete)
  #expect(b.repo.fileContents("shared.txt") == "v1\n")

  // Now UPDATE the existing object on A and re-sync — B must see v2.
  a.repo.writeFile("shared.txt", "v2\n")
  let second = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(second.status == .complete)
  #expect(b.repo.fileContents("shared.txt") == "v2\n")
  try? FileManager.default.removeItem(at: tmp)
}

@Test func lanSyncLeavesNoLeftoverIncomingBundles() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("nobundles-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  a.repo.writeFile("a.txt", "A\n")
  b.repo.writeFile("b.txt", "B\n")

  let result = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(result.status == .complete)

  // Each received bundle is deleted right after import, so both incoming dirs
  // (active receive + passive receive) hold no leftover .bundle files.
  func leftoverBundleCount(_ dir: URL) -> Int {
    let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
    return files.filter { $0.pathExtension == "bundle" }.count
  }
  #expect(leftoverBundleCount(tmp.appendingPathComponent("A-in")) == 0)
  #expect(leftoverBundleCount(tmp.appendingPathComponent("B-in")) == 0)
  // The active side's outgoing bundle is deleted after it's sent.
  #expect(leftoverBundleCount(tmp.appendingPathComponent("a").appendingPathComponent(".git")) == 0)
  try? FileManager.default.removeItem(at: tmp)
}

  @Test func lanThreeDeviceConvergence() async throws {
    let (tmp, a, b, c) = makeThreePeerConvergenceFixture(prefix: "conv3")

  // A <-> B converge, then B <-> C propagates A's + B's changes to C.
  _ = try await runLanSync(active: a, passive: b, tmp: tmp)
  let second = try await runLanSync(active: b, passive: c, tmp: tmp)
  #expect(second.status == .complete)

  #expect(c.repo.fileContents("a.txt") == "A\n")
  #expect(c.repo.fileContents("b.txt") == "B\n")
  #expect(c.repo.fileContents("c.txt") == "C\n")
  #expect(b.repo.fileContents("c.txt") == "C\n")
  try? FileManager.default.removeItem(at: tmp)
}

@Test func lanSyncSurfacesFileConflict() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("conflict-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")

  // Both edit the SAME file divergently → a real git merge conflict.
  a.repo.writeFile("seed.txt", "edited by A\n")
  b.repo.writeFile("seed.txt", "edited by B\n")

  let result = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(result.status == .conflict)
  #expect(result.conflicts.contains { $0.path == "seed.txt" })
  try? FileManager.default.removeItem(at: tmp)
}

// Suspend/resume: transports are torn down after each runLanSync; a fresh pair
// (simulating app resume) re-syncs successfully.
@Test func lanSyncResumesAfterTransportRestart() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("resume-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  a.repo.writeFile("a.txt", "A\n")
  let first = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(first.status == .complete)
  #expect(b.repo.fileContents("a.txt") == "A\n")
  let second = try await runLanSync(active: a, passive: b, tmp: tmp)
  #expect(second.status == .complete)
  try? FileManager.default.removeItem(at: tmp)
}

// Interrupted / unreachable peer: sync fails cleanly (error, no crash or hang).
@Test func lanSyncFailsCleanlyWhenPeerUnreachable() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("unreach-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  a.repo.writeFile("a.txt", "A\n")
  let ghost = PairedDevice(id: "ghost", name: "ghost", publicKey: P256.Signing.PrivateKey().publicKey.rawRepresentation, keyAgreementPublicKey: P256.KeyAgreement.PrivateKey().publicKey.rawRepresentation)
  // A refused dial parks NWConnection in .waiting until the connect timeout (min(10, request
  // timeout)), and the transport retries once: 1 s instead of 3 s keeps the same failure fast.
  let transport = LanTcpSyncTransport(
    configuration: .init(requestTimeoutSeconds: 1),
    bundleDirectory: tmp.appendingPathComponent("a-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: "A",
    headProvider: a.repo, bundleProvider: a.repo,
    pairedPeerProvider: { _ in ghost },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { a.signing },
    keyAgreementPrivateKeyProvider: { a.agreement }
  )
  transport.setEndpoint(host: "127.0.0.1", port: 1, for: "ghost") // connection refused
  let coordinator = SyncCoordinator(repository: a.repo, transport: transport, draftState: EmptyDraftState(), statusSink: SilentStatusSink(), state: PersistentSyncState(repoId: "vault", deviceId: "A"), writeSection: NoopRepoWriteLock())
  let result = await coordinator.syncWithDevice(ghost)
  #expect(result.status == .error)
  transport.stop()
  try? FileManager.default.removeItem(at: tmp)
}

// A server another process starts on 127.0.0.1 with SO_REUSEADDR (git daemon --reuseaddr, as a
// parallel run of RemoteRelayPushRejectionTests did on a random port) takes every 127.0.0.1 dial
// to the port of a listener bound to every interface, and the sync then times out. The test
// peers' listener is bound to 127.0.0.1, so that server can't have its port.
@Test func aLoopbackServerOfAnotherProcessCannotTakeTheTestPeersPort() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("loopback-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: tmp) }
  func listener(_ parameters: NWParameters) -> LanTcpSyncTransport {
    LanTcpSyncTransport(parameters: parameters, bundleDirectory: tmp.appendingPathComponent("in-\(UUID().uuidString)"), nonceStore: lanTestNonceStore(), localRepoId: "vault", localDeviceId: "B", writeLock: NoopRepoWriteLock())
  }

  // The hazard: beside the production listener (every interface), the bind succeeds.
  let everyInterface = listener(LanTcpSyncTransport.keepaliveTcpParameters())
  let shared = listenOnLoopbackReusingAddress(port: try await everyInterface.startListener())
  #expect(shared.socket != nil, "BSD lets a 127.0.0.1 bind share a wildcard listener's port (errno \(shared.errno))")
  if let socket = shared.socket { close(socket) }
  everyInterface.stop()

  let loopback = listener(loopbackListenerParameters())
  let taken = listenOnLoopbackReusingAddress(port: try await loopback.startListener())
  #expect(taken.socket == nil && taken.errno == EADDRINUSE, "a server bound the test peer's 127.0.0.1 port (errno \(taken.errno))")
  if let socket = taken.socket { close(socket) }
  loopback.stop()
}

// Device revoke: a signed unpair notice is delivered to the peer's handler.
@Test func lanTransportDeliversUnpairNotice() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("unpair-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  let received = UnpairBox()
  let passive = LanTcpSyncTransport(
    configuration: .init(waitClock: .eventsOnly()),
    parameters: loopbackListenerParameters(),
    bundleDirectory: tmp.appendingPathComponent("b-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: "B",
    headProvider: b.repo, bundleProvider: b.repo,
    pairedPeerProvider: { id in id == "A" ? a.paired : nil },
    writeLock: NoopRepoWriteLock(),
    unpairNoticeHandler: { notice, _ in received.set(notice.reason) },
    signingPrivateKeyProvider: { b.signing },
    keyAgreementPrivateKeyProvider: { b.agreement }
  )
  let port = try await passive.startListener()
  let active = LanTcpSyncTransport(
    configuration: .init(waitClock: .eventsOnly()),
    bundleDirectory: tmp.appendingPathComponent("a-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: "A",
    pairedPeerProvider: { id in id == "B" ? b.paired : nil },
    writeLock: NoopRepoWriteLock(),
    signingPrivateKeyProvider: { a.signing },
    keyAgreementPrivateKeyProvider: { a.agreement }
  )
  active.setEndpoint(host: "127.0.0.1", port: port, for: "B")
  try await active.sendUnpairNotice(to: b.paired, reason: "revoked")
  // No deadline (the transports' waits are `.eventsOnly`): the dial and the send take as long as the machine needs, and a
  // wait that never ends is the Swift test watchdog's to name.
  while received.get() == nil { try? await Task.sleep(nanoseconds: 10_000_000) }
  #expect(received.get() == "revoked")
  active.stop(); passive.stop()
  try? FileManager.default.removeItem(at: tmp)
}

// MARK: - 3-device convergence (the measuring stick for multi-peer correctness)

/// Three devices, each committing a different file, synced in an arbitrary pairwise
/// order: every device must end up with every file (transitive propagation). This
  /// is the baseline convergence guarantee; if it ever goes red, multi-peer sync is
  /// broken.
  @Test func lanThreeDeviceNonConflictingConvergesInAnyOrder() async throws {
    let (tmp, a, b, c) = makeThreePeerConvergenceFixture(prefix: "conv3")

  // Arbitrary pairwise order + a couple of extra gossip rounds for full propagation.
  _ = try await runLanSync(active: a, passive: b, tmp: tmp)
  _ = try await runLanSync(active: c, passive: b, tmp: tmp)
  _ = try await runLanSync(active: a, passive: c, tmp: tmp)
  _ = try await runLanSync(active: b, passive: a, tmp: tmp)
  _ = try await runLanSync(active: c, passive: b, tmp: tmp)

  for peer in [a, b, c] {
    #expect(peer.repo.fileContents("a.txt") == "A\n")
    #expect(peer.repo.fileContents("b.txt") == "B\n")
    #expect(peer.repo.fileContents("c.txt") == "C\n")
  }
  try? FileManager.default.removeItem(at: tmp)
}

/// Two devices edit the SAME file differently. The sync must DETECT the divergence
/// (report a conflict) rather than silently lose one side's edit — the lost-update
/// safety property that underpins convergence.
@Test func lanSameFileEditOnTwoDevicesIsDetectedNotLost() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("conv-same-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")

  // Establish a shared base, then both diverge on the same file.
  a.repo.writeFile("shared.txt", "base\n")
  _ = try await runLanSync(active: a, passive: b, tmp: tmp)
  a.repo.writeFile("shared.txt", "A-edit\n")
  b.repo.writeFile("shared.txt", "B-edit\n")

  let result = try await runLanSync(active: a, passive: b, tmp: tmp)
  // Either a conflict is reported, or the merge text contains both edits — what
  // must NOT happen is one edit silently winning with status .complete.
  let merged = a.repo.fileContents("shared.txt") ?? ""
  let detected = result.status == .conflict || (merged.contains("A-edit") && merged.contains("B-edit"))
  #expect(detected, "same-file divergence must surface, not silently drop an edit (status=\(result.status), merged=\(merged))")
  try? FileManager.default.removeItem(at: tmp)
}

// MARK: - Vault-scoped sync (durable vaultId gate in the handshake)

/// Two devices with DIFFERENT stamped vaultIds must refuse to sync, with the
/// clear vault-mismatch message (not a timeout), and neither repo changes.
@Test func lanSyncRefusesWhenVaultIdsDiffer() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidmm-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  a.repo.writeFile("a.txt", "A\n")
  b.repo.writeFile("b.txt", "B\n")

  let result = try await runLanSync(active: a, passive: b, tmp: tmp,
                                    activeVaultId: "vault_aaaaaaaaaaaa", passiveVaultId: "vault_bbbbbbbbbbbb")
  #expect(result.status == .error)
  #expect(result.message?.contains("vault does not match") == true,
          "mismatch must surface the clear vault-mismatch message, got: \(result.message ?? "nil")")
  // Refusal means NO data crossed: neither side received the other's file.
  #expect(a.repo.fileContents("b.txt") == nil)
  #expect(b.repo.fileContents("a.txt") == nil)
  try? FileManager.default.removeItem(at: tmp)
}

// MARK: - Vault join rule (S6, sync-git Feature 1 #1)

private func stampVault(_ peer: ConvergencePeer, _ vaultId: String) {
  peer.repo.writeFile("settings/settings.yaml", "format: poutine.settings.v1\nvaultId: \(vaultId)\n")
}

/// A device that joins by pairing created its own vault: its history shares no commit with the
/// vault it joins. A clone would share
/// the host's history, which a joining device never does: a vault that shares it also shares
/// its vault id (settings/settings.yaml), so it syncs without adopting.
private func ownVault(_ name: String, under tmp: URL, deviceId: String) -> ConvergencePeer {
  ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent(name), repoId: "vault", deviceId: deviceId), id: deviceId)
}

/// Mark `peer` as having merged some other device before (not fresh).
private func markSynced(_ peer: ConvergencePeer) {
  runGit(["update-ref", "refs/remotes/C/main", "HEAD"], cwd: peer.repo.repoPath)
}

private func vaultIdOnDisk(_ peer: ConvergencePeer) -> String? {
  VaultIdentity.readVaultId(vaultRoot: peer.repo.repoPath)
}

/// A NEW device (never merged a peer) that stamped its own random vaultId
/// joins an established vault: it adopts the established id and converges,
/// whichever side initiates.
@Test func lanNewDeviceJoinAdoptsEstablishedVaultId() async throws {
  for newDeviceInitiates in [true, false] {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidjoin-\(UUID().uuidString)")
    let established = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("m"), repoId: "vault", deviceId: "M"), id: "M")
    let fresh = ownVault("n", under: tmp, deviceId: "N")
    markSynced(established)
    stampVault(established, "vault_zzzzzzzzzzzz")
    stampVault(fresh, "vault_aaaaaaaaaaaa") // smaller, but the fresh side must still yield
    established.repo.writeFile("m.txt", "M\n")
    fresh.repo.writeFile("n.txt", "N\n")

    let result = newDeviceInitiates
      ? try await runLanSync(active: fresh, passive: established, tmp: tmp, vaultRoots: true)
      : try await runLanSync(active: established, passive: fresh, tmp: tmp, vaultRoots: true)
    #expect(result.status == .complete, "initiator new=\(newDeviceInitiates): \(result.message ?? "nil")")
    #expect(vaultIdOnDisk(fresh) == "vault_zzzzzzzzzzzz", "the new device adopts the established vault id")
    #expect(vaultIdOnDisk(established) == "vault_zzzzzzzzzzzz", "the established device keeps its id")
    #expect(fresh.repo.fileContents("m.txt") == "M\n")
    #expect(established.repo.fileContents("n.txt") == "N\n")
    try? FileManager.default.removeItem(at: tmp)
  }
}

private final class VaultJoinLog: Sendable {
  private let entries = Mutex<[String]>([])
  /// `<device>:<outcome>`, and `:<id before>><id taken>` when it adopted an id.
  func record(_ deviceId: String, _ outcome: VaultJoinOutcome, _ adoption: VaultIdAdoption?) {
    let adopted = adoption.map { ":\($0.previousVaultId ?? "-")>\($0.vaultId)" } ?? ""
    entries.withLock { $0.append("\(deviceId):\(outcome.rawValue)\(adopted)") }
  }
  var all: [String] { entries.withLock { $0 } }
}

/// J4-1 (decision D1): a never-synced device that already holds its own objects never merges
/// an unrelated vault by itself, whichever side initiates. Its user is asked (vault_join
/// needs_consent); after Join the two vaults merge into the established one.
@Test func lanTwoUnrelatedNonEmptyVaultsNeverMergeWithoutConsent() async throws {
  for newDeviceInitiates in [true, false] {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidconsent-\(UUID().uuidString)")
    let established = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("m"), repoId: "vault", deviceId: "M"), id: "M")
    let other = ownVault("n", under: tmp, deviceId: "N")
    markSynced(established)
    stampVault(established, "vault_zzzzzzzzzzzz")
    stampVault(other, "vault_aaaaaaaaaaaa")
    established.repo.writeFile("note/note_m.md", "M\n")
    other.repo.writeFile("note/note_n.md", "N\n")
    let log = VaultJoinLog()
    let refused = newDeviceInitiates
      ? try await runLanSync(active: other, passive: established, tmp: tmp, vaultRoots: true, onVaultJoin: log.record)
      : try await runLanSync(active: established, passive: other, tmp: tmp, vaultRoots: true, onVaultJoin: log.record)
    #expect(refused.status == .error, "initiator new=\(newDeviceInitiates)")
    #expect(log.all == ["N:needs_consent"], "only the device that would give up its vault asks: \(log.all)")
    if !newDeviceInitiates { #expect(refused.message?.contains("choose Join on N") == true, "\(refused.message ?? "nil")") }
    #expect(vaultIdOnDisk(other) == "vault_aaaaaaaaaaaa")
    #expect(other.repo.fileContents("note/note_m.md") == nil)
    #expect(established.repo.fileContents("note/note_n.md") == nil)

    // The user chose Join on N.
    let joined = newDeviceInitiates
      ? try await runLanSync(active: other, passive: established, tmp: tmp, vaultRoots: true, joinConsent: (true, false), onVaultJoin: log.record)
      : try await runLanSync(active: established, passive: other, tmp: tmp, vaultRoots: true, joinConsent: (false, true), onVaultJoin: log.record)
    #expect(joined.status == .complete, "initiator new=\(newDeviceInitiates): \(joined.message ?? "nil")")
    // The joined event names the id N had and the one it took, so the app-settings owner moves
    // N's device-local per-vault settings to it (src/domain/vaultIdAdoption.ts).
    #expect(log.all.last == "N:joined:vault_aaaaaaaaaaaa>vault_zzzzzzzzzzzz")
    // The durable copy, for an app that never runs that event: carried and removed at the next open.
    #expect(VaultIdentity.recordedAdoptions(vaultRoot: other.repo.repoPath)?.adoptions
      == [VaultIdAdoption(previousVaultId: "vault_aaaaaaaaaaaa", vaultId: "vault_zzzzzzzzzzzz")])
    #expect(vaultIdOnDisk(other) == "vault_zzzzzzzzzzzz")
    #expect(other.repo.fileContents("note/note_m.md") == "M\n")
    #expect(established.repo.fileContents("note/note_n.md") == "N\n")
    try? FileManager.default.removeItem(at: tmp)
  }
}

/// The owner's flow (36b): install on device A and use the vault, then install on B and pair (B enters
/// A's code). Each created its own vault and neither has synced. B joins A's vault whichever vault
/// id is smaller, and the first sync completes. With `restart`, both apps restart between pairing
/// and that sync: the pairing roles were kept in each vault (`VaultPairingRoles`), so the join
/// still goes B → A.
@Test(arguments: [false, true])
func lanPairedNewDeviceJoinsThePairedVaultOnItsFirstSync(restart: Bool) async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("pair-join-\(UUID().uuidString)")
  let owner = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let joiner = ownVault("b", under: tmp, deviceId: "B")
  stampVault(owner, "vault_zzzzzzzzzzzz")
  stampVault(joiner, "vault_aaaaaaaaaaaa") // smaller: the id tie-break alone would move A into B's vault
  owner.repo.writeFile("note/note_a.md", "used on A\n")
  if restart {
    notePairingBeforeRestart(joiner, with: owner, as: .joining, tmp: tmp)
    notePairingBeforeRestart(owner, with: joiner, as: .hosting, tmp: tmp)
  }
  let result = try await runLanSync(active: joiner, passive: owner, tmp: tmp, vaultRoots: true, pairing: restart ? (nil, nil) : (.joining, .hosting))
  #expect(result.status == .complete, "\(result.message ?? "nil")")
  #expect(vaultIdOnDisk(joiner) == "vault_zzzzzzzzzzzz", "B joins A's vault")
  #expect(vaultIdOnDisk(owner) == "vault_zzzzzzzzzzzz")
  #expect(joiner.repo.fileContents("note/note_a.md") == "used on A\n")
  try? FileManager.default.removeItem(at: tmp)
}

/// The pairing as an app that then quits notes it: only the vault keeps it (`VaultPairingRoles`).
private func notePairingBeforeRestart(_ peer: ConvergencePeer, with other: ConvergencePeer, as role: VaultJoinRole, tmp: URL) {
  let transport = LanTcpSyncTransport(
    bundleDirectory: tmp.appendingPathComponent("\(peer.id)-paired"), nonceStore: lanTestNonceStore(),
    localRepoId: "vault", vaultRoot: peer.repo.repoPath, localDeviceId: peer.id, writeLock: NoopRepoWriteLock()
  )
  transport.notePairing(other.id, as: role)
  transport.stop()
}

/// Two devices that BOTH stamped before their first sync converge on one id by
/// a deterministic tie-break (lexicographically smaller vaultId wins).
@Test func lanBothFreshDevicesTieBreakToSmallerVaultId() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidtie-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ownVault("b", under: tmp, deviceId: "B")
  stampVault(a, "vault_yyyyyyyyyyyy")
  stampVault(b, "vault_bbbbbbbbbbbb")
  a.repo.writeFile("a.txt", "A\n")
  let result = try await runLanSync(active: a, passive: b, tmp: tmp, vaultRoots: true)
  #expect(result.status == .complete, "\(result.message ?? "nil")")
  #expect(vaultIdOnDisk(a) == "vault_bbbbbbbbbbbb")
  #expect(vaultIdOnDisk(b) == "vault_bbbbbbbbbbbb")
  #expect(b.repo.fileContents("a.txt") == "A\n")
  try? FileManager.default.removeItem(at: tmp)
}

/// Two ESTABLISHED devices (both merged peers before) with different ids are
/// genuinely different vaults: still refused, nothing adopted.
@Test func lanEstablishedDevicesWithDifferentVaultIdsStillRefuse() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("videst-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  markSynced(a); markSynced(b)
  stampVault(a, "vault_yyyyyyyyyyyy")
  stampVault(b, "vault_bbbbbbbbbbbb")
  a.repo.writeFile("a.txt", "A\n")
  let result = try await runLanSync(active: a, passive: b, tmp: tmp, vaultRoots: true)
  #expect(result.status == .error)
  #expect(result.message?.contains("vault does not match") == true, "\(result.message ?? "nil")")
  #expect(vaultIdOnDisk(a) == "vault_yyyyyyyyyyyy")
  #expect(vaultIdOnDisk(b) == "vault_bbbbbbbbbbbb")
  #expect(b.repo.fileContents("a.txt") == nil)
  try? FileManager.default.removeItem(at: tmp)
}

/// A peer with no vault id is refused, whichever side lacks it. There is no
/// unstamped-peer allowance: sync does not proceed, and nothing is copied.
@Test func lanSyncRefusesWhenEitherSideLacksVaultId() async throws {
  let sides: [(label: String, active: String?, passive: String?)] = [
    ("active", "vault_aaaaaaaaaaaa", nil),
    ("passive", nil, "vault_bbbbbbbbbbbb"),
  ]
  for side in sides {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidnone-\(side.label)-\(UUID().uuidString)")
    let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
    let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
    a.repo.writeFile("a.txt", "A\n")
    let result = try await runLanSync(active: a, passive: b, tmp: tmp, activeVaultId: side.active, passiveVaultId: side.passive)
    #expect(result.status == .error, "\(side.label)")
    #expect(result.message?.contains("vault id") == true, "\(side.label): \(result.message ?? "nil")")
    #expect(b.repo.fileContents("a.txt") == nil, "\(side.label)")
    try? FileManager.default.removeItem(at: tmp)
  }
}

/// Matching vaultIds sync exactly as before the gate existed.
@Test func lanSyncAllowsWhenVaultIdsMatch() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("vidmatch-\(UUID().uuidString)")
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  a.repo.writeFile("a.txt", "A\n")
  let result = try await runLanSync(active: a, passive: b, tmp: tmp,
                                    activeVaultId: "vault_cccccccccccc", passiveVaultId: "vault_cccccccccccc")
  #expect(result.status == .complete)
  #expect(b.repo.fileContents("a.txt") == "A\n")
  try? FileManager.default.removeItem(at: tmp)
}

/// SY5: a sync over the bundle size cap goes as commit ranges that each fit, in both
/// directions: the active device's push is split, and the passive device serves the pull in
/// ranges that the active device asks for one after another. Production stack only (the git-CLI
/// double bundles its whole branch, never a range).
@Test func lanSyncOverTheBundleCapSendsAndReceivesCommitRanges() async throws {
  let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("ranges-\(UUID().uuidString)")
  defer { try? FileManager.default.removeItem(at: tmp) }
  let a = ConvergencePeer(repo: .initialized(at: tmp.appendingPathComponent("a"), repoId: "vault", deviceId: "A"), id: "A")
  let b = ConvergencePeer(repo: a.repo.clone(to: tmp.appendingPathComponent("b"), deviceId: "B"), id: "B")
  // Five commits a side of ~5 KB of incompressible text: ~25 KB a side against a 10 KB cap.
  func noise() -> String { Data((0 ..< 4_000).map { _ in UInt8.random(in: 0 ... 255) }).base64EncodedString() + "\n" }
  var expected: [String: String] = [:]
  for (peer, name) in [(a, "a"), (b, "b")] {
    for index in 0 ..< 5 {
      let file = "\(name)\(index).txt"
      let text = noise()
      peer.repo.writeFile(file, text)
      expected[file] = text
      try await peer.repo.commitLocalChanges(deviceId: peer.id)
    }
  }
  var faults = LanSyncFaults()
  faults.configuration = LanTcpSyncTransport.Configuration(maxBundleBytes: 10 * 1024, waitClock: .eventsOnly())

  let result = try await runLanSync(active: a, passive: b, tmp: tmp, faults: faults)

  #expect(result.status == .complete, "\(result.message ?? "")")
  for (file, text) in expected {
    #expect(a.repo.fileContents(file) == text, "A has \(file)")
    #expect(b.repo.fileContents(file) == text, "B has \(file)")
  }
}
}

private final class UnpairBox: Sendable {
  private let value = Mutex<String?>(nil)
  func set(_ v: String) { value.withLock { $0 = v } }
  func get() -> String? { value.withLock { $0 } }
}
