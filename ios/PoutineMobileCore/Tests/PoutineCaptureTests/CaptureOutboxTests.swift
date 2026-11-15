import AVFoundation
import Foundation
import PoutinePermissionWords
import Testing
@testable import PoutineCapture

// Q1 zero-loss capture outbox: every capture is written durably to the outbox
// before anything else happens to it; a kill mid-recording keeps the audio
// recorded up to the kill.

func makeOutboxDirectory(_ label: String = "outbox") -> URL {
  FileManager.default.temporaryDirectory
    .appendingPathComponent("PoutineCaptureTests-\(label)-\(UUID().uuidString)", isDirectory: true)
}

/// An empty file one byte over the capture cap. Callers that must also make it unreadable set that themselves.
func makeOversizedAttachment(at url: URL) throws {
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  #expect(FileManager.default.createFile(atPath: url.path, contents: nil))
  let handle = try FileHandle(forWritingTo: url)
  try handle.truncate(atOffset: UInt64(CaptureOutbox.maxSourceBytes + 1))
  try handle.close()
}

func sineSamples(seconds: Double, sampleRate: Double = 16_000, amplitude: Double = 0.4) -> [Int16] {
  let count = Int(seconds * sampleRate)
  return (0..<count).map { index in
    Int16(sin(Double(index) * 2 * .pi * 440 / sampleRate) * amplitude * Double(Int16.max))
  }
}

@Test func typedCaptureIsDurableAndReadableByANewOutboxInstance() throws {
  let directory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: directory)
  let saved = try outbox.add(CaptureItem(id: "cap-1", source: "in_app", text: "Buy milk. Then eggs."))

  #expect(saved.state == .pending)
  let reopened = CaptureOutbox(directory: directory)
  let items = reopened.allItems()
  #expect(items.map(\.id) == ["cap-1"])
  #expect(items.first?.text == "Buy milk. Then eggs.")
  #expect(items.first?.target == .task, "captures become tasks by default")
}

@Test func addingTheSameCaptureIdTwiceKeepsOneCapture() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  try outbox.add(CaptureItem(id: "dup", source: "watch", text: "first"))
  let second = try outbox.add(CaptureItem(id: "dup", source: "watch", text: "second"))

  #expect(second.text == "first", "dedupe by capture id: the first durable copy wins")
  #expect(outbox.allItems().count == 1)
}

@Test func saveToOutboxStaysWithinTheLatencyBudget() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let clock = ContinuousClock()
  let elapsed = try clock.measure {
    try outbox.add(CaptureItem(id: "fast", source: "in_app", text: String(repeating: "word ", count: 400)))
  }
  #expect(elapsed < .milliseconds(300))
}

@Test func killMidRecordingKeepsTheAudioUpToTheKill() throws {
  let directory = makeOutboxDirectory()
  do {
    let outbox = CaptureOutbox(directory: directory)
    let spool = try outbox.startRecording(id: "rec-1", source: "action_button", sampleRate: 16_000, channels: 1)
    try spool.append(samples: sineSamples(seconds: 1.5))
    try spool.flush()
    try spool.append(samples: sineSamples(seconds: 0.5))
    // The process dies here: no close, no finishRecording.
    spool.abandonForTesting()
  }

  let relaunched = CaptureOutbox(directory: directory)
  let recovered = relaunched.recoverInterruptedRecordings(activeIds: [])
  #expect(recovered.map(\.id) == ["rec-1"])
  let item = try #require(relaunched.item(id: "rec-1"))
  #expect(item.state == .pending)
  let audioURL = try #require(relaunched.audioURL(for: item))
  let file = try AVAudioFile(forReading: audioURL)
  #expect(file.length == 32_000, "all 2 s written before the kill are readable")
}

@Test func finishRecordingMarksThePendingStateAndIsFast() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let spool = try outbox.startRecording(id: "rec-2", source: "control", sampleRate: 16_000, channels: 1)
  try spool.append(samples: sineSamples(seconds: 120))
  let clock = ContinuousClock()
  var finished: CaptureItem?
  let elapsed = try clock.measure {
    finished = try outbox.finishRecording(id: "rec-2")
  }
  #expect(elapsed < .milliseconds(300), "saved to the outbox ≤ 300 ms after Stop")
  #expect(finished?.state == .pending)
  #expect(finished?.needsTranscription == true)
}

@Test func anActiveRecordingIsNotRecoveredAsInterrupted() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  _ = try outbox.startRecording(id: "live", source: "in_app", sampleRate: 16_000, channels: 1)
  #expect(outbox.recoverInterruptedRecordings(activeIds: ["live"]).isEmpty)
  #expect(outbox.item(id: "live")?.state == .recording)
}

@Test func attachmentsAreCopiedIntoTheCaptureBeforeItIsVisible() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let source = makeOutboxDirectory("share-src").appendingPathComponent("photo.heic")
  try FileManager.default.createDirectory(at: source.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data([1, 2, 3, 4]).write(to: source)

  let item = try outbox.add(
    CaptureItem(id: "share-1", source: "share", target: .note, text: "Look"),
    attachments: [CaptureAttachmentInput(file: source, originalName: "photo.heic", mimeType: "image/heic")]
  )

  let attachment = try #require(item.attachments.first)
  #expect(attachment.originalName == "photo.heic")
  #expect(attachment.byteSize == 4)
  #expect(try Data(contentsOf: outbox.attachmentURL(captureId: item.id, attachment: attachment)) == Data([1, 2, 3, 4]))
}

