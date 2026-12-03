#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif
import Foundation
import PoutineSyncTestSupport
@testable import PoutineGitCore
import Testing

// Decompression- and object-count-bomb guards on an imported sync bundle
// (BundledLibGit2RepositoryDriver.importBundle): the object count a pack declares is
// checked BEFORE it is indexed, blob sizes are read from object headers (never by
// inflating whole blobs), the tree depth and entry count are bounded, and a rejected pack
// is deleted instead of staying in the repository's object store.
@Suite("Imported pack limits")
struct PackImportLimitsTests {
  private func git(_ args: [String], in directory: URL) throws {
    let process = Process()
    let processProgram = testProgram("git", ["-c", "core.longpaths=true", "-c", "user.name=T", "-c", "user.email=t@example.test", "-C", directory.path] + args)
    process.executableURL = processProgram.url
    process.arguments = processProgram.arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    #expect(process.terminationStatus == 0, "git \(args.joined(separator: " "))")
  }

  /// A source repo whose `main` commit holds `files`, bundled; and an empty target repo.
  private func bundle(_ files: [String: String], driver: BundledLibGit2RepositoryDriver) async throws -> (root: URL, bundle: URL, target: URL) {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("pack-limits-\(UUID().uuidString)")
    let source = root.appendingPathComponent("source")
    let target = root.appendingPathComponent("target")
    try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
    try git(["init", "-q", "-b", "main"], in: source)
    for (path, text) in files {
      let url = source.appendingPathComponent(path)
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try Data(text.utf8).write(to: url)
    }
    try git(["add", "-A", "-f"], in: source)
    try git(["commit", "-q", "-m", "seed"], in: source)
    let head = try await driver.refs(repoPath: source, names: ["refs/heads/main"])["refs/heads/main"] ?? ""
    let bundleURL = root.appendingPathComponent("seed.bundle")
    try await driver.createBundle(repoPath: source, baseCommit: nil, headCommit: head, branch: "main", destination: bundleURL)
    try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
    try await driver.ensureRepository(at: target, mainBranch: "main", deviceBranch: "main")
    return (root, bundleURL, target)
  }

  /// No backwards compatibility (ERASE-LAN-2): a pack bundle in the old JSON format, intact and
  /// matching its own digest, no longer decodes; nothing is imported.
  @Test func aJSONPackBundleOfTheOldFormatIsRefused() async throws {
    let driver = BundledLibGit2RepositoryDriver()
    let fixture = try await bundle(["note/a.md": "a\n"], driver: driver)
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    let data = try Data(contentsOf: fixture.bundle)
    let headerStart = try #require(data.firstIndex(of: UInt8(ascii: "{")))
    let packStart = try #require(data.range(of: Data("PACK".utf8), in: headerStart ..< data.endIndex)?.lowerBound)
    let header = try #require(try JSONSerialization.jsonObject(with: Data(data[headerStart ..< packStart])) as? [String: Any])
    let fields = try ["format", "branch", "headCommit", "packHash"].map { try #require(header[$0] as? String) }
    let packData = Data(data[packStart...]).base64EncodedString()
    let payload = [fields[0], fields[1], "", fields[2], fields[3], packData].joined(separator: "\n")
    let digest = SHA256.hash(data: Data(payload.utf8)).map { String(format: "%02x", $0) }.joined()
    let legacy = ["format": fields[0], "branch": fields[1], "headCommit": fields[2], "packHash": fields[3], "packData": packData, "digest": digest]
    let legacyURL = fixture.root.appendingPathComponent("legacy.bundle")
    try JSONSerialization.data(withJSONObject: legacy).write(to: legacyURL)
    let error = await #expect(throws: LibGit2RepositoryError.self) {
      _ = try await driver.importBundle(legacyURL, repoPath: fixture.target, remoteDeviceId: "B", branch: "main")
    }
    #expect("\(String(describing: error))".contains("Unsupported sync bundle format"), "\(String(describing: error))")
    #expect(try await driver.refs(repoPath: fixture.target, names: ["refs/poutine/pending-remotes/B/main"]).isEmpty)
  }

