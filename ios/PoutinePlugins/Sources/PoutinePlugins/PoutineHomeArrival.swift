import CoreLocation
import Foundation
import os
import PoutineMobileCore
import UIKit

/// L2 "Sync when I get home" on iOS: the CoreLocation-backed pieces for
/// `HomeArrivalController` (PoutineMobileCore) — one CLMonitor geofence around home,
/// the location permission (asked only when the option is turned on), and the current
/// location for "Set home". Arriving runs the same short LAN catch-up as a silent push.
public enum PoutineHomeArrival {
  /// The one home geofence (CLMonitor "PoutineHomeArrival", condition "home"); its
  /// re-attach rules live in PoutineMobileCore's `HomeGeofenceMonitor`.
  static let monitor: HomeGeofenceMonitor = HomeGeofenceMonitor(
    platform: CoreLocationGeofencePlatform.shared,
    onEvent: { state in await controller.regionEvent(satisfied: state == .satisfied) },
    logger: PoutineLanWake.logger
  )

  static let controller: HomeArrivalController = HomeArrivalController(
    store: UserDefaultsHomeArrivalStore(),
    permissions: CoreLocationPermissions.shared,
    monitor: monitor,
    currentLocation: { try await currentLocation() },
    onArrival: { await syncOnArrival() }
  )

  /// Called from didFinishLaunching (including a background relaunch for a region
  /// event): re-opens the monitor by name and starts consuming its events, so the
  /// pending arrival is delivered.
  public static func resumeAtLaunch(launchedForLocation: Bool = false) {
    PoutineLanWake.logger.info("lanwake.home_resume_at_launch", .safe(["forLocation": .bool(launchedForLocation)]))
    Task { await controller.resumeAtLaunch() }
  }

  /// Called when the app comes to the foreground: the same idempotent re-attach, which
  /// also re-adds home if CoreLocation stopped monitoring it.
  public static func resumeInForeground() {
    PoutineLanWake.logger.info("lanwake.home_resume_on_foreground")
    Task { await controller.resumeAtLaunch() }
  }

  static func currentLocation() async throws -> HomeRegion {
    try await withThrowingTaskGroup(of: HomeRegion.self) { group in
      group.addTask {
        for try await update in CLLocationUpdate.liveUpdates() {
          if let location = update.location {
            return HomeRegion(latitude: location.coordinate.latitude, longitude: location.coordinate.longitude)
          }
        }
        throw HomeArrivalError.locationUnavailable
      }
      group.addTask {
        try await Task.sleep(nanoseconds: 15_000_000_000)
        throw HomeArrivalError.locationUnavailable
      }
      let first = try await group.next() ?? HomeRegion(latitude: 0, longitude: 0)
      group.cancelAll()
      return first
    }
  }

  @MainActor
  static func syncOnArrival() async {
    PoutineLanWake.logger.info("lanwake.arrived_home")
    let window = ExpiringUIBackgroundTask.begin("Poutine sync on arriving home")
    let ok = OSAllocatedUnfairLock(initialState: false)
    await window.run {
      let finished = await PoutineLanSyncRuntime.runBackgroundCatchUp(trigger: "arrived-home", discoveryWait: 3, perPeerTimeout: 10)
      ok.withLock { $0 = finished }
    }
    PoutineLanWake.logger.info("lanwake.arrived_home_sync_finished", .safe(["ok": .bool(ok.withLock { $0 })]))
  }
}

/// Device-local only (UserDefaults): the switch and the home region, never synced.
// isolation: UserDefaults is thread-safe; this type stores only immutable keys.
final class UserDefaultsHomeArrivalStore: HomeArrivalStore, @unchecked Sendable {
  private let defaults = UserDefaults.standard
  private let enabledKey = "poutineHomeArrivalEnabled"
  private let regionKey = "poutineHomeArrivalRegion"
  private let revokedKey = "poutineHomeArrivalLocationRevoked"

  var locationRevoked: Bool {
    get { defaults.bool(forKey: revokedKey) }
    set { defaults.set(newValue, forKey: revokedKey) }
  }

