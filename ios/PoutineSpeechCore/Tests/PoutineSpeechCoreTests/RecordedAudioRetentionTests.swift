import Foundation
import Testing
@testable import PoutineSpeechCore

// Rule (E2): never keep audio for any transcript. Recorded audio
// lives only in temp until its transcript is saved, then it is deleted; a
// failed transcription keeps it in temp (never the vault) for a retry.

@Test(arguments: [RecordedAudioOutcome.transcribed, .noSpeech, .discarded])
func audioIsDeletedOnceTheOutcomeIsFinal(outcome: RecordedAudioOutcome) {
  #expect(RecordedAudioRetention.disposition(for: outcome) == .delete)
}

@Test func failedTranscriptionKeepsAudioInTempForRetry() {
  #expect(RecordedAudioRetention.disposition(for: .failed) == .keepForRetry)
}

@Test func retryAudioLivesInTheTemporaryDirectoryNeverTheVault() {
  let temp = URL(fileURLWithPath: "/private/var/mobile/tmp", isDirectory: true)
  let url = RecordedAudioRetention.retryDirectory(temporaryDirectory: temp)
  #expect(url.path.hasPrefix(temp.path))
  #expect(url.lastPathComponent == "poutine-speech-retry")
}

@Test func retryAudioExpiresAfterADay() {
  let now = Date(timeIntervalSince1970: 1_000_000)
  #expect(RecordedAudioRetention.isExpired(createdAt: now.addingTimeInterval(-86_401), now: now))
  #expect(!RecordedAudioRetention.isExpired(createdAt: now.addingTimeInterval(-3_600), now: now))
}

@Test func sweepDeletesEveryRecordingButRetriesAndLeavesNoAudioBehind() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("retention-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  let stray = temp.appendingPathComponent("poutine-speech-\(UUID().uuidString).m4a")
  let unrelated = temp.appendingPathComponent("notes.txt")
  try Data([1, 2, 3]).write(to: stray)
  try Data([1]).write(to: unrelated)
  let retryDir = RecordedAudioRetention.retryDirectory(temporaryDirectory: temp)
  try FileManager.default.createDirectory(at: retryDir, withIntermediateDirectories: true)
  let fresh = retryDir.appendingPathComponent("fresh.m4a")
  let stale = retryDir.appendingPathComponent("stale.m4a")
  try Data([1]).write(to: stale)
  try Data([1]).write(to: fresh)
  let now = Date()

  // The ages are handed in: Windows Foundation ignores a new creation date and Linux refuses one.
  RecordedAudioRetention.sweep(temporaryDirectory: temp, now: now) { url in
    now.addingTimeInterval(url.lastPathComponent == stale.lastPathComponent ? -90_000 : 0)
  }

  #expect(!FileManager.default.fileExists(atPath: stray.path))
  #expect(!FileManager.default.fileExists(atPath: stale.path))
  #expect(FileManager.default.fileExists(atPath: fresh.path))
  #expect(FileManager.default.fileExists(atPath: unrelated.path))

  // With no dates handed in, each file's own date is read: two days on, the other retry is old too.
  RecordedAudioRetention.sweep(temporaryDirectory: temp, now: now.addingTimeInterval(172_800))
  #expect(!FileManager.default.fileExists(atPath: fresh.path))
}

// Per-path audit (E2): the iOS and iPad dictation path records
// to a temp file and runs it through `finish` once the transcript outcome is
// known (PoutineSpeechPlugin.finishRecordedAudio).

private func recordedFile(in temp: URL) throws -> URL {
  let url = temp.appendingPathComponent("\(RecordedAudioRetention.recordingPrefix)\(UUID().uuidString).m4a")
  try Data(repeating: 7, count: 64).write(to: url)
  return url
}

private func audioFiles(under root: URL) -> [String] {
  let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
  var found: [String] = []
  while let url = enumerator?.nextObject() as? URL {
    if ["m4a", "wav", "caf", "aiff", "webm"].contains(url.pathExtension.lowercased()) { found.append(url.lastPathComponent) }
  }
  return found
}

@Test(arguments: ["iPhone", "iPad"])
func iosDictationLeavesNoAudioAfterASuccessfulTranscript(device: String) throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-\(device)-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  let recording = try recordedFile(in: temp)

  RecordedAudioRetention.finish(recording, outcome: .transcribed, temporaryDirectory: temp)

  #expect(audioFiles(under: temp).isEmpty)
}

