import Foundation
import Synchronization
import Testing
@testable import PoutineWatchCore

final class FakeTransport: WatchCaptureTransport, Sendable {
  struct SentFile {
    var url: URL
    var metadata: [String: Any]
    var captureId: String { metadata["captureId"] as? String ?? "" }
  }

  private struct State {
    var canSend = true
    var outstanding: Set<String> = []
    var files: [SentFile] = []
    var userInfos: [[String: Any]] = []
  }

  private let state = UncheckedLock(State())

  var canSend: Bool {
    get { state.withLockUnchecked { $0.canSend } }
    set { state.withLockUnchecked { $0.canSend = newValue } }
  }

  var outstanding: Set<String> {
    get { state.withLockUnchecked { $0.outstanding } }
    set { state.withLockUnchecked { $0.outstanding = newValue } }
  }

  var files: [SentFile] { state.withLockUnchecked { $0.files } }
  var userInfos: [[String: Any]] { state.withLockUnchecked { $0.userInfos } }

  func outstandingCaptureIds() -> Set<String> { outstanding }

  func sendFile(_ url: URL, metadata: [String: Any]) {
    state.withLockUnchecked {
      $0.files.append(SentFile(url: url, metadata: metadata))
      $0.outstanding.insert(metadata["captureId"] as? String ?? "")
    }
  }

  func sendUserInfo(_ userInfo: [String: Any]) {
    state.withLockUnchecked {
      $0.userInfos.append(userInfo)
      $0.outstanding.insert(userInfo["captureId"] as? String ?? "")
    }
  }
}

final class Clock: Sendable {
  private let nowValue = Mutex(Date(timeIntervalSince1970: 1_000_000))

  var now: Date {
    get { nowValue.withLock { $0 } }
    set { nowValue.withLock { $0 = newValue } }
  }
}

/// A stand-in for the iPhone capture outbox: copies the audio durably, dedupes by capture id.
final class FakePhoneSink: WatchCaptureSink, Sendable {
  let root: URL

  private struct State: Sendable {
    var accepted: [String: WatchCaptureTransferEnvelope] = [:]
    var acceptCount = 0
    var failNext = false
  }

  private let state = Mutex(State())

  init(root: URL) { self.root = root }

  var accepted: [String: WatchCaptureTransferEnvelope] { state.withLock { $0.accepted } }
  var acceptCount: Int { state.withLock { $0.acceptCount } }

  var failNext: Bool {
    get { state.withLock { $0.failNext } }
    set { state.withLock { $0.failNext = newValue } }
  }

  func accept(_ envelope: WatchCaptureTransferEnvelope, audioFile: URL?) throws {
    try state.withLock { fields in
      fields.acceptCount += 1
      if fields.failNext {
        fields.failNext = false
        throw CocoaError(.fileWriteOutOfSpace)
      }
      guard fields.accepted[envelope.captureId] == nil else { return }
      if let audioFile {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: audioFile, to: root.appendingPathComponent("\(envelope.captureId).caf"))
      }
      fields.accepted[envelope.captureId] = envelope
    }
  }
}

private struct Fixture {
  let root: URL
  let clock = Clock()
  let outbox: WatchCaptureOutbox
  let transport = FakeTransport()
  let coordinator: WatchCaptureTransferCoordinator

  init(_ name: String) {
    root = makeTempRoot(name)
    let clock = clock
    outbox = WatchCaptureOutbox(root: root.appendingPathComponent("watch"), now: { clock.now })
    coordinator = WatchCaptureTransferCoordinator(outbox: outbox, transport: transport, sourceDeviceId: "watch-1", now: { clock.now })
  }

  func recordVoice(_ captureId: String, seconds: Double = 1) throws {
    let started = try outbox.beginRecording(captureId: captureId, createdAt: clock.now)
    try writeUnfinishedCAF(to: started.audioURL, samples: sineSamples(seconds: seconds))
    _ = try outbox.finishRecording(captureId: captureId, durationSeconds: seconds, stopReason: .user)
  }
}

