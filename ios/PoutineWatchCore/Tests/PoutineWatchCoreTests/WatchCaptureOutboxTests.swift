#if canImport(AVFoundation)
import AVFoundation
#endif
import Foundation
import Testing
@testable import PoutineWatchCore

func makeTempRoot(_ name: String) -> URL {
  FileManager.default.temporaryDirectory
    .appendingPathComponent("\(name)-\(UUID().uuidString)", isDirectory: true)
}

/// Writes 16 kHz mono Int16 LPCM samples into a CAF the way a recorder that
/// was killed mid-write leaves it: the data chunk size is still -1 (or stale)
/// and the file may end in the middle of a frame.
func writeUnfinishedCAF(to url: URL, samples: [Int16], dataChunkSize: Int64 = -1, trailingPartialBytes: Int = 0) throws {
  var data = Data()
  func append<T: FixedWidthInteger>(_ value: T) {
    var bigEndian = value.bigEndian
    data.append(Data(bytes: &bigEndian, count: MemoryLayout<T>.size))
  }
  data.append(contentsOf: Array("caff".utf8))
  append(UInt16(1))
  append(UInt16(0))
  data.append(contentsOf: Array("desc".utf8))
  append(Int64(32))
  append(Double(16000).bitPattern)
  data.append(contentsOf: Array("lpcm".utf8))
  append(UInt32(2)) // kCAFLinearPCMFormatFlagIsLittleEndian
  append(UInt32(2)) // bytes per packet
  append(UInt32(1)) // frames per packet
  append(UInt32(1)) // channels
  append(UInt32(16)) // bits per channel
  data.append(contentsOf: Array("data".utf8))
  append(dataChunkSize)
  append(UInt32(0)) // edit count
  for sample in samples {
    var little = sample.littleEndian
    data.append(Data(bytes: &little, count: 2))
  }
  data.append(Data(repeating: 0x7F, count: trailingPartialBytes))
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try data.write(to: url)
}

func sineSamples(seconds: Double, amplitude: Double = 0.3, sampleRate: Double = 16000) -> [Int16] {
  let count = Int(seconds * sampleRate)
  return (0 ..< count).map { index in
    Int16(amplitude * Double(Int16.max) * sin(2 * .pi * 440 * Double(index) / sampleRate))
  }
}

@Test func outboxRecordingIsSavedBeforeAnythingElseAndListedNewestFirst() throws {
  let root = makeTempRoot("WatchOutbox")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)

  let first = try outbox.beginRecording(captureId: "cap-1", createdAt: Date(timeIntervalSince1970: 100))
  #expect(first.item.status == .recording)
  #expect(first.audioURL.path.hasPrefix(root.path))
  try writeUnfinishedCAF(to: first.audioURL, samples: sineSamples(seconds: 1))
  let saved = try outbox.finishRecording(captureId: "cap-1", durationSeconds: 1, stopReason: .user)
  #expect(saved.status == .saved)
  #expect(saved.stopReason == .user)

  _ = try outbox.saveText("Buy oat milk", captureId: "cap-2", createdAt: Date(timeIntervalSince1970: 200))

  // A second instance (next launch) reads the same durable state.
  let reopened = WatchCaptureOutbox(root: root)
  #expect(reopened.items().map(\.captureId) == ["cap-2", "cap-1"])
  #expect(reopened.item(captureId: "cap-2")?.text == "Buy oat milk")
  #expect(reopened.item(captureId: "cap-2")?.mode == .text)
}

@Test func outboxRejectsEmptyTextAndEmptyRecordings() throws {
  let root = makeTempRoot("WatchOutboxEmpty")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)

  #expect(throws: WatchCaptureOutboxError.emptyText) {
    _ = try outbox.saveText("   \n", captureId: "cap-empty", createdAt: Date())
  }
  _ = try outbox.beginRecording(captureId: "cap-silent", createdAt: Date())
  #expect(throws: WatchCaptureOutboxError.emptyRecording) {
    _ = try outbox.finishRecording(captureId: "cap-silent", durationSeconds: 0, stopReason: .user)
  }
  #expect(outbox.items().isEmpty)
}

