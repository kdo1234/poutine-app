import Foundation
import Testing
@testable import PoutineMobileCore

// Wave 7: native quick captures (Action button, Controls, widget, Share, intents,
// Watch handoff) were written into the vault but never committed nor indexed.
// A processed capture must end like an in-app save: one commit per capture. Its files go
// through the vault's write queue, whose change events the device index takes (READ-6).

private struct Echo: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}

private actor CommitLog {
  private(set) var roots: [String] = []

  func record(_ root: URL) {
    roots.append(root.path)
  }
}

private func temporaryVault(_ label: String) -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("poutine-\(label)-\(UUID().uuidString)", isDirectory: true)
}

private func bootstrappedVault(_ root: URL) async throws -> MobileMountedVault {
  let vault = PoutineMobileRuntimeFactory.makeMountedVault(repoPath: root, repoId: "vault_capture", deviceId: "iphone_capture", deviceName: "iPhone")
  _ = try await vault.bootstrapper.bootstrapIfNeeded(repoId: "vault_capture", deviceId: "iphone_capture")
  return vault
}

@Test func aProcessedCaptureIsCommittedOnce() async throws {
  PoutineMobileJSRuntime.install()
  let root = temporaryVault("capture-commit")
  defer { try? FileManager.default.removeItem(at: root) }
  let outboxDirectory = temporaryVault("capture-outbox")
  defer { try? FileManager.default.removeItem(at: outboxDirectory) }
  let vault = try await bootstrappedVault(root)
  let driver = BundledLibGit2RepositoryDriver()
  let commitsBefore = try await driver.commitLog(repoPath: root, maxCount: 100).count
  let outbox = CaptureOutbox(directory: outboxDirectory)
  let processor = CaptureProcessor(
    outbox: outbox,
    transcriber: Echo(),
    vault: { CaptureDirectoryVaultWriter(root: root) },
    publisher: CaptureVaultCommitPublisher(commit: { _ in try await vault.repository.commitLocalChanges(deviceId: "iphone_capture") })
  )
  try outbox.add(CaptureItem(id: "cap-action", createdAt: Date(timeIntervalSince1970: 10), source: "action_button", text: "Buy stamps. The post office closes at five."))
  try outbox.add(CaptureItem(id: "cap-watch", createdAt: Date(timeIntervalSince1970: 20), source: "watch", text: "Call the plumber"))

  let report = await processor.processOutstanding()

  #expect(report.saved == ["cap-action", "cap-watch"])
  #expect(report.published == ["cap-action", "cap-watch"])
  let commits = try await driver.commitLog(repoPath: root, maxCount: 100)
  #expect(commits.count == commitsBefore + 2, "one commit per capture")
  #expect(try await !driver.hasWorkingTreeChanges(repoPath: root), "every capture file is committed")

  // Processing again (next launch, foreground) commits nothing.
  let again = await processor.processOutstanding()
  #expect(again.published.isEmpty)
  #expect(try await driver.commitLog(repoPath: root, maxCount: 100).count == commitsBefore + 2)
}

@Test func aFailedCommitIsRetried() async throws {
  PoutineMobileJSRuntime.install()
  let root = temporaryVault("capture-commit-retry")
  defer { try? FileManager.default.removeItem(at: root) }
  let outboxDirectory = temporaryVault("capture-outbox-retry")
  defer { try? FileManager.default.removeItem(at: outboxDirectory) }
  let vault = try await bootstrappedVault(root)
  let driver = BundledLibGit2RepositoryDriver()
  let commitsBefore = try await driver.commitLog(repoPath: root, maxCount: 100).count
  let outbox = CaptureOutbox(directory: outboxDirectory)
  func processor(commitFails: Bool) -> CaptureProcessor {
    CaptureProcessor(
      outbox: outbox,
      transcriber: Echo(),
      vault: { CaptureDirectoryVaultWriter(root: root) },
      publisher: CaptureVaultCommitPublisher(commit: { _ in
        if commitFails { throw LibGit2RepositoryError.agentRunInProgress }
        try await vault.repository.commitLocalChanges(deviceId: "iphone_capture")
      })
    )
  }
  try outbox.add(CaptureItem(id: "cap-share", source: "share", target: .source, url: "https://example.com/article", title: "Article"))

  let first = await processor(commitFails: true).processOutstanding()
  #expect(first.saved == ["cap-share"])
  #expect(first.publishFailed.keys.contains("cap-share"))
  #expect(try await driver.commitLog(repoPath: root, maxCount: 100).count == commitsBefore)

  let retry = await processor(commitFails: false).processOutstanding()
  #expect(retry.published == ["cap-share"])
  #expect(try await driver.commitLog(repoPath: root, maxCount: 100).count == commitsBefore + 1)
}

@Test func aCaptureSavedBeforeTheAppContainerMovedIsPublishedToTheVaultWhereItIsNow() async throws {
  PoutineMobileJSRuntime.install()
  // iOS gives the app a new data container on reinstall: the capture's stored root
  // `…/<old>/Documents/PoutineVault` no longer exists, the vault now lives under the new one.
  let containers = temporaryVault("containers")
  defer { try? FileManager.default.removeItem(at: containers) }
  let documents = containers.appendingPathComponent("NEW-CONTAINER/Documents", isDirectory: true)
  let root = documents.appendingPathComponent("PoutineVault", isDirectory: true)
  let vault = try await bootstrappedVault(root)
  let staleRoot = containers.appendingPathComponent("OLD-CONTAINER/Documents/PoutineVault").path
  #expect(CaptureVaultRootLocator.currentRoot(savedRoot: staleRoot, documentsDirectory: documents)?.path == root.path)
  #expect(CaptureVaultRootLocator.currentRoot(savedRoot: root.path, documentsDirectory: documents)?.path == root.path)
  #expect(CaptureVaultRootLocator.currentRoot(savedRoot: containers.appendingPathComponent("OLD-CONTAINER/Documents/Gone").path, documentsDirectory: documents) == nil)
  #expect(CaptureVaultRootLocator.currentRoot(savedRoot: "/elsewhere/Vault", documentsDirectory: documents) == nil)

  let committed = CommitLog()
  let publisher = CaptureVaultCommitPublisher(
    commit: { root in
      await committed.record(root)
      try await vault.repository.commitLocalChanges(deviceId: "iphone_capture")
    },
    resolveRoot: { CaptureVaultRootLocator.currentRoot(savedRoot: $0, documentsDirectory: documents) }
  )
  try await publisher.publish(CaptureVaultPublication(captureId: "cap-old", vaultRoot: staleRoot))
  #expect(await committed.roots == [root.path])
  #expect(!FileManager.default.fileExists(atPath: containers.appendingPathComponent("OLD-CONTAINER").path), "nothing is written under the old container")

  await #expect(throws: CaptureVaultPublishError.self) {
    try await publisher.publish(CaptureVaultPublication(captureId: "cap-gone", vaultRoot: "/elsewhere/Vault"))
  }
}
