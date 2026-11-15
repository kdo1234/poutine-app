import Foundation
import PoutineSyncCore

/// The CLMonitor geofence behind "Sync when I get home", with CoreLocation abstracted
/// away (`HomeGeofencePlatform`) so the re-attach rules are testable. PoutinePlugins
/// supplies the CLMonitor / CLServiceSession-backed platform.
///
/// Rules (each covered by HomeGeofenceMonitorSuite):
/// - One monitor per process, opened once (single-flight): Apple allows one open
///   `CLMonitor` per name, and the launch re-attach can race "Set home".
/// - The "Always" service session is held before the monitor is opened.
/// - Events are consumed from the moment the monitor opens, and consumption never stops
///   while home is monitored: when the event stream finishes or throws, the monitor is
///   re-opened by name and its events are consumed again.
/// - The unchanged home is not re-added at launch (that re-evaluates it and syncs again)
///   unless its record says CoreLocation is not monitoring it (unmonitored / unknown).

public enum HomeGeofenceState: String, Equatable, Sendable {
  case satisfied, unsatisfied, unmonitored, unknown
}

public struct HomeGeofenceEvent: Equatable, Sendable {
  public var identifier: String
  public var state: HomeGeofenceState
  /// CLMonitor diagnostics carried by the event (e.g. "serviceSessionRequired").
  public var diagnostics: [String]

  public init(identifier: String, state: HomeGeofenceState, diagnostics: [String] = []) {
    self.identifier = identifier
    self.state = state
    self.diagnostics = diagnostics
  }
}

public struct HomeGeofenceRecord: Equatable, Sendable {
  /// The monitored circle, or nil when the condition is not a circular geofence.
  public var region: HomeRegion?
  public var lastState: HomeGeofenceState

  public init(region: HomeRegion?, lastState: HomeGeofenceState) {
    self.region = region
    self.lastState = lastState
  }
}

/// One opened monitor (a `CLMonitor` instance).
public protocol HomeGeofenceMonitorHandle: Sendable {
  /// The monitor's event stream. It may finish or throw; the caller re-opens then.
  func events() async -> AsyncThrowingStream<HomeGeofenceEvent, Error>
  func record(for identifier: String) async -> HomeGeofenceRecord?
  func add(_ region: HomeRegion, identifier: String) async
  func remove(_ identifier: String) async
}

public protocol HomeGeofencePlatform: Sendable {
  /// Hold the "Always" service session (idempotent). Without it CLMonitor withholds
  /// events from a backgrounded or relaunched app.
  func beginServiceSession() async
  func endServiceSession() async
  func openMonitor(named name: String) async -> HomeGeofenceMonitorHandle
}

