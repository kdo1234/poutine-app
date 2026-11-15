import Foundation

/// L2 "Sync when I get home" (opt-in). The platform pieces — location permission, the
/// single CLMonitor geofence, the current location, persistence — are injected so the
/// flow is testable; PoutinePlugins supplies the CoreLocation-backed ones.
///
/// Privacy: the only location data kept is the home region itself, on this device
/// (never in a vault, never synced). Turning the option off stops monitoring and
/// forgets home.

public struct HomeRegion: Codable, Equatable, Sendable {
  public static let defaultRadius: Double = 150
  public var latitude: Double
  public var longitude: Double
  public var radius: Double

  public init(latitude: Double, longitude: Double, radius: Double = HomeRegion.defaultRadius) {
    self.latitude = latitude
    self.longitude = longitude
    self.radius = radius
  }
}

public enum LocationAuthorization: String, Sendable {
  case notDetermined, denied, whenInUse, always
}

public enum HomeArrivalError: Error, LocalizedError, Equatable {
  case notEnabled
  case locationUnavailable

  public var errorDescription: String? {
    switch self {
    case .notEnabled: "Turn on “Sync when I get home” first."
    case .locationUnavailable: "Couldn't get your current location. Try again outdoors or with Wi-Fi on."
    }
  }
}

public protocol HomeArrivalStore: AnyObject, Sendable {
  var enabled: Bool { get set }
  var region: HomeRegion? { get set }
  /// Location was turned off in Settings while the option was on, so the option turned itself
  /// off. Stays set until the user turns the option on or off again.
  var locationRevoked: Bool { get set }
}

public protocol LocationPermissionRequesting: Sendable {
  var current: LocationAuthorization { get }
  /// Ask for "Always" (region events relaunch the app in the background).
  func requestAlways() async -> LocationAuthorization
}

public protocol HomeRegionMonitoring: Sendable {
  func start(_ region: HomeRegion) async
  func stop() async
}

public struct HomeArrivalState: Equatable, Sendable {
  public var enabled: Bool
  public var homeSet: Bool
  public var authorization: LocationAuthorization
  /// The option turned itself off because location was revoked in Settings (not by the user).
  public var locationRevoked: Bool
}

public actor HomeArrivalController {
  private let store: HomeArrivalStore
  private let permissions: LocationPermissionRequesting
  private let monitor: HomeRegionMonitoring
  private let currentLocation: @Sendable () async throws -> HomeRegion
  private let onArrival: @Sendable () async -> Void
  private let now: @Sendable () -> Date
  private var lastArrival: Date?
  /// An unsatisfied (left home) event came after `lastArrival`.
  private var leftSinceLastArrival = false
  /// CLMonitor can report one arrival more than once within seconds (a relaunch gets the
  /// pending satisfied event twice): a satisfied event with no leave since the last
  /// arrival is that arrival again within this window.
  public static let minimumArrivalInterval: TimeInterval = 120

  public init(
    store: HomeArrivalStore,
    permissions: LocationPermissionRequesting,
    monitor: HomeRegionMonitoring,
    currentLocation: @escaping @Sendable () async throws -> HomeRegion,
    onArrival: @escaping @Sendable () async -> Void,
    now: @escaping @Sendable () -> Date = Date.init
  ) {
    self.store = store
    self.permissions = permissions
    self.monitor = monitor
    self.currentLocation = currentLocation
    self.onArrival = onArrival
    self.now = now
  }

  public func state() -> HomeArrivalState {
    HomeArrivalState(enabled: store.enabled, homeSet: store.region != nil, authorization: permissions.current, locationRevoked: store.locationRevoked)
  }

  /// Location dropped below Always in Settings while the option is on (noticed when the app comes
  /// to the foreground, or the renderer asks): arrival monitoring needs Always, so the option turns
  /// itself off, stops monitoring and forgets home like turning it off does, and `locationRevoked`
  /// says why (the renderer reads `authorization` to say Always is needed or Location is off).
  public func reconcileAuthorization() async -> HomeArrivalState {
    guard store.enabled, permissions.current != .always else { return state() }
    store.enabled = false
    store.region = nil
    store.locationRevoked = true
    await monitor.stop()
    return state()
  }

  /// On: ask for location permission now (only now), then monitor home if it is set.
  /// Off: stop monitoring and forget home.
  public func setEnabled(_ enabled: Bool) async -> HomeArrivalState {
    store.locationRevoked = false
    guard enabled else {
      store.enabled = false
      store.region = nil
      await monitor.stop()
      return state()
    }
    let authorization = await permissions.requestAlways()
    guard authorization == .always else {
      store.enabled = false
      // Below Always (only while using the app) is a reason too: the notice says Always is needed.
      let belowAlways = authorization == .whenInUse
      store.locationRevoked = belowAlways
      return HomeArrivalState(enabled: false, homeSet: store.region != nil, authorization: authorization, locationRevoked: belowAlways)
    }
    store.enabled = true
    if let region = store.region { await monitor.start(region) }
    return HomeArrivalState(enabled: true, homeSet: store.region != nil, authorization: authorization, locationRevoked: false)
  }

  /// Home = where the device is now.
  public func setHomeToCurrentLocation() async throws -> HomeArrivalState {
    guard store.enabled else { throw HomeArrivalError.notEnabled }
    let here: HomeRegion
    do { here = try await currentLocation() } catch { throw HomeArrivalError.locationUnavailable }
    let region = HomeRegion(latitude: here.latitude, longitude: here.longitude)
    store.region = region
    await monitor.start(region)
    return state()
  }

  /// The app launched (possibly relaunched by a region event) or came to the foreground:
  /// re-attach the monitor so a pending event is delivered (idempotent).
  public func resumeAtLaunch() async {
    _ = await reconcileAuthorization()
    guard store.enabled, let region = store.region else { return }
    await monitor.start(region)
  }

  /// The home geofence changed state; arriving (satisfied) runs the short LAN sync.
  /// Leaving and coming back is a new arrival however soon it happens; only a repeat of
  /// the same arrival (no leave in between) is suppressed.
  public func regionEvent(satisfied: Bool) async {
    guard store.enabled, store.region != nil else { return }
    guard satisfied else {
      if lastArrival != nil { leftSinceLastArrival = true }
      return
    }
    let at = now()
    if let lastArrival, !leftSinceLastArrival, at.timeIntervalSince(lastArrival) < Self.minimumArrivalInterval { return }
    lastArrival = at
    leftSinceLastArrival = false
    await onArrival()
  }
}
