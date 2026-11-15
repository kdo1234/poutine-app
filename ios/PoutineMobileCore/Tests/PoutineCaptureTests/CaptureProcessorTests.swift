import Foundation
import Synchronization
import Testing
@testable import PoutineCapture

// Q1 capture processing: outbox → (transcribe) → vault, retryable and
// idempotent (dedupe by capture id), never keeping audio once its transcript
// is saved, waiting for unlock and for a vault.

private let audioExtensions: Set<String> = ["wav", "m4a", "caf", "aiff", "mp4", "opus", "webm"]

private func files(under root: URL) -> [URL] {
  (FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)?.allObjects as? [URL] ?? [])
    .filter { !$0.hasDirectoryPath }
}

private func vaultFile(_ root: URL, _ relativePath: String) throws -> String {
  try String(contentsOf: root.appendingPathComponent(relativePath), encoding: .utf8)
}

private struct FakeTranscriber: CaptureTranscribing {
  var transcript: String
  var error: Error?

  func transcribe(audioURL: URL) async throws -> String {
    if let error { throw error }
    #expect(FileManager.default.fileExists(atPath: audioURL.path))
    return transcript
  }
}

private struct TranscriptionFailed: Error {}

/// Dies (throws) after `failAfter` successful file writes, like a kill mid vault write.
final class FlakyVaultWriter: CaptureVaultWriting, Sendable {
  /// Counts file writes and fails once `failAfter` were made.
  private struct State {
    var applies = 0
  }
  private let state = Mutex(State())
  private(set) var applies: Int {
    get { state.withLock { $0.applies } }
    set { state.withLock { s in s.applies = newValue } }
  }
  private final class Counter: Sendable {
    private struct State { var count = 0 }
    private let state = Mutex(State())
    let failAfter: Int?
    init(failAfter: Int?) { self.failAfter = failAfter }
    func recordWrite() throws {
      try state.withLock { s in
        if let failAfter, s.count >= failAfter { throw CocoaError(.fileWriteUnknown) }
        s.count += 1
      }
    }
    var count: Int { state.withLock { $0.count } }
  }

  private let counter: Counter
  private let base: CaptureDirectoryVaultWriter

  init(root: URL, failAfter: Int?, referrers: @escaping @Sendable ([String]) -> [String]? = { _ in [] }) {
    let counter = Counter(failAfter: failAfter)
    self.counter = counter
    base = CaptureDirectoryVaultWriter(root: root, referrers: referrers) { step in
      guard case .willWrite = step else { return }
      try counter.recordWrite()
    }
  }

  var writes: Int { counter.count }
  var rootPath: String { base.rootPath }

  func apply(_ change: CaptureVaultChange) async throws -> CaptureVaultChangeOutcome {
    state.withLock { s in s.applies += 1 }
    return try await base.apply(change)
  }

  func referrers(of ids: [String]) async -> [String]? { await base.referrers(of: ids) }
}

private func makeProcessor(
  outbox: CaptureOutbox,
  vaultRoot: URL?,
  transcriber: any CaptureTranscribing = FakeTranscriber(transcript: ""),
  unlocked: Bool = true,
  writer: (any CaptureVaultWriting)? = nil
) -> CaptureProcessor {
  let resolved: (any CaptureVaultWriting)? = writer ?? vaultRoot.map { CaptureDirectoryVaultWriter(root: $0, referrers: { _ in [] }) }
  return CaptureProcessor(
    outbox: outbox,
    transcriber: transcriber,
    vault: { resolved },
    isProtectedDataAvailable: { unlocked },
    now: { Date(timeIntervalSince1970: 1_790_000_000) }
  )
}

@Test func voiceAndTypedCapturesDefaultToTasksFromTheRules() {
  installTomlFieldRuntimeForTests()
  #expect(QuickCaptureRules.defaultObjectKind == .task)
  #expect(CaptureTarget.captureDefault == .task)
}

