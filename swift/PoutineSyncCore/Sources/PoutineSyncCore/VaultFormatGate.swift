import Foundation
import PoutineFileProtection

/// Vault-level format marker (`settings/vault-format.json`, synced with the vault; contract in
/// shared/contracts/vault-format.json, constants in VaultFormat.generated.swift).
///
/// Builds that write a newer on-disk format stamp it into `requiredFormats` (paper ink) or into
/// `format`/`minAppVersion` (a vault format bump). A build that cannot satisfy a marker refuses
/// to write or merge (`VaultFormatGate`) instead of overwriting data it would silently drop.
public struct PoutineVaultFormatMarker: Codable, Equatable, Sendable {
  public static let relativePath = VaultFormatContract.markerPath
  public static let currentFormat = VaultFormatContract.format
  /// On-disk formats this build reads and writes without loss.
  public static let understoodFormats: Set<String> = VaultFormatContract.understoodFormats

  public var format: String
  public var minAppVersion: String?
  public var requiredFormats: [String]

  public init(format: String = PoutineVaultFormatMarker.currentFormat, minAppVersion: String? = nil, requiredFormats: [String] = []) {
    self.format = format
    self.minAppVersion = minAppVersion
    self.requiredFormats = requiredFormats
  }

  enum CodingKeys: String, CodingKey {
    case format
    case minAppVersion
    case requiredFormats
  }

  public init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.format = try container.decode(String.self, forKey: .format)
    self.minAppVersion = try container.decodeIfPresent(String.self, forKey: .minAppVersion)
    self.requiredFormats = try container.decodeIfPresent([String].self, forKey: .requiredFormats) ?? []
  }

  /// The marker in `data`. Bytes that do not parse are reported as an unsupported marker
  /// rather than ignored (they may come from a newer build).
  public static func decode(_ data: Data) -> PoutineVaultFormatMarker {
    if let marker = SurfacedSyncFailure.optional("sync.vault_format_gate.decode_1962", { try JSONDecoder().decode(PoutineVaultFormatMarker.self, from: data) }) { return marker }
    // An object without a string `format` is a marker of no format this build knows.
    guard let raw = SurfacedSyncFailure.optional("sync.vault_format_gate.decode_2159", { try JSONSerialization.jsonObject(with: data) }),
          let object = raw as? [String: Any] else {
      return PoutineVaultFormatMarker(format: "unreadable \(relativePath)")
    }
    return PoutineVaultFormatMarker(
      format: object["format"] as? String ?? "unknown marker format",
      minAppVersion: object["minAppVersion"] as? String,
      requiredFormats: (object["requiredFormats"] as? [Any])?.compactMap { $0 as? String } ?? []
    )
  }

  public static func markerURL(repoPath: URL) -> URL {
    relativePath.split(separator: "/").reduce(repoPath) { $0.appendingPathComponent(String($1)) }
  }

  /// The vault's marker on disk, or nil when the vault has none.
  public static func load(repoPath: URL) throws -> PoutineVaultFormatMarker? {
    let url = markerURL(repoPath: repoPath)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    return decode(try Data(contentsOf: url))
  }

  /// Requirements this build cannot satisfy; empty when it may write.
  public func unsupportedRequirements(appVersion: String?) -> [String] {
    var unsupported: [String] = []
    if format != Self.currentFormat {
      unsupported.append(format)
    }
    unsupported += requiredFormats.filter { !Self.understoodFormats.contains($0) }
    if let minAppVersion, let appVersion,
       VaultFormatGate.compareVersions(appVersion, minAppVersion) == .orderedAscending {
      unsupported.append("app \(minAppVersion)")
    }
    return unsupported
  }

  /// This marker with `format` recorded as required (nil when already there).
  public func requiring(_ requiredFormat: String) -> PoutineVaultFormatMarker? {
    guard !requiredFormats.contains(requiredFormat) else { return nil }
    var next = self
    next.requiredFormats.append(requiredFormat)
    return next
  }

  /// The marker's bytes: what the TS writer writes for it (`JSON.stringify(marker, null, 2)` and a
  /// final newline, keys in the order format, minAppVersion, requiredFormats). Every writer of a
  /// marker (the open stamp, VaultFormatGate.stamp, the paper writer's `requiring`) writes these,
  /// so two devices that stamp the same marker never conflict in sync (cases: markerBytes in
  /// shared/contracts/fixtures/vault-format-open-cases.json).
  public func encodedJSON() -> Data {
    var members = ["  \"format\": \(Self.jsonString(format))"]
    if let minAppVersion { members.append("  \"minAppVersion\": \(Self.jsonString(minAppVersion))") }
    let formats = requiredFormats.isEmpty
      ? "[]"
      : "[\n" + requiredFormats.map { "    \(Self.jsonString($0))" }.joined(separator: ",\n") + "\n  ]"
    members.append("  \"requiredFormats\": \(formats)")
    return Data(("{\n" + members.joined(separator: ",\n") + "\n}\n").utf8)
  }

  /// `text` as a JSON string, escaped the way JSON.stringify escapes it.
  static func jsonString(_ text: String) -> String {
    var out = "\""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case "\u{08}": out += "\\b"
      case "\u{0C}": out += "\\f"
      case "\n": out += "\\n"
      case "\r": out += "\\r"
      case "\t": out += "\\t"
      case _ where scalar.value < 0x20: out += String(format: "\\u%04x", scalar.value)
      default: out.unicodeScalars.append(scalar)
      }
    }
    return out + "\""
  }
}

