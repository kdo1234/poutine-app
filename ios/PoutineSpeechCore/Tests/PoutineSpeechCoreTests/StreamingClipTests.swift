#if canImport(AVFoundation) // Apple audio buffers and files
import AVFoundation
import Foundation
import Testing
@testable import PoutineSpeechCore

private func buffer(seconds: Double, format: AVAudioFormat) throws -> AVAudioPCMBuffer {
  let frames = AVAudioFrameCount(format.sampleRate * seconds)
  let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
  buffer.frameLength = frames
  return buffer
}

private func scratch() throws -> URL {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("clip-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  return temp
}

private func makeFormat() throws -> AVAudioFormat {
  try #require(AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1))
}

@Test(arguments: [(false, 0, 1.0, false), (false, 0, 2.5, true), (false, 3, 60.0, false), (true, 5, 1.0, true)])
func theFailureRule(hadFatalError: Bool, finalCount: Int, seconds: Double, failed: Bool) {
  #expect(StreamingClip.isFailure(hadFatalError: hadFatalError, finalCount: finalCount, seconds: seconds) == failed)
}

@Test func aGoodStreamingRecordingLeavesNoAudio() throws {
  let temp = try scratch()
  let format = try makeFormat()
  defer { try? FileManager.default.removeItem(at: temp) }
  let clip = try #require(StreamingClip(format: format, tag: RecordedRetryTag(retryId: "rec_1", ownerId: "t1"), temporaryDirectory: temp))
  clip.append(try buffer(seconds: 3, format: format))
  #expect(clip.finish(hadFatalError: false, finalCount: 2) == nil)
  #expect(RecordedAudioRetention.retained(retryId: "rec_1", temporaryDirectory: temp) == nil)
  #expect((try FileManager.default.contentsOfDirectory(at: temp, includingPropertiesForKeys: nil)).isEmpty)
}

@Test func aFailedStreamingRecordingKeepsItsClipForTheOwnerAndRetriesItOnly() throws {
  let temp = try scratch()
  let format = try makeFormat()
  defer { try? FileManager.default.removeItem(at: temp) }
  let failed = try #require(StreamingClip(format: format, tag: RecordedRetryTag(retryId: "rec_1", ownerId: "t1", language: "en-US"), temporaryDirectory: temp))
  failed.append(try buffer(seconds: 3, format: format))
  let kept = try #require(failed.finish(hadFatalError: false, finalCount: 0))
  let good = try #require(StreamingClip(format: format, tag: RecordedRetryTag(retryId: "rec_2", ownerId: "t1"), temporaryDirectory: temp))
  good.append(try buffer(seconds: 3, format: format))
  good.finish(hadFatalError: false, finalCount: 4)

  #expect(RecordedAudioRetention.retained(ownerId: "t1", temporaryDirectory: temp).map(\.tag.retryId) == ["rec_1"])
  #expect(RecordedAudioRetention.retained(retryId: "rec_1", temporaryDirectory: temp)?.url == kept)
  #expect(FileManager.default.fileExists(atPath: kept.path))
  // Placed: the discard removes it.
  #expect(RecordedAudioRetention.discard(retryId: "rec_1", temporaryDirectory: temp))
  #expect(!FileManager.default.fileExists(atPath: kept.path))
}

@Test func aFatalErrorKeepsTheClipEvenWithSentences() throws {
  let temp = try scratch()
  let format = try makeFormat()
  defer { try? FileManager.default.removeItem(at: temp) }
  let clip = try #require(StreamingClip(format: format, tag: RecordedRetryTag(retryId: "rec_3", ownerId: "t1"), temporaryDirectory: temp))
  clip.append(try buffer(seconds: 1, format: format))
  #expect(clip.finish(hadFatalError: true, finalCount: 3) != nil)
}
#endif
