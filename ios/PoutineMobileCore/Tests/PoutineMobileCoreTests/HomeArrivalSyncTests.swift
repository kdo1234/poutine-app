import Foundation
import Synchronization
import Testing
import os
@testable import PoutineMobileCore

/// L2 "Sync when I get home": opt-in, asks for location only when turned on, monitors
/// exactly one geofence (home), runs a short LAN sync on arrival, and forgets home and
/// stops monitoring when turned off.
@Suite(.serialized) struct HomeArrivalSyncSuite {

  @Test func asksForLocationOnlyWhenTurnedOnAndStaysOffWhenDenied() async {
    let h = Harness(permission: .denied)
    #expect(h.permissions.requests == 0)
    let state = await h.controller.setEnabled(true)
    #expect(h.permissions.requests == 1)
    #expect(state.enabled == false)
    #expect(state.authorization == .denied)
    #expect(await h.monitor.started.isEmpty)
  }

  @Test func locationRevokedInSettingsTurnsTheOptionOffAndSaysWhy() async throws {
    let h = Harness(permission: .always)
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    #expect(await h.controller.reconcileAuthorization().enabled) // still allowed: nothing changes

    h.permissions.answer = .denied // turned off in Settings
    let state = await h.controller.reconcileAuthorization()
    #expect(!state.enabled && !state.homeSet && state.locationRevoked)
    #expect(state.authorization == .denied)
    #expect(await h.monitor.stops == 1)
    #expect(h.store.region == nil)
    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.none)

    // The reason stays until the user answers: coming to the foreground again says the same.
    #expect(await h.controller.reconcileAuthorization().locationRevoked)
    h.permissions.answer = .always
    #expect(await h.controller.setEnabled(true).locationRevoked == false)
  }

  @Test func locationDowngradedBelowAlwaysTurnsTheOptionOffAndSaysWhy() async throws {
    let h = Harness(permission: .always)
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()

    h.permissions.answer = .whenInUse // Always dropped to While Using in Settings
    let state = await h.controller.reconcileAuthorization()
    #expect(!state.enabled && !state.homeSet && state.locationRevoked)
    #expect(state.authorization == .whenInUse)
    #expect(await h.monitor.stops == 1)
    #expect(h.store.region == nil)
  }

  @Test func turningItOnWithOnlyWhileUsingStaysOffAndSaysAlwaysIsNeeded() async throws {
    let h = Harness(permission: .whenInUse)
    let state = await h.controller.setEnabled(true)
    #expect(!state.enabled && state.locationRevoked)
    #expect(state.authorization == .whenInUse)
    #expect(await h.monitor.started.isEmpty)
  }

  @Test func theForegroundResumeNoticesARevokedLocation() async throws {
    let h = Harness(permission: .always)
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    h.permissions.answer = .denied
    await h.controller.resumeAtLaunch()
    #expect(await h.controller.state().locationRevoked)
    #expect(await h.monitor.started.count == 1) // not re-attached
  }

  @Test func settingHomeStartsTheOneGeofenceAndArrivalSyncs() async throws {
    let h = Harness(permission: .always)
    var state = await h.controller.setEnabled(true)
    #expect(state.enabled && !state.homeSet)
    #expect(await h.monitor.started.isEmpty) // no home yet: nothing to monitor

    state = try await h.controller.setHomeToCurrentLocation()
    #expect(state.homeSet)
    let started = await h.monitor.started
    #expect(started == [HomeRegion(latitude: 45.5, longitude: -73.6, radius: HomeRegion.defaultRadius)])

    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.count == 1)
    await h.controller.regionEvent(satisfied: false) // leaving home does nothing
    #expect(await h.arrivals.count == 1)
  }

  @Test func turningOffStopsMonitoringAndForgetsHome() async throws {
    let h = Harness(permission: .always)
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    let state = await h.controller.setEnabled(false)
    #expect(!state.enabled && !state.homeSet)
    #expect(await h.monitor.stops == 1)
    #expect(h.store.region == nil)
    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.none)
  }

  @Test func resumesTheGeofenceAtLaunchSoARelaunchedAppGetsTheEvent() async throws {
    let h = Harness(permission: .always)
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    let relaunched = HomeArrivalController(store: h.store, permissions: h.permissions, monitor: h.monitor,
                                           currentLocation: { HomeRegion(latitude: 0, longitude: 0) },
                                           onArrival: { await h.arrivals.record() })
    await relaunched.resumeAtLaunch()
    #expect(await h.monitor.started.count == 2)
    await relaunched.regionEvent(satisfied: true)
    #expect(await h.arrivals.count == 1)
  }

  /// CLMonitor can report the same arrival twice within seconds; sync once per arrival.
  @Test func repeatedArrivalEventsWithinTwoMinutesSyncOnce() async throws {
    let clock = TestClock()
    let h = Harness(permission: .always, now: { clock.now })
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    await h.controller.regionEvent(satisfied: true)
    clock.advance(6)
    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.count == 1)
    clock.advance(180)
    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.count == 2)
  }

  /// The 2-minute window only absorbs repeats of one arrival; leaving in between makes
  /// the next satisfied event a new arrival (the simulator dropped returns at +68/+70 s).
  @Test func leavingInBetweenIsANewArrivalInsideTheWindow() async throws {
    let clock = TestClock()
    let h = Harness(permission: .always, now: { clock.now })
    _ = await h.controller.setEnabled(true)
    _ = try await h.controller.setHomeToCurrentLocation()
    await h.controller.regionEvent(satisfied: true)
    clock.advance(1)
    await h.controller.regionEvent(satisfied: true) // same arrival, delivered twice
    #expect(await h.arrivals.count == 1)
    clock.advance(30)
    await h.controller.regionEvent(satisfied: false)
    clock.advance(30)
    await h.controller.regionEvent(satisfied: true)
    await h.controller.regionEvent(satisfied: true)
    #expect(await h.arrivals.count == 2)
  }

  @Test func settingHomeRequiresTheToggle() async {
    let h = Harness(permission: .always)
    await #expect(throws: HomeArrivalError.self) { try await h.controller.setHomeToCurrentLocation() }
  }
}

