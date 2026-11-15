import Foundation
import Testing
@testable import PoutineShareStagingApple

@Suite("ShareStaging") struct ShareStagingTests {
  @Test func suggestedNameWithDotDotStaysInsideTheStagingDirectory() throws {
    let (parent, original) = try providerFile(named: "provider.bin")
    defer { try? FileManager.default.removeItem(at: parent) }
    let staging = ShareStaging(parent: parent)
    defer { staging.discard() }

    let staged = try staging.stage(copying: original, suggestedName: "../../outside")
    let root = staging.directory.resolvingSymlinksInPath().standardizedFileURL.path
    let path = staged.resolvingSymlinksInPath().standardizedFileURL.path
    #expect(path.hasPrefix(root.hasSuffix("/") ? root : root + "/"))
    #expect(staged.lastPathComponent == "outside.bin")
    #expect(FileManager.default.fileExists(atPath: path))
    #expect(!FileManager.default.fileExists(atPath: parent.appendingPathComponent("outside").path))

    let rejected = try staging.stage(copying: original, suggestedName: "..")
    let rejectedPath = rejected.resolvingSymlinksInPath().standardizedFileURL.path
    #expect(rejectedPath.hasPrefix(root.hasSuffix("/") ? root : root + "/"))
    #expect(rejected.lastPathComponent == "file.bin")
  }

  @Test func aSuggestedNameFollowsTheSourceFileNameRule() throws {
    let (parent, original) = try providerFile(named: "provider.bin")
    defer { try? FileManager.default.removeItem(at: parent) }
    let staging = ShareStaging(parent: parent)
    defer { staging.discard() }

    let staged = try staging.stage(copying: original, suggestedName: "C:\\Users\\someone\\Résumé (final).pdf")
    #expect(staged.lastPathComponent == "Résumé (final).pdf.bin")
  }

  @Test func aNamedFolderHoldsEveryCopyOfOneShare() throws {
    let (parent, original) = try providerFile(named: "provider.png")
    defer { try? FileManager.default.removeItem(at: parent) }
    let staging = ShareStaging(parent: parent, folderName: "1761330000000-share.files")

    let first = try staging.stage(copying: original, suggestedName: "Photo")
    let second = try staging.stage(copying: original, suggestedName: "Photo")
    #expect(staging.directory.lastPathComponent == "1761330000000-share.files")
    #expect(first != second)
    #expect([first, second].allSatisfy { $0.lastPathComponent == "Photo.png" && $0.path.hasPrefix(staging.directory.path + "/") })
    staging.discard()
    #expect(!FileManager.default.fileExists(atPath: staging.directory.path))
  }

  @Test func aProviderWithoutAFileOrWithAnErrorIsAnOutcomeError() {
    let missing = ShareStaging.stage(providerURL: nil, providerError: nil, errorText: { _ in "worded" }) { $0 }
    #expect(missing.url == nil && missing.error == ShareStaging.missingFileMessage)
    let failed = ShareStaging.stage(providerURL: nil, providerError: NSError(domain: "x", code: 1), errorText: { _ in "worded" }) { $0 }
    #expect(failed.url == nil && failed.error == "worded")
    let thrown = ShareStaging.stage(providerURL: URL(fileURLWithPath: "/tmp/a"), providerError: nil, errorText: { _ in "copy failed" }) { _ in throw CocoaError(.fileWriteOutOfSpace) }
    #expect(thrown.url == nil && thrown.error == "copy failed")
  }
}

/// A fresh temporary parent folder holding one provider file named `name`.
private func providerFile(named name: String) throws -> (parent: URL, file: URL) {
  let parent = FileManager.default.temporaryDirectory
    .appendingPathComponent("share-staging-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
  let file = parent.appendingPathComponent(name)
  try Data("bytes".utf8).write(to: file)
  return (parent, file)
}