  private func packFiles(_ repo: URL) -> [String] {
    let directory = repo.appendingPathComponent(".git/objects/pack")
    return ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).filter { $0.hasPrefix("pack") }.sorted()
  }

  private func expectRejected(_ files: [String: String], maxPackObjects: UInt32 = 250_000, maxImportedBlobBytes: Int = BundledLibGit2RepositoryDriver.defaultMaxImportedBlobBytes, message: String) async throws {
    let driver = BundledLibGit2RepositoryDriver(maxPackObjects: maxPackObjects, maxImportedBlobBytes: maxImportedBlobBytes)
    let fixture = try await bundle(files, driver: BundledLibGit2RepositoryDriver())
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    let before = packFiles(fixture.target)
    await #expect(throws: (any Error).self) {
      _ = try await driver.importBundle(fixture.bundle, repoPath: fixture.target, remoteDeviceId: "B", branch: "main")
    }
    #expect(packFiles(fixture.target) == before, "\(message): the rejected pack stays in the object store")
    #expect(try await driver.refs(repoPath: fixture.target, names: ["refs/poutine/pending-remotes/B/main"]).isEmpty)
  }

  @Test func aPackDeclaringTooManyObjectsIsRejectedBeforeIndexingAndLeavesNothing() async throws {
    try await expectRejected(["note/a.md": "a\n", "note/b.md": "b\n", "note/c.md": "c\n"], maxPackObjects: 3, message: "object count")
  }

  @Test func aPackWhoseTreeIsRejectedIsDeleted() async throws {
    try await expectRejected(["note/a.md": "a\n", "logs/secret.log": "derived\n"], message: "non-syncable path")
  }

  @Test func aTreeDeeperThanTheCapIsRejected() async throws {
    let deep = (0 ..< 70).map { "d\($0)" }.joined(separator: "/") + "/x.md"
    try await expectRejected(["note/a.md": "a\n", deep: "deep\n"], message: "tree depth")
  }

  @Test func anOrdinaryBundleStillImports() async throws {
    let driver = BundledLibGit2RepositoryDriver(maxPackObjects: 100)
    let fixture = try await bundle(["note/a.md": "a\n", "task/t.toml": "x = 1\n"], driver: driver)
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    let result = try await driver.importBundle(fixture.bundle, repoPath: fixture.target, remoteDeviceId: "B", branch: "main")
    #expect(!result.headCommit.isEmpty)
    #expect(packFiles(fixture.target).contains { $0.hasSuffix(".pack") })
  }

  /// SY5: the expansion cap counts only the blobs an import brings in, never the whole tree, so
  /// a vault whose files add up past the cap keeps importing; a pack that brings in too much at
  /// once is still refused and removed.
  @Test func theExpansionCapCountsOnlyNewBlobsSoALargeVaultKeepsImporting() async throws {
    let creator = BundledLibGit2RepositoryDriver()
    let driver = BundledLibGit2RepositoryDriver(maxImportedBlobBytes: 1_000)
    let big = String(repeating: "a", count: 900)
    let fixture = try await bundle(["note/big.md": big], driver: creator)
    defer { try? FileManager.default.removeItem(at: fixture.root) }
    let first = try await driver.importBundle(fixture.bundle, repoPath: fixture.target, remoteDeviceId: "B", branch: "main")

    // The source grows by 200 bytes: 1 100 in the whole tree, 200 new to the target.
    let source = fixture.root.appendingPathComponent("source")
    try Data(String(repeating: "b", count: 200).utf8).write(to: source.appendingPathComponent("note/small.md"))
    try git(["add", "-A", "-f"], in: source)
    try git(["commit", "-q", "-m", "more"], in: source)
    let head = try await creator.refs(repoPath: source, names: ["refs/heads/main"])["refs/heads/main"] ?? ""
    let second = fixture.root.appendingPathComponent("second.bundle")
    try await creator.createBundle(repoPath: source, baseCommit: first.headCommit, headCommit: head, branch: "main", destination: second)
    let imported = try await driver.importBundle(second, repoPath: fixture.target, remoteDeviceId: "B", branch: "main")
    #expect(imported.headCommit == head)

    // 1 100 new bytes in one import are still refused.
    try await expectRejected(["note/one.md": String(repeating: "c", count: 600), "note/two.md": String(repeating: "d", count: 500)], maxImportedBlobBytes: 1_000, message: "new blob bytes")
  }
}