/// The CLMonitor re-attach rules, over a fake CoreLocation (`FakeLocationd`) that keeps
/// the condition across "processes" the way locationd does, and a real
/// `HomeGeofenceMonitor` wired to a real `HomeArrivalController`.
@Suite(.serialized) struct HomeGeofenceMonitorSuite {
  static let home = HomeRegion(latitude: 51.5007, longitude: -0.1246)

  /// A finished (or failed) event stream must not end monitoring for the life of the
  /// process: the monitor is re-opened and later arrivals still sync.
  @Test func eventStreamEndingResubscribesAndLaterArrivalsStillSync() async throws {
    let clock = TestClock()
    let locationd = FakeLocationd(atHome: true)
    let app = try await GeofenceApp.settingHome(locationd: locationd, clock: clock)
    try await waitUntil { await app.arrivals.count == 1 }

    locationd.endStreams()
    try await waitUntil { locationd.subscriptions == 2 }
    clock.advance(600)
    locationd.move(atHome: false)
    clock.advance(600)
    locationd.move(atHome: true)
    try await waitUntil { await app.arrivals.count == 2 }
  }

  @Test func eventStreamThrowingResubscribes() async throws {
    let locationd = FakeLocationd(atHome: false)
    _ = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    // The consumer subscribes on its own task: ending streams before it has leaves nothing to end.
    try await waitUntil { locationd.subscriptions == 1 }
    locationd.endStreams(throwing: true)
    try await waitUntil { locationd.subscriptions == 2 }
  }

  /// iOS relaunches the app for the arrival; the event is pending (and CoreLocation
  /// delivers it twice). The unchanged home is not re-added.
  @Test func relaunchWithPendingSatisfiedEventSyncsOnce() async throws {
    let locationd = FakeLocationd(atHome: false)
    let first = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    #expect(locationd.adds == 1)
    await first.terminate()

    locationd.move(atHome: true) // nobody listening: pending, delivered twice at relaunch
    let deliveredBefore = locationd.delivered
    let relaunched = GeofenceApp(locationd: locationd, store: first.store, clock: TestClock())
    await relaunched.controller.resumeAtLaunch()
    try await waitUntil { await relaunched.arrivals.count == 1 }
    try await relaunched.drained(since: deliveredBefore)
    #expect(await relaunched.arrivals.count == 1)
    #expect(locationd.adds == 1)
  }

  @Test func relaunchForLeavingDoesNotSync() async throws {
    let locationd = FakeLocationd(atHome: true)
    let first = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    try await waitUntil { await first.arrivals.count == 1 }
    await first.terminate()

    locationd.move(atHome: false)
    let deliveredBefore = locationd.delivered
    let relaunched = GeofenceApp(locationd: locationd, store: first.store, clock: TestClock())
    await relaunched.controller.resumeAtLaunch()
    try await waitUntil { locationd.pending.isEmpty }
    try await relaunched.drained(since: deliveredBefore)
    #expect(await relaunched.arrivals.none)
  }