@Test func firstSentenceBecomesTheTitle() {
  installTomlFieldRuntimeForTests()
  #expect(CaptureTitle.firstSentence(of: "Buy milk. Then eggs.") == "Buy milk")
  #expect(CaptureTitle.firstSentence(of: "  Can you call Bob? He asked twice.") == "Can you call Bob?")
  #expect(CaptureTitle.firstSentence(of: "Line one\nline two") == "Line one")
  #expect(CaptureTitle.firstSentence(of: "Pay 3.50 to Ana") == "Pay 3.50 to Ana")
  #expect(CaptureTitle.firstSentence(of: "") == "")
  let long = String(repeating: "word ", count: 40)
  #expect(CaptureTitle.firstSentence(of: long).count <= 80)
}

@Test func objectIdsAreDerivedFromTheCaptureIdAndMatchTheSchemas() {
  installTomlFieldRuntimeForTests()
  let ids = CaptureObjectIds(captureId: "3F2A9C1E-77B0-4C1D-9E2F-000000000001")
  #expect(ids.task.range(of: "^task_[a-z0-9]+$", options: .regularExpression) != nil)
  #expect(ids.note.range(of: "^note_[a-z0-9]+$", options: .regularExpression) != nil)
  #expect(ids.source.range(of: "^source_[a-z0-9_]+$", options: .regularExpression) != nil)
  #expect(ids.linkedFileSource(0).range(of: "^source_[a-z0-9_]+$", options: .regularExpression) != nil)
  #expect(ids.linkedFileSource(0) != ids.source)
  #expect(ids == CaptureObjectIds(captureId: "3F2A9C1E-77B0-4C1D-9E2F-000000000001"))
  #expect(ids.task != CaptureObjectIds(captureId: "3F2A9C1E-77B0-4C1D-9E2F-000000000002").task)
}

@Test func typedCaptureLandsAsATaskWithItsFullTextInALinkedNote() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "typed-1", source: "in_app", text: "Call Susie tomorrow. Ask about the vendor notes."))

  let report = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  #expect(report.saved == ["typed-1"])
  let ids = CaptureObjectIds(captureId: "typed-1")
  let task = try vaultFile(vault, "task/\(ids.task).toml")
  #expect(task.contains("format = \"poutine.task.v1\""))
  #expect(task.contains("name = \"Call Susie tomorrow\""))
  #expect(task.contains("projectId = \"project_inbox\""))
  #expect(task.contains("status = \"new\""))
  let note = try vaultFile(vault, "note/\(ids.note).md")
  #expect(note.contains("taskId = \"\(ids.task)\""))
  #expect(note.contains("Call Susie tomorrow. Ask about the vendor notes."))
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("project/project_inbox.toml").path))
  #expect(outbox.item(id: "typed-1")?.state == .saved)
}

@Test func aOneSentenceTaskNeedsNoLinkedNote() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "short", source: "in_app", text: "Water the plants"))

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(CaptureObjectIds(captureId: "short").task).toml").path))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("note").path))
}

@Test func voiceCaptureIsTranscribedAndNoAudioIsLeftAnywhere() async throws {
  installTomlFieldRuntimeForTests()
  let outboxDirectory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: outboxDirectory)
  let vault = makeOutboxDirectory("vault")
  let spool = try outbox.startRecording(id: "voice-1", source: "action_button", sampleRate: 16_000, channels: 1)
  try spool.append(samples: sineSamples(seconds: 1))
  try spool.close()
  try outbox.finishRecording(id: "voice-1")

  let report = await makeProcessor(
    outbox: outbox,
    vaultRoot: vault,
    transcriber: FakeTranscriber(transcript: "Book the dentist. Tuesday works.")
  ).processOutstanding()

  #expect(report.saved == ["voice-1"])
  #expect(try vaultFile(vault, "task/\(CaptureObjectIds(captureId: "voice-1").task).toml").contains("name = \"Book the dentist\""))
  let audio = (files(under: outboxDirectory) + files(under: vault)).filter { audioExtensions.contains($0.pathExtension.lowercased()) }
  #expect(audio.isEmpty, "never keep audio once the transcript is saved: \(audio)")
}

