import Foundation
import os
import PoutineGitCore
import PoutineSyncCore
import Testing
@testable import PoutineBluetoothSyncHelperCore

/// Remote relay progress must be distinguishable from LAN events on the shared
/// helper event stream (sync-git #14): every relay-originated event carries
/// `direction: "remote"` so the renderer keeps it out of LAN UI state.
struct RemoteRelayEventMappingTests {
  @Test func relayStatusEventsAreTaggedRemote() {
    let captured = OSAllocatedUnfairLock(initialState: [SyncHelperEvent]())
    MacRemoteGitSyncService.map(.status(.sending, message: "Pushing device branch to the remote.")) { event in
      captured.withLock { $0.append(event) }
    }
    let events = captured.withLock { $0 }
    #expect(events.count == 1)
    #expect(events.first?.kind == .progress)
    #expect(events.first?.direction == "remote")
  }

  @Test func relayPeerMergesAreTaggedRemote() {
    let captured = OSAllocatedUnfairLock(initialState: [SyncHelperEvent]())
    let result = SyncResult(status: .complete, message: nil)
    MacRemoteGitSyncService.map(.peerSynced(deviceId: "peer", result: result, changedPaths: nil)) { event in
      captured.withLock { $0.append(event) }
    }
    let events = captured.withLock { $0 }
    #expect(events.first?.kind == .syncComplete)
    #expect(events.first?.direction == "remote")
  }
}