  /// Leaving and coming back a minute later (the simulator runs: +68 s, +70 s) is a new
  /// arrival; it was dropped by the 2-minute duplicate window.
  @Test func leaveThenReturnInForegroundSyncsOnce() async throws {
    let clock = TestClock()
    let locationd = FakeLocationd(atHome: true)
    let app = try await GeofenceApp.settingHome(locationd: locationd, clock: clock)
    try await waitUntil { await app.arrivals.count == 1 }

    clock.advance(30)
    locationd.move(atHome: false)
    clock.advance(40)
    locationd.move(atHome: true, deliveries: 2)
    try await waitUntil { await app.arrivals.count == 2 }
    try await app.drained()
    #expect(await app.arrivals.count == 2)
  }

  /// A record CoreLocation no longer monitors must be re-added at launch.
  @Test func unmonitoredRecordIsReAddedAtLaunch() async throws {
    for state in [HomeGeofenceState.unmonitored, .unknown] {
      let locationd = FakeLocationd(atHome: false)
      let store = MemoryStore()
      store.enabled = true
      store.region = HomeGeofenceMonitorSuite.home
      locationd.record = HomeGeofenceRecord(region: HomeGeofenceMonitorSuite.home, lastState: state)
      let app = GeofenceApp(locationd: locationd, store: store, clock: TestClock())
      await app.controller.resumeAtLaunch()
      #expect(locationd.adds == 1, "state \(state)")
    }
  }

  @Test func unchangedMonitoredHomeIsNotReAddedAtLaunch() async throws {
    let locationd = FakeLocationd(atHome: true)
    let first = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    try await waitUntil { await first.arrivals.count == 1 }
    await first.terminate()
    let relaunched = GeofenceApp(locationd: locationd, store: first.store, clock: TestClock())
    await relaunched.controller.resumeAtLaunch()
    #expect(locationd.adds == 1)
  }

  /// Launch re-attach and a user action racing: one CLMonitor instance, one consumer.
  @Test func concurrentStartsOpenOneMonitor() async throws {
    let locationd = FakeLocationd(atHome: false)
    locationd.openYields = 1_000
    let store = MemoryStore()
    store.enabled = true
    store.region = HomeGeofenceMonitorSuite.home
    let app = GeofenceApp(locationd: locationd, store: store, clock: TestClock())
    async let launch: Void = app.controller.resumeAtLaunch()
    async let userSetHome = app.controller.setHomeToCurrentLocation()
    _ = await launch
    _ = try await userSetHome
    #expect(locationd.opens == 1)
    #expect(locationd.subscriptions == 1)
  }

  @Test func serviceSessionStartsBeforeTheMonitorOpens() async throws {
    let locationd = FakeLocationd(atHome: false)
    _ = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    #expect(Array(locationd.calls.prefix(2)) == ["beginServiceSession", "open"])
  }

  @Test func turningOffEndsTheSessionAndRemovesHome() async throws {
    let locationd = FakeLocationd(atHome: false)
    let app = try await GeofenceApp.settingHome(locationd: locationd, clock: TestClock())
    _ = await app.controller.setEnabled(false)
    #expect(locationd.record == nil)
    #expect(locationd.calls.contains("endServiceSession"))
  }
}

// MARK: - Fake CoreLocation

/// locationd for one app: the persisted condition, the live event streams of the
/// open monitor(s), and events pending for a relaunch.
private final class FakeLocationd: HomeGeofencePlatform, Sendable {
  /// A slow open: how many times it lets the other tasks run first, so a second caller reaches it.

  private struct State {
    var _record: HomeGeofenceRecord?
    var _atHome: Bool
    var continuations: [AsyncThrowingStream<HomeGeofenceEvent, Error>.Continuation] = []
    var _pending: [HomeGeofenceEvent] = []
    var _delivered = 0
    var _calls: [String] = []
    var _adds = 0
    var _subscriptions = 0
    var openYields = 0
  }
  private let state: Mutex<State>
  var openYields: Int {
    get { state.withLock { $0.openYields } }
    set { state.withLock { s in s.openYields = newValue } }
  }
  init(atHome: Bool) { state = Mutex(State(_atHome: atHome)) }