public actor HomeGeofenceMonitor: HomeRegionMonitoring {
  public static let monitorName = "PoutineHomeArrival" // CLMonitor rejects names with dots or dashes
  public static let conditionId = "home"

  private let platform: HomeGeofencePlatform
  private let onEvent: @Sendable (HomeGeofenceState) async -> Void
  private let logger: PoutineNativeLogging
  private let reopenDelay: @Sendable (_ attempt: Int) -> Duration
  /// The one open monitor (single-flight, shared by concurrent `start` calls).
  private var opening: Task<HomeGeofenceMonitorHandle, Never>?
  private var consumer: Task<Void, Never>?
  private var consumerGeneration = 0
  private var monitoring = false

  /// - Parameters:
  ///   - onEvent: satisfied / unsatisfied changes of home (the controller).
  ///   - reopenDelay: wait before re-opening after the event stream ended; `attempt`
  ///     counts consecutive streams that ended without delivering anything.
  public init(
    platform: HomeGeofencePlatform,
    onEvent: @escaping @Sendable (HomeGeofenceState) async -> Void,
    logger: PoutineNativeLogging = PoutineNativeLogger(category: "lan-wake"),
    reopenDelay: @escaping @Sendable (_ attempt: Int) -> Duration = { attempt in .seconds(min(60, 1 << min(attempt, 6))) }
  ) {
    self.platform = platform
    self.onEvent = onEvent
    self.logger = logger
    self.reopenDelay = reopenDelay
  }

  /// Idempotent: at launch, on foreground and when home is set. Session first, then the
  /// monitor, then its events, and only then any record read or condition change.
  public func start(_ region: HomeRegion) async {
    monitoring = true
    await platform.beginServiceSession()
    let monitor = await openOnce()
    startConsuming()
    let record = await monitor.record(for: Self.conditionId)
    let decision = Self.addDecision(record: record, home: region)
    logger.info("lanwake.home_monitor_started", .safe([
      "hadHome": .bool(record?.region != nil),
      "lastState": .string(record?.lastState.rawValue ?? "none"),
      "add": .string(decision.rawValue),
    ]))
    if decision != .keep {
      await monitor.add(region, identifier: Self.conditionId)
    }
  }

  public func stop() async {
    monitoring = false
    consumer?.cancel()
    consumer = nil
    await platform.endServiceSession()
    if let opening { await opening.value.remove(Self.conditionId) }
  }

  enum AddDecision: String { case keep, new, moved, unmonitored }

  /// Re-adding the unchanged home re-evaluates it (and syncs again when at home), so it
  /// is kept — unless its record says CoreLocation is not monitoring it.
  static func addDecision(record: HomeGeofenceRecord?, home: HomeRegion) -> AddDecision {
    guard let record, let existing = record.region else { return .new }
    guard sameArea(existing, home) else { return .moved }
    switch record.lastState {
    case .unmonitored, .unknown: return .unmonitored
    case .satisfied, .unsatisfied: return .keep
    }
  }

  static func sameArea(_ lhs: HomeRegion, _ rhs: HomeRegion) -> Bool {
    abs(lhs.latitude - rhs.latitude) < 1e-7 && abs(lhs.longitude - rhs.longitude) < 1e-7 && abs(lhs.radius - rhs.radius) < 0.5
  }

  /// Single-flight: two `start` calls interleaving at this await (actor reentrancy) must
  /// not each open `CLMonitor(name)`.
  private func openOnce() async -> HomeGeofenceMonitorHandle {
    if let opening { return await opening.value }
    let platform = platform
    let task = Task { await platform.openMonitor(named: Self.monitorName) }
    opening = task
    return await task.value
  }

  /// The stream to consume next: the open monitor's, or — after a stream ended — a
  /// freshly re-opened monitor's (the ended stream's monitor is dropped first).
  private func nextEvents(reopen: Bool) async -> AsyncThrowingStream<HomeGeofenceEvent, Error> {
    if reopen {
      opening = nil
      logger.info("lanwake.home_monitor_reopened", .safe())
    }
    return await openOnce().events()
  }

  /// One consumer for as long as home is monitored: when the event stream finishes or
  /// throws, re-open the monitor by name and consume again (backing off while streams
  /// keep ending without events).
  private func startConsuming() {
    guard consumer == nil else { return }
    consumerGeneration += 1
    let generation = consumerGeneration
    consumer = Task {
      var quietEnds = 0
      var reopen = false
      while !Task.isCancelled {
        let stream = await self.nextEvents(reopen: reopen)
        var delivered = false
        do {
          for try await event in stream where event.identifier == Self.conditionId {
            delivered = true
            await self.deliver(event)
          }
          self.logger.warn("lanwake.home_monitor_events_ended", .safe())
        } catch {
          self.logger.exception("lanwake.home_monitor_events_failed", error, .safe())
        }
        guard !Task.isCancelled, self.monitoring else { break }
        quietEnds = delivered ? 0 : quietEnds + 1
        reopen = true
        try? await Task.sleep(for: self.reopenDelay(quietEnds)) // best-effort: a cancelled wait ends the pause
      }
      self.consumerEnded(generation)
    }
  }

  private func consumerEnded(_ generation: Int) {
    if generation == consumerGeneration { consumer = nil }
  }

  private func deliver(_ event: HomeGeofenceEvent) async {
    var fields: [String: PoutineNativeLogValue] = ["state": .string(event.state.rawValue)]
    if !event.diagnostics.isEmpty { fields["diagnostics"] = .string(event.diagnostics.joined(separator: ",")) }
    logger.info("lanwake.home_monitor_event", .safe(fields))
    guard event.state == .satisfied || event.state == .unsatisfied else { return }
    await onEvent(event.state)
  }
}
