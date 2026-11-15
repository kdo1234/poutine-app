import Foundation
import PoutineSyncTestSupport
@testable import PoutineLanApple
@testable import PoutineSyncCore

protocol LanTestPeer: LanTestKeys {
  var repo: LanTestRepo { get }
}

func makePassiveLanTransport(_ peer: some LanTestPeer, otherId: String, otherPaired: PairedDevice, tmp: URL,
                             sessionSecurity: LanTcpSyncTransport.SessionSecurity? = nil,
                             waitClock: LanWaitClock = .wall) -> LanTcpSyncTransport {
  let repo = peer.repo
  let signing = peer.signing
  let agreement = peer.agreement
  let peerId = peer.id
  return LanTcpSyncTransport(
    configuration: .init(waitClock: waitClock),
    bundleDirectory: tmp.appendingPathComponent("\(peerId)-in"),
    nonceStore: lanTestNonceStore(),
    localRepoId: "vault", localDeviceId: peerId,
    headProvider: repo, bundleProvider: repo,
    pairedPeerProvider: { id in id == otherId ? otherPaired : nil },
    passiveLocalChangePreflight: { try await repo.commitLocalChanges(deviceId: peerId) },
    writeLock: NoopRepoWriteLock(),
    passiveBundleHandler: { url, manifest, device in
      let coordinator = SyncCoordinator(
        repository: repo, transport: UnavailableSyncTransport(),
        draftState: EmptyDraftState(), statusSink: SilentStatusSink(),
        state: PersistentSyncState(repoId: "vault", deviceId: peerId),
        writeSection: NoopRepoWriteLock()
      )
      return await coordinator.applyReceivedBundle(url, manifest: manifest, from: device)
    },
    sessionSecurity: sessionSecurity,
    signingPrivateKeyProvider: { signing }, keyAgreementPrivateKeyProvider: { agreement }
  )
}
