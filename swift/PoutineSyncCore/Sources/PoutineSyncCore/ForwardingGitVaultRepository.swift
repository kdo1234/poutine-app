import Foundation

/// Forwards every `GitVaultRepository` call to `base`. Subclass to change one step.
// isolation: the only stored value is the immutable `base`; an open class cannot be checked Sendable.
open class ForwardingGitVaultRepository: GitVaultRepository, @unchecked Sendable {
  public let base: any GitVaultRepository

  public init(base: any GitVaultRepository) {
    self.base = base
  }

  open var repoPath: URL { base.repoPath }

  open func commitLocalChanges(deviceId: String) async throws { try await base.commitLocalChanges(deviceId: deviceId) }
  open func readLocalRefs() async throws -> SyncHeadSummary { try await base.readLocalRefs() }
  open func commits(remoteNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    try await base.commits(remoteNeeds: branch, remoteHeads: remoteHeads)
  }

  open func historyRoots(reachableFrom head: String) async throws -> [String] {
    try await base.historyRoots(reachableFrom: head)
  }

  open func commits(localNeeds branch: String, remoteHeads: SyncHeadSummary) async throws -> SyncBundlePlan {
    try await base.commits(localNeeds: branch, remoteHeads: remoteHeads)
  }

  open func createBundle(plan: SyncBundlePlan) async throws -> URL { try await base.createBundle(plan: plan) }
  open func createBundle(plan: SyncBundlePlan, hiding: [String]) async throws -> URL { try await base.createBundle(plan: plan, hiding: hiding) }
  open func importBundle(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle {
    try await base.importBundle(bundleURL, from: device, expectedPlan: expectedPlan)
  }
  open func importUnrelatedHistory(_ bundleURL: URL, from device: PairedDevice, expectedPlan: SyncBundlePlan) async throws -> SyncImportedBundle {
    try await base.importUnrelatedHistory(bundleURL, from: device, expectedPlan: expectedPlan)
  }

  open func mergeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws -> [ConflictRecord] { try await base.mergeImportedDeviceBranch(branch, from: device) }
  open func finalizeImportedDeviceBranch(_ branch: String, from device: PairedDevice) async throws {
    try await base.finalizeImportedDeviceBranch(branch, from: device)
  }

  @discardableResult
  open func commitResolvedMerge(from remoteDeviceId: String, deviceId: String) async throws -> Bool {
    try await base.commitResolvedMerge(from: remoteDeviceId, deviceId: deviceId)
  }

  open func resetMain(to commit: String) async throws { try await base.resetMain(to: commit) }
  open func settleUnrelatedHistory(_ question: UnrelatedHistoryQuestion, decision: UnrelatedHistoryDecision) async throws {
    try await base.settleUnrelatedHistory(question, decision: decision)
  }
  open func pendingMergeHead(from remoteDeviceId: String) async throws -> String? { try await base.pendingMergeHead(from: remoteDeviceId) }
  open func holdForPendingMerge(paths: [String]) async throws { try await base.holdForPendingMerge(paths: paths) }
  open func pendingMergeWorkingTreePaths() async throws -> [SyncChangedPath] { try await base.pendingMergeWorkingTreePaths() }
  open var conflictFieldWriter: (any ConflictFieldWriting)? { base.conflictFieldWriter }
  open func persistSyncState(_ state: PersistentSyncState) async throws { try await base.persistSyncState(state) }
  open func objectExists(commit: String) async throws -> Bool { try await base.objectExists(commit: commit) }
  open func isAncestor(_ ancestor: String, of descendant: String) async throws -> Bool { try await base.isAncestor(ancestor, of: descendant) }
  open func commits(reachableFrom head: String, hiding: [String]) async throws -> [String] { try await base.commits(reachableFrom: head, hiding: hiding) }
  open func isSyncBase(_ base: String, of head: String) async throws -> Bool { try await self.base.isSyncBase(base, of: head) }
  open func changedPaths(from baseCommit: String?, to headCommit: String) async throws -> [SyncChangedPath] {
    try await base.changedPaths(from: baseCommit, to: headCommit)
  }

  open func fileData(atCommit commit: String, path: String) async throws -> Data? { try await base.fileData(atCommit: commit, path: path) }
  open func mergeBase(_ a: String, _ b: String) async throws -> String? { try await base.mergeBase(a, b) }
}
