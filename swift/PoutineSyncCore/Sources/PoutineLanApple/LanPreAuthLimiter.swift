import Foundation
import Network

/// SC6: the inbound LAN listener's limits on a connection that has not authenticated yet.
/// A peer has `totalDeadlineSeconds` in all (not per frame, so dripping frames cannot hold a
/// slot), and one remote address holds at most `maxPerHost` such connections, so one nearby
/// device cannot fill the listener's global slots. Used under the transport's state lock.
struct LanPreAuthLimiter: Sendable {
  static let maxPerHost = 4
  static let totalDeadlineSeconds: TimeInterval = 10

  private var hostByConnection: [ObjectIdentifier: String] = [:]

  /// Takes a pre-auth slot for `connection` from `host`; false when `host` already holds `maxPerHost`.
  mutating func acquire(_ connection: ObjectIdentifier, host: String) -> Bool {
    guard hostByConnection[connection] == nil else { return true }
    guard hostByConnection.values.filter({ $0 == host }).count < Self.maxPerHost else { return false }
    hostByConnection[connection] = host
    return true
  }

  /// The connection authenticated or closed.
  mutating func release(_ connection: ObjectIdentifier) {
    hostByConnection[connection] = nil
  }

  /// The wait left for the next frame: the whole pre-auth deadline minus time already spent, never above `idle`.
  /// Zero or less means the deadline passed.
  static func frameTimeout(startedAt: Date, now: Date = Date(), idle: TimeInterval = totalDeadlineSeconds) -> TimeInterval {
    min(idle, totalDeadlineSeconds - now.timeIntervalSince(startedAt))
  }

  /// The address part of an endpoint ("fe80::1%en0" is "fe80::1"), or "" when it names none.
  static func host(of endpoint: NWEndpoint) -> String {
    guard case let .hostPort(host, _) = endpoint else { return "" }
    return String("\(host)".split(separator: "%", maxSplits: 1).first ?? "")
  }
}
