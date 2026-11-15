import Foundation
import PoutineSyncTestSupport
import Testing
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// L2417: the rerun of a sync the peer refused waits for the peer's signed `SYNC_ENDED`, over a
/// real LAN session, not for a quiet interval.
private struct StubHeads: SyncHeadProvider {
  func readLocalRefs() async throws -> SyncHeadSummary { SyncHeadSummary(repoId: "vault", deviceId: "mac", heads: [:], vaultId: "vault-1") }
}

@Suite(.serialized) struct LanSyncEndedTests {
  init() { installVaultIdentityRuntimeForTests() }

  let mac = LanTestIdentity(id: "mac")
  let phone = LanTestIdentity(id: "phone")

  private func transport(
    _ local: LanTestIdentity, trusts peer: LanTestIdentity, tmp: URL, vaultRoot: URL? = nil, vaultId: String? = nil,
    passive: SyncPassiveBundleHandler? = nil, headProvider: SyncHeadProvider? = nil
  ) -> LanTcpSyncTransport {
    LanTcpSyncTransport(
      configuration: .init(requestTimeoutSeconds: 4, waitClock: .eventsOnly()),
      bundleDirectory: tmp.appendingPathComponent("\(local.id)-in"),
      nonceStore: lanTestNonceStore(),
      localRepoId: "vault", localVaultId: vaultId, vaultRoot: vaultRoot, localDeviceId: local.id,
      headProvider: headProvider,
      pairedPeerProvider: { $0 == peer.id ? peer.paired : nil },
      writeLock: NoopRepoWriteLock(),
      passiveBundleHandler: passive,
      sessionSecurity: local.sessionSecurity(trusting: [peer]),
      signingPrivateKeyProvider: { local.signing },
      keyAgreementPrivateKeyProvider: { local.agreement }
    )
  }

  /// The mac's sync with the phone was refused and waits; the phone, idle, sends its notice. The
  /// mac's wait ends on it, however long the phone's merge ran before.
  @Test func aSignedNoticeFromThePeerEndsTheWait() async throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("sync-ended-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let macSide = transport(mac, trusts: phone, tmp: tmp)
    let phoneSide = transport(phone, trusts: mac, tmp: tmp)
    let macPort = try await macSide.startListener()
    defer { macSide.stop(); phoneSide.stop() }
    phoneSide.setEndpoint(host: "127.0.0.1", port: macPort, for: mac.id)

    macSide.ownSyncStarted(with: phone.paired)
    macSide.ownSyncEnded(with: phone.paired)
    try await Task.sleep(nanoseconds: 1_500_000_000) // a merge longer than the old quiet interval
    try await phoneSide.sendSyncEnded(.init(peer: mac.paired, refusals: 1))
    try await macSide.waitForPeerSyncToEnd(phone.paired)
  }

  private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var raised = false
    var isRaised: Bool { lock.withLock { raised } }
    func raise() { lock.withLock { raised = true } }
  }

  /// The phone pushes a bundle to the mac, which refuses it as busy (a transient result), and the
  /// phone then waits for the mac's notice. With `otherProcessHoldsLock` a live process other than
  /// the mac's holds the mac's vault lock when the refusal happens.
  private func refusedPush(otherProcessHoldsLock: Bool) async throws -> (ended: Flag, waiter: Task<Void, Error>, lockFile: URL, cleanup: () -> Void) {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("sync-ended-\(UUID().uuidString)")
    let vault = tmp.appendingPathComponent("vault")
    let lockDir = vault.appendingPathComponent(".poutine/sync")
    try FileManager.default.createDirectory(at: lockDir, withIntermediateDirectories: true)
    if otherProcessHoldsLock {
      // Another process of this device (pid 1 is always alive) holds the vault lock.
      let lock = SyncLockRecord(deviceId: "mac-helper", token: "other-process")
      var record = lock
      record.processId = 1
      record.processStart = SyncLockRecord.processStartSeconds(1)
      let encoder = JSONEncoder()
      encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
      try encoder.encode(record).write(to: lockDir.appendingPathComponent("lock.json"))
    }
    try VaultIdentity.stamp(vaultRoot: vault, vaultId: "vault-1")
    let busy = SyncResult(status: .error, message: "Another sync is already running", errorClass: .transient)
    let macSide = transport(mac, trusts: phone, tmp: tmp, vaultRoot: vault, passive: { _, _, _ in busy }, headProvider: StubHeads())
    let phoneSide = transport(phone, trusts: mac, tmp: tmp, vaultId: "vault-1")
    let macPort = try await macSide.startListener()
    phoneSide.setEndpoint(host: "127.0.0.1", port: macPort, for: mac.id)
    // The mac dials the phone back with its notice, as two devices on one network do.
    macSide.setEndpoint(host: "127.0.0.1", port: try await phoneSide.startListener(), for: phone.id)
    let bundle = tmp.appendingPathComponent("push.bundle")
    try Data("bundle".utf8).write(to: bundle)
    phoneSide.ownSyncStarted(with: mac.paired)
    _ = try await phoneSide.exchangeHeads(SyncHeadSummary(repoId: "vault", deviceId: phone.id, heads: [:], vaultId: "vault-1"), with: mac.paired)
    do {
      try await phoneSide.sendBundle(bundle, plan: SyncBundlePlan(branch: "main", headCommit: "h1", commits: ["h1"]), to: mac.paired)
      Issue.record("the busy push was accepted")
    } catch SyncProtocolError.remoteSyncTransient {}
    let ended = Flag()
    let waiter = Task { try await phoneSide.waitForPeerSyncToEnd(mac.paired); ended.raise() }
    return (ended, waiter, lockDir.appendingPathComponent("lock.json"), { macSide.stop(); phoneSide.stop(); try? FileManager.default.removeItem(at: tmp) })
  }

  /// A refusal on a live passive session: the mac's busy result owes the phone a notice, which
  /// arrives at once and ends the phone's wait, so its rerun starts (L2417).
  @Test func aBusyRefusalOnALivePassiveSessionEndsThePeersWait() async throws {
    let run = try await refusedPush(otherProcessHoldsLock: false)
    defer { run.cleanup() }
    // The wait ends on the notice, or throws `peerSyncEndTimedOut` at its own bound: no test deadline.
    try await run.waiter.value
    #expect(run.ended.isRaised)
  }

  /// The busy lock is another process's: the notice waits for its release instead of going out
  /// while the peer's rerun would meet the same busy lock, and the release sends it (L2417).
  @Test func aRefusalForAnotherProcessesLockSendsTheNoticeOnItsRelease() async throws {
    let run = try await refusedPush(otherProcessHoldsLock: true)
    defer { run.cleanup() }
    #expect(await waitUntil(1) { run.ended.isRaised } == false, "the notice went out while the other process still held the lock")
    try FileManager.default.removeItem(at: run.lockFile)
    try await run.waiter.value
    #expect(run.ended.isRaised, "the release of the other process's lock did not send the notice")
  }
}
