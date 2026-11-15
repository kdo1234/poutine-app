import Foundation
import PoutineSyncCore
import Testing

// RULE-1: the sidecar paths Swift writes are the ones shared/contracts/sync-sidecars/paths.json
// names, the file electron/pendingMergeHold.ts imports.
private struct SidecarPaths: Decodable {
  var pendingCheckout: String
  var pendingMergeFiles: String
  var conflictInbox: String
  var vaultIdAdoptions: String
}

@Test func syncSidecarPathsAreTheSharedContracts() throws {
  let shared = try JSONDecoder().decode(SidecarPaths.self, from: Data(contentsOf: repoFile("shared/contracts/sync-sidecars/paths.json")))
  #expect(SyncSidecarPaths.pendingCheckout == shared.pendingCheckout)
  #expect(SyncSidecarPaths.pendingMergeFiles == shared.pendingMergeFiles)
  #expect(SyncSidecarPaths.conflictInbox == shared.conflictInbox)
  #expect(SyncSidecarPaths.vaultIdAdoptions == shared.vaultIdAdoptions)
}
