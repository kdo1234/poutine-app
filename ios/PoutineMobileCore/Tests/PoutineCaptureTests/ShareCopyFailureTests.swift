import Foundation
import Testing
@testable import PoutineCapture

@Suite("Share copy failure") struct ShareCopyFailureTests {
  @Test func stageThrowSetsErrorAndLeavesPayloadsEmpty() {
    let source = URL(fileURLWithPath: "/tmp/shared.bin")
    let outcome = ShareStaging.stage(providerURL: source, providerError: nil, errorText: ShareCopyFailure.errorText) { _ in
      throw FailedCopy()
    }
    let share = failedShare(outcome)
    #expect(share.payloads.isEmpty)
    #expect(share.error != nil)
    #expect(share.summary != "Nothing to save")
    #expect(share.summary.contains("could not be copied"))
  }

  @Test func nilProviderURLSetsErrorAndLeavesPayloadsEmpty() {
    let outcome = ShareStaging.stage(providerURL: nil, providerError: nil, errorText: ShareCopyFailure.errorText) { url in
      Issue.record("stage ran without a file URL")
      return url
    }
    let share = failedShare(outcome)
    #expect(share.payloads.isEmpty)
    #expect(share.error == ShareCopyFailure.message)
    #expect(share.summary != "Nothing to save")
    #expect(share.summary.contains("could not be copied"))
  }

  @Test func providerErrorWithNilURLSetsErrorAndLeavesPayloadsEmpty() {
    let providerError = NSError(domain: "PoutineShare", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unable to read the attachment."])
    let outcome = ShareStaging.stage(providerURL: nil, providerError: providerError, errorText: ShareCopyFailure.errorText) { url in
      Issue.record("stage ran after the provider failed")
      return url
    }
    let share = failedShare(outcome)
    #expect(share.payloads.isEmpty)
    #expect(share.error != nil)
    #expect(share.summary != "Nothing to save")
    #expect(share.error?.contains("Unable to read the attachment.") == true)
  }

  @Test func outOfSpaceStageNamesTheStorageError() {
    let source = URL(fileURLWithPath: "/tmp/shared.bin")
    let outcome = ShareStaging.stage(providerURL: source, providerError: nil, errorText: ShareCopyFailure.errorText) { _ in
      throw NSError(domain: NSCocoaErrorDomain, code: CocoaError.fileWriteOutOfSpace.rawValue)
    }
    let share = failedShare(outcome)
    #expect(share.payloads.isEmpty)
    #expect(share.error?.contains("storage") == true)
    #expect(share.summary != "Nothing to save")
    #expect(share.summary.contains("could not be copied"))
  }

  @Test func aCopiedFileStaysAPayload() {
    let source = URL(fileURLWithPath: "/tmp/notes.txt")
    let outcome = ShareStaging.stage(providerURL: source, providerError: nil, errorText: ShareCopyFailure.errorText) { url in url }
    let accepted = ShareCopyFailure.accept(outcome, into: [], as: { .file($0) })
    #expect(accepted.error == nil)
    #expect(accepted.payloads.count == 1)
    #expect(ShareCopyFailure.summary(payloads: accepted.payloads, loading: false, copyFailed: false) == "A file (saved as a source)")
  }

  @Test func anEmptyShareWithoutACopyFailureStaysEmpty() {
    #expect(ShareCopyFailure.summary(payloads: [], loading: false, copyFailed: false) == "Nothing to save")
  }

  @Test func decisionMatchesTheShareExtension() throws {
    let controllerURL = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("ShareExtension/ShareViewController.swift")
    let stagingURL = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .appendingPathComponent("swift/PoutineSyncCore/Sources/PoutineShareStagingApple/ShareStaging.swift")
    let controller = try String(contentsOf: controllerURL, encoding: .utf8)
    let staging = try String(contentsOf: stagingURL, encoding: .utf8)
    #expect(!controller.contains("enum ShareCopyFailure"))
    #expect(!controller.contains("try? staging.stage"))
    #expect(controller.contains("staging.stageFile("))
    #expect(controller.contains("errorText: ShareCopyFailure.errorText"))
    #expect(controller.contains("ShareCopyFailure.summary("))
    #expect(controller.contains("ShareCopyFailure.accept("))
    #expect(controller.contains("error = copyError"))
    #expect(controller.contains("copyFailed = true"))
    #expect(staging.contains("SourceFileName.sanitized("))
  }
}

private struct FailedCopy: Error {}

private func failedShare(_ outcome: ShareStageOutcome) -> (payloads: [SharedPayload], error: String?, summary: String) {
  let accepted = ShareCopyFailure.accept(outcome, into: [], as: { .file($0) })
  let summary = ShareCopyFailure.summary(payloads: accepted.payloads, loading: false, copyFailed: accepted.error != nil)
  return (accepted.payloads, accepted.error, summary)
}