/// The vault format or the sync protocol is newer than this build (or the peer's is older):
/// a refusal, never a conversion. Names the device that is behind.
public struct VaultFormatUpdateRequired: Error, Equatable, LocalizedError, Sendable {
  /// The device that must be updated; nil means this device.
  public var deviceName: String?
  /// What that device does not support (formats, "app <version>", "sync protocol <pv>").
  public var requirements: [String]

  public init(deviceName: String? = nil, requirements: [String]) {
    self.deviceName = deviceName
    self.requirements = requirements
  }

  /// The same refusal naming this device by its name.
  public func naming(_ localDeviceName: String) -> VaultFormatUpdateRequired {
    guard deviceName == nil, !localDeviceName.isEmpty else { return self }
    return VaultFormatUpdateRequired(deviceName: localDeviceName, requirements: requirements)
  }

  public var errorDescription: String? {
    "Update Poutine on \(deviceName ?? "this device"). This vault needs a newer version (\(requirements.joined(separator: ", ")))."
  }
}

/// The vault-format SYNC GATE (Y1): the one Swift owner of "may this build merge or write this
/// vault". Every merge entry (BundledLibGit2RepositoryDriver.merge, so LAN, Bluetooth and the
/// remote relay alike) calls `checkMerge`, the paper writer calls `checkWrites`, and the LAN
/// discovery path compares `pv` with `lanProtocol`. A refusal names the device to update.
public enum VaultFormatGate {
  /// This build's app version: `POUTINE_APP_VERSION` (Electron passes it to the Mac LAN helper,
  /// a bare CLI), else the bundle's CFBundleShortVersionString (iOS). nil skips the
  /// minAppVersion comparison.
  public static var appVersion: String? {
    if let version = ProcessInfo.processInfo.environment["POUTINE_APP_VERSION"], !version.isEmpty { return version }
    return Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
  }

  /// Requirements of the marker in `data` that this build cannot satisfy; none for no marker.
  public static func requirements(markerData: Data?, appVersion: String? = VaultFormatGate.appVersion) -> [String] {
    guard let markerData else { return [] }
    return PoutineVaultFormatMarker.decode(markerData).unsupportedRequirements(appVersion: appVersion)
  }

  /// Refuse a write into the vault at `repoPath` when its marker asks for more than this build has.
  public static func checkWrites(repoPath: URL, appVersion: String? = VaultFormatGate.appVersion) throws {
    let unsupported = try PoutineVaultFormatMarker.load(repoPath: repoPath)?.unsupportedRequirements(appVersion: appVersion) ?? []
    if !unsupported.isEmpty { throw VaultFormatUpdateRequired(requirements: unsupported) }
  }

  /// Refuse a merge when the local vault's marker or the incoming commit's marker asks for more
  /// than this build has. Runs before anything in the vault changes.
  public static func checkMerge(localMarker: Data?, incomingMarker: Data?, appVersion: String? = VaultFormatGate.appVersion) throws {
    let unsupported = requirements(markerData: localMarker, appVersion: appVersion) + requirements(markerData: incomingMarker, appVersion: appVersion)
    var seen = Set<String>()
    let unique = unsupported.filter { seen.insert($0).inserted }
    if !unique.isEmpty { throw VaultFormatUpdateRequired(requirements: unique) }
  }

  /// The marker this build leaves in the vault before it commits for sync, so a build that is
  /// behind refuses its commits; nil when the marker there already says it (no marker at all
  /// already means the base format with no requirements).
  public static func stampedMarker(_ existing: PoutineVaultFormatMarker?) -> PoutineVaultFormatMarker? {
    var next = existing ?? PoutineVaultFormatMarker()
    next.format = VaultFormatContract.format
    if let required = VaultFormatContract.minAppVersion,
       next.minAppVersion.map({ compareVersions($0, required) == .orderedAscending }) ?? true {
      next.minAppVersion = required
    }
    if existing == nil, next == PoutineVaultFormatMarker() { return nil }
    return next == existing ? nil : next
  }