@Test func flushSendsVoiceAsAFileAndTextAsUserInfo() throws {
  let fixture = Fixture("WatchTransferFlush")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try fixture.recordVoice("cap-voice", seconds: 2)
  _ = try fixture.outbox.saveText("Email Sam", captureId: "cap-text", createdAt: fixture.clock.now)

  #expect(Set(fixture.coordinator.flush()) == ["cap-voice", "cap-text"])

  let file = try #require(fixture.transport.files.first)
  let envelope = try WatchCaptureTransferEnvelope.decode(file.metadata)
  #expect(envelope.captureId == "cap-voice")
  #expect(envelope.mode == .voice)
  #expect(envelope.durationSeconds == 2)
  #expect(envelope.sourceDeviceId == "watch-1")
  #expect(FileManager.default.fileExists(atPath: file.url.path))
  let text = try WatchCaptureTransferEnvelope.decode(try #require(fixture.transport.userInfos.first))
  #expect(text.text == "Email Sam")
  #expect(fixture.outbox.items().allSatisfy { $0.status == .sending })

  // Already queued with WatchConnectivity: not sent twice.
  #expect(fixture.coordinator.flush().isEmpty)
}

@Test func disconnectedWatchKeepsCapturesAndSendsThemOnReconnect() throws {
  let fixture = Fixture("WatchTransferReconnect")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  fixture.transport.canSend = false
  try fixture.recordVoice("cap-offline")

  #expect(fixture.coordinator.flush().isEmpty)
  #expect(fixture.outbox.item(captureId: "cap-offline")?.status == .saved)
  #expect(fixture.outbox.item(captureId: "cap-offline")?.displayStage == .savedOnWatch)

  fixture.transport.canSend = true
  #expect(fixture.coordinator.flush() == ["cap-offline"])
}

@Test func aFailedTransferIsRetriedOnTheNextFlush() throws {
  let fixture = Fixture("WatchTransferRetry")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try fixture.recordVoice("cap-retry")
  fixture.coordinator.flush()

  fixture.transport.outstanding = fixture.transport.outstanding.subtracting(["cap-retry"])
  fixture.coordinator.transferFinished(captureId: "cap-retry", error: URLError(.networkConnectionLost))
  let item = try #require(fixture.outbox.item(captureId: "cap-retry"))
  #expect(item.status == .saved)
  #expect(item.lastError != nil)

  #expect(fixture.coordinator.flush() == ["cap-retry"])
  #expect(fixture.transport.files.count == 2)
}

@Test func aTransferLostWithoutACallbackIsResentAfterTheGracePeriod() throws {
  let fixture = Fixture("WatchTransferLost")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try fixture.recordVoice("cap-lost")
  fixture.coordinator.flush()
  // The app was killed and WatchConnectivity no longer lists the transfer.
  fixture.transport.outstanding = []

  #expect(fixture.coordinator.flush().isEmpty)
  fixture.clock.now += WatchCaptureTransferCoordinator.sendingGracePeriod + 1
  #expect(fixture.coordinator.flush() == ["cap-lost"])
}

@Test func deliveredWithoutAReceiptIsResentAfterTheAckTimeout() throws {
  let fixture = Fixture("WatchTransferNoAck")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try fixture.recordVoice("cap-noack")
  fixture.coordinator.flush()
  fixture.transport.outstanding = []
  fixture.coordinator.transferFinished(captureId: "cap-noack", error: nil)
  #expect(fixture.outbox.item(captureId: "cap-noack")?.status == .delivered)

  fixture.clock.now += 60
  #expect(fixture.coordinator.flush().isEmpty)
  fixture.clock.now += WatchCaptureTransferCoordinator.ackTimeout
  #expect(fixture.coordinator.flush() == ["cap-noack"])
}

@Test func receiptsMoveTheCaptureForwardDeleteWatchAudioAndAreIdempotent() throws {
  let fixture = Fixture("WatchTransferAck")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  try fixture.recordVoice("cap-ack")
  fixture.coordinator.flush()
  let queued = try #require(fixture.outbox.item(captureId: "cap-ack"))
  let audio = try #require(fixture.outbox.audioURL(for: queued))

  #expect(fixture.coordinator.receive(WatchCaptureAck(captureId: "cap-ack", stage: .received).payload))
  var item = try #require(fixture.outbox.item(captureId: "cap-ack"))
  #expect(item.status == .sent)
  #expect(item.displayStage == .sentToPhone)
  #expect(!FileManager.default.fileExists(atPath: audio.path))

  #expect(fixture.coordinator.receive(WatchCaptureAck(captureId: "cap-ack", stage: .inPoutine, title: "Call the vet").payload))
  // A late duplicate "received" never moves it backwards.
  #expect(fixture.coordinator.receive(WatchCaptureAck(captureId: "cap-ack", stage: .received).payload))
  item = try #require(fixture.outbox.item(captureId: "cap-ack"))
  #expect(item.status == .inPoutine)
  #expect(item.displayStage.label == "In Poutine")
  #expect(item.summary == "Call the vet")

  // Nothing further to send, and unrelated messages are not treated as receipts.
  #expect(fixture.coordinator.flush().isEmpty)
  #expect(!fixture.coordinator.receive(["hello": "world"]))
}

@Test func inPoutineCapturesArePrunedAfterADay() throws {
  let fixture = Fixture("WatchTransferPrune")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  _ = try fixture.outbox.saveText("Old one", captureId: "cap-old", createdAt: fixture.clock.now)
  _ = try fixture.outbox.saveText("Pending", captureId: "cap-pending", createdAt: fixture.clock.now)
  fixture.coordinator.receive(WatchCaptureAck(captureId: "cap-old", stage: .inPoutine).payload)
  fixture.clock.now += WatchCaptureOutbox.inPoutineRetention + 1
  fixture.outbox.prune()
  #expect(fixture.outbox.items().map(\.captureId) == ["cap-pending"])
}

@Test func watchToPhoneLoopbackDedupesAndLeavesNoAudioOnTheWatch() throws {
  let fixture = Fixture("WatchTransferLoopback")
  defer { try? FileManager.default.removeItem(at: fixture.root) }
  let phone = FakePhoneSink(root: fixture.root.appendingPathComponent("phone-outbox"))
  try fixture.recordVoice("cap-loop", seconds: 1)
  fixture.coordinator.flush()

  // Delivered twice (a retry raced the first delivery): accepted once, receipt both times.
  let sent = try #require(fixture.transport.files.first)
  for _ in 0 ..< 2 {
    let ack = try #require(WatchCaptureInbound.handle(payload: sent.metadata, file: sent.url, sink: phone))
    #expect(ack.stage == .received)
    fixture.coordinator.receive(ack.payload)
  }
  #expect(phone.accepted.count == 1)
  #expect(FileManager.default.fileExists(atPath: phone.root.appendingPathComponent("cap-loop.caf").path))

  let watchFiles = FileManager.default.enumerator(at: fixture.outbox.root, includingPropertiesForKeys: nil)?
    .compactMap { ($0 as? URL)?.pathExtension }
  #expect(!(watchFiles ?? []).contains("caf"))
}

@Test func thePhoneNeverAcksACaptureItCouldNotStore() throws {
  let root = makeTempRoot("WatchInboundFail")
  defer { try? FileManager.default.removeItem(at: root) }
  let phone = FakePhoneSink(root: root)
  phone.failNext = true
  let envelope = WatchCaptureTransferEnvelope(captureId: "cap-full", createdAt: Date(), mode: .text, text: "Hi", sourceDeviceId: "watch-1")

  #expect(WatchCaptureInbound.handle(payload: envelope.payload, file: nil, sink: phone) == nil)
  #expect(WatchCaptureInbound.handle(payload: envelope.payload, file: nil, sink: phone)?.stage == .received)

  let malformed = WatchCaptureInbound.handle(payload: ["poutineMessage": "watchCapture", "captureId": "cap-bad", "format": "v0"], file: nil, sink: phone)
  #expect(malformed?.stage == .failed)
  #expect(malformed?.captureId == "cap-bad")
}

final class LiveTransport: WatchCaptureTransport, Sendable {
  private struct Message {
    var payload: [String: Any]
    var reply: @Sendable ([String: Any]) -> Void
    var error: @Sendable (Error) -> Void
  }

  private struct State {
    var canSend = true
    var isReachable = true
    var userInfos: [[String: Any]] = []
    var files: [URL] = []
    var messages: [Message] = []
  }

  private let state = UncheckedLock(State())

  var canSend: Bool {
    get { state.withLockUnchecked { $0.canSend } }
    set { state.withLockUnchecked { $0.canSend = newValue } }
  }

  var isReachable: Bool {
    get { state.withLockUnchecked { $0.isReachable } }
    set { state.withLockUnchecked { $0.isReachable = newValue } }
  }

  var userInfos: [[String: Any]] { state.withLockUnchecked { $0.userInfos } }
  var files: [URL] { state.withLockUnchecked { $0.files } }

  var messages: [(payload: [String: Any], reply: @Sendable ([String: Any]) -> Void, error: @Sendable (Error) -> Void)] {
    state.withLockUnchecked { fields in
      fields.messages.map { ($0.payload, $0.reply, $0.error) }
    }
  }

  func outstandingCaptureIds() -> Set<String> { [] }

  func sendFile(_ url: URL, metadata: [String: Any]) {
    state.withLockUnchecked { $0.files.append(url) }
  }

  func sendUserInfo(_ userInfo: [String: Any]) {
    state.withLockUnchecked { $0.userInfos.append(userInfo) }
  }

  func sendMessage(
    _ payload: [String: Any],
    replyHandler: @escaping @Sendable ([String: Any]) -> Void,
    errorHandler: @escaping @Sendable (Error) -> Void
  ) {
    state.withLockUnchecked {
      $0.messages.append(Message(payload: payload, reply: replyHandler, error: errorHandler))
    }
  }
}

@Test func aReachableIPhoneGetsTextCapturesLiveAndAnswersAtOnce() throws {
  let root = makeTempRoot("WatchTransferLive")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  let transport = LiveTransport()
  let coordinator = WatchCaptureTransferCoordinator(outbox: outbox, transport: transport, sourceDeviceId: "watch-1")
  _ = try outbox.saveText("Call the vet", captureId: "cap-live", createdAt: Date())

  #expect(coordinator.flush() == ["cap-live"])
  #expect(transport.userInfos.isEmpty)
  let message = try #require(transport.messages.first)
  #expect(try WatchCaptureTransferEnvelope.decode(message.payload).text == "Call the vet")

  message.reply(WatchCaptureAck(captureId: "cap-live", stage: .received).payload)
  #expect(outbox.item(captureId: "cap-live")?.status == .sent)
}

@Test func aFailedLiveMessageFallsBackToTheQueuedTransfer() throws {
  let root = makeTempRoot("WatchTransferLiveFail")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  let transport = LiveTransport()
  let coordinator = WatchCaptureTransferCoordinator(outbox: outbox, transport: transport, sourceDeviceId: "watch-1")
  _ = try outbox.saveText("Call the vet", captureId: "cap-fallback", createdAt: Date())
  coordinator.flush()

  transport.messages[0].error(URLError(.timedOut))
  #expect(transport.userInfos.count == 1)
  #expect(outbox.item(captureId: "cap-fallback")?.status == .sending)
}

@Test func receiptsUseALiveMessageWhenReachableElseTheQueue() {
  let transport = LiveTransport()
  let ack = WatchCaptureAck(captureId: "cap-r", stage: .inPoutine, title: "Call the vet")
  WatchCaptureReceiptSender.send(ack, over: transport)
  #expect(transport.messages.count == 1)
  transport.messages[0].error(URLError(.timedOut))
  #expect(transport.userInfos.count == 1)

  transport.isReachable = false
  WatchCaptureReceiptSender.send(ack, over: transport)
  #expect(transport.userInfos.count == 2)
  #expect(transport.messages.count == 1)
}

@Test func whenTheIPhoneBecomesReachableQueuedTextIsAlsoSentLiveOnce() throws {
  let root = makeTempRoot("WatchTransferLiveLater")
  defer { try? FileManager.default.removeItem(at: root) }
  let outbox = WatchCaptureOutbox(root: root)
  let transport = LiveTransport()
  transport.isReachable = false
  let coordinator = WatchCaptureTransferCoordinator(outbox: outbox, transport: transport, sourceDeviceId: "watch-1")
  _ = try outbox.saveText("Call the vet", captureId: "cap-later", createdAt: Date())
  coordinator.flush()
  #expect(transport.userInfos.count == 1)
  coordinator.transferFinished(captureId: "cap-later", error: nil)

  transport.isReachable = true
  coordinator.flush()
  coordinator.flush()
  #expect(transport.messages.count == 1)
  transport.messages[0].reply(WatchCaptureAck(captureId: "cap-later", stage: .received).payload)
  #expect(outbox.item(captureId: "cap-later")?.status == .sent)
}

/// A lock around state that holds property-list dictionaries, which are not Sendable.
/// isolation: `value` is read and written only while `lock` is held.
private final class UncheckedLock<Value>: @unchecked Sendable {
  private let lock = NSLock() // isolation: guards value
  private var value: Value

  init(_ value: Value) { self.value = value }

  func withLockUnchecked<Result>(_ body: (inout Value) throws -> Result) rethrows -> Result {
    lock.lock()
    defer { lock.unlock() }
    return try body(&value)
  }
}