  var enabled: Bool {
    get { defaults.bool(forKey: enabledKey) }
    set { defaults.set(newValue, forKey: enabledKey) }
  }

  var region: HomeRegion? {
    get { defaults.data(forKey: regionKey).flatMap { try? JSONDecoder().decode(HomeRegion.self, from: $0) } } // best-effort: a local preference falls back when it cannot be read
    set {
      if let newValue, let data = try? JSONEncoder().encode(newValue) { defaults.set(data, forKey: regionKey) } else { defaults.removeObject(forKey: regionKey) } // best-effort: a local preference write never fails its caller
    }
  }
}

/// CoreLocation for `HomeGeofenceMonitor`: the "Always" service session and CLMonitor.
final class CoreLocationGeofencePlatform: HomeGeofencePlatform, Sendable {
  static let shared = CoreLocationGeofencePlatform()
  /// Held while the option is on: without an "Always" service session CLMonitor withholds
  /// events from a backgrounded or relaunched app (diagnostic "service session required").
  private let session = OSAllocatedUnfairLock<CLServiceSession?>(uncheckedState: nil)

  func beginServiceSession() async {
    session.withLockUnchecked {
      if $0 == nil { $0 = CLServiceSession(authorization: .always) }
    }
  }

  func endServiceSession() async {
    let ended = session.withLockUnchecked { s -> CLServiceSession? in
      defer { s = nil }
      return s
    }
    ended?.invalidate()
  }

  func openMonitor(named name: String) async -> HomeGeofenceMonitorHandle {
    await CLMonitorHandle(monitor: CLMonitor(name))
  }
}

/// One open CLMonitor.
struct CLMonitorHandle: HomeGeofenceMonitorHandle {
  let monitor: CLMonitor

  func events() async -> AsyncThrowingStream<HomeGeofenceEvent, Error> {
    let monitor = monitor
    return AsyncThrowingStream { continuation in
      let task = Task {
        do {
          for try await event in await monitor.events {
            continuation.yield(HomeGeofenceEvent(identifier: event.identifier, state: Self.state(event.state), diagnostics: Self.diagnostics(event)))
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  func record(for identifier: String) async -> HomeGeofenceRecord? {
    guard let record = await monitor.record(for: identifier) else { return nil }
    let circle = record.condition as? CLMonitor.CircularGeographicCondition
    return HomeGeofenceRecord(
      region: circle.map { HomeRegion(latitude: $0.center.latitude, longitude: $0.center.longitude, radius: $0.radius) },
      lastState: Self.state(record.lastEvent.state)
    )
  }

  func add(_ region: HomeRegion, identifier: String) async {
    let center = CLLocationCoordinate2D(latitude: region.latitude, longitude: region.longitude)
    await monitor.add(CLMonitor.CircularGeographicCondition(center: center, radius: region.radius), identifier: identifier, assuming: .unsatisfied)
  }

  func remove(_ identifier: String) async {
    await monitor.remove(identifier)
  }

  static func state(_ state: CLMonitor.Event.State) -> HomeGeofenceState {
    switch state {
    case .satisfied: .satisfied
    case .unsatisfied: .unsatisfied
    case .unmonitored: .unmonitored
    default: .unknown
    }
  }

  static func diagnostics(_ event: CLMonitor.Event) -> [String] {
    [
      ("authorizationDenied", event.authorizationDenied),
      ("authorizationDeniedGlobally", event.authorizationDeniedGlobally),
      ("authorizationRestricted", event.authorizationRestricted),
      ("insufficientlyInUse", event.insufficientlyInUse),
      ("accuracyLimited", event.accuracyLimited),
      ("conditionUnsupported", event.conditionUnsupported),
      ("conditionLimitExceeded", event.conditionLimitExceeded),
      ("persistenceUnavailable", event.persistenceUnavailable),
      ("serviceSessionRequired", event.serviceSessionRequired),
      ("authorizationRequestInProgress", event.authorizationRequestInProgress),
    ].filter(\.1).map(\.0)
  }
}