@Test func failedTranscriptionKeepsTheAudioInTheOutboxForARetry() async throws {
  installTomlFieldRuntimeForTests()
  let outboxDirectory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: outboxDirectory)
  let vault = makeOutboxDirectory("vault")
  let spool = try outbox.startRecording(id: "voice-2", source: "control", sampleRate: 16_000, channels: 1)
  try spool.append(samples: sineSamples(seconds: 0.5))
  try spool.close()
  try outbox.finishRecording(id: "voice-2")

  let report = await makeProcessor(outbox: outbox, vaultRoot: vault, transcriber: FakeTranscriber(transcript: "", error: TranscriptionFailed())).processOutstanding()

  #expect(report.failed.keys.contains("voice-2"))
  let item = try #require(outbox.item(id: "voice-2"))
  #expect(item.state == .failed)
  #expect(item.lastError?.isEmpty == false)
  #expect(outbox.audioURL(for: item) != nil, "audio stays in the outbox")
  #expect(files(under: vault).filter { audioExtensions.contains($0.pathExtension) }.isEmpty, "never moved into the vault")

  let retry = await makeProcessor(outbox: outbox, vaultRoot: vault, transcriber: FakeTranscriber(transcript: "Retry worked")).processOutstanding()
  #expect(retry.saved == ["voice-2"])
  #expect(files(under: outboxDirectory).filter { audioExtensions.contains($0.pathExtension) }.isEmpty)
}

@Test func killDuringTheVaultWriteLeavesNoDuplicateAndNoLoss() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "kill-1", source: "in_app", text: "First sentence here. And more detail after it."))

  let dying = FlakyVaultWriter(root: vault, failAfter: 1)
  let first = await makeProcessor(outbox: outbox, vaultRoot: nil, writer: dying).processOutstanding()
  #expect(first.saved.isEmpty)
  #expect(outbox.item(id: "kill-1")?.isOutstanding == true)

  let second = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(second.saved == ["kill-1"])
  let third = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(third.saved.isEmpty, "an already saved capture is not written again")

  let rootPath = vault.resolvingSymlinksInPath().path + "/"
  let written = files(under: vault).map { $0.resolvingSymlinksInPath().path.replacingOccurrences(of: rootPath, with: "") }.sorted()
  let ids = CaptureObjectIds(captureId: "kill-1")
  #expect(written == ["note/\(ids.note).md", "project/project_inbox.toml", "task/\(ids.task).toml"].sorted())
}

@Test func lockedPhoneKeepsCapturesPendingUntilUnlock() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "locked", source: "action_button", text: "Captured while locked"))

  let locked = await makeProcessor(outbox: outbox, vaultRoot: vault, unlocked: false).processOutstanding()
  #expect(locked.waitingForUnlock)
  #expect(files(under: vault).isEmpty)
  #expect(outbox.item(id: "locked")?.state == .pending)

  let unlocked = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(unlocked.saved == ["locked"])
}

@Test func noVaultKeepsCapturesPendingWithoutAnError() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  try outbox.add(CaptureItem(id: "novault", source: "in_app", text: "Later"))
  let report = await makeProcessor(outbox: outbox, vaultRoot: nil).processOutstanding()
  #expect(report.waitingForVault)
  #expect(outbox.item(id: "novault")?.state == .pending)
  #expect(outbox.item(id: "novault")?.lastError == nil)
}

@Test func capturesWaitingForTheirVaultSayWhyAndStayPending() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  try outbox.add(CaptureItem(id: "waits", source: "watch", text: "Book the dentist"))
  let processor = CaptureProcessor(outbox: outbox, transcriber: FakeTranscriber(transcript: ""), availability: { .waiting(reason: "Waiting for “Work”: not reachable") })

  let report = await processor.processOutstanding()

  #expect(report.waitingForVault)
  #expect(outbox.item(id: "waits")?.state == .pending)
  #expect(outbox.item(id: "waits")?.notice == "Waiting for “Work”: not reachable")
}

