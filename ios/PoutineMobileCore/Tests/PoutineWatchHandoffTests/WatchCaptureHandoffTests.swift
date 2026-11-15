import Foundation
import os
import PoutineCapture
import PoutineJSHostJSC
import PoutineSyncCore
import PoutineWatchCore
import Testing
@testable import PoutineWatchHandoff

private func tempRoot(_ name: String) -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("\(name)-\(UUID().uuidString)", isDirectory: true)
}

/// A CAF exactly as the Watch recorder leaves it (16 kHz mono Int16 LE, data size still -1).
private func writeWatchCAF(to url: URL, samples: [Int16]) throws {
  var data = Data()
  func append<T: FixedWidthInteger>(_ value: T) {
    withUnsafeBytes(of: value.bigEndian) { data.append(contentsOf: $0) }
  }
  data.append(contentsOf: Array("caff".utf8))
  append(UInt16(1))
  append(UInt16(0))
  data.append(contentsOf: Array("desc".utf8))
  append(Int64(32))
  append(Double(16000).bitPattern)
  data.append(contentsOf: Array("lpcm".utf8))
  append(UInt32(2))
  append(UInt32(2))
  append(UInt32(1))
  append(UInt32(1))
  append(UInt32(16))
  data.append(contentsOf: Array("data".utf8))
  append(Int64(-1))
  append(UInt32(0))
  for sample in samples {
    withUnsafeBytes(of: sample.littleEndian) { data.append(contentsOf: $0) }
  }
  try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
  try data.write(to: url)
}

private func tone(seconds: Double) -> [Int16] {
  (0 ..< Int(seconds * 16000)).map { Int16(8000 * sin(2 * .pi * 330 * Double($0) / 16000)) }
}

private func audioFiles(under root: URL) -> [String] {
  let extensions: Set<String> = ["caf", "wav", "m4a", "aiff"]
  let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
  return (enumerator?.allObjects as? [URL] ?? []).filter { extensions.contains($0.pathExtension.lowercased()) }.map(\.path)
}

private struct FixedTranscriber: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String {
    "Pick up the dry cleaning. Before six."
  }
}

private final class LoopbackTransport: WatchCaptureTransport, Sendable {
  private struct State {
    var canSend = true
    var files: [(URL, [String: Any])] = []
    var infos: [[String: Any]] = []
  }
  private let state = OSAllocatedUnfairLock(uncheckedState: State())
  var canSend: Bool {
    get { state.withLockUnchecked { $0.canSend } }
    set { state.withLockUnchecked { $0.canSend = newValue } }
  }
  var files: [(URL, [String: Any])] { state.withLockUnchecked { $0.files } }
  var infos: [[String: Any]] { state.withLockUnchecked { $0.infos } }
  func outstandingCaptureIds() -> Set<String> { [] }
  func sendFile(_ url: URL, metadata: [String: Any]) {
    state.withLockUnchecked { $0.files.append((url, metadata)) }
  }
  func sendUserInfo(_ userInfo: [String: Any]) {
    state.withLockUnchecked { $0.infos.append(userInfo) }
  }
}

@Test func watchVoiceCaptureLandsInTheCaptureOutboxAsAPendingTask() throws {
  let root = tempRoot("WatchHandoffVoice")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  let sink = WatchCaptureOutboxSink(outbox: outbox)
  let transferred = root.appendingPathComponent("wc-inbox/audio.caf")
  let samples = tone(seconds: 1.5)
  try writeWatchCAF(to: transferred, samples: samples)
  let envelope = WatchCaptureTransferEnvelope(captureId: "cap-watch-1", createdAt: Date(timeIntervalSince1970: 500), mode: .voice, durationSeconds: 1.5, sourceDeviceId: "watch-1")

  let ack = try #require(WatchCaptureInbound.handle(payload: envelope.payload, file: transferred, sink: sink))
  #expect(ack.stage == .received)

  let item = try #require(outbox.item(id: "cap-watch-1"))
  #expect(item.state == .pending)
  #expect(item.source == WatchCaptureOutboxSink.source)
  #expect(item.target == .task)
  #expect(item.originDeviceId == "watch-1")
  #expect(item.createdAt == Date(timeIntervalSince1970: 500))
  #expect(item.needsTranscription)
  let wav = try #require(outbox.audioURL(for: item))
  let wavData = try Data(contentsOf: wav)
  #expect(wavData.count == Int(CaptureAudioSpool.headerSize) + samples.count * 2)
  #expect(item.audio?.sampleRate == 16000)
}