@Test func killMidRecordingKeepsTheAudioUpToTheKillAndQueuesIt() throws {
  let root = makeTempRoot("WatchOutboxKill")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  let started = try outbox.beginRecording(captureId: "cap-killed", createdAt: Date())
  // The recorder had written 2 s of audio (and half a frame) when the app was killed.
  try writeUnfinishedCAF(to: started.audioURL, samples: sineSamples(seconds: 2), trailingPartialBytes: 1)

  // Next launch.
  let relaunched = WatchCaptureOutbox(root: root)
  let recovered = relaunched.recoverInterruptedRecordings()
  #expect(recovered.map(\.captureId) == ["cap-killed"])
  let item = try #require(relaunched.item(captureId: "cap-killed"))
  #expect(item.status == .saved)
  #expect(item.stopReason == .interrupted)
  #expect(abs((item.durationSeconds ?? 0) - 2) < 0.01)

  // The repaired file is a readable CAF holding exactly the 2 s that were recorded (read by Apple's reader).
  let audioURL = try #require(relaunched.audioURL(for: item))
  #if canImport(AVFoundation)
  let file = try AVAudioFile(forReading: audioURL)
  #expect(file.length == 32000)
  #else
  _ = audioURL
  #endif
}

@Test func killBeforeAnyAudioLeavesNoPhantomCapture() throws {
  let root = makeTempRoot("WatchOutboxKillEarly")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  _ = try outbox.beginRecording(captureId: "cap-nothing", createdAt: Date())

  let relaunched = WatchCaptureOutbox(root: root)
  #expect(relaunched.recoverInterruptedRecordings().isEmpty)
  #expect(relaunched.items().isEmpty)
  #expect((try? FileManager.default.contentsOfDirectory(atPath: root.path))?.isEmpty ?? true)
}

@Test func cafRepairFixesAStaleDataChunkSize() throws {
  let root = makeTempRoot("WatchCAF")
  defer { try? FileManager.default.removeItem(at: root) }
  let url = root.appendingPathComponent("audio.caf")
  try writeUnfinishedCAF(to: url, samples: sineSamples(seconds: 1), dataChunkSize: 4 + 200)

  let frames = try CAFRecovery.repair(url)
  #expect(frames == 16000)
  #if canImport(AVFoundation)
  #expect(try AVAudioFile(forReading: url).length == 16000)
  #endif
}

@Test func savingToTheOutboxAfterStopIsWithinTheLatencyBudget() throws {
  let root = makeTempRoot("WatchOutboxLatency")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  for index in 0 ..< 50 {
    _ = try outbox.saveText("Existing capture \(index)", captureId: "old-\(index)", createdAt: Date())
  }
  let started = try outbox.beginRecording(captureId: "cap-fast", createdAt: Date())
  try writeUnfinishedCAF(to: started.audioURL, samples: sineSamples(seconds: 120))

  let clock = ContinuousClock()
  let elapsed = try clock.measure {
    _ = try outbox.finishRecording(captureId: "cap-fast", durationSeconds: 120, stopReason: .maxDuration)
  }
  #expect(elapsed < .milliseconds(300))
}

@Test func cafPCMPayloadReturnsTheRecordedSamples() throws {
  let root = makeTempRoot("WatchCAFPCM")
  defer { try? FileManager.default.removeItem(at: root) }
  let url = root.appendingPathComponent("audio.caf")
  let samples: [Int16] = [0, 1, -1, 1000, -32768, 32767]
  try writeUnfinishedCAF(to: url, samples: samples, trailingPartialBytes: 1)

  let pcm = try CAFRecovery.readPCM16(url)
  #expect(pcm.sampleRate == 16000)
  #expect(pcm.channels == 1)
  let decoded = stride(from: 0, to: pcm.data.count, by: 2).map { Int16(bitPattern: UInt16(pcm.data[$0]) | UInt16(pcm.data[$0 + 1]) << 8) }
  #expect(decoded == samples)
}
