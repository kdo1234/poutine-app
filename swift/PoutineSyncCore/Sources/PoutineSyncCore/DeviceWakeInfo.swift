import Crypto
import Foundation
import Synchronization

/// How a paired device can wake this one while it sleeps (L2, docs/user-guide.md
/// "Syncing while devices sleep"):
///   - an iPhone/iPad shares its APNs device token (+ topic and environment) so a Mac
///     can send it a silent background push;
///   - a Mac shares its Ethernet MAC addresses so an iPhone can send it a
///     Wake-on-LAN magic packet.
///
/// Exchanged only over the authenticated channel: it rides inside the signed heads
/// summary (`SyncHeadSummary.wake`) under its own signature, inside the sealed LAN
/// frames, and is persisted per paired device in the trust store. Never advertised
/// over Bonjour.
public struct DeviceWakeInfo: Codable, Equatable, Sendable {
  public var apnsToken: String?
  public var apnsTopic: String?
  public var apnsEnvironment: String?
  public var ethernetMACs: [String]

  public init(apnsToken: String? = nil, apnsTopic: String? = nil, apnsEnvironment: String? = nil, ethernetMACs: [String] = []) {
    self.apnsToken = apnsToken
    self.apnsTopic = apnsTopic
    self.apnsEnvironment = apnsEnvironment
    self.ethernetMACs = ethernetMACs
  }

  enum CodingKeys: String, CodingKey {
    case apnsToken, apnsTopic, apnsEnvironment, ethernetMACs
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    apnsToken = try container.decodeIfPresent(String.self, forKey: .apnsToken)
    apnsTopic = try container.decodeIfPresent(String.self, forKey: .apnsTopic)
    apnsEnvironment = try container.decodeIfPresent(String.self, forKey: .apnsEnvironment)
    ethernetMACs = try container.decodeIfPresent([String].self, forKey: .ethernetMACs) ?? []
  }

  public static let apnsEnvironments: Set<String> = ["development", "production"]
  static let maxMACs = 8

  /// A peer-supplied value, validated field by field: a lowercase hex APNs token
  /// (APNs tokens are 32+ bytes; capped at 200 hex chars), a reverse-DNS topic, a known
  /// environment, and well-formed unicast MACs (normalized to `aa:bb:cc:dd:ee:ff`).
  /// nil when nothing usable remains.
  public func sanitized() -> DeviceWakeInfo? {
    var out = DeviceWakeInfo()
    if let token = apnsToken?.lowercased(), (32...200).contains(token.count),
       token.allSatisfy({ $0.isHexDigit }), token.count.isMultiple(of: 2) {
      out.apnsToken = token
    }
    if let topic = apnsTopic, (1...255).contains(topic.count),
       topic.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-") }) {
      out.apnsTopic = topic
    }
    if let environment = apnsEnvironment, Self.apnsEnvironments.contains(environment) {
      out.apnsEnvironment = environment
    }
    var seen = Set<String>()
    for raw in ethernetMACs {
      guard let mac = WakeOnLan.normalizedMAC(raw), !seen.contains(mac) else { continue }
      seen.insert(mac)
      out.ethernetMACs.append(mac)
      if out.ethernetMACs.count == Self.maxMACs { break }
    }
    return out.isEmpty ? nil : out
  }

  public var isEmpty: Bool {
    apnsToken == nil && apnsTopic == nil && apnsEnvironment == nil && ethernetMACs.isEmpty
  }
}

// MARK: - Signed transport inside the heads summary

extension SyncHeadSummary {
  /// The sender's wake info, only when the heads signature (which covers it) verifies
  /// against the sender's pinned key. Sanitized.
  public func authenticatedWake(publicKey: P256.Signing.PublicKey, now: Date = Date()) -> DeviceWakeInfo? {
    guard let wake, (SurfacedSyncFailure.optional("sync.device_wake_info.authenticated_wake_3495", { try validateSignature(publicKey: publicKey, now: now) })) != nil else { return nil }
    return wake.sanitized()
  }
}

// MARK: - Trust store

extension PairingTrustStore {
  /// Record a paired device's latest authenticated wake info. Only for active
  /// devices; returns whether anything changed (so callers skip a keychain write).
  public mutating func setWakeInfo(deviceId: String, _ info: DeviceWakeInfo?) -> Bool {
    guard var device = devices[deviceId], !device.isRevoked, device.wake != info else { return false }
    device.wake = info
    devices[deviceId] = device
    return true
  }
}

// MARK: - This device's own wake info

/// This process's wake info (APNs token on iOS, Ethernet MACs on the Mac). A device
/// has exactly one, so it's process-wide: the host sets it once it knows (the APNs
/// token arrives asynchronously after launch) and every engine stamps it into the
/// heads it signs.
public final class LocalWakeInfo: Sendable {
  public static let shared = LocalWakeInfo()

  private struct State: Sendable {
    var value: DeviceWakeInfo?
    var observers: [UUID: @Sendable (DeviceWakeInfo?) -> Void] = [:]
  }

  private let state = Mutex(State())

  public init() {}

  public var current: DeviceWakeInfo? { state.withLock { $0.value } }

  public func update(_ transform: (inout DeviceWakeInfo) -> Void) {
    let (changed, sanitized, callbacks) = state.withLock { state -> (Bool, DeviceWakeInfo?, [@Sendable (DeviceWakeInfo?) -> Void]) in
      var next = state.value ?? DeviceWakeInfo()
      transform(&next)
      let sanitized = next.sanitized()
      let changed = sanitized != state.value
      state.value = sanitized
      return (changed, sanitized, Array(state.observers.values))
    }
    if changed { callbacks.forEach { $0(sanitized) } }
  }

  @discardableResult
  public func observe(_ callback: @escaping @Sendable (DeviceWakeInfo?) -> Void) -> UUID {
    let id = UUID()
    let now = state.withLock { state -> DeviceWakeInfo? in
      state.observers[id] = callback
      return state.value
    }
    callback(now)
    return id
  }

  public func removeObserver(_ id: UUID) {
    // The removed callback is not needed; only its removal matters.
    _ = state.withLock { $0.observers.removeValue(forKey: id) }
  }
}
