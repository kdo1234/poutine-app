import Foundation
import Network
import Synchronization
import Testing
@testable import PoutineLanApple
@testable import PoutineSyncCore

/// S35: the browse recheck (`LanServiceBrowser.recheckLater`) driven through the browser seam:
/// a fake browse surfaces results and a manual clock fires the delayed work, so no network
/// and no sleeps. A browse result the paired-peers cache did not yet recognise is looked at
/// once more after the delay, even though the browser reports no change.
/// S35b: stop() and restart() leave no stale peer event: stop cancels the "peer left" graces,
/// and restart drops the old browser's results, its recheck and its late callbacks.
@Suite struct LanServiceBrowserRecheckSuite {

  @Test func theRecheckLooksAgainAfterTheDelayWithoutABrowseChange() {
    let harness = BrowserHarness()
    harness.surface([harness.peer])
    #expect(harness.delivered.values.isEmpty)

    harness.trusted.values = [true]
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds - 0.1)
    #expect(harness.delivered.values.isEmpty)
    harness.advance(by: 0.2)
    #expect(harness.delivered.values == ["peer"])
    #expect(harness.clock.pendingCount == 0)
  }

  @Test func aResultTheBrowserNoLongerListsIsNotLookedAt() {
    let harness = BrowserHarness()
    harness.surface([harness.peer])
    harness.surface([])
    harness.trusted.values = [true]
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds + 1)
    #expect(harness.delivered.values.isEmpty)
    #expect(harness.clock.pendingCount == 0)
  }

  @Test func browseChangesBeforeTheRecheckDoNotScheduleASecondOne() {
    let harness = BrowserHarness()
    harness.surface([harness.peer])
    harness.advance(by: 1)
    harness.surface([harness.peer])
    #expect(harness.clock.pendingCount == 1)

    harness.trusted.values = [true]
    // The first change's deadline holds: a stream of changes cannot put the recheck off.
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds - 1 + 0.1)
    #expect(harness.delivered.values == ["peer"])
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds * 2)
    #expect(harness.delivered.values == ["peer"])
  }

  @Test func stopCancelsThePendingRecheck() {
    let harness = BrowserHarness()
    harness.surface([harness.peer])
    harness.trusted.values = [true]
    harness.browser.stop()
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds + 1)
    #expect(harness.delivered.values.isEmpty)
    #expect(harness.clock.pendingCount == 0)
    #expect(harness.fake.cancelCount == 1)
  }

  @Test func aRemovedPeerIsReportedGoneAfterTheGraceUnlessAnotherInstanceReplacedIt() {
    let harness = BrowserHarness(trusted: true)
    harness.surface([harness.peer, harness.otherInstance])
    harness.surface([harness.otherInstance], removed: [harness.peer])
    harness.advance(by: 3_600)
    #expect(harness.removed.values.isEmpty)

    harness.surface([], removed: [harness.otherInstance])
    harness.advance(by: 3_600)
    #expect(harness.removed.values == ["peer"])
  }

  @Test func aPeerThatRegistersAgainWithinTheGraceIsNeverReportedGone() {
    let harness = BrowserHarness(trusted: true)
    harness.surface([harness.peer])
    harness.surface([], removed: [harness.peer])
    // A slow re-registration (a tag rotation): the new instance shows up inside the grace, after the removal.
    harness.advance(by: 1.5)
    harness.surface([harness.otherInstance])
    harness.advance(by: 1)
    #expect(harness.removed.values.isEmpty)
    harness.advance(by: 3_600)
    #expect(harness.removed.values.isEmpty)
    #expect(harness.clock.pendingCount == 0)
  }

  @Test func aRemovedPeerIsNotReportedGoneBeforeTheGraceEnds() {
    let harness = BrowserHarness(trusted: true)
    harness.surface([harness.peer])
    harness.surface([], removed: [harness.peer])
    harness.advance(by: 2.5)
    #expect(harness.removed.values.isEmpty)
    harness.advance(by: 3_600)
    #expect(harness.removed.values == ["peer"])
  }

  @Test func stopCancelsAPendingPeerLeftReport() {
    let harness = BrowserHarness(trusted: true)
    harness.surface([harness.peer])
    harness.surface([], removed: [harness.peer])
    #expect(harness.clock.pendingCount == 1)
    harness.browser.stop()
    harness.advance(by: 3_600)
    #expect(harness.removed.values.isEmpty)
    #expect(harness.clock.pendingCount == 0)
  }

  @Test func restartDropsTheOldBrowsersPendingRecheck() {
    let harness = BrowserHarness()
    harness.surface([harness.peer])
    harness.restartWhenReady()
    harness.trusted.values = [true]
    harness.advance(by: LanServiceBrowser.recheckDelaySeconds + 1)
    #expect(harness.delivered.values.isEmpty)
    #expect(harness.clock.pendingCount == 0)
    #expect(harness.fakes.values.count == 2)
  }

  @Test func theOldBrowsersResultsNeitherKeepAPeerNorReresolveAfterARestart() {
    let harness = BrowserHarness(trusted: true)
    harness.surface([harness.peer, harness.otherInstance])
    harness.surface([harness.otherInstance], removed: [harness.peer])
    let deliveredBefore = harness.delivered.values
    harness.restartWhenReady()
    // Only the old browser listed the other instance: the new one has reported nothing yet.
    harness.advance(by: 3_600)
    #expect(harness.removed.values == ["peer"])

    harness.browser.reresolve()
    harness.queue.sync {}
    #expect(harness.delivered.values == deliveredBefore)
  }

  @Test func aDroppedBrowsersLateCallbacksAreIgnored() {
    let harness = BrowserHarness(trusted: true)
    let old = harness.fake
    harness.restartWhenReady()
    harness.surface([harness.peer], from: old)
    #expect(harness.delivered.values.isEmpty)

    // The old browser's own `.cancelled` does not mark the starting new one as rebuildable.
    harness.queue.sync { old.stateUpdateHandler?(.cancelled) }
    harness.browser.restart()
    harness.queue.sync {}
    #expect(harness.fakes.values.count == 2)
    #expect(harness.fake.cancelCount == 0)
  }
}

