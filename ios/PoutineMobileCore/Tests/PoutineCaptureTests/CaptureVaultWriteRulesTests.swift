import Foundation
import Synchronization
import Testing
@testable import PoutineCapture

// Capture writes never overwrite unconditionally: new capture objects are create-only (a retry
// recognises its own earlier write, edits included), the Inbox project is written only when
// missing (decided inside the write job), and "Make note" compares before it writes or
// deletes, and deletes the task only when nothing else links to it (READ-2, READ-3, STORE-4).

private func text(_ root: URL, _ path: String) throws -> String {
  try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
}

private func write(_ root: URL, _ path: String, _ content: String) throws {
  let url = root.appendingPathComponent(path)
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try content.write(to: url, atomically: true, encoding: .utf8)
}

private struct Silent: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}

private func processor(_ outbox: CaptureOutbox, _ writer: any CaptureVaultWriting) -> CaptureProcessor {
  CaptureProcessor(outbox: outbox, transcriber: Silent(), vault: { writer }, now: { Date(timeIntervalSince1970: 1_790_000_000) })
}

/// The outbox lost its `saved` record after the vault write (the update failed, or a kill).
private func forgetSaved(_ outbox: CaptureOutbox, _ id: String) throws {
  _ = try outbox.update(id: id) { item in
    item.state = .failed
    item.saved = nil
  }
}

@Test func aCaptureIsOneWriteJob() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let writer = FlakyVaultWriter(root: makeOutboxDirectory("vault"), failAfter: nil)
  try outbox.add(CaptureItem(id: "one-job", source: "in_app", text: "Book the venue. It needs a deposit by Friday."))

  _ = await processor(outbox, writer).processOutstanding()

  #expect(writer.writes == 3, "task, linked note and Inbox project")
  #expect(writer.applies == 1, "one job (one change report, one commit) for the whole capture")
}

@Test func aRetryAfterTheSavedRecordWasLostKeepsTheUsersEdits() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let writer = CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] })
  try outbox.add(CaptureItem(id: "retry-edit", source: "in_app", text: "Call the plumber. Ask about the boiler."))
  _ = await processor(outbox, writer).processOutstanding()
  let ids = CaptureObjectIds(captureId: "retry-edit")
  let taskPath = "task/\(ids.task).toml"
  let edited = try text(vault, taskPath).replacingOccurrences(of: "name = \"Call the plumber\"", with: "name = \"Call the plumber on Monday\"")
  try write(vault, taskPath, edited)
  try forgetSaved(outbox, "retry-edit")

  let report = await processor(outbox, writer).processOutstanding()

  #expect(report.saved == ["retry-edit"], "its own earlier write counts as saved")
  #expect(try text(vault, taskPath) == edited, "the retry never writes over the edit")
}

@Test func aForeignFileAtTheCapturesPathIsAClashNotAnOverwrite() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let ids = CaptureObjectIds(captureId: "clash")
  let foreign = "format = \"poutine.task.v1\"\nid = \"\(ids.task)\"\ncreatedAt = \"2020-01-01T00:00:00.000Z\"\nname = \"Someone else's\"\n"
  try write(vault, "task/\(ids.task).toml", foreign)
  try outbox.add(CaptureItem(id: "clash", source: "in_app", text: "Mine"))

  let report = await processor(outbox, CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] })).processOutstanding()

  #expect(report.saved.isEmpty)
  #expect(report.failed["clash"] != nil)
  #expect(outbox.item(id: "clash")?.isOutstanding == true, "kept in the outbox, never dropped")
  #expect(try text(vault, "task/\(ids.task).toml") == foreign)
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("project/project_inbox.toml").path), "nothing of the capture was written")
}

@Test func theInboxProjectIsWrittenOnlyWhenMissing() throws {
  installTomlFieldRuntimeForTests()
  let vault = makeOutboxDirectory("vault")
  try write(vault, InboxProject.relativePath, "name = \"My renamed inbox\"\n")
  let change = CaptureVaultChange(captureId: "inbox", writes: [
    CaptureFileWrite(relativePath: InboxProject.relativePath, content: .text(InboxProject.toml(timestamp: "2026-01-01T00:00:00.000Z")), rule: .createIfMissing),
  ])
  let decision = try CaptureVaultChangeDecision.decide(change) { path in
    let url = vault.appendingPathComponent(path)
    return FileManager.default.fileExists(atPath: url.path) ? try Data(contentsOf: url) : nil
  }
  #expect(decision == .write(.init(writes: [], kept: [], removals: [])))
}

private func savedTask(_ id: String, referrers: @escaping @Sendable ([String]) -> [String]? = { _ in [] }) async throws -> (CaptureOutbox, URL, CaptureProcessor) {
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let processor = processor(outbox, CaptureDirectoryVaultWriter(root: vault, referrers: referrers))
  try outbox.add(CaptureItem(id: id, source: "in_app", text: "Plan the offsite. Maybe a boat trip."))
  _ = await processor.processOutstanding()
  return (outbox, vault, processor)
}