@Test func aResentWatchCaptureIsStoredOnce() throws {
  let root = tempRoot("WatchHandoffDedupe")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  let sink = WatchCaptureOutboxSink(outbox: outbox)
  let text = WatchCaptureTransferEnvelope(captureId: "cap-text", createdAt: Date(), mode: .text, text: "Renew passport", sourceDeviceId: "watch-1")

  for _ in 0 ..< 3 {
    #expect(WatchCaptureInbound.handle(payload: text.payload, file: nil, sink: sink)?.stage == .received)
  }
  #expect(outbox.allItems().count == 1)
  #expect(outbox.item(id: "cap-text")?.text == "Renew passport")
  #expect(outbox.item(id: "cap-text")?.target == .task)
}

@Test func launchRecoveryLeavesAWatchCaptureThatIsStillBeingStored() throws {
  // iOS launches the app to deliver a Watch recording; the launch's recovery pass ran with
  // no active ids and turned the half-copied recording into a pending capture (transcribed
  // short). The ingest marks it active until it is stored.
  let root = tempRoot("WatchHandoffLaunchRace")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  let active = CaptureActiveRecordings()
  active.begin("cap-live")
  let spool = try outbox.startRecording(id: "cap-live", source: WatchCaptureOutboxSink.source, sampleRate: 16000, channels: 1)
  try spool.append(samples: Array(tone(seconds: 1).prefix(4000)))

  #expect(active.recoverInterrupted(in: outbox).isEmpty)
  #expect(outbox.item(id: "cap-live")?.state == .recording, "still the ingest's")

  try spool.close()
  active.end("cap-live")
  #expect(active.recoverInterrupted(in: outbox).map(\.id) == ["cap-live"], "once nothing writes it, a left-over recording was interrupted")
}

@Test func aResendWhileTheFirstCopyIsBeingStoredLeavesIt() throws {
  let root = tempRoot("WatchHandoffResendDuringIngest")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  let active = CaptureActiveRecordings()
  active.begin("cap-twice")
  _ = try outbox.startRecording(id: "cap-twice", source: WatchCaptureOutboxSink.source, sampleRate: 16000, channels: 1)
  let transferred = root.appendingPathComponent("wc-inbox/audio.caf")
  try writeWatchCAF(to: transferred, samples: tone(seconds: 1))
  let envelope = WatchCaptureTransferEnvelope(captureId: "cap-twice", createdAt: Date(), mode: .voice, durationSeconds: 1, sourceDeviceId: "watch-1")

  try WatchCaptureOutboxSink(outbox: outbox, activeRecordings: active).accept(envelope, audioFile: transferred)

  #expect(outbox.item(id: "cap-twice")?.state == .recording, "the first ingest is not removed under itself")
  #expect(active.ids == ["cap-twice"])
}

@Test func aStoredWatchVoiceCaptureIsNoLongerActive() throws {
  let root = tempRoot("WatchHandoffActiveEnds")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  let active = CaptureActiveRecordings()
  let transferred = root.appendingPathComponent("wc-inbox/audio.caf")
  try writeWatchCAF(to: transferred, samples: tone(seconds: 1))
  let envelope = WatchCaptureTransferEnvelope(captureId: "cap-done", createdAt: Date(), mode: .voice, durationSeconds: 1, sourceDeviceId: "watch-1")

  try WatchCaptureOutboxSink(outbox: outbox, activeRecordings: active).accept(envelope, audioFile: transferred)

  #expect(active.ids.isEmpty)
  #expect(outbox.item(id: "cap-done")?.state == .pending)
}

@Test func anIngestACrashCutShortIsRedoneWhenTheWatchResends() throws {
  let root = tempRoot("WatchHandoffCrash")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = CaptureOutbox(directory: root.appendingPathComponent("CaptureOutbox"))
  // The phone died while copying: a recording with half the audio and no origin yet.
  let spool = try outbox.startRecording(id: "cap-crash", source: WatchCaptureOutboxSink.source, sampleRate: 16000, channels: 1)
  try spool.append(samples: Array(tone(seconds: 2).prefix(8000)))
  try spool.close()
  _ = outbox.recoverInterruptedRecordings(activeIds: [])

  let transferred = root.appendingPathComponent("wc-inbox/audio.caf")
  let samples = tone(seconds: 2)
  try writeWatchCAF(to: transferred, samples: samples)
  let envelope = WatchCaptureTransferEnvelope(captureId: "cap-crash", createdAt: Date(), mode: .voice, durationSeconds: 2, sourceDeviceId: "watch-1")
  #expect(WatchCaptureInbound.handle(payload: envelope.payload, file: transferred, sink: WatchCaptureOutboxSink(outbox: outbox))?.stage == .received)

  let item = try #require(outbox.item(id: "cap-crash"))
  #expect(item.originDeviceId == "watch-1")
  let wav = try #require(outbox.audioURL(for: item))
  #expect(try Data(contentsOf: wav).count == Int(CaptureAudioSpool.headerSize) + samples.count * 2)
}