@Test func failedTranscriptionKeepsTheRecordingOnlyInTheTempRetryDirectory() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-fail-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  let recording = try recordedFile(in: temp)

  let kept = RecordedAudioRetention.finish(recording, outcome: .failed, tag: tag("clip-a"), temporaryDirectory: temp)

  #expect(!FileManager.default.fileExists(atPath: recording.path))
  let keptURL = try #require(kept)
  #expect(keptURL.deletingLastPathComponent().lastPathComponent == RecordedAudioRetention.retryDirectoryName)
  #expect(keptURL.path.hasPrefix(temp.path))
  #expect(audioFiles(under: temp) == [recording.lastPathComponent])

  // A successful retry deletes it.
  RecordedAudioRetention.finish(keptURL, outcome: .transcribed, temporaryDirectory: temp)
  #expect(audioFiles(under: temp).isEmpty)
}

@Test func retryingAFailedRecordingThatFailsAgainKeepsOneCopy() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-refail-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  let kept = try #require(RecordedAudioRetention.finish(try recordedFile(in: temp), outcome: .failed, tag: tag("clip-a"), temporaryDirectory: temp))
  let keptAgain = RecordedAudioRetention.finish(kept, outcome: .failed, temporaryDirectory: temp)
  #expect(keptAgain == kept)
  #expect(audioFiles(under: temp).count == 1)
}

private func tag(_ retryId: String, owner: String = "transcript_1") -> RecordedRetryTag {
  RecordedRetryTag(retryId: retryId, ownerId: owner, language: "en-US", requireOnDevice: true)
}

@Test func twoFailuresEachRetryTheirOwnClip() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-two-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  let first = try recordedFile(in: temp)
  let second = try recordedFile(in: temp)
  let keptFirst = try #require(RecordedAudioRetention.finish(first, outcome: .failed, tag: tag("retry-1"), temporaryDirectory: temp))
  let keptSecond = try #require(RecordedAudioRetention.finish(second, outcome: .failed, tag: tag("retry-2"), temporaryDirectory: temp))

  #expect(RecordedAudioRetention.retained(retryId: "retry-1", temporaryDirectory: temp)?.url == keptFirst)
  #expect(RecordedAudioRetention.retained(retryId: "retry-2", temporaryDirectory: temp)?.url == keptSecond)
  #expect(RecordedAudioRetention.retained(retryId: "retry-2", temporaryDirectory: temp)?.tag.language == "en-US")
  #expect(RecordedAudioRetention.retained(ownerId: "transcript_1", temporaryDirectory: temp).map(\.tag.retryId).sorted() == ["retry-1", "retry-2"])
  #expect(RecordedAudioRetention.retained(ownerId: "transcript_other", temporaryDirectory: temp).isEmpty)

  // Retrying one succeeds: only its clip (and sidecar) goes.
  RecordedAudioRetention.finish(keptFirst, outcome: .transcribed, temporaryDirectory: temp)
  #expect(RecordedAudioRetention.retained(retryId: "retry-1", temporaryDirectory: temp) == nil)
  #expect(RecordedAudioRetention.retained(retryId: "retry-2", temporaryDirectory: temp)?.url == keptSecond)
}

@Test func aClipPastTheOneDayRetentionCanNoLongerBeRetried() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-old-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  _ = RecordedAudioRetention.finish(try recordedFile(in: temp), outcome: .failed, tag: tag("old"), temporaryDirectory: temp)
  let later = Date().addingTimeInterval(RecordedAudioRetention.retryLifetime + 60)

  #expect(RecordedAudioRetention.retained(retryId: "old", temporaryDirectory: temp, now: later) == nil)
  #expect(audioFiles(under: temp).isEmpty)
}

@Test func anUntaggedFailureKeepsNothing() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-untagged-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  #expect(RecordedAudioRetention.finish(try recordedFile(in: temp), outcome: .failed, temporaryDirectory: temp) == nil)
  #expect(audioFiles(under: temp).isEmpty)
}

@Test func discardDeletesOnlyTheClipOfThatRetryId() throws {
  let temp = FileManager.default.temporaryDirectory.appendingPathComponent("audit-discard-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: temp) }
  _ = RecordedAudioRetention.finish(try recordedFile(in: temp), outcome: .failed, tag: tag("retry-1"), temporaryDirectory: temp)
  _ = RecordedAudioRetention.finish(try recordedFile(in: temp), outcome: .failed, tag: tag("retry-2"), temporaryDirectory: temp)

  #expect(RecordedAudioRetention.discard(retryId: "retry-1", temporaryDirectory: temp))
  #expect(RecordedAudioRetention.retained(retryId: "retry-1", temporaryDirectory: temp) == nil)
  #expect(RecordedAudioRetention.retained(retryId: "retry-2", temporaryDirectory: temp) != nil)
  #expect(audioFiles(under: temp).count == 1)
  #expect(!RecordedAudioRetention.discard(retryId: "retry-1", temporaryDirectory: temp))
}