@Test func aCaptureSavedOutsideItsVaultSaysWhere() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "fallback", source: "watch", text: "Book the dentist"))
  let writer = CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] })
  let processor = CaptureProcessor(outbox: outbox, transcriber: FakeTranscriber(transcript: ""), availability: { .ready(writer, notice: "“Old” is no longer on this device, so this was saved to the main vault.") })

  _ = await processor.processOutstanding()

  #expect(outbox.item(id: "fallback")?.state == .saved)
  #expect(outbox.item(id: "fallback")?.notice?.contains("no longer on this device") == true)
}

@Test func makeNoteConvertsASavedTaskIntoANote() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "convert", source: "in_app", text: "Idea for the offsite. Maybe a boat trip."))
  let processor = makeProcessor(outbox: outbox, vaultRoot: vault)
  _ = await processor.processOutstanding()

  let converted = try await processor.makeNote(id: "convert")

  let ids = CaptureObjectIds(captureId: "convert")
  #expect(converted.target == .note)
  #expect(converted.saved?.objectId == ids.note)
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
  let note = try vaultFile(vault, "note/\(ids.note).md")
  #expect(!note.contains("taskId"))
  #expect(note.contains("Idea for the offsite. Maybe a boat trip."))
}

@Test func makeNoteBeforeProcessingJustChangesTheTarget() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "early", source: "in_app", text: "Just a thought"))
  let processor = makeProcessor(outbox: outbox, vaultRoot: nil)
  #expect(try await processor.makeNote(id: "early").target == .note)

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/\(CaptureObjectIds(captureId: "early").note).md").path))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("task").path))
}

@Test func sharedLinkBecomesAWebSource() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "link", source: "share", target: .source, text: "Selected quote", url: "https://example.com/a?b=1", title: "Example \"page\""))

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  let sourceId = try #require(SourceUriIdentity.sourceId(forWebUri: "https://example.com/a?b=1"))
  let source = try vaultFile(vault, "source/\(sourceId).toml")
  #expect(source.contains("format = \"poutine.source.v1\""))
  #expect(source.contains("mediaType = \"web\""))
  #expect(source.contains("uri = \"https://example.com/a?b=1\""))
  #expect(source.contains("name = \"Example \\\"page\\\"\""))
  let note = try vaultFile(vault, "note/\(ClipIdentity.companionNoteId(forSourceId: sourceId)).md")
  #expect(note.contains("sourceId = \"\(sourceId)\""))
  #expect(note.contains("Selected quote"), "the shared text is the source's linked note")
}

