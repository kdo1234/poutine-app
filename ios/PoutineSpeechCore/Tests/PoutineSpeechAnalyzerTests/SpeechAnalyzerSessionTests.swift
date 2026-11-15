import AVFoundation
import Foundation
import PoutineSpeechCore
import Synchronization
import Testing
@testable import PoutineSpeechAnalyzer

@Test func int16PCMBecomesAnAnalyzerBuffer() throws {
  var data = Data()
  for sample: Int16 in [0, 1_000, -1_000, Int16.max] {
    withUnsafeBytes(of: sample.littleEndian) { data.append(contentsOf: $0) }
  }
  let buffer = try #require(SpeechPCMFormat.buffer(fromInt16LE: data))
  #expect(buffer.format.sampleRate == 16_000)
  #expect(buffer.format.channelCount == 1)
  #expect(buffer.frameLength == 4)
  let channel = try #require(buffer.int16ChannelData?[0])
  #expect(channel[1] == 1_000)
  #expect(channel[3] == Int16.max)
}

@Test func tooShortPCMIsIgnored() {
  #expect(SpeechPCMFormat.buffer(fromInt16LE: Data([1])) == nil)
}

#if os(macOS) // the engine checks run `say` through Process, which iOS does not have
// Real-engine checks: synthesize speech with `say` and run it through
// SpeechAnalyzer (no microphone). Opt-in because they need the OS speech
// assets for en-US: POUTINE_SPEECH_ENGINE_TESTS=1.
private let engineTestsEnabled = ProcessInfo.processInfo.environment["POUTINE_SPEECH_ENGINE_TESTS"] == "1"

private func synthesizedSpeech(_ text: String) throws -> URL {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-speech-test-\(UUID().uuidString).aiff")
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/say")
  process.arguments = ["-o", url.path, text]
  try process.run()
  process.waitUntilExit()
  return url
}

/// Opted in, the test installs the en-US assets itself (an OS-managed download).
@available(macOS 26, iOS 26, *)
private func installEnglishAssets() async throws {
  try await SpeechAnalyzerSupport.installAssets(for: Locale(identifier: "en-US"))
}

private final class UpdateLog: Sendable {
  private let items = Mutex<[SpeechTranscriptUpdate]>([])

  func append(_ update: SpeechTranscriptUpdate) { items.withLock { $0.append(update) } }
  var all: [SpeechTranscriptUpdate] { items.withLock { $0 } }
}

@available(macOS 26, iOS 26, *)
@Test(.enabled(if: engineTestsEnabled))
func liveSessionTranscribesStreamedPCMWithGhostTextAndPunctuation() async throws {
  try await installEnglishAssets()
  let url = try synthesizedSpeech("Hello there. Riley will review the vendor notes before noon.")
  defer { try? FileManager.default.removeItem(at: url) }
  let file = try AVAudioFile(forReading: url)
  let tempAudioBefore = temporaryAudioFiles()
  let log = UpdateLog()
  let session = SpeechAnalyzerLiveSession(locale: Locale(identifier: "en-US"), onUpdate: { log.append($0) }, onError: { Issue.record($0) })
  try await session.start(inputFormat: file.processingFormat)
  let chunk: AVAudioFrameCount = 2_048
  while file.framePosition < file.length {
    let buffer = try #require(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk))
    try file.read(into: buffer, frameCount: chunk)
    session.append(buffer)
  }
  await session.finish()
  let text = session.committedText.lowercased()
  #expect(text.contains("vendor"))
  #expect(text.contains("."))
  #expect(log.all.contains { if case .volatile(let ghost) = $0 { !ghost.isEmpty } else { false } })
  // Audit (E2): the iOS/iPad live path and the Mac helper keep
  // audio in memory only — no file appears in temp during a session.
  #expect(temporaryAudioFiles() == tempAudioBefore)
}

private func temporaryAudioFiles() -> Set<String> {
  let names = (try? FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path)) ?? []
  // Synthesized test fixtures (`say` output) are not produced by the engine.
  return Set(names.filter { name in
    !name.hasPrefix("poutine-speech-test-") && ["m4a", "wav", "caf", "aiff", "webm"].contains((name as NSString).pathExtension.lowercased())
  })
}

@available(macOS 26, iOS 26, *)
@Test(.enabled(if: engineTestsEnabled))
func fileTranscriptionReturnsCommittedText() async throws {
  try await installEnglishAssets()
  let url = try synthesizedSpeech("Morgan owns the analytics export.")
  defer { try? FileManager.default.removeItem(at: url) }
  let text = try await SpeechAnalyzerSupport.transcribeFile(at: url, locale: Locale(identifier: "en-US"))
  #expect(text.lowercased().contains("analytics"))
}
#endif