/// A `LanServiceBrowser` on a fake browse and a manual clock. Every step runs on the browser's
/// queue and waits for it, as the real browse calls back on that queue.
private final class BrowserHarness {
  let queue = DispatchQueue(label: "test.lan-browser-recheck")
  let fakes: LockedValues<FakeLanBrowser>
  var fake: FakeLanBrowser { fakes.values[fakes.values.count - 1] }
  let clock: ManualLanBrowserScheduler
  let trusted: LockedValues<Bool>
  let delivered: LockedValues<String>
  let removed: LockedValues<String>
  let browser: LanServiceBrowser
  let peer = LanBrowseResult(
    endpoint: .hostPort(host: "192.0.2.7", port: 7_000),
    metadata: .bonjour(NWTXTRecord(LanDiscovery.makeTxtRecord(tag: "tag")))
  )
  /// The same device's instance at another endpoint (the one a tag rotation registers).
  let otherInstance = LanBrowseResult(
    endpoint: .hostPort(host: "192.0.2.7", port: 7_001),
    metadata: .bonjour(NWTXTRecord(LanDiscovery.makeTxtRecord(tag: "tag")))
  )

  init(trusted isTrusted: Bool = false) {
    let fakes = LockedValues<FakeLanBrowser>(), clock = ManualLanBrowserScheduler()
    let trusted = LockedValues<Bool>(), delivered = LockedValues<String>(), removed = LockedValues<String>()
    (self.fakes, self.clock, self.trusted, self.delivered, self.removed) = (fakes, clock, trusted, delivered, removed)
    trusted.values = isTrusted ? [true] : []
    browser = LanServiceBrowser(
      queue: queue,
      makeBrowser: {
        let fake = FakeLanBrowser()
        fakes.values.append(fake)
        return fake
      },
      scheduler: clock,
      onRemoved: { removed.values.append($0) },
      resolve: { raw in
        trusted.values.last == true
          ? LanDiscovery.Advertisement(deviceId: "peer", deviceName: "Peer", protocolVersion: raw.protocolVersion, servesThisVault: true)
          : nil
      },
      onResult: { advertisement, _ in delivered.values.append(advertisement.deviceId) }
    )
    browser.start()
    queue.sync {}
  }

