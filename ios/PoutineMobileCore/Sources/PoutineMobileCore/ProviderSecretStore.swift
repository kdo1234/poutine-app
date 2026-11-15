import Foundation

/// iOS provider API keys. One store: the bytes live in the shared Keychain item
/// store (`apiKey_<provider>`, the same names as the desktop secret store), and
/// the destination is inside the item. Nothing here returns a key except
/// `ProviderDirectTransport`, which adds it to a request whose origin is that
/// destination.
public enum ProviderKeyId: String, CaseIterable, Sendable {
  case anthropic
  case openai
  case azure
  case openaiCompatible
}

public enum ProviderSecretPresence: Equatable, Sendable {
  case absent
  case saved
  case unreadable
}

public enum ProviderSecretError: Error, Equatable, Sendable {
  case emptySecret
  case secretTooLong
  case destinationRequired
  case invalidDestination
  case unboundDestination
  case unreadable
  case pathRefused
  case methodRefused
  case bodyTooLarge
  case transportFailed
}

/// The Keychain (or a test double). The plugin's adapter is `DeviceKeychain.items`.
public protocol ProviderSecretBytes: Sendable {
  func load(account: String) throws -> Data?
  func save(account: String, data: Data) throws
  func delete(account: String)
}

public struct ProviderSecretStore: Sendable {
  public static let maxSecretLength = 8 * 1024

  private let bytes: any ProviderSecretBytes

  public init(bytes: any ProviderSecretBytes) {
    self.bytes = bytes
  }

  public static func account(_ id: ProviderKeyId) -> String {
    "apiKey_\(id.rawValue)"
  }

  public func presence() throws -> [ProviderKeyId: ProviderSecretPresence] {
    var result: [ProviderKeyId: ProviderSecretPresence] = [:]
    for id in ProviderKeyId.allCases {
      result[id] = try presence(id)
    }
    return result
  }

  public func presence(_ id: ProviderKeyId) throws -> ProviderSecretPresence {
    guard let data = try bytes.load(account: Self.account(id)) else { return .absent }
    do {
      _ = try Self.record(from: data)
      return .saved
    } catch {
      return .unreadable
    }
  }

  /// Binds `id` to one origin. Anthropic and OpenAI use their fixed origins;
  /// Azure and an OpenAI-compatible endpoint (`openaiCompatible`) require the origin the
  /// caller confirmed. A fixed-origin key cannot be bound anywhere else.
  public func save(id: ProviderKeyId, secret: String, destination: String?) throws {
    let trimmed = secret.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { throw ProviderSecretError.emptySecret }
    if trimmed.utf8.count > Self.maxSecretLength { throw ProviderSecretError.secretTooLong }
    let bound = try Self.boundDestination(id: id, requested: destination)
    try bytes.save(account: Self.account(id), data: Self.encode(secret: trimmed, destination: bound))
  }

  public func delete(id: ProviderKeyId) {
    bytes.delete(account: Self.account(id))
  }

  func record(_ id: ProviderKeyId) throws -> ProviderSecretRecord? {
    guard let data = try bytes.load(account: Self.account(id)) else { return nil }
    return try Self.record(from: data)
  }

  static func boundDestination(id: ProviderKeyId, requested: String?) throws -> String {
    switch id {
    case .anthropic:
      return try fixedOrigin("https://api.anthropic.com", requested: requested)
    case .openai:
      return try fixedOrigin("https://api.openai.com", requested: requested)
    case .azure:
      let origin = try requiredOrigin(requested)
      guard origin.hasPrefix("https://"), let host = URL(string: origin)?.host?.lowercased(),
            host.hasSuffix(".openai.azure.com") || host.hasSuffix(".cognitiveservices.azure.com") else {
        throw ProviderSecretError.invalidDestination
      }
      return origin
    case .openaiCompatible:
      let origin = try requiredOrigin(requested)
      guard let url = URL(string: origin), let scheme = url.scheme?.lowercased(), url.host != nil else {
        throw ProviderSecretError.invalidDestination
      }
      // iOS has no plain-http exception (ATS): only https destinations.
      if scheme == "https" { return origin }
      throw ProviderSecretError.invalidDestination
    }
  }

  static func requestURL(destination: String, path: String) throws -> URL {
    if path.contains("://") || path.contains("\\") || path.contains("..") || !path.hasPrefix("/") { throw ProviderSecretError.pathRefused }
    if path.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) { throw ProviderSecretError.pathRefused }
    guard let parts = URLComponents(string: destination + path), parts.user == nil, parts.password == nil, parts.fragment == nil,
          let url = parts.url, origin(of: url) == destination else {
      throw ProviderSecretError.pathRefused
    }
    return url
  }

  static func authHeaders(id: ProviderKeyId, secret: String) -> [String: String] {
    switch id {
    case .anthropic: return ["x-api-key": secret]
    case .azure: return ["api-key": secret]
    case .openai, .openaiCompatible: return ["Authorization": "Bearer \(secret)"]
    }
  }

  private static func fixedOrigin(_ fixed: String, requested: String?) throws -> String {
    let trimmed = requested?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if trimmed.isEmpty { return fixed }
    guard try requiredOrigin(trimmed) == fixed else { throw ProviderSecretError.invalidDestination }
    return fixed
  }

  private static func requiredOrigin(_ requested: String?) throws -> String {
    let trimmed = requested?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if trimmed.isEmpty { throw ProviderSecretError.destinationRequired }
    guard let origin = origin(ofRaw: trimmed) else { throw ProviderSecretError.invalidDestination }
    return origin
  }

  /// `https://host` or `https://host:port` (default ports dropped). nil when it is not an http(s) URL.
  static func origin(of url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
          let host = url.host?.lowercased(), !host.isEmpty, url.user == nil, url.password == nil else { return nil }
    let hostText = host.contains(":") ? "[\(host)]" : host
    if let port = url.port, port != (scheme == "https" ? 443 : 80) { return "\(scheme)://\(hostText):\(port)" }
    return "\(scheme)://\(hostText)"
  }

  private static func origin(ofRaw raw: String) -> String? {
    guard let url = URL(string: raw), url.fragment == nil, url.query == nil else { return nil }
    return origin(of: url)
  }

  private static func encode(secret: String, destination: String) throws -> Data {
    try JSONEncoder().encode(ProviderSecretRecord(secret: secret, destination: destination))
  }

  private static func record(from data: Data) throws -> ProviderSecretRecord {
    let record: ProviderSecretRecord
    do { record = try JSONDecoder().decode(ProviderSecretRecord.self, from: data) } catch { throw ProviderSecretError.unreadable }
    if record.secret.isEmpty || record.destination.isEmpty { throw ProviderSecretError.unreadable }
    return record
  }
}

struct ProviderSecretRecord: Codable, Equatable, Sendable {
  var secret: String
  var destination: String
}