  /// Write `stampedMarker` into the vault at `repoPath` (only when this build satisfies the
  /// marker there; otherwise the merge and write gates refuse and nothing is stamped).
  public static func stamp(repoPath: URL, appVersion: String? = VaultFormatGate.appVersion) throws {
    let existing = try PoutineVaultFormatMarker.load(repoPath: repoPath)
    guard existing?.unsupportedRequirements(appVersion: appVersion).isEmpty ?? true,
          let next = stampedMarker(existing) else { return }
    let url = PoutineVaultFormatMarker.markerURL(repoPath: repoPath)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try VaultFileAccess.replace(next.encodedJSON(), at: url)
  }

  /// A LAN peer advertising sync protocol `peer` (`pv`) can sync with this build only when the
  /// versions are equal. The refusal names the device that is behind: the peer, or this one.
  public static func lanProtocolRefusal(peer: String, peerName: String, local: String = VaultFormatContract.lanProtocolVersion) -> VaultFormatUpdateRequired? {
    switch compareVersions(peer.isEmpty ? "0" : peer, local) {
    case .orderedSame: return nil
    case .orderedAscending: return VaultFormatUpdateRequired(deviceName: peerName, requirements: ["sync protocol \(local)"])
    case .orderedDescending: return VaultFormatUpdateRequired(requirements: ["sync protocol \(peer) used by \(peerName)"])
    }
  }

  /// Numeric dotted-version comparison ("0.10.2" > "0.9.9").
  public static func compareVersions(_ lhs: String, _ rhs: String) -> ComparisonResult {
    let left = lhs.split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 }
    let right = rhs.split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 }
    for index in 0..<max(left.count, right.count) {
      let l = index < left.count ? left[index] : 0
      let r = index < right.count ? right[index] : 0
      if l != r { return l < r ? .orderedAscending : .orderedDescending }
    }
    return .orderedSame
  }
}

/// What opening a vault does with its marker (IN10, D8; cases in
/// shared/contracts/fixtures/vault-format-open-cases.json, run by TS and Swift alike).
/// - writable: no marker (the open stamps `stampedMarkerData`) or one this build satisfies.
/// - readOnly: an unknown or newer format, or a newer app floor. The vault mounts and every
///   write throws; the banner names the formats. Nothing is converted.
/// - refused: a vault or object format older than this build. The vault does not open.
public enum VaultOpenFormat: Equatable, Sendable {
  case writable(stamp: Bool)
  case readOnly(formats: [String])
  case refused

  public static let refusedMessage = "Made by an older Poutine; start a new vault."

  public static func readOnlyMessage(_ formats: [String]) -> String {
    "Saved by a different Poutine version (format \(formats.joined(separator: ", "))). Update Poutine."
  }

  /// The banner (read-only) or refusal; nil when the vault is writable.
  public var message: String? {
    switch self {
    case .writable: nil
    case .readOnly(let formats): Self.readOnlyMessage(formats)
    case .refused: Self.refusedMessage
    }
  }

  /// The marker bytes a writable vault without one gets: the same bytes the desktop stamps, so
  /// two devices stamping before they sync never conflict.
  public static var stampedMarkerData: Data { PoutineVaultFormatMarker().encodedJSON() }

  /// The open state of a vault whose marker bytes are `markerData` (nil: no marker file).
  public static func of(markerData: Data?, appVersion: String? = VaultFormatGate.appVersion) -> VaultOpenFormat {
    guard let markerData else { return .writable(stamp: true) }
    let formats = PoutineVaultFormatMarker.decode(markerData).unsupportedRequirements(appVersion: appVersion)
    if formats.isEmpty { return .writable(stamp: false) }
    return formats.contains(where: isOlderFormat) ? .refused : .readOnly(formats: formats)
  }

  /// The open state of the vault at `repoPath`; a marker that exists but can't be read is not
  /// this build's (read-only, never stamped over).
  public static func of(repoPath: URL, appVersion: String? = VaultFormatGate.appVersion) -> VaultOpenFormat {
    let url = PoutineVaultFormatMarker.markerURL(repoPath: repoPath)
    guard FileManager.default.fileExists(atPath: url.path) else { return of(markerData: nil, appVersion: appVersion) }
    return of(markerData: (SurfacedSyncFailure.optional("sync.vault_format_gate.of_14121", absentIfMissing: true, { try Data(contentsOf: url) })) ?? Data(), appVersion: appVersion)
  }

  /// A format of a family this build writes, at a version below every one it reads.
  static func isOlderFormat(_ name: String) -> Bool {
    guard let format = versioned(name) else { return false }
    let known = ([VaultFormatContract.format] + PoutineVaultFormatMarker.understoodFormats).compactMap(versioned).filter { $0.family == format.family }
    return !known.isEmpty && known.allSatisfy { format.version < $0.version }
  }

  private static func versioned(_ name: String) -> (family: String, version: Int)? {
    guard let dot = name.range(of: ".v", options: .backwards),
          let version = Int(name[dot.upperBound...]), !name[dot.upperBound...].isEmpty,
          name[dot.upperBound...].allSatisfy(\.isNumber) else { return nil }
    return (String(name[..<dot.lowerBound]), version)
  }
}
