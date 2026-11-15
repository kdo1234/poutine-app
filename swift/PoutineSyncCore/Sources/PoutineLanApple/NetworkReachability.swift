import Foundation
import Network
import Synchronization

/// Whether this device has a network path (D2, V9): the Swift twin of
/// src/domain/networkReachability.ts. A hint, never a gate on correctness.
public enum NetworkReachabilityState: String, Sendable, Equatable, CaseIterable {
  case online
  case offline
  case unknown

  /// `.satisfied` is online, `.unsatisfied` offline, and `.requiresConnection` (a path that
  /// comes up on demand, such as a VPN on demand or a cellular modem waking) unknown.
  public init(pathStatus: NWPath.Status) {
    switch pathStatus {
    case .satisfied: self = .online
    case .unsatisfied: self = .offline
    case .requiresConnection: self = .unknown
    @unknown default: self = .unknown
    }
  }
}

/// One update of the path: the state, and a signature that changes when the interfaces do
/// (Wi-Fi to cellular stays online but changes the signature, so LAN sync redials).
public struct NetworkPathUpdate: Sendable, Equatable {
  public let state: NetworkReachabilityState
  public let signature: String

  public init(state: NetworkReachabilityState, signature: String) {
    self.state = state
    self.signature = signature
  }
}

/// The one owner of `NWPathMonitor` (the network-error-owner concern check bans it elsewhere).
/// LAN sync makes its own instance (it starts and stops with the engine); app code shares
/// `shared`, whose observers each get every change, in every window (APP-5).
public final class NetworkReachability: Sendable {
  public static let shared = NetworkReachability(label: "app.poutine.network-reachability")

  private struct State: Sendable {
    var monitor: NWPathMonitor?
    var latest: NetworkPathUpdate?
    var observers: [UUID: @Sendable (NetworkPathUpdate) -> Void] = [:]
  }

  private let label: String
  private let startsMonitor: Bool
  private let state = Mutex(State())

  public convenience init(label: String) {
    self.init(label: label, startsMonitor: true)
  }

  /// `startsMonitor: false` (tests) never starts an `NWPathMonitor`: updates come only from `deliver`.
  init(label: String, startsMonitor: Bool) {
    self.label = label
    self.startsMonitor = startsMonitor
  }

  /// The last state the path reported; `.unknown` before the first update.
  public var current: NetworkReachabilityState {
    state.withLock { $0.latest?.state ?? .unknown }
  }

  /// Calls `onChange` with every path update (and the latest one at once, when there is one),
  /// starting the monitor on the first observer. Returns the token `removeObserver` takes.
  @discardableResult
  public func addObserver(_ onChange: @escaping @Sendable (NetworkPathUpdate) -> Void) -> UUID {
    let token = UUID()
    let (replay, startNow) = state.withLock { state -> (NetworkPathUpdate?, Bool) in
      state.observers[token] = onChange
      return (state.latest, state.monitor == nil)
    }
    if startNow { start() }
    if let replay { onChange(replay) }
    return token
  }

  /// Stops calling the observer; the last one gone cancels the monitor.
  public func removeObserver(_ token: UUID) {
    let stopping = state.withLock { state -> NWPathMonitor? in
      state.observers[token] = nil
      guard state.observers.isEmpty else { return nil }
      defer { state.monitor = nil; state.latest = nil }
      return state.monitor
    }
    stopping?.cancel()
  }

  private func start() {
    guard startsMonitor else { return }
    let pathMonitor = NWPathMonitor()
    pathMonitor.pathUpdateHandler = { [weak self] path in
      let update = NetworkPathUpdate(
        state: NetworkReachabilityState(pathStatus: path.status),
        signature: "\(path.status)|" + path.availableInterfaces.map(\.name).joined(separator: ",")
      )
      self?.deliver(update)
    }
    let started = state.withLock { state -> Bool in
      guard state.monitor == nil else { return false }
      state.monitor = pathMonitor
      return true
    }
    guard started else { return }
    pathMonitor.start(queue: DispatchQueue(label: label))
  }

  /// Internal so a test can stand in for the monitor's queue.
  func deliver(_ update: NetworkPathUpdate) {
    let targets = state.withLock { state -> [@Sendable (NetworkPathUpdate) -> Void] in
      state.latest = update
      return Array(state.observers.values)
    }
    for target in targets { target(update) }
  }
}
