import Foundation
import Synchronization
import Testing
@testable import PoutineCapture

// A discard is serialised with the processing pass: a capture discarded while a pass works on
// it never lands in the vault (skipped, or its fresh files taken back), and its outbox entry
// goes only after the pass is done with it.

/// A gate a test opens once the discard is under way.
private actor Gate {
  private var open = false
  private var waiters: [CheckedContinuation<Void, Never>] = []

  func wait() async {
    if open { return }
    await withCheckedContinuation { waiters.append($0) }
  }

  func release() {
    open = true
    waiters.forEach { $0.resume() }
    waiters = []
  }
}

private final class Entered: Sendable {
  private struct State {
    var value = false
  }
  private let state = Mutex(State())
  var entered: Bool {
    get { state.withLock { s in s.value } }
    set { state.withLock { s in s.value = newValue } }
  }
}

private struct GatedTranscriber: CaptureTranscribing {
  let gate: Gate
  let entered: Entered

  func transcribe(audioURL: URL) async throws -> String {
    entered.entered = true
    await gate.wait()
    return "Pick up the dry cleaning"
  }
}

private func vaultFiles(_ root: URL) -> [String] {
  (FileManager.default.subpaths(atPath: root.path) ?? []).filter { path in
    var isDirectory: ObjCBool = false
    return FileManager.default.fileExists(atPath: root.appendingPathComponent(path).path, isDirectory: &isDirectory) && !isDirectory.boolValue
  }
}

private func waitUntil(_ condition: () -> Bool) async {
  for _ in 0 ..< 400 where !condition() {
    try? await Task.sleep(nanoseconds: 5_000_000)
  }
}

@Test func aDiscardDuringTranscriptionKeepsTheCaptureOutOfTheVault() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let gate = Gate()
  let entered = Entered()
  let processor = CaptureProcessor(
    outbox: outbox,
    transcriber: GatedTranscriber(gate: gate, entered: entered),
    vault: { CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }) }
  )
  let spool = try outbox.startRecording(id: "voice-discard", source: "action_button", sampleRate: 16_000, channels: 1)
  try spool.append(pcm16LE: Data(repeating: 1, count: 3_200))
  try spool.close()
  try outbox.finishRecording(id: "voice-discard")

  async let pass = processor.processOutstanding()
  await waitUntil { entered.entered }
  async let discarded: Void = processor.discard(id: "voice-discard")
  try? await Task.sleep(nanoseconds: 20_000_000)
  await gate.release()
  let report = await pass
  try await discarded

  #expect(report.saved.isEmpty)
  #expect(outbox.item(id: "voice-discard") == nil)
  #expect(vaultFiles(vault).isEmpty, "nothing of a discarded capture is written")
}

/// Holds the vault write until released, like a long queue job.
private final class GatedWriter: CaptureVaultWriting, Sendable {
  let base: CaptureDirectoryVaultWriter
  let gate: Gate
  let entered = Entered()

  private struct State {
    var first = true
  }
  private let state = Mutex(State())
  init(root: URL, gate: Gate) {
    base = CaptureDirectoryVaultWriter(root: root, referrers: { _ in [] })
    self.gate = gate
  }

  var rootPath: String { base.rootPath }

  func apply(_ change: CaptureVaultChange) async throws -> CaptureVaultChangeOutcome {
    let outcome = try await base.apply(change)
    if state.withLock({ s in defer { s.first = false }; return s.first }) {
      entered.entered = true
      await gate.wait()
    }
    return outcome
  }

  func referrers(of ids: [String]) async -> [String]? { [] }
}

@Test func aDiscardDuringTheVaultWriteTakesTheFreshFilesBack() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  let gate = Gate()
  let writer = GatedWriter(root: vault, gate: gate)
  let processor = CaptureProcessor(outbox: outbox, transcriber: GatedTranscriber(gate: gate, entered: Entered()), vault: { writer })
  try outbox.add(CaptureItem(id: "typed-discard", source: "in_app", text: "Return the library books. They are due Friday."))

  async let pass = processor.processOutstanding()
  await waitUntil { writer.entered.entered }
  async let discarded: Void = processor.discard(id: "typed-discard")
  try? await Task.sleep(nanoseconds: 20_000_000)
  await gate.release()
  let report = await pass
  try await discarded

  #expect(report.saved.isEmpty)
  #expect(outbox.item(id: "typed-discard") == nil)
  let ids = CaptureObjectIds(captureId: "typed-discard")
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("task/\(ids.task).toml").path))
  #expect(!FileManager.default.fileExists(atPath: vault.appendingPathComponent("note/\(ids.note).md").path))
}