@Test func recordTransferTranscribeLeavesATaskReceiptAndNoAudioAnywhere() async throws {
  VaultIdentity.installRuntime(JSCBundleRuntime.factory)
  let root = tempRoot("WatchHandoffE2E")
  defer { try? FileManager.default.removeItem(at: root) }
  // Watch
  let watchOutbox = WatchCaptureOutbox(root: root.appendingPathComponent("watch"))
  let transport = LoopbackTransport()
  let coordinator = WatchCaptureTransferCoordinator(outbox: watchOutbox, transport: transport, sourceDeviceId: "watch-1")
  let recording = try watchOutbox.beginRecording(captureId: "cap-e2e", createdAt: Date())
  try writeWatchCAF(to: recording.audioURL, samples: tone(seconds: 1))
  _ = try watchOutbox.finishRecording(captureId: "cap-e2e", durationSeconds: 1, stopReason: .silence)
  #expect(coordinator.flush() == ["cap-e2e"])

  // iPhone receives (WatchConnectivity hands it a copy it deletes afterwards).
  let phoneOutbox = CaptureOutbox(directory: root.appendingPathComponent("phone/CaptureOutbox"))
  let receipts = WatchCaptureReceiptLog(fileURL: root.appendingPathComponent("phone/WatchCaptureReceipts.json"))
  let sink = WatchCaptureOutboxSink(outbox: phoneOutbox, receipts: receipts)
  let (file, metadata) = try #require(transport.files.first)
  let delivered = root.appendingPathComponent("wc-inbox/\(UUID().uuidString).caf")
  try FileManager.default.createDirectory(at: delivered.deletingLastPathComponent(), withIntermediateDirectories: true)
  try FileManager.default.copyItem(at: file, to: delivered)
  let received = try #require(WatchCaptureInbound.handle(payload: metadata, file: delivered, sink: sink))
  try FileManager.default.removeItem(at: delivered)
  coordinator.transferFinished(captureId: "cap-e2e", error: nil)
  coordinator.receive(received.payload)
  #expect(watchOutbox.item(captureId: "cap-e2e")?.displayStage == .sentToPhone)
  #expect(receipts.pendingInPoutineAcks(outbox: phoneOutbox).isEmpty)

  // The iPhone's capture pipeline (Q1) transcribes on device, writes the task and deletes the audio.
  let vault = root.appendingPathComponent("vault", isDirectory: true)
  let writer = CaptureDirectoryVaultWriter(root: vault)
  let processor = CaptureProcessor(outbox: phoneOutbox, transcriber: FixedTranscriber(), vault: { writer })
  let report = await processor.processOutstanding()
  #expect(report.saved == ["cap-e2e"])
  let saved = try #require(phoneOutbox.item(id: "cap-e2e"))
  #expect(saved.saved?.target == .task)
  let taskPath = try #require(saved.saved?.relativePaths.first)
  #expect(FileManager.default.fileExists(atPath: vault.appendingPathComponent(taskPath).path))

  let acks = receipts.pendingInPoutineAcks(outbox: phoneOutbox)
  #expect(acks.map(\.captureId) == ["cap-e2e"])
  #expect(acks.first?.stage == .inPoutine)
  #expect(acks.first?.title == "Pick up the dry cleaning.")
  for ack in acks {
    coordinator.receive(ack.payload)
  }
  receipts.markSent(acks.map(\.captureId))
  #expect(receipts.pendingInPoutineAcks(outbox: phoneOutbox).isEmpty)

  #expect(watchOutbox.item(captureId: "cap-e2e")?.displayStage == .inPoutine)
  #expect(audioFiles(under: root).isEmpty)

  // After the iPhone pruned it, a very late re-send is not captured twice.
  try phoneOutbox.remove(id: "cap-e2e")
  let lateFile = root.appendingPathComponent("wc-inbox/late.caf")
  try writeWatchCAF(to: lateFile, samples: tone(seconds: 1))
  #expect(WatchCaptureInbound.handle(payload: metadata, file: lateFile, sink: sink)?.stage == .received)
  #expect(phoneOutbox.allItems().isEmpty)
}