  var record: HomeGeofenceRecord? {
    get { state.withLock { s in s._record } }
    set { state.withLock { s in s._record = newValue } }
  }
  var pending: [HomeGeofenceEvent] { state.withLock { s in s._pending } }
  var calls: [String] { state.withLock { s in s._calls } }
  var adds: Int { state.withLock { s in s._adds } }
  var opens: Int { state.withLock { s in s._calls.filter { $0 == "open" }.count } }
  /// Every event handed to a monitor so far, pending ones when they are delivered.
  var delivered: Int { state.withLock { s in s._delivered } }
  var subscriptions: Int { state.withLock { s in s._subscriptions } }

  func beginServiceSession() async { state.withLock { s in s._calls.append("beginServiceSession") } }
  func endServiceSession() async { state.withLock { s in s._calls.append("endServiceSession") } }

  func openMonitor(named name: String) async -> HomeGeofenceMonitorHandle {
    state.withLock { s in s._calls.append("open") }
    for _ in 0 ..< openYields { await Task.yield() }
    return Handle(locationd: self)
  }

  /// The device moves; a state change is delivered (`deliveries` times, as CoreLocation
  /// sometimes does) or kept pending while no monitor is listening.
  func move(atHome: Bool, deliveries: Int = 1) {
    let events: [HomeGeofenceEvent] = state.withLock { s in
      s._atHome = atHome
      guard var record = s._record else { return [] }
      let state: HomeGeofenceState = atHome ? .satisfied : .unsatisfied
      guard record.lastState != state else { return [] }
      record.lastState = state
      s._record = record
      return Array(repeating: HomeGeofenceEvent(identifier: HomeGeofenceMonitor.conditionId, state: state), count: deliveries)
    }
    events.forEach(send)
  }

  func endStreams(throwing: Bool = false) {
    let live = state.withLock { s -> [AsyncThrowingStream<HomeGeofenceEvent, Error>.Continuation] in
      defer { s.continuations = [] }
      return s.continuations
    }
    live.forEach { throwing ? $0.finish(throwing: URLError(.cancelled)) : $0.finish() }
  }

  /// The process died: its streams go away (events from now on are pending).
  func processDied() {
    state.withLock { s in s.continuations = [] }
  }

  private func send(_ event: HomeGeofenceEvent) {
    let live = state.withLock { s -> [AsyncThrowingStream<HomeGeofenceEvent, Error>.Continuation] in
      if s.continuations.isEmpty {
        // A relaunch gets the pending event twice (seen on the simulator).
        s._pending = [event, event]
      }
      s._delivered += s.continuations.count
      return s.continuations
    }
    live.forEach { $0.yield(event) }
  }

  fileprivate func subscribe() -> AsyncThrowingStream<HomeGeofenceEvent, Error> {
    let (stream, continuation) = AsyncThrowingStream<HomeGeofenceEvent, Error>.makeStream()
    let pending = state.withLock { s -> [HomeGeofenceEvent] in
      s._subscriptions += 1
      s.continuations.append(continuation)
      defer { s._pending = [] }
      s._delivered += s._pending.count
      return s._pending
    }
    pending.forEach { continuation.yield($0) }
    return stream
  }

  fileprivate func add(_ region: HomeRegion) {
    let atHome = state.withLock { s -> Bool in
      s._adds += 1
      s._record = HomeGeofenceRecord(region: region, lastState: .unsatisfied) // assuming: .unsatisfied
      return s._atHome
    }
    if atHome { move(atHome: true) }
  }

  fileprivate func remove() {
    state.withLock { s in s._record = nil }
  }

  private struct Handle: HomeGeofenceMonitorHandle {
    let locationd: FakeLocationd
    func events() async -> AsyncThrowingStream<HomeGeofenceEvent, Error> { locationd.subscribe() }
    func record(for identifier: String) async -> HomeGeofenceRecord? { locationd.record }
    func add(_ region: HomeRegion, identifier: String) async { locationd.add(region) }
    func remove(_ identifier: String) async { locationd.remove() }
  }
}

/// One app process: controller + real geofence monitor over the fake locationd.
private struct GeofenceApp {
  let store: MemoryStore
  let arrivals = Arrivals()
  let monitor: HomeGeofenceMonitor
  let controller: HomeArrivalController
  let locationd: FakeLocationd

