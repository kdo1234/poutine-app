import Foundation
@testable import PoutineGitCore
import PoutineSyncCore
import XCTest

// Swift half of shared/contracts/agent-run-hold/cases.json; the TS side
// asserts the same cases (electron/agentRunHold.test.ts). While a sandboxed
// agent run holds files, no sync may commit or merge the working tree.

private let contractURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineGitCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineGitCore
  .deletingLastPathComponent() // swift
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/agent-run-hold/cases.json")

private struct HoldContract: Decodable {
  struct Case: Decodable {
    var name: String
    var now: String
    var fileText: String
    var held: Bool
  }

  var relativePath: String
  var cases: [Case]
}

final class AgentRunHoldTests: XCTestCase {
  private let identity = GitCommitIdentity(name: "Test", email: "test@poutine.app")
  private let driver = BundledLibGit2RepositoryDriver()

  private func contract() throws -> HoldContract {
    try JSONDecoder().decode(HoldContract.self, from: Data(contentsOf: contractURL))
  }

  private func date(_ iso: String) throws -> Date {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return try XCTUnwrap(formatter.date(from: iso))
  }

  func testSharedContractCases() throws {
    let contract = try contract()
    XCTAssertEqual(AgentRunHold.relativePath, contract.relativePath)
    for testCase in contract.cases {
      XCTAssertEqual(AgentRunHold.isActive(data: Data(testCase.fileText.utf8), now: try date(testCase.now)), testCase.held, testCase.name)
    }
  }

  private func makeRepoWithDirtyAgentFile() async throws -> (URL, LibGit2VaultRepository) {
    let repoPath = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-agent-hold-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: repoPath, withIntermediateDirectories: true)
    try await driver.ensureRepository(at: repoPath, mainBranch: "main", deviceBranch: "main")
    try "# seed".write(to: repoPath.appendingPathComponent("seed.md"), atomically: true, encoding: .utf8)
    try await driver.stageAllVaultFiles(repoPath: repoPath, excluding: [])
    _ = try await driver.commit(repoPath: repoPath, message: "seed", identity: identity, branch: "main")
    try "written by the agent".write(to: repoPath.appendingPathComponent("agent.md"), atomically: true, encoding: .utf8)
    let repo = LibGit2VaultRepository(repoPath: repoPath, repoId: "repo", deviceId: "dev", driver: driver)
    return (repoPath, repo)
  }

  private func writeHold(_ repoPath: URL, expiresIn seconds: TimeInterval) throws {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let text = "{\"version\":1,\"runs\":[{\"runId\":\"agentrun_x\",\"expiresAt\":\"\(formatter.string(from: Date().addingTimeInterval(seconds)))\"}]}"
    try text.write(to: repoPath.appendingPathComponent(AgentRunHold.relativePath), atomically: true, encoding: .utf8)
  }

  func testNoCommitWhileARestoreHasNotSettled() async throws {
    let (repoPath, repo) = try await makeRepoWithDirtyAgentFile()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try "{}".write(to: repoPath.appendingPathComponent(InPlaceGitRestore.checkoutMarkerName), atomically: true, encoding: .utf8)
    let headBefore = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]

    do {
      try await repo.commitLocalChanges(deviceId: "dev")
      XCTFail("commitLocalChanges must refuse while a restore's marker is in the vault")
    } catch let error as LibGit2RepositoryError {
      XCTAssertEqual(error, .restoreUnsettled)
    }
    let headAfter = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]
    XCTAssertEqual(headAfter, headBefore)
  }

  func testSyncCommitDefersWhileAnAgentRunHoldsFiles() async throws {
    let (repoPath, repo) = try await makeRepoWithDirtyAgentFile()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try writeHold(repoPath, expiresIn: 600)
    let headBefore = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]

    do {
      try await repo.commitLocalChanges(deviceId: "dev")
      XCTFail("commitLocalChanges must refuse while an agent run holds the vault")
    } catch let error as LibGit2RepositoryError {
      XCTAssertEqual(error, .agentRunInProgress)
    }
    do {
      _ = try await repo.mergeImportedDeviceBranch("refs-that-do-not-matter", from: PairedDevice(id: "peer", name: "Peer"))
      XCTFail("a merge must refuse while an agent run holds the vault")
    } catch let error as LibGit2RepositoryError {
      XCTAssertEqual(error, .agentRunInProgress)
    }

    let headAfter = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]
    XCTAssertEqual(headBefore, headAfter, "no sync commit may contain the run's files")
    let hasChanges = try await driver.hasWorkingTreeChanges(repoPath: repoPath)
    XCTAssertTrue(hasChanges, "the agent's file stays on disk for the run's own commit")
  }

  func testAnExpiredHoldNoLongerBlocksSync() async throws {
    let (repoPath, repo) = try await makeRepoWithDirtyAgentFile()
    defer { try? FileManager.default.removeItem(at: repoPath) }
    try writeHold(repoPath, expiresIn: -1)
    let headBefore = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]
    try await repo.commitLocalChanges(deviceId: "dev")
    let headAfter = try await driver.refs(repoPath: repoPath, names: ["main"])["main"]
    XCTAssertNotEqual(headBefore, headAfter)
  }
}