@Test func aSharedLinkKeepsTheProjectChosenInTheShareSheet() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let shared = try ShareCaptureMapper.capture(from: [.url(try #require(URL(string: "https://example.com/plan")))], projectId: "project_house", id: "link-project")
  try outbox.add(shared.item)

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  let saved = try #require(outbox.item(id: "link-project")?.saved)
  let source = try vaultFile(vault, saved.relativePaths[0])
  #expect(source.contains("projectId = \"project_house\""))
}

@Test func sharedFileBecomesASourceInTheChosenProject() async throws {
  installTomlFieldRuntimeForTests()
  let outboxDirectory = makeOutboxDirectory()
  let outbox = CaptureOutbox(directory: outboxDirectory)
  let vault = makeOutboxDirectory("vault")
  let bytes = Data([9, 9, 9])
  try outbox.add(
    CaptureItem(id: "file", source: "share", target: .source, text: "Receipt", projectId: "project_house"),
    attachments: [CaptureAttachmentInput(data: bytes, originalName: "receipt.pdf", mimeType: "application/pdf")]
  )

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  let hash = SourceFileCapture.contentHash(of: bytes)
  let sourceId = SourceFileCapture.sourceId(contentHash: hash)
  let saved = try #require(outbox.item(id: "file")?.saved)
  #expect(saved.target == .source)
  #expect(saved.objectId == sourceId)
  let source = try vaultFile(vault, "source/\(sourceId).toml")
  #expect(source.contains("mediaType = \"pdf\""))
  #expect(source.contains("originalFileName = \"receipt.pdf\""))
  #expect(source.contains("mimeType = \"application/pdf\""))
  #expect(source.contains("contentHash = \"\(hash)\""))
  #expect(source.contains("assetPath = \"assets/\(sourceId)/receipt.pdf\""))
  #expect(source.contains("projectId = \"project_house\""))
  #expect(!source.contains("extractionStatus"))
  #expect(!source.contains("readableText"))
  #expect(!source.contains("readableExtractor"))
  #expect(try Data(contentsOf: vault.appendingPathComponent("assets/\(sourceId)/receipt.pdf")) == bytes)
  let note = try vaultFile(vault, "note/\(ClipIdentity.companionNoteId(forSourceId: sourceId)).md")
  #expect(note.contains("sourceId = \"\(sourceId)\""))
  #expect(note.contains("Receipt"))
  #expect(!note.contains("poutine://object/"))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("attachment").path))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("project/project_inbox.toml").path))
  #expect(files(under: outboxDirectory).filter { $0.path.contains("/attachments/") }.isEmpty, "the outbox copy is dropped once saved")
}

@Test func aLinkedSharedFileGetsAFreshSourceWithItsLinksAndAnImageHasNoText() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let png = Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  try outbox.add(
    CaptureItem(id: "linked", source: "share", target: .source, projectId: "project_house", taskId: "task_a", people: ["person_a", " person_a ", "person_b"], chatId: "chat_a"),
    attachments: [CaptureAttachmentInput(data: png, originalName: "photo.png", mimeType: "image/png")]
  )

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  let sourceId = CaptureObjectIds(captureId: "linked").linkedFileSource(0)
  #expect(try #require(outbox.item(id: "linked")?.saved).objectId == sourceId)
  #expect(sourceId != SourceFileCapture.sourceId(contentHash: SourceFileCapture.contentHash(of: png)))
  let source = try vaultFile(vault, "source/\(sourceId).toml")
  #expect(source.contains("mediaType = \"image\""))
  #expect(source.contains("assetPath = \"assets/\(sourceId)/photo.png\""))
  #expect(source.contains("byteSize = \(png.count)"))
  #expect(source.contains("taskId = \"task_a\""))
  #expect(source.contains("chatId = \"chat_a\""))
  #expect(source.contains("projectId = \"project_house\""))
  #expect(source.contains("\"person_a\"") && source.contains("\"person_b\""))
  #expect(source.contains("extractionStatus = \"unavailable\""))
  #expect(try Data(contentsOf: vault.appendingPathComponent("assets/\(sourceId)/photo.png")) == png)
}

@Test func aSharedZipIsAnOtherSourceAndANoteWithAFileLinksASourceNotAnAttachment() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let zip = Data([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])
  try outbox.add(
    CaptureItem(id: "zipnote", source: "in_app", target: .note, text: "See this"),
    attachments: [CaptureAttachmentInput(data: zip, originalName: "bundle.zip", mimeType: "application/zip")]
  )

  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()

  let sourceId = SourceFileCapture.sourceId(contentHash: SourceFileCapture.contentHash(of: zip))
  let source = try vaultFile(vault, "source/\(sourceId).toml")
  #expect(source.contains("mediaType = \"other\""))
  #expect(source.contains("assetPath = \"assets/\(sourceId)/bundle.zip\""))
  let noteId = try #require(outbox.item(id: "zipnote")?.saved).objectId
  #expect(try vaultFile(vault, "note/\(noteId).md").contains("poutine://object/\(sourceId)"))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("attachment").path))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("assets/attachments").path))
}

@Test func processingOrderIsOldestFirstAndRecordingsInProgressAreSkipped() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "b", createdAt: Date(timeIntervalSince1970: 20), source: "in_app", text: "Second"))
  try outbox.add(CaptureItem(id: "a", createdAt: Date(timeIntervalSince1970: 10), source: "in_app", text: "First"))
  _ = try outbox.startRecording(id: "live", source: "in_app", sampleRate: 16_000, channels: 1)

  let report = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(report.saved == ["a", "b"])
  #expect(outbox.item(id: "live")?.state == .recording)
}

