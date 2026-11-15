import Foundation
import Synchronization
import Testing
import PoutineSpeechAnalyzer
import PoutineSpeechCore
@testable import PoutineSpeechHelperCore

private final class OpenFlag: Sendable {
  private let opened = Mutex(false)

  func mark() { opened.withLock { $0 = true } }

  var value: Bool { opened.withLock { $0 } }
}

private final class UnusedSession: SpeechHelperSession, Sendable {
  func append(pcm: Data) {}
  func finish() async {}
  func cancel() async {}
}

@Test func needsDownloadRejectsBeforeSessionStart() async {
  let engine = SpeechAnalyzerHelperEngine()
  let opened = OpenFlag()
  do {
    _ = try await engine.startSession(
      language: "en-US",
      partials: true,
      onUpdate: { _ in },
      onError: { _ in },
      assetState: { _ in .needsDownload },
      openSession: { _, _ in
        opened.mark()
        return UnusedSession()
      }
    )
    Issue.record("expected a needsDownload rejection")
  } catch let error as SpeechHelperFailure {
    #expect(error.message == "This model is downloaded by the system. Allow the download in Settings → On-device models first.")
    #expect(error.code == "asset-missing")
  } catch {
    Issue.record("unexpected \(error)")
  }
  #expect(!opened.value)
}

@Test func availabilityReportsOnlyTheReasonCode() {
  let cases: [(Bool, SpeechAnalyzerAssetState, String, SpeechAvailabilityReasonCode?)] = [
    (false, .installed, "unsupported", .engineUnavailable),
    (true, .unsupported, "unsupported", .localeUnsupported),
    (true, .needsDownload, "needsDownload", .assetsNeeded),
    (true, .downloading, "downloading", .assetsDownloading),
    (true, .installed, "ready", nil),
  ]
  for (available, state, wire, code) in cases {
    let answer = SpeechAnalyzerHelperEngine.availability(analyzerAvailable: available, assetState: state, languages: [])
    #expect(answer.state == wire)
    #expect(answer.reasonCode == code)
  }
}
