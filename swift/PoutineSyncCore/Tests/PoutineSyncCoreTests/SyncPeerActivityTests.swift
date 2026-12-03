import Foundation
import PoutineSyncTestSupport
#if canImport(Network)
@testable import PoutineLanApple
#endif
import Testing
@testable import PoutineSyncCore

/// L2417: the end signal a rerun waits for: the peer's signed `SYNC_ENDED`, never a quiet interval,
/// and never longer than the bound.
@Suite struct SyncPeerActivitySuite {
  /// SYNC-CROSS: the device ids order two crossed syncs, the same way round for both devices.
  @Test(arguments: [
    (own: false, local: "a", peer: "z", expected: SyncPeerActivity.Crossing.none),
    (own: false, local: "z", peer: "a", expected: SyncPeerActivity.Crossing.none),
    (own: true, local: "a", peer: "z", expected: SyncPeerActivity.Crossing.peerYields),
    (own: true, local: "z", peer: "a", expected: SyncPeerActivity.Crossing.waitsForOwnSync),
  ])
  func crossingFollowsTheDeviceIds(own: Bool, local: String, peer: String, expected: SyncPeerActivity.Crossing) {
    var activity = SyncPeerActivity()
    if own { activity.beginOwnSync(peer) }
    #expect(activity.crossing(with: peer, localDeviceId: local) == expected)
    #expect(activity.endOwnSync(peer) == (expected == .peerYields))
    #expect(!activity.hasOwnSync(peer))
  }

  @Test func anOwnSyncWithAnotherPeerIsNoCrossing() {
    var activity = SyncPeerActivity()
    activity.beginOwnSync("other")
    #expect(activity.crossing(with: "z", localDeviceId: "a") == .none)
  }

  /// L2417: a merge on the peer that outlasts the old 1 s / 2 s quiet interval, with no frame of
  /// its on this device meanwhile, does not end the wait. Only its notice does.
  @Test func aSlowMergeNeverEndsTheWaitBeforeTheNotice() {
    var activity = SyncPeerActivity()
    activity.beginOwnSync("mac")
    #expect(!activity.hasEnded("mac"))
    #expect(!activity.hasEnded("mac")) // however long the merge runs, nothing but a notice changes this
    activity.recordEnded("mac")
    #expect(activity.hasEnded("mac"))
    #expect(!activity.hasEnded("ipad"))
  }

  /// The notice may arrive while the first attempt still runs; one from before it started
  /// belongs to an earlier sync.
  @Test func onlyANoticeSinceTheOwnSyncStartedEndsTheWait() {
    var activity = SyncPeerActivity()
    activity.recordEnded("mac")
    activity.beginOwnSync("mac")
    #expect(!activity.hasEnded("mac"))
    activity.recordEnded("mac")
    _ = activity.endOwnSync("mac")
    #expect(activity.hasEnded("mac"))
  }

  @Test func noticesAreOwedOncePerPeerAndOnlyOnceNothingRuns() {
    var activity = SyncPeerActivity()
    let mac = PairedDevice(id: "mac", name: "Mac")
    let ipad = PairedDevice(id: "ipad", name: "iPad")
    activity.beginOwnSync("ipad")
    activity.owe(mac)
    activity.owe(mac)
    activity.owe(ipad)
    #expect(activity.takeDue().isEmpty)
    _ = activity.endOwnSync("ipad")
    activity.beginPassiveApply()
    #expect(activity.takeDue().isEmpty)
    activity.endPassiveApply()
    #expect(activity.takeDue() == [.init(peer: ipad, refusals: 1), .init(peer: mac, refusals: 2)])
    #expect(activity.takeDue().isEmpty)
    activity.owe(mac)
    #expect(activity.takeDue() == [.init(peer: mac, refusals: 1)])
  }

  @Test func aNoticeOwedForAnotherProcessesLockWaitsForItsRelease() {
    var activity = SyncPeerActivity()
    let mac = PairedDevice(id: "mac", name: "Mac")
    activity.owe(mac)
    activity.otherProcessHoldsLock()
    #expect(activity.takeDue().isEmpty)
    activity.otherProcessReleased()
    #expect(activity.takeDue() == [.init(peer: mac, refusals: 1)])
  }

  @Test func theWaitEndsWhenThePeersSyncEndsOrFailsTypedAtTheBound() async throws {
    var calls = 0
    try await SyncPeerActivity.waitForEnd(maxWait: 5) {
      calls += 1
      return calls == 3
    }
    #expect(calls == 3)
    let started = Date()
    await #expect(throws: SyncProtocolError.peerSyncEndTimedOut) {
      try await SyncPeerActivity.waitForEnd(maxWait: 0.2) { false }
    }
    #expect(Date().timeIntervalSince(started) >= 0.2)
  }
}
