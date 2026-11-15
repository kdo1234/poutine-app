import Foundation
import Network
import Synchronization
import Testing
@testable import PoutineLanApple

/// D2/V9: the one NWPathMonitor owner maps a path to online/offline/unknown and fans each
/// update out to every observer.
@Suite struct NetworkReachabilitySuite {
  @Test func aPathStatusMapsToOneState() {
    #expect(NetworkReachabilityState(pathStatus: .satisfied) == .online)
    #expect(NetworkReachabilityState(pathStatus: .unsatisfied) == .offline)
    #expect(NetworkReachabilityState(pathStatus: .requiresConnection) == .unknown)
  }

  @Test func theStateNamesMatchTheNativeContract() {
    // shared/contracts/native/plugins/PoutineDiagnostics.json: 'online' | 'offline' | 'unknown'.
    #expect(NetworkReachabilityState.allCases.map(\.rawValue) == ["online", "offline", "unknown"])
  }

  @Test func beforeAnyUpdateTheStateIsUnknownAndRemovingTheLastObserverStops() {
    let reachability = NetworkReachability(label: "test.network-reachability", startsMonitor: false)
    #expect(reachability.current == .unknown)
    let token = reachability.addObserver { _ in }
    reachability.removeObserver(token)
    #expect(reachability.current == .unknown)
  }

  @Test func everyObserverHearsEachUpdateAndALateOneGetsTheLatestAtOnce() {
    let reachability = NetworkReachability(label: "test.network-reachability.fan-out", startsMonitor: false)
    let first = Heard()
    let second = Heard()
    let one = reachability.addObserver { first.append($0.state) }
    reachability.deliver(NetworkPathUpdate(state: .offline, signature: "unsatisfied|"))
    let two = reachability.addObserver { second.append($0.state) }
    reachability.deliver(NetworkPathUpdate(state: .online, signature: "satisfied|en0"))
    #expect(first.states == [.offline, .online])
    #expect(second.states == [.offline, .online])
    #expect(reachability.current == .online)
    reachability.removeObserver(one)
    reachability.removeObserver(two)
  }
}

private final class Heard: Sendable {
  private let heard = Mutex<[NetworkReachabilityState]>([])
  var states: [NetworkReachabilityState] { heard.withLock { $0 } }
  func append(_ state: NetworkReachabilityState) { heard.withLock { $0.append(state) } }
}