  init(locationd: FakeLocationd, store: MemoryStore = MemoryStore(), clock: TestClock) {
    self.store = store
    self.locationd = locationd
    let box = ControllerBox()
    let arrivals = self.arrivals
    monitor = HomeGeofenceMonitor(platform: locationd, onEvent: { state in
      await box.controller?.regionEvent(satisfied: state == .satisfied)
      await arrivals.eventHandled()
    }, reopenDelay: { _ in .milliseconds(1) })
    controller = HomeArrivalController(store: store, permissions: FakePermissions(.always, decided: true), monitor: monitor,
                                       currentLocation: { HomeGeofenceMonitorSuite.home },
                                       onArrival: { await arrivals.record() }, now: { clock.now })
    box.controller = controller
  }

  /// Every event locationd delivered since `base` has been through the controller, so what it would
  /// do about a duplicate or a leaving event, it has done.
  func drained(since base: Int = 0) async throws {
    let arrivals = arrivals, locationd = locationd
    try await waitUntil { await arrivals.eventsHandled == locationd.delivered - base }
  }

  static func settingHome(locationd: FakeLocationd, clock: TestClock) async throws -> GeofenceApp {
    let app = GeofenceApp(locationd: locationd, clock: clock)
    _ = await app.controller.setEnabled(true)
    _ = try await app.controller.setHomeToCurrentLocation()
    return app
  }

  /// The process is killed: no clean stop, the condition stays with locationd.
  func terminate() async {
    locationd.processDied()
  }
}

private final class ControllerBox: Sendable {
  private let state = OSAllocatedUnfairLock<HomeArrivalController?>(uncheckedState: nil)
  var controller: HomeArrivalController? {
    get { state.withLockUnchecked { $0 } }
    set { state.withLockUnchecked { $0 = newValue } }
  }
}

private final class MemoryStore: HomeArrivalStore, Sendable {
  private struct State {
    var enabled = false
    var region: HomeRegion?
    var locationRevoked = false
  }
  private let state = Mutex(State())
  var enabled: Bool {
    get { state.withLock { $0.enabled } }
    set { state.withLock { $0.enabled = newValue } }
  }
  var region: HomeRegion? {
    get { state.withLock { $0.region } }
    set { state.withLock { $0.region = newValue } }
  }
  var locationRevoked: Bool {
    get { state.withLock { $0.locationRevoked } }
    set { state.withLock { $0.locationRevoked = newValue } }
  }
}

private final class FakePermissions: LocationPermissionRequesting, Sendable {
  private struct State {
    var answer: LocationAuthorization
    var requests = 0
  }
  private let state: Mutex<State>
  /// The user already answered before this instance (an app relaunch): `current` is the answer from the start.
  let decided: Bool
  init(_ answer: LocationAuthorization, decided: Bool = false) {
    state = Mutex(State(answer: answer))
    self.decided = decided
  }
  var answer: LocationAuthorization {
    get { state.withLock { $0.answer } }
    set { state.withLock { $0.answer = newValue } }
  }
  var requests: Int { state.withLock { $0.requests } }
  var current: LocationAuthorization {
    state.withLock { s in s.requests == 0 && !decided ? .notDetermined : s.answer }
  }
  func requestAlways() async -> LocationAuthorization {
    state.withLock { s in
      s.requests += 1
      return s.answer
    }
  }
}

private actor FakeMonitor: HomeRegionMonitoring {
  var started: [HomeRegion] = []
  var stops = 0
  func start(_ region: HomeRegion) async { started.append(region) }
  func stop() async { stops += 1 }
}

private actor Arrivals {
  private(set) var times: [Date] = []
  private(set) var eventsHandled = 0
  var count: Int { times.count }
  var none: Bool { times.isEmpty }
  func record() { times.append(Date()) }
  func eventHandled() { eventsHandled += 1 }
}

private struct Harness {
  let store = MemoryStore()
  let permissions: FakePermissions
  let monitor = FakeMonitor()
  let arrivals = Arrivals()
  let controller: HomeArrivalController

  init(permission: LocationAuthorization, now: @escaping @Sendable () -> Date = Date.init) {
    permissions = FakePermissions(permission)
    let arrivals = self.arrivals
    controller = HomeArrivalController(store: store, permissions: permissions, monitor: monitor,
                                       currentLocation: { HomeRegion(latitude: 45.5, longitude: -73.6) },
                                       onArrival: { await arrivals.record() }, now: now)
  }
}

private final class TestClock: Sendable {
  private struct State {
    var value = Date(timeIntervalSinceReferenceDate: 0)
  }
  private let state = Mutex(State())
  var now: Date { state.withLock { s in return s.value } }
  func advance(_ seconds: TimeInterval) { state.withLock { s in s.value += seconds } }
}