// Wave 7: a processed capture must end up like an in-app save — committed (one
// commit per capture) and handed to the app's index — not just written.

private struct PublishFailed: Error {}

private actor RecordingPublisher: CaptureVaultPublishing {
  private(set) var publications: [CaptureVaultPublication] = []
  private var failuresLeft: Int

  init(failures: Int = 0) {
    failuresLeft = failures
  }

  func publish(_ publication: CaptureVaultPublication) async throws {
    if failuresLeft > 0 {
      failuresLeft -= 1
      throw PublishFailed()
    }
    publications.append(publication)
  }
}

private func makePublishingProcessor(
  outbox: CaptureOutbox,
  writer: any CaptureVaultWriting,
  publisher: any CaptureVaultPublishing,
  unlocked: Bool = true
) -> CaptureProcessor {
  CaptureProcessor(
    outbox: outbox,
    transcriber: FakeTranscriber(transcript: ""),
    vault: { writer },
    isProtectedDataAvailable: { unlocked },
    now: { Date(timeIntervalSince1970: 1_790_000_000) },
    publisher: publisher
  )
}

@Test func aProcessedCaptureIsPublishedOnceWithEveryFileItWrote() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let publisher = RecordingPublisher()
  let processor = makePublishingProcessor(outbox: outbox, writer: CaptureDirectoryVaultWriter(root: vault), publisher: publisher)
  try outbox.add(CaptureItem(id: "pub-1", source: "action_button", text: "Call Susie tomorrow. Ask about the vendor notes."))

  let report = await processor.processOutstanding()

  #expect(report.saved == ["pub-1"])
  #expect(report.published == ["pub-1"])
  let ids = CaptureObjectIds(captureId: "pub-1")
  let publications = await publisher.publications
  #expect(publications.count == 1)
  let publication = try #require(publications.first)
  #expect(publication.captureId == "pub-1")
  #expect(publication.vaultRoot == CaptureDirectoryVaultWriter(root: vault).rootPath)
  #expect(outbox.item(id: "pub-1")?.saved?.relativePaths.sorted() == ["note/\(ids.note).md", "project/project_inbox.toml", "task/\(ids.task).toml"].sorted())
  #expect(outbox.item(id: "pub-1")?.saved?.publishedAt != nil)

  let again = await processor.processOutstanding()
  #expect(again.published.isEmpty, "deduped by capture id: a published capture is never published again")
  #expect(await publisher.publications.count == 1)
}

@Test func everyCaptureIsPublishedOnItsOwnInOrder() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let publisher = RecordingPublisher()
  let processor = makePublishingProcessor(outbox: outbox, writer: CaptureDirectoryVaultWriter(root: makeOutboxDirectory("vault")), publisher: publisher)
  try outbox.add(CaptureItem(id: "b", createdAt: Date(timeIntervalSince1970: 20), source: "watch", text: "Second"))
  try outbox.add(CaptureItem(id: "a", createdAt: Date(timeIntervalSince1970: 10), source: "share", text: "First"))

  let report = await processor.processOutstanding()

  #expect(report.published == ["a", "b"])
  #expect(await publisher.publications.map(\.captureId) == ["a", "b"], "one hand-off (one commit) per capture")
}

@Test func aFailedPublishKeepsTheCaptureSavedAndIsRetriedWithoutRewritingIt() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let writer = FlakyVaultWriter(root: vault, failAfter: nil)
  let publisher = RecordingPublisher(failures: 1)
  let processor = makePublishingProcessor(outbox: outbox, writer: writer, publisher: publisher)
  try outbox.add(CaptureItem(id: "retry-pub", source: "control", text: "Water the plants"))

  let first = await processor.processOutstanding()
  #expect(first.saved == ["retry-pub"])
  #expect(first.publishFailed.keys.contains("retry-pub"))
  #expect(outbox.item(id: "retry-pub")?.state == .saved)
  #expect(outbox.item(id: "retry-pub")?.saved?.publishedAt == nil)
  let writesAfterSave = writer.writes

  let second = await processor.processOutstanding()
  #expect(second.saved.isEmpty)
  #expect(second.published == ["retry-pub"])
  #expect(writer.writes == writesAfterSave, "the retry only publishes; the vault files are not written again")
  #expect(await publisher.publications.map(\.captureId) == ["retry-pub"])
}

