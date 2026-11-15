import Foundation
import Testing
@testable import PoutineGitCore

/// Asserts the Swift commit message matches the SHARED golden fixtures
/// (shared/commit-message-fixtures.json) — the very same file the TypeScript test
/// (src/tests/workspaceGit.test.ts) asserts. If the macOS/desktop and iOS commit messages ever
/// drift, one of the two suites fails. This is what makes "no difference between Mac and mobile"
/// enforceable rather than a hand-maintained contract.
@Suite struct CommitMessageFormatTests {
  struct Fixture: Decodable {
    let os: String
    let deviceName: String
    let deviceId: String
    let timestamp: String
    let expected: String
  }

  static func isoFormatter() -> DateFormatter {
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.timeZone = TimeZone(identifier: "UTC")
    formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"
    return formatter
  }

  static func loadFixtures() throws -> [Fixture] {
    // shared/commit-message-fixtures.json lives at the repo root: from this test file go up
    // PoutineGitCoreTests → Tests → PoutineGitCore → swift → <repo root>.
    let repoRoot = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent()
    let url = repoRoot.appendingPathComponent("shared/commit-message-fixtures.json")
    return try JSONDecoder().decode([Fixture].self, from: Data(contentsOf: url))
  }

  @Test func matchesSharedGoldenFixtures() throws {
    let formatter = Self.isoFormatter()
    let fixtures = try Self.loadFixtures()
    #expect(!fixtures.isEmpty)
    for fixture in fixtures {
      let date = try #require(formatter.date(from: fixture.timestamp))
      let message = poutineSaveCommitMessage(osName: fixture.os, deviceName: fixture.deviceName, user: fixture.deviceId, date: date)
      #expect(message == fixture.expected, "fixture os=\(fixture.os) name=\(fixture.deviceName) id=\(fixture.deviceId)")
    }
  }
}
