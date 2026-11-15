import Foundation
import Synchronization
import Testing
@testable import PoutineSpeechCore

private final class EngineCalls: Sendable {
  private struct State: Sendable {
    var analyzer: [URL] = []
    var sfSpeech: [URL] = []
  }

  private let state = Mutex(State())

  var analyzer: [URL] { state.withLock { $0.analyzer } }
  var sfSpeech: [URL] { state.withLock { $0.sfSpeech } }

  func appendAnalyzer(_ url: URL) { state.withLock { $0.analyzer.append(url) } }
  func appendSFSpeech(_ url: URL) { state.withLock { $0.sfSpeech.append(url) } }
}

private func selection(
  readiness: SpeechAnalyzerAssetReadiness,
  analyzerAvailable: Bool = true,
  analyzerLocaleSupported: Bool = true,
  sfSpeechAvailable: Bool = true,
  sfSpeechSupportsOnDevice: Bool = true
) -> SpeechEngineSelectionInput {
  SpeechEngineSelectionInput(
    analyzerAvailable: analyzerAvailable,
    analyzerLocaleSupported: analyzerLocaleSupported,
    sfSpeechAvailable: sfSpeechAvailable,
    sfSpeechSupportsOnDevice: sfSpeechSupportsOnDevice,
    requireOnDevice: true,
    localeIdentifier: "en-US",
    analyzerAssetReadiness: readiness
  )
}

@Test func captureFileRefusesAMissingSpeechAssetOnce() async throws {
  let consent = try #require(speechAnalyzerAssetsRejection(.needsDownload))
  #expect(speechAnalyzerAssetsRejection(.downloading) == consent)
  let clip = URL(fileURLWithPath: "/tmp/capture-clip.caf")
  for readiness in [SpeechAnalyzerAssetReadiness.needsDownload, .downloading] {
    let calls = EngineCalls()
    do {
      _ = try await transcribeCaptureAudioFile(
        at: clip,
        selection: selection(readiness: readiness),
        analyzer: { url in
          calls.appendAnalyzer(url)
          return "should not run"
        },
        sfSpeech: { url in
          calls.appendSFSpeech(url)
          return "should not run"
        }
      )
      Issue.record("expected the consent refusal for \(readiness)")
    } catch let error as SpeechFileTranscriptionRefusal {
      #expect(error.message == consent)
      #expect(error.localizedDescription == consent)
    }
    #expect(calls.analyzer.isEmpty)
    #expect(calls.sfSpeech.isEmpty)
  }
}

@Test func captureFileTellsAnIPhoneTheModelIsMissingAndTheRecordingIsKept() async throws {
  let message = try #require(speechAnalyzerAssetsRejection(.needsDownload, surface: .phone, recordingKept: true))
  #expect(message == "Apple's speech model is not on this iPhone yet. The recording is still on this iPhone. Tap Allow download.")
  #expect(!message.contains("On-device models"))
  let clip = URL(fileURLWithPath: "/tmp/capture-iphone.caf")
  let calls = EngineCalls()
  do {
    _ = try await transcribeCaptureAudioFile(
      at: clip,
      selection: SpeechEngineSelectionInput(
        analyzerAvailable: true,
        analyzerLocaleSupported: true,
        sfSpeechAvailable: true,
        sfSpeechSupportsOnDevice: true,
        requireOnDevice: true,
        analyzerAssetReadiness: .needsDownload,
        downloadSurface: .phone,
        recordingKept: true
      ),
      analyzer: { url in
        calls.appendAnalyzer(url)
        return "should not run"
      },
      sfSpeech: { _ in "should not run" }
    )
    Issue.record("expected the iPhone refusal")
  } catch let error as SpeechFileTranscriptionRefusal {
    #expect(error.message == message)
  }
  #expect(calls.analyzer.isEmpty)
}

@Test func captureFileUsesSpeechAnalyzerWhenTheAssetIsInstalled() async throws {
  let clip = URL(fileURLWithPath: "/tmp/capture-installed.caf")
  let calls = EngineCalls()
  let text = try await transcribeCaptureAudioFile(
    at: clip,
    selection: selection(readiness: .installed),
    analyzer: { url in
      calls.appendAnalyzer(url)
      return "Harbor notes"
    },
    sfSpeech: { url in
      calls.appendSFSpeech(url)
      return "other engine"
    }
  )
  #expect(text == "Harbor notes")
  #expect(calls.analyzer == [clip])
  #expect(calls.sfSpeech.isEmpty)
}

@Test func captureFileUsesSFSpeechWhenTheAnalyzerIsUnavailable() async throws {
  let clip = URL(fileURLWithPath: "/tmp/capture-sfspeech.caf")
  let calls = EngineCalls()
  let text = try await transcribeCaptureAudioFile(
    at: clip,
    selection: selection(readiness: .unsupported, analyzerAvailable: false, analyzerLocaleSupported: false),
    analyzer: { url in
      calls.appendAnalyzer(url)
      return "should not run"
    },
    sfSpeech: { url in
      calls.appendSFSpeech(url)
      return "Watch clip"
    }
  )
  #expect(text == "Watch clip")
  #expect(calls.analyzer.isEmpty)
  #expect(calls.sfSpeech == [clip])
}

@Test func captureFileDoesNotCallSFSpeechWhenOnDeviceRecognitionIsUnavailable() async throws {
  let calls = EngineCalls()
  do {
    _ = try await transcribeCaptureAudioFile(
      at: URL(fileURLWithPath: "/tmp/capture-cloud.caf"),
      selection: selection(
        readiness: .unsupported,
        analyzerAvailable: false,
        analyzerLocaleSupported: false,
        sfSpeechSupportsOnDevice: false
      ),
      analyzer: { url in
        calls.appendAnalyzer(url)
        return "should not run"
      },
      sfSpeech: { url in
        calls.appendSFSpeech(url)
        return "should not run"
      }
    )
    Issue.record("expected an on-device refusal")
  } catch let error as SpeechFileTranscriptionRefusal {
    #expect(error.message.localizedCaseInsensitiveContains("on-device"))
  }
  #expect(calls.analyzer.isEmpty)
  #expect(calls.sfSpeech.isEmpty)
}