@Test func aFileOverTheCapIsRefusedBeforeAnythingIsWritten() throws {
  let directory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: directory)
  let small = makeOutboxDirectory("share-src").appendingPathComponent("photo.heic")
  try FileManager.default.createDirectory(at: small.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data([1, 2, 3, 4]).write(to: small)
  // Sparse: one byte over the cap without writing 50 MB.
  let huge = small.deletingLastPathComponent().appendingPathComponent("Film.mov")
  try makeOversizedAttachment(at: huge)
  // Unreadable: only a size check from metadata, before any copy, can name it too large.
  try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: huge.path)
  defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: huge.path) }

  #expect(throws: CaptureOutboxError.tooLarge(name: "Film.mov", byteSize: CaptureOutbox.maxSourceBytes + 1)) {
    try outbox.add(
      CaptureItem(id: "share-huge", source: "share", target: .note, text: "Look"),
      attachments: [
        CaptureAttachmentInput(file: small, originalName: "photo.heic", mimeType: "image/heic"),
        CaptureAttachmentInput(file: huge, originalName: "Film.mov", mimeType: "video/quicktime"),
      ]
    )
  }
  #expect(outbox.item(id: "share-huge") == nil)
  #expect(!FileManager.default.fileExists(atPath: outbox.captureDirectory("share-huge").path))
  let message = CaptureOutboxError.userMessage(for: CaptureOutboxError.tooLarge(name: "Film.mov", byteSize: CaptureOutbox.maxSourceBytes + 1))
  #expect(message.hasPrefix("“Film.mov” is "))
  #expect(message.hasSuffix("can't be saved as a source."))
}

@Test func aFailedAddLeavesNoPartOfTheCapture() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let small = makeOutboxDirectory("share-src").appendingPathComponent("photo.heic")
  try FileManager.default.createDirectory(at: small.deletingLastPathComponent(), withIntermediateDirectories: true)
  try Data([1, 2, 3, 4]).write(to: small)
  let missing = small.deletingLastPathComponent().appendingPathComponent("gone.pdf")

  #expect(throws: CaptureOutboxError.self) {
    try outbox.add(
      CaptureItem(id: "share-gone", source: "share", target: .note, text: "Look"),
      attachments: [
        CaptureAttachmentInput(file: small, originalName: "photo.heic", mimeType: "image/heic"),
        CaptureAttachmentInput(file: missing, originalName: "gone.pdf", mimeType: "application/pdf"),
      ]
    )
  }
  #expect(outbox.item(id: "share-gone") == nil)
  #expect(!FileManager.default.fileExists(atPath: outbox.captureDirectory("share-gone").path))
}

@Test func aFileThatGrowsPastTheCapWhileCopiedLeavesNoCopy() throws {
  let folder = makeOutboxDirectory("grow")
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let source = folder.appendingPathComponent("grown.bin")
  try Data([1, 2, 3, 4, 5]).write(to: source)
  let destination = folder.appendingPathComponent("copy.bin")

  #expect(throws: CaptureOutboxError.tooLarge(name: "grown.bin", byteSize: 5)) {
    try CaptureOutbox.durableCopy(source, to: destination, fileManager: .default, name: "grown.bin", chunkSize: 2, maxBytes: 4)
  }
  #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["grown.bin"])
}

@Test func deletingAudioLeavesNoAudioFileInTheOutbox() throws {
  let directory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: directory)
  let spool = try outbox.startRecording(id: "rec-3", source: "in_app", sampleRate: 16_000, channels: 1)
  try spool.append(samples: sineSamples(seconds: 0.2))
  _ = try outbox.finishRecording(id: "rec-3")

  let updated = try outbox.deleteAudio(id: "rec-3")
  #expect(updated.audio == nil)
  let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? []
  #expect(files.filter { $0.pathExtension == "wav" }.isEmpty)
}

@Test func savedCapturesArePrunedAfterTheirRetention() throws {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  try outbox.add(CaptureItem(id: "old", source: "in_app", text: "old"))
  _ = try outbox.update(id: "old") { item in
    item.state = .saved
    item.saved = CaptureSavedObject(objectId: "task_old", target: .task, relativePaths: ["task/task_old.toml"], vaultRoot: "/v", savedAt: Date(timeIntervalSince1970: 0))
  }
  try outbox.add(CaptureItem(id: "pending", source: "in_app", text: "keep"))

  outbox.pruneSaved(olderThan: 60, now: Date(timeIntervalSince1970: 3_600))
  #expect(outbox.allItems().map(\.id) == ["pending"])
}

@Test func outOfSpaceErrorsExplainThemselvesAndOfferTyping() {
  let error = CocoaError(.fileWriteOutOfSpace)
  let message = CaptureOutboxError.userMessage(for: error)
  #expect(message.contains("storage"))
  #expect(CaptureOutboxError.userMessage(for: CaptureOutboxError.microphoneDenied).contains("type"))
}

@Test func microphoneDeniedReadsTheSharedPermissionWords() {
  #expect(CaptureOutboxError.microphoneDenied.errorDescription == PermissionWords.captureMicrophoneDenied)
}

@Test func everyStoredFailureCarriesACode() {
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.microphoneDenied) == "permission-microphone")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.outOfSpace) == "out-of-space")
  #expect(CaptureOutboxError.errorCode(for: CocoaError(.fileWriteOutOfSpace)) == "out-of-space")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.writeFailed("a")) == "write-failed")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.unknownCapture("a")) == "unknown-capture")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.recordingClosed) == "recording-closed")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.tooLarge(name: "a", byteSize: 1)) == "too-large")
  #expect(CaptureOutboxError.errorCode(for: CaptureOutboxError.speechModelMissing("kept")) == "asset-missing")
  #expect(CaptureOutboxError.userMessage(for: CaptureOutboxError.speechModelMissing("kept")) == "kept")
  #expect(CaptureOutboxError.errorCode(for: CocoaError(.fileReadNoSuchFile)) == "capture-failed")
}