@Test func makeNoteRefusesWhenTheTaskWasEditedSinceTheCapture() async throws {
  installTomlFieldRuntimeForTests()
  let (outbox, vault, processor) = try await savedTask("mn-task-edited")
  let ids = CaptureObjectIds(captureId: "mn-task-edited")
  let taskPath = "task/\(ids.task).toml"
  let edited = try text(vault, taskPath).replacingOccurrences(of: "status = \"new\"", with: "status = \"in_progress\"")
  try write(vault, taskPath, edited)
  let noteBefore = try text(vault, "note/\(ids.note).md")

  await #expect(throws: CaptureVaultChangeError.self) { try await processor.makeNote(id: "mn-task-edited") }

  #expect(try text(vault, taskPath) == edited, "the edited task is kept")
  #expect(try text(vault, "note/\(ids.note).md") == noteBefore, "nothing was written")
  #expect(outbox.item(id: "mn-task-edited")?.target == .task)
}

@Test func makeNoteRefusesWhenTheLinkedNoteWasEditedSinceTheCapture() async throws {
  installTomlFieldRuntimeForTests()
  let (_, vault, processor) = try await savedTask("mn-note-edited")
  let ids = CaptureObjectIds(captureId: "mn-note-edited")
  let notePath = "note/\(ids.note).md"
  let edited = try text(vault, notePath) + "My own paragraph.\n"
  try write(vault, notePath, edited)

  await #expect(throws: CaptureVaultChangeError.self) { try await processor.makeNote(id: "mn-note-edited") }

  #expect(try text(vault, notePath) == edited)
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
}

@Test func makeNoteKeepsATaskOtherObjectsLinkTo() async throws {
  installTomlFieldRuntimeForTests()
  let (_, vault, processor) = try await savedTask("mn-linked", referrers: { _ in ["note_capture_own", "paper_elsewhere"] })
  let ids = CaptureObjectIds(captureId: "mn-linked")

  await #expect(throws: CaptureProcessingError.taskIsLinked(count: 2)) { try await processor.makeNote(id: "mn-linked") }
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
}

@Test func makeNoteIgnoresTheCapturesOwnLinkedNoteAsAReferrer() async throws {
  installTomlFieldRuntimeForTests()
  let ids = CaptureObjectIds(captureId: "mn-own")
  let (_, vault, processor) = try await savedTask("mn-own", referrers: { _ in [ids.note] })

  let converted = try await processor.makeNote(id: "mn-own")

  #expect(converted.target == .note)
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
}

@Test func makeNoteFailsClosedWhenTheReferrersAreUnknown() async throws {
  installTomlFieldRuntimeForTests()
  let (_, vault, processor) = try await savedTask("mn-unknown", referrers: { _ in nil })
  let ids = CaptureObjectIds(captureId: "mn-unknown")

  await #expect(throws: CaptureProcessingError.referrersUnknown) { try await processor.makeNote(id: "mn-unknown") }
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
}

@Test func aRepeatedMakeNoteRecognisesItsOwnConversion() async throws {
  installTomlFieldRuntimeForTests()
  let (outbox, vault, processor) = try await savedTask("mn-repeat")
  let ids = CaptureObjectIds(captureId: "mn-repeat")
  _ = try await processor.makeNote(id: "mn-repeat")
  let note = try text(vault, "note/\(ids.note).md")
  // The outbox update after the conversion was lost: the capture still looks like a saved task.
  _ = try outbox.update(id: "mn-repeat") { item in
    item.target = .task
    item.saved?.target = .task
    item.saved?.relativePaths = ["task/\(ids.task).toml", "note/\(ids.note).md", "project/project_inbox.toml"]
  }

  _ = try await processor.makeNote(id: "mn-repeat")

  #expect(try text(vault, "note/\(ids.note).md") == note)
  #expect(outbox.item(id: "mn-repeat")?.target == .note)
}

// capture.kill9 (seed 3): a kill between staging a file and renaming it over the target left
// Foundation's `<name>.sb-*` staging file in the object folder. The writer stages under
// `.poutine/staging/`, and its next apply sweeps what a killed one left there.
@Test func aWriteCutBetweenStagingAndRenameLeavesNoObjectFolderSiblingAndTheNextApplySweepsIt() async throws {
  installTomlFieldRuntimeForTests()
  let root = FileManager.default.temporaryDirectory.appendingPathComponent("capture-staging-\(UUID().uuidString)", isDirectory: true)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let staging = VaultStagedWrite.stagingDirectory(in: root)
  try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
  // A killed write's staged file (the process died before the rename).
  try Data("torn".utf8).write(to: staging.appendingPathComponent("killed.tmp"))
  let sawStaged = StagingFlag()
  let writer = CaptureDirectoryVaultWriter(root: root, observe: { step in
    guard case .staged(let path) = step else { return }
    // Staged complete, target untouched, nothing beside it in its folder.
    let folder = root.appendingPathComponent(path).deletingLastPathComponent()
    let siblings = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    #expect(siblings.isEmpty, "staged outside the object folder: \(siblings)")
    #expect((try? FileManager.default.contentsOfDirectory(atPath: staging.path))?.count == 1, "only this write's staging file")
    sawStaged.set()
  })
  let change = CaptureVaultChange(captureId: "c1", writes: [CaptureFileWrite(relativePath: "note/note_c1.md", content: .text("hello\n"), rule: .create(marker: nil))])
  _ = try await writer.apply(change)
  #expect(sawStaged.value)
  #expect(try String(contentsOf: root.appendingPathComponent("note/note_c1.md"), encoding: .utf8) == "hello\n")
  #expect(try FileManager.default.contentsOfDirectory(atPath: staging.path).isEmpty)
}

private final class StagingFlag: Sendable {
  private struct State {
    var stored = false
  }
  private let state = Mutex(State())
  func set() { state.withLock { s in s.stored = true } }
  var value: Bool { state.withLock { s in s.stored } }
}
