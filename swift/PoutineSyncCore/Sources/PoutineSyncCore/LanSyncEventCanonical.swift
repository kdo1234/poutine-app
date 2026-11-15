import Foundation

/// The canonical, renderer-facing sync event — the SINGLE source of truth for turning a
/// `LanSyncEngineEvent` into the exact `SyncEvent` shape the TypeScript renderer consumes
/// (kind strings, messages, device fields). iOS emits this directly (the Capacitor bridge then
/// passes it straight through), so there is no second "iOS event vocabulary" to drift from the
/// canonical kinds the macOS helper already produces (`device_found`, `sync_complete`, …).
///
/// `kind` values and field names match `SyncEvent`/`SyncEventKind` in src/app/syncBridge.ts and
/// the macOS `SyncHelperEventKind`. Keep the three in lockstep.
public struct CanonicalSyncEvent: Codable, Equatable, Sendable {
  public struct Device: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var accepted: Bool?
    public var publicKey: String?
    public var keyAgreementPublicKey: String?
    public var syncKeyAgreementPublicKey: String?
    public var pairingSessionId: String?
    public var nonce: String?
    /// peer_ollama only: whether this paired peer shares its local Ollama over the
    /// encrypted LAN relay (PoutineLanSync.ollamaRequest), from its signed heads.
    public var ollamaShared: Bool?

    public init(id: String, name: String, accepted: Bool? = nil, publicKey: String? = nil,
                keyAgreementPublicKey: String? = nil, syncKeyAgreementPublicKey: String? = nil,
                pairingSessionId: String? = nil, nonce: String? = nil, ollamaShared: Bool? = nil) {
      self.id = id; self.name = name; self.accepted = accepted; self.publicKey = publicKey
      self.keyAgreementPublicKey = keyAgreementPublicKey
      self.syncKeyAgreementPublicKey = syncKeyAgreementPublicKey
      self.pairingSessionId = pairingSessionId; self.nonce = nonce
      self.ollamaShared = ollamaShared
    }
  }

  public struct ChangedPath: Codable, Equatable, Sendable {
    public var path: String
    public var status: String
    public init(path: String, status: String) { self.path = path; self.status = status }
  }

  public var kind: String
  public var message: String?
  public var status: String?
  public var conflicts: Int?
  public var passive: Bool?
  /// A successful `sync_complete` that only pushed this device's heads (`SyncResult.headsOnly`).
  public var headsOnly: Bool?
  /// A pairing advertise failure (`LanSyncEngineEvent.advertiseFailed`).
  public var advertiseFailure: Bool?
  public var direction: String?
  public var errorCode: String?
  /// W1: a failure event's class (lan-sync-helper.json `errorClasses`); nil on other events.
  public var errorClass: SyncErrorClass?
  public var device: Device?
  public var changedPaths: [ChangedPath]?
  /// Multi-vault runtime: the vault repo (and its durable id) a repo-scoped event belongs
  /// to, set by a mounted vault's own engine; nil on device-level events and on the
  /// primary vault's engine.
  public var repoPath: String?
  public var vaultId: String?
  /// On `vault_join` `joined`: the id the vault had and the one it took (`VaultIdAdoption`).
  public var vaultIdAdoption: VaultIdAdoption?

  /// Kinds about this device and its peers (pairing, discovery, identity) rather than a vault.
  static let deviceLevelKinds: Set<String> = [
    "device_found", "device_lost", "paired", "pairing_expired", "key_rotated", "revoked",
    "unpair_notice", "peer_renamed", "identity", "security_warning", "pairing_locked",
  ]

  public static func isDeviceLevel(_ kind: String) -> Bool { deviceLevelKinds.contains(kind) }

  /// This event tagged with the vault it belongs to (device-level events are returned as-is).
  public func tagged(repoPath: String, vaultId: String?) -> CanonicalSyncEvent {
    guard !Self.isDeviceLevel(kind) else { return self }
    var copy = self
    copy.repoPath = repoPath
    copy.vaultId = vaultId
    return copy
  }

  public init(kind: String, message: String? = nil, status: String? = nil, conflicts: Int? = nil,
              passive: Bool? = nil, headsOnly: Bool? = nil, advertiseFailure: Bool? = nil,
              direction: String? = nil, errorCode: String? = nil,
              errorClass: SyncErrorClass? = nil, device: Device? = nil, changedPaths: [ChangedPath]? = nil) {
    self.kind = kind; self.message = message; self.status = status; self.conflicts = conflicts
    self.passive = passive; self.headsOnly = headsOnly; self.advertiseFailure = advertiseFailure
    self.direction = direction; self.errorCode = errorCode
    self.errorClass = errorClass; self.device = device; self.changedPaths = changedPaths
  }

  /// JSON object for Capacitor `notifyListeners` (nil fields are omitted). Returns `[:]` only on
  /// the impossible encode failure.
  public func asJSONObject() -> [String: Any] {
    guard let data = SurfacedSyncFailure.optional("sync.lan_sync_event_canonical.as_jsonobject_4671", { try JSONEncoder().encode(self) }),
          let raw = SurfacedSyncFailure.optional("sync.lan_sync_event_canonical.as_jsonobject_4727", { try JSONSerialization.jsonObject(with: data) }),
          let object = raw as? [String: Any] else { return [:] }
    return object
  }
}

