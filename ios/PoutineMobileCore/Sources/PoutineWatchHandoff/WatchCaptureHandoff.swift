import Foundation
import Synchronization
import PoutineCapture
import PoutineWatchCore
import PoutineFileProtection

public enum WatchCaptureHandoffError: Error, Equatable {
  case missingAudio
}

/// iPhone side of the Apple Watch handoff (Q2): a Watch capture goes into the
/// one shared capture outbox (Q1) as a pending task — voice with its audio
/// converted to the outbox's WAV, text as typed — and the Q1 pipeline
/// transcribes it on device, writes the task and deletes the audio. There is
/// no separate Watch queue on the iPhone.
public final class WatchCaptureOutboxSink: WatchCaptureSink, Sendable {
  /// `CaptureItem.source` of every Watch capture.
  public static let source = "watch"

  private let outbox: CaptureOutbox
  private let receipts: WatchCaptureReceiptLog?
  private let activeRecordings: CaptureActiveRecordings

  public init(outbox: CaptureOutbox, receipts: WatchCaptureReceiptLog? = nil, activeRecordings: CaptureActiveRecordings = .shared) {
    self.outbox = outbox
    self.receipts = receipts
    self.activeRecordings = activeRecordings
  }

  public func accept(_ envelope: WatchCaptureTransferEnvelope, audioFile: URL?) throws {
    // A re-send while the first copy is still being stored: that ingest finishes it.
    if activeRecordings.ids.contains(envelope.captureId) { return }
    if let existing = outbox.item(id: envelope.captureId) {
      // `originDeviceId` is written last: without it the ingest was cut short by a crash.
      if existing.originDeviceId != nil { return }
      try outbox.remove(id: existing.id)
    } else if receipts?.hasReachedPoutine(envelope.captureId) == true {
      return
    }

    switch envelope.mode {
    case .text:
      let item = CaptureItem(
        id: envelope.captureId,
        createdAt: envelope.createdAt,
        source: Self.source,
        target: .task,
        text: envelope.text ?? "",
        originDeviceId: envelope.sourceDeviceId
      )
      try outbox.add(item)
    case .voice:
      guard let audioFile else { throw WatchCaptureHandoffError.missingAudio }
      // A `.recording` capture until it is finished: launch recovery must leave it alone.
      activeRecordings.begin(envelope.captureId)
      defer { activeRecordings.end(envelope.captureId) }
      do {
        let pcm = try CAFRecovery.readPCM16(audioFile)
        let spool = try outbox.startRecording(
          id: envelope.captureId,
          source: Self.source,
          target: .task,
          sampleRate: pcm.sampleRate,
          channels: pcm.channels,
          createdAt: envelope.createdAt
        )
        try spool.append(pcm16LE: pcm.data)
        try spool.close()
        _ = try outbox.finishRecording(id: envelope.captureId)
        _ = try outbox.update(id: envelope.captureId) { $0.originDeviceId = envelope.sourceDeviceId }
      } catch {
        _ = SurfacedMobileFailure.optional("mobile.watch_capture_handoff.remove", absentIfMissing: true, { try outbox.remove(id: envelope.captureId) })
        throw error
      }
    }
  }
}

/// Which Watch captures the iPhone has told the Watch are "in Poutine". Lives
/// next to the capture outbox; also stops a very late re-send (after the
/// outbox pruned the capture) from being captured twice.
public final class WatchCaptureReceiptLog: Sendable {
  /// Receipts older than this are forgotten.
  public static let retention: TimeInterval = 30 * 24 * 60 * 60

  private let fileURL: URL
  private let now: @Sendable () -> Date
  private let gate = Mutex(())

  public init(fileURL: URL, now: @escaping @Sendable () -> Date = { Date() }) {
    self.fileURL = fileURL
    self.now = now
  }

  /// `<outbox>/../WatchCaptureReceipts.json`
  public convenience init(outbox: CaptureOutbox) {
    self.init(fileURL: outbox.directory.deletingLastPathComponent().appendingPathComponent("WatchCaptureReceipts.json"))
  }

  public func hasReachedPoutine(_ captureId: String) -> Bool {
    gate.withLock { _ in load()[captureId] != nil }
  }

  /// "In Poutine" receipts still to send: Watch captures the pipeline saved to the vault.
  public func pendingInPoutineAcks(outbox: CaptureOutbox) -> [WatchCaptureAck] {
    let sent = gate.withLock { _ in load() }
    return outbox.allItems()
      .filter { $0.source == WatchCaptureOutboxSink.source && $0.state == .saved && sent[$0.id] == nil }
      .map { WatchCaptureAck(captureId: $0.id, stage: .inPoutine, title: Self.title(for: $0)) }
  }

  public func markSent(_ captureIds: [String]) {
    guard !captureIds.isEmpty else { return }
    gate.withLock { _ in
    let current = now()
    var log = load().filter { current.timeIntervalSince1970 - $0.value < Self.retention }
    for captureId in captureIds {
      log[captureId] = current.timeIntervalSince1970
    }
    _ = SurfacedMobileFailure.optional("mobile.watch_capture_handoff.create_directory", { try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true) })
    _ = SurfacedMobileFailure.optional("mobile.watch_capture_handoff.replace", { try VaultFileAccess.replace(JSONEncoder().encode(log), at: fileURL) })
    }
  }

  /// The task title the Watch shows: the capture's title, else its first sentence.
  static func title(for item: CaptureItem) -> String {
    if let title = item.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
    let text = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let firstLine = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
    var sentence = firstLine
    if let end = firstLine.firstIndex(where: { ".!?".contains($0) }) {
      sentence = String(firstLine[...end])
    }
    return String(sentence.prefix(80))
  }

  private func load() -> [String: Double] {
    guard let data = SurfacedMobileFailure.optional("mobile.watch_capture_handoff.data", absentIfMissing: true, { try Data(contentsOf: fileURL) }) else { return [:] }
    return (SurfacedMobileFailure.optional("mobile.watch_capture_handoff.json_decoder", { try JSONDecoder().decode([String: Double].self, from: data) })) ?? [:]
  }
}
