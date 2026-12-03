import Foundation
import PoutineSyncTestSupport
@testable import PoutineGitCore
import Testing

/// `commits(repoPath:reachableFrom:hiding:)`: one revwalk of a head that hides what other
/// commits reach, the held set a sync bundle's cut is chosen from (L2381, L2382).
@Suite("Commits reachable from a head, hiding others")
struct CommitsReachableTests {
  private func git(_ args: [String], in directory: URL) throws -> String {
    let process = Process()
    let out = Pipe()
    let processProgram = testProgram("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", "-C", directory.path] + args)
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    try process.run()
    let data = out.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    #expect(process.terminationStatus == 0, "git \(args.joined(separator: " "))")
    return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// base <- a1 <- a2 and base <- b1 <- b2 merged into m.
  @Test func aWalkHidesWhatTheHiddenHeadsReach() async throws {
    let repo = FileManager.default.temporaryDirectory.appendingPathComponent("commits-reachable-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: repo) }
    try FileManager.default.createDirectory(at: repo, withIntermediateDirectories: true)
    _ = try git(["init", "-q", "-b", "main"], in: repo)
    func commit(_ name: String) throws -> String {
      try Data(name.utf8).write(to: repo.appendingPathComponent(name))
      _ = try git(["add", "-A"], in: repo)
      _ = try git(["commit", "-q", "-m", name], in: repo)
      return try git(["rev-parse", "HEAD"], in: repo)
    }
    let base = try commit("base")
    _ = try git(["checkout", "-q", "-b", "side"], in: repo)
    let b1 = try commit("b1")
    let b2 = try commit("b2")
    _ = try git(["checkout", "-q", "main"], in: repo)
    let a1 = try commit("a1")
    let a2 = try commit("a2")
    _ = try git(["merge", "-q", "--no-ff", "-m", "m", "side"], in: repo)
    let merge = try git(["rev-parse", "HEAD"], in: repo)
    let driver = BundledLibGit2RepositoryDriver()

    let all = try await driver.commits(repoPath: repo, reachableFrom: merge, hiding: [])
    #expect(Set(all) == [base, a1, a2, b1, b2, merge])
    let withoutB = try await driver.commits(repoPath: repo, reachableFrom: merge, hiding: [b2])
    #expect(Set(withoutB) == [a1, a2, merge])
    let withoutBoth = try await driver.commits(repoPath: repo, reachableFrom: merge, hiding: [b1, a2])
    #expect(Set(withoutBoth) == [b2, merge])
    #expect(try await driver.commits(repoPath: repo, reachableFrom: a2, hiding: [merge]).isEmpty)
    // A hidden commit the repository lacks is nothing to hide.
    let absent = String(repeating: "ab", count: 20)
    #expect(try await driver.commits(repoPath: repo, reachableFrom: a2, hiding: [absent, a1]) == [a2])
    #expect(try await driver.revList(repoPath: repo, from: a1, to: a2) == [a2])
  }
}