  /// A browse change on `browser` (the current fake when nil).
  func surface(_ results: [LanBrowseResult], removed: [LanBrowseResult] = [], from browser: FakeLanBrowser? = nil) {
    let target = browser ?? fake
    queue.sync { target.resultsChangedHandler?(results, removed) }
  }

  /// The current browse reports ready, then the browser restarts (a starting one is kept).
  func restartWhenReady() {
    let current = fake
    queue.sync { current.stateUpdateHandler?(.ready) }
    browser.restart()
    queue.sync {}
  }

  func advance(by seconds: TimeInterval) {
    queue.sync {} // let a queued stop() run first
    queue.sync { clock.advance(by: seconds) }
  }
}

private final class FakeLanBrowser: LanBrowsing, Sendable {
  private struct State: Sendable {
    var stateUpdateHandler: (@Sendable (NWBrowser.State) -> Void)?
    var resultsChangedHandler: (@Sendable ([LanBrowseResult], [LanBrowseResult]) -> Void)?
    var cancelCount = 0
  }
  private let state = Mutex(State())
  var stateUpdateHandler: (@Sendable (NWBrowser.State) -> Void)? {
    get { state.withLock { $0.stateUpdateHandler } }
    set { state.withLock { $0.stateUpdateHandler = newValue } }
  }
  var resultsChangedHandler: (@Sendable ([LanBrowseResult], [LanBrowseResult]) -> Void)? {
    get { state.withLock { $0.resultsChangedHandler } }
    set { state.withLock { $0.resultsChangedHandler = newValue } }
  }
  var cancelCount: Int { state.withLock { $0.cancelCount } }
  func start(queue: DispatchQueue) {}
  func cancel() { state.withLock { $0.cancelCount += 1 } }
}

/// Runs scheduled work only when `advance(by:)` moves its clock past the work's deadline.
private final class ManualLanBrowserScheduler: LanBrowserScheduling, Sendable {
  private let state = Mutex(())
  // isolation: DispatchWorkItem is not Sendable; every read and write holds `state`, and perform runs after it is released.
  nonisolated(unsafe) private var now: TimeInterval = 0
  nonisolated(unsafe) private var scheduled: [(deadline: TimeInterval, item: DispatchWorkItem)] = []

  var pendingCount: Int { state.withLock { _ in scheduled.filter { !$0.item.isCancelled }.count } }

  func schedule(after seconds: TimeInterval, _ work: @escaping @Sendable () -> Void) -> DispatchWorkItem {
    let item = DispatchWorkItem(block: work)
    state.withLock { _ in scheduled.append((now + seconds, item)) }
    return item
  }

  func advance(by seconds: TimeInterval) {
    nonisolated(unsafe) var due: [DispatchWorkItem] = []
    state.withLock { _ in
      now += seconds
      due = scheduled.filter { $0.deadline <= now }.sorted { $0.deadline < $1.deadline }.map(\.item)
      scheduled.removeAll { $0.deadline <= now }
    }
    for item in due where !item.isCancelled { item.perform() }
  }
}

private final class LockedValues<Value: Sendable>: Sendable {
  private let stored = Mutex<[Value]>([])
  var values: [Value] {
    get { stored.withLock { $0 } }
    set { stored.withLock { $0 = newValue } }
  }
}
