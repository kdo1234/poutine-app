import Foundation

/// What kind of device a paired peer is: a Mac or an iPhone/iPad. Routines and tracker
/// mirrors run on a Mac only, so their "Runs on" picker lists the Macs (RD-5,
/// src/domain/deviceAssignment.ts). A peer states its platform inside its signed heads
/// (`SyncHeadSummary.platform`), and the trust store keeps it with the time the peer was
/// last seen (`PairedDeviceKey.platform` / `lastSeenAt`), so the picker can say
/// "(last seen …)" for a Mac that is off or retired.
public enum DevicePlatform: String, Codable, Equatable, Sendable {
  case mac
  case ios

  /// This process's platform.
  public static var current: DevicePlatform {
    #if os(macOS)
    return .mac
    #else
    return .ios
    #endif
  }
}

/// What an authenticated heads from a paired peer says about the peer itself.
public struct PeerHeadsFacts: Equatable, Sendable {
  public var platform: DevicePlatform
  /// The peer's wake info, only when the heads signature verified and it is valid.
  public var wake: DeviceWakeInfo?
  /// The peer's IANA zone from the signed heads. Nil when that heads carried none.
  public var timeZone: String?

  public init(platform: DevicePlatform, wake: DeviceWakeInfo? = nil, timeZone: String? = nil) {
    self.platform = platform
    self.wake = wake
    self.timeZone = timeZone
  }
}

extension PairingTrustStore {
  /// "Last seen" moves at most this often, so a sync every few seconds does not rewrite
  /// the trust store (a keychain write on iOS) each time.
  public static let lastSeenResolution: TimeInterval = 60 * 60

  /// Record that an active paired device was just seen in an authenticated heads, and its
  /// platform and zone. Returns whether anything changed (so callers skip the trust store write).
  /// Nil keeps the stored zone. An id `TimeZone` rejects does not clear one. A valid id is stored
  /// as `TimeZone(identifier:)?.identifier`.
  public mutating func recordSeen(deviceId: String, platform: DevicePlatform, timeZone: String? = nil, at date: Date = Date()) -> Bool {
    guard var device = devices[deviceId], !device.isRevoked else { return false }
    var changed = false
    if device.platform != platform {
      device.platform = platform
      changed = true
    }
    if let timeZone, let canonical = TimeZone(identifier: timeZone)?.identifier, device.timeZone != canonical {
      device.timeZone = canonical
      changed = true
    }
    if device.lastSeenAt.map({ date.timeIntervalSince($0) >= Self.lastSeenResolution }) ?? true {
      device.lastSeenAt = date
      changed = true
    }
    guard changed else { return false }
    devices[deviceId] = device
    return true
  }
}