@Test func capturesSavedWithoutPublishingArePublishedOnTheNextPass() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "legacy", source: "in_app", text: "Saved by an older build"))
  // An older build (or a kill right after the save) left it saved but never committed/indexed.
  _ = await makeProcessor(outbox: outbox, vaultRoot: vault).processOutstanding()
  #expect(outbox.item(id: "legacy")?.state == .saved)

  let publisher = RecordingPublisher()
  let locked = await makePublishingProcessor(outbox: outbox, writer: CaptureDirectoryVaultWriter(root: vault), publisher: publisher, unlocked: false).processOutstanding()
  #expect(locked.waitingForUnlock)
  #expect(await publisher.publications.isEmpty)

  let report = await makePublishingProcessor(outbox: outbox, writer: CaptureDirectoryVaultWriter(root: vault), publisher: publisher).processOutstanding()
  #expect(report.published == ["legacy"])
  #expect(await publisher.publications.map(\.captureId) == ["legacy"])
  #expect(outbox.item(id: "legacy")?.saved?.relativePaths.sorted() == ["project/project_inbox.toml", "task/\(CaptureObjectIds(captureId: "legacy").task).toml"])
}

@Test func makeNotePublishesTheNoteAndTheRemovedTask() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let publisher = RecordingPublisher()
  let processor = makePublishingProcessor(outbox: outbox, writer: CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }), publisher: publisher)
  try outbox.add(CaptureItem(id: "convert-pub", source: "in_app", text: "Idea for the offsite. Maybe a boat trip."))
  _ = await processor.processOutstanding()

  let converted = try await processor.makeNote(id: "convert-pub")

  let ids = CaptureObjectIds(captureId: "convert-pub")
  let publications = await publisher.publications
  #expect(publications.count == 2)
  #expect(publications.last?.captureId == "convert-pub")
  #expect(converted.saved?.relativePaths.contains("note/\(ids.note).md") == true)
  #expect(converted.saved?.removedPaths == ["task/\(ids.task).toml"])
  #expect(converted.saved?.publishedAt != nil)
}

/// Takes a while, like a commit: an overlapping pass would publish the capture again.
private actor SlowPublisher: CaptureVaultPublishing {
  private(set) var publications: [String] = []

  func publish(_ publication: CaptureVaultPublication) async throws {
    try await Task.sleep(nanoseconds: 50_000_000)
    publications.append(publication.captureId)
  }
}

@Test func overlappingPassesSaveAndPublishACaptureOnce() async throws {
  installTomlFieldRuntimeForTests()
  // Launch, foreground and the new capture itself each trigger a pass (seen on the
  // simulator as three "processed saved=1 published=5" lines for one capture).
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let writer = FlakyVaultWriter(root: makeOutboxDirectory("vault"), failAfter: nil)
  let publisher = SlowPublisher()
  let processor = makePublishingProcessor(outbox: outbox, writer: writer, publisher: publisher)
  try outbox.add(CaptureItem(id: "overlap", source: "action_button", text: "Renew the parking permit. The office opens at nine."))

  async let first = processor.processOutstanding()
  async let second = processor.processOutstanding()
  async let third = processor.processOutstanding()
  let reports = await [first, second, third]

  #expect(reports.flatMap(\.saved) == ["overlap"])
  #expect(reports.flatMap(\.published) == ["overlap"])
  #expect(await publisher.publications == ["overlap"])
  #expect(writer.writes == 3, "task, linked note and inbox project written once")
}