public enum LanSyncEventCanonical {
  /// Map a `LanSyncEngineEvent` to its canonical renderer event. Returns nil for events that
  /// produce no renderer-facing event. Messages mirror the macOS helper / former TS remap.
  public static func encode(_ event: LanSyncEngineEvent) -> CanonicalSyncEvent? {
    switch event {
    case .progress(let status, let message, let deviceId, let deviceName, _):
      let name = (deviceName?.isEmpty == false ? deviceName : nil) ?? deviceId
      let phase = status?.rawValue
      let msg: String
      if let phase { msg = name.map { "\($0): \(phase)" } ?? phase } else { msg = message ?? "LAN sync in progress." }
      return CanonicalSyncEvent(kind: "progress", message: msg, status: phase)

    case .transportStarted(let message):
      return CanonicalSyncEvent(kind: "sync_transport_started", message: message ?? "LAN sync transport started.")

    case .localNetworkDenied:
      return CanonicalSyncEvent(kind: "sync_transport_error", message: localNetworkDeniedMessage, errorCode: localNetworkDeniedCode,
                                errorClass: .other)

    case .transportError(let message, let deviceId, let errorClass):
      let device = deviceId.map { CanonicalSyncEvent.Device(id: $0, name: $0) }
      let fallback = deviceId.map { "\($0) sync transport failed." } ?? "LAN sync transport failed."
      return CanonicalSyncEvent(kind: "sync_transport_error", message: message ?? fallback, errorClass: errorClass, device: device)

    case .advertiseFailed(let message):
      return CanonicalSyncEvent(kind: "sync_transport_error", message: message, advertiseFailure: true, errorClass: .pairing)

    case .peerConnected(let deviceId, let inbound, _):
      guard let deviceId else { return nil }
      return CanonicalSyncEvent(kind: "sync_peer_connected", message: "Connected to \(deviceId).",
                                direction: inbound ? "inbound" : "outbound",
                                device: .init(id: deviceId, name: deviceId))

    case .peerDisconnected(let deviceId, _):
      guard let deviceId else { return nil }
      return CanonicalSyncEvent(kind: "sync_peer_disconnected", message: "Disconnected from \(deviceId).",
                                device: .init(id: deviceId, name: deviceId))

    case .deviceFound(let deviceId, let name, _):
      return CanonicalSyncEvent(kind: "device_found", device: .init(id: deviceId, name: name))

    case .peerOllama(let deviceId, let shared):
      return CanonicalSyncEvent(kind: "peer_ollama", device: .init(id: deviceId, name: deviceId, ollamaShared: shared))

    case .deviceLost(let deviceId):
      return CanonicalSyncEvent(kind: "device_lost", device: .init(id: deviceId, name: deviceId))

    case .syncPeerFound(let deviceId, let name):
      return CanonicalSyncEvent(kind: "sync_peer_found", message: "\(name) is on the network.",
                                device: .init(id: deviceId, name: name))

    case .paired(let device, let sessionId):
      return CanonicalSyncEvent(kind: "paired", message: "Paired with \(device.name)",
                                device: .init(id: device.id, name: device.name, accepted: true,
                                              publicKey: device.publicKey.base64EncodedString(),
                                              syncKeyAgreementPublicKey: (device.keyAgreementPublicKey ?? Data()).base64EncodedString(),
                                              pairingSessionId: sessionId))

    case .pairingExpired(let sessionId):
      let device = sessionId.map { CanonicalSyncEvent.Device(id: $0, name: $0, pairingSessionId: $0) }
      return CanonicalSyncEvent(kind: "pairing_expired",
                                message: "Pairing code expired. Create a new pairing code and try again.",
                                errorClass: .pairing, device: device)

    case .securityWarning(let warning, let device, let sessionId):
      return CanonicalSyncEvent(kind: "security_warning", message: warning.message(deviceName: device.name),
                                errorCode: warning.rawValue,
                                device: .init(id: device.id, name: device.name, pairingSessionId: sessionId))

    case .peerRenamed(let deviceId, let name):
      return CanonicalSyncEvent(kind: "peer_renamed", device: .init(id: deviceId, name: name))

    case .headsChanged(let deviceId):
      return CanonicalSyncEvent(kind: "heads", device: .init(id: deviceId, name: deviceId))

    case .peerWakeInfo, .pendingPeersChanged:
      // Mac-side only (the helper maps them to `peer_wake_info` / `peers_pending` for
      // Electron's APNs sender and idle-sleep hold); the iOS renderer has no use for them.
      return nil

    case .unpairNotice(let device, let message):
      return CanonicalSyncEvent(kind: "unpair_notice", message: message, device: .init(id: device.id, name: device.name))

    case .vaultJoin(let device, let outcome, let adoption):
      var event = CanonicalSyncEvent(kind: "vault_join", message: outcome.message(deviceName: device.displayName),
                                     errorCode: outcome.rawValue, device: .init(id: device.id, name: device.name))
      event.vaultIdAdoption = adoption
      return event

    case .syncCompleted(let result, let device, let changedPaths, let passive):
      let name = device?.name
      let fallback: String
      switch result.status {
      case .conflict:
        let n = result.conflicts.count
        fallback = "Sync has \(n) conflict\(n == 1 ? "" : "s")."
      case .error:
        fallback = "Sync failed."
      default:
        fallback = name.map { "\($0) sync complete." } ?? "LAN sync complete."
      }
      return CanonicalSyncEvent(
        kind: "sync_complete",
        message: result.message ?? fallback,
        status: result.status.rawValue,
        conflicts: result.conflicts.count,
        passive: passive ? true : nil,
        headsOnly: result.headsOnly ? true : nil,
        errorClass: result.failureClass,
        device: device.map { .init(id: $0.id, name: $0.name) },
        changedPaths: changedPaths?.map { .init(path: $0.path, status: $0.status) }
      )

    case .selfDiscovered:
      return CanonicalSyncEvent(kind: "progress",
                                message: "Saw our own advertisement (ignored); waiting for another device.")
    }
  }
}
