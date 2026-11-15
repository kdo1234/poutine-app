import Foundation
import Synchronization
import Testing
import PoutineMobileTestSupport
@testable import PoutineCapture

// Background captures are kept alive: a pass runs inside a keep-alive window (before, intents
// with openAppWhenRun=false, a Watch handoff or a share returned after the outbox add and the
// app could be suspended mid-write), and a pass the OS cut short or that left work behind
// schedules the background fallback.

private final class FakeKeepAlive: CaptureKeepAlive, Sendable {

  private struct State {
    var events: [String] = []
    var expiries: [Int: @Sendable () -> Void] = [:]
    var next = 0
  }
  private let state = Mutex(State())
  var log: [String] { state.withLock { s in s.events } }

  func begin(name: String, expired: @escaping @Sendable () -> Void) -> Int {
    state.withLock { s in
      s.next += 1
      s.events.append("begin")
      s.expiries[s.next] = expired
      return s.next
    }
  }

  func end(_ token: Int) {
    state.withLock { s in
      s.events.append("end")
      s.expiries[token] = nil
    }
  }

  func scheduleFallback() {
    state.withLock { s in s.events.append("fallback") }
  }

  func expireAll() {
    let pending = state.withLock { s in Array(s.expiries.values) }
    pending.forEach { $0() }
  }

  func record(_ event: String) {
    state.withLock { s in s.events.append(event) }
  }
}

private struct Silent: CaptureTranscribing {
  func transcribe(audioURL: URL) async throws -> String { "" }
}

private struct Committed: CaptureVaultPublishing {
  func publish(_ publication: CaptureVaultPublication) async throws {}
}

@Test func aPassRunsInsideAKeepAliveWindow() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "bg", source: "shortcut_create_task", text: "Water the plants"))
  let processor = CaptureProcessor(outbox: outbox, transcriber: Silent(), vault: { CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }) }, publisher: Committed())
  let keepAlive = FakeKeepAlive()

  let report = await CaptureBackgroundWork.run(keepAlive: keepAlive, hasOutstandingWork: { outbox.hasOutstandingWork }) {
    keepAlive.record("pass")
    return await processor.processOutstanding()
  }

  #expect(report.saved == ["bg"])
  #expect(keepAlive.log == ["begin", "pass", "end"], "the write happens inside the window; nothing left, no fallback")
}

@Test func workLeftBehindSchedulesTheBackgroundFallback() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  try outbox.add(CaptureItem(id: "locked", source: "watch", text: "While locked"))
  let processor = CaptureProcessor(outbox: outbox, transcriber: Silent(), vault: { nil }, isProtectedDataAvailable: { false })
  let keepAlive = FakeKeepAlive()

  let report = await CaptureBackgroundWork.run(keepAlive: keepAlive, hasOutstandingWork: { outbox.hasOutstandingWork }) {
    await processor.processOutstanding()
  }

  #expect(report.waitingForUnlock)
  #expect(keepAlive.log == ["begin", "end", "fallback"])
}

@Test func anExpiredWindowCancelsTheCapturePass() async {
  installTomlFieldRuntimeForTests()
  let keepAlive = FakeKeepAlive()
  let started = OnceGate()
  let report = Task {
    await CaptureBackgroundWork.run(keepAlive: keepAlive, hasOutstandingWork: { false }) {
      started.open()
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 1_000_000)
      }
      return CaptureProcessingReport()
    }
  }
  await started.wait()
  keepAlive.expireAll()
  _ = await report.value
  #expect(keepAlive.log.contains("fallback"))
  #expect(keepAlive.log.last == "end")
}

@Test func aWindowTheSystemEndsEarlySchedulesTheFallback() async throws {
  installTomlFieldRuntimeForTests()
  let keepAlive = FakeKeepAlive()
  _ = await CaptureBackgroundWork.run(keepAlive: keepAlive, hasOutstandingWork: { true }) {
    keepAlive.expireAll()
    return CaptureProcessingReport()
  }
  #expect(keepAlive.log == ["begin", "fallback", "end"], "scheduled once, when the window expired")
}

// MARK: - The BG processing fallback task

private final class FakeBackgroundTask: CaptureBackgroundTaskHandle, Sendable {
  private struct State {
    var handler: (@Sendable () -> Void)?
    var completions: [Bool] = []
  }
  private let state = Mutex(State())
  var expirationHandler: (@Sendable () -> Void)? {
    get { state.withLock { s in s.handler } }
    set { state.withLock { s in s.handler = newValue } }
  }
  var completed: [Bool] { state.withLock { s in s.completions } }
  func setTaskCompleted(success: Bool) { state.withLock { s in s.completions.append(success) } }
  func expire() { expirationHandler?() }
}

private final class Counter: Sendable {
  private struct State {
    var count = 0
  }
  private let state = Mutex(State())
  var value: Int { state.withLock { s in s.count } }
  func add() { state.withLock { s in s.count += 1 } }
}

/// Finding: the quick-capture BG task only cancelled at expiry, its pass ignored the cancel, it
/// completed after expiry and never re-armed. It completes exactly once and re-arms while work is left.
@Test func anExpiredFallbackTaskCompletesOnceFailedCancelsItsPassAndReArms() async {
  installTomlFieldRuntimeForTests()
  let task = FakeBackgroundTask()
  let rearms = Counter()
  let started = Counter()
  let work = CaptureBackgroundTaskRun.handle(task, rearm: { rearms.add() }) {
    started.add()
    while !Task.isCancelled { try? await Task.sleep(nanoseconds: 1_000_000) }
    return true // a pass that ran on after expiry must not complete the task again
  }
  while started.value == 0 { try? await Task.sleep(nanoseconds: 1_000_000) }
  task.expire()
  await work.value
  #expect(task.completed == [false])
  #expect(rearms.value == 1)
}

@Test func aFinishedFallbackTaskCompletesOnceAndReArmsOnlyWhenWorkIsLeft() async {
  installTomlFieldRuntimeForTests()
  let done = FakeBackgroundTask()
  let rearms = Counter()
  await CaptureBackgroundTaskRun.handle(done, rearm: { rearms.add() }) { true }.value
  done.expire() // a late expiry after completion changes nothing
  #expect(done.completed == [true])
  #expect(rearms.value == 0)

  let left = FakeBackgroundTask()
  await CaptureBackgroundTaskRun.handle(left, rearm: { rearms.add() }) { false }.value
  #expect(left.completed == [false])
  #expect(rearms.value == 1)
}

@Test func aCancelledPassStopsBetweenCaptures() async throws {
  installTomlFieldRuntimeForTests()
  let outbox = CaptureOutbox(directory: makeOutboxDirectory())
  let vault = makeOutboxDirectory("vault")
  try outbox.add(CaptureItem(id: "one", source: "watch", text: "First"))
  try outbox.add(CaptureItem(id: "two", source: "watch", text: "Second"))
  let processor = CaptureProcessor(outbox: outbox, transcriber: Silent(), vault: { CaptureDirectoryVaultWriter(root: vault, referrers: { _ in [] }) }, publisher: Committed())
  let pass = Task { () -> CaptureProcessingReport in
    withUnsafeCurrentTask { $0?.cancel() }
    return await processor.processOutstanding()
  }
  let report = await pass.value
  #expect(report.saved.isEmpty)
  #expect(outbox.outstandingItems().count == 2)
  // Not cancelled, the same pass saves both.
  #expect(await processor.processOutstanding().saved.sorted() == ["one", "two"])
}
