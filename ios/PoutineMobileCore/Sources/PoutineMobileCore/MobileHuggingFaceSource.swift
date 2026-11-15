import Foundation
import PoutineCapture

/// Where iOS on-device models download from (Settings → Components → Download
/// sources, the iPhone/iPad Hugging Face row): huggingface.co, or a mirror such as
/// an Artifactory `api/huggingfaceml/<key>` remote, passed to swift-huggingface's
/// `HubClient` as its host. The optional token is bound to the mirror's origin it
/// was saved with: it is sent only while the endpoint still has that origin, and
/// never to the default.
public struct MobileHuggingFaceSource: Sendable, Equatable {
  public static let defaultEndpoint: URL = {
    guard let url = URL(string: "https://huggingface.co") else { preconditionFailure("The default Hugging Face endpoint is a valid URL.") }
    return url
  }()

  /// nil = Default (huggingface.co).
  public let endpoint: URL?
  public let token: String?
  /// The origin (`https://host[:port]`) the token was saved for.
  public let tokenOrigin: String?

  public init(endpoint: URL? = nil, token: String? = nil, tokenOrigin: String? = nil) {
    self.endpoint = endpoint
    self.token = token
    self.tokenOrigin = tokenOrigin
  }

  public var effectiveEndpoint: URL { endpoint ?? Self.defaultEndpoint }

  /// The token to send: only to the origin it was saved for.
  public var bearerToken: String? {
    guard let endpoint, let token, !token.isEmpty, let tokenOrigin, tokenOrigin == Self.origin(of: endpoint) else { return nil }
    return token
  }

  public static func origin(of url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
    return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
  }

  /// A custom endpoint: https only (iOS loads no plain http), no credentials, query or
  /// fragment, trailing slashes dropped — the desktop rule (componentSources.customSourceUrl).
  public static func validatedEndpoint(_ raw: String) throws -> URL {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let components = URLComponents(string: text), let scheme = components.scheme?.lowercased(), let host = components.host, !host.isEmpty else {
      throw MobileHuggingFaceSourceError.invalid("\"\(text)\" is not a URL.")
    }
    guard scheme == "https" else {
      throw MobileHuggingFaceSourceError.invalid("A download source must use https:// on iOS, which does not load plain http.")
    }
    guard components.user == nil, components.password == nil, components.query == nil, components.fragment == nil else {
      throw MobileHuggingFaceSourceError.invalid("A download source URL must not carry credentials, a query or a fragment. Put a token in the token field.")
    }
    var cleaned = components
    while cleaned.path.hasSuffix("/") { cleaned.path.removeLast() }
    guard let url = cleaned.url else { throw MobileHuggingFaceSourceError.invalid("\"\(text)\" is not a URL.") }
    return url
  }
}

public enum MobileHuggingFaceSourceError: Error, Equatable, LocalizedError {
  case invalid(String)

  public var errorDescription: String? {
    switch self {
    case .invalid(let message): message
    }
  }
}

/// The device-local storage the source store writes: the endpoint in a key-value
/// store (UserDefaults), the token in the Keychain.
public protocol MobileSourceStorage: Sendable {
  func endpoint() -> String?
  func setEndpoint(_ value: String?)
  func secret() -> Data?
  func setSecret(_ value: Data?) throws
}

/// Reads and saves the Hugging Face source. Saving a new origin, or Default, clears
/// a token that was entered for another origin (the desktop rule in sourceSettings.ts).
public struct MobileHuggingFaceSourceStore: Sendable {
  public static let endpointKey = "poutine.componentSources.huggingface"
  public static let secretAccount = "component_source_huggingface"

  private struct StoredToken: Codable {
    let token: String
    let origin: String
  }

  private let storage: MobileSourceStorage

  public init(storage: MobileSourceStorage) {
    self.storage = storage
  }

  public func load() -> MobileHuggingFaceSource {
    let endpoint = storage.endpoint().flatMap { raw in SurfacedMobileFailure.optional("mobile.mobile_hugging_face_source.validated_endpoint", { try MobileHuggingFaceSource.validatedEndpoint(raw) }) }
    let stored = storage.secret().flatMap { bytes in SurfacedMobileFailure.optional("mobile.mobile_hugging_face_source.json_decoder", { try JSONDecoder().decode(StoredToken.self, from: bytes) }) }
    return MobileHuggingFaceSource(endpoint: endpoint, token: stored?.token, tokenOrigin: stored?.origin)
  }

  /// `url` nil or empty = Default; `token` nil = keep, "" = clear.
  @discardableResult
  public func save(url: String?, token: String?) throws -> MobileHuggingFaceSource {
    let current = load()
    let trimmed = url?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let endpoint = trimmed.isEmpty ? nil : try MobileHuggingFaceSource.validatedEndpoint(trimmed)
    storage.setEndpoint(endpoint?.absoluteString)
    let origin = endpoint.flatMap(MobileHuggingFaceSource.origin(of:))
    if let token, !token.isEmpty, let origin {
      try storage.setSecret(try JSONEncoder().encode(StoredToken(token: token, origin: origin)))
    } else if token != nil || origin == nil || current.tokenOrigin != origin {
      try storage.setSecret(nil)
    }
    return load()
  }
}

/// What the Download sources Test button reports for the Hugging Face row (the desktop's
/// ComponentSourceTestResult).
public struct MobileHuggingFaceSourceTestResult: Equatable, Sendable {
  public let ok: Bool
  public let host: String
  public let message: String

  public init(ok: Bool, host: String, message: String) {
    self.ok = ok
    self.host = host
    self.message = message
  }
}

/// Settings → Components → Download sources → Test on iPhone and iPad: downloads the small
/// `config.json` of the default model through the source's resolve path (the path every model
/// download takes) with the source's origin-bound token, and checks it is a JSON object. The
/// catalog pins no checksum on iOS, so a mirror that answers the file is what the test proves.
public enum MobileHuggingFaceSourceTest {
  public typealias Fetch = @Sendable (URLRequest) async throws -> (Data, URLResponse)
  public static let fileName = "config.json"

  public static func request(source: MobileHuggingFaceSource, modelId: String = MobileModelCatalog.defaultModelId) -> URLRequest {
    let url = source.effectiveEndpoint
      .appendingPathComponent(modelId)
      .appendingPathComponent("resolve")
      .appendingPathComponent("main")
      .appendingPathComponent(fileName)
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    if let token = source.bearerToken { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return request
  }

  public static func run(
    source: MobileHuggingFaceSource,
    modelId: String = MobileModelCatalog.defaultModelId,
    fetch: Fetch = { try await URLSession.shared.data(for: $0) }
  ) async -> MobileHuggingFaceSourceTestResult {
    let request = request(source: source, modelId: modelId)
    let host = source.effectiveEndpoint.host ?? source.effectiveEndpoint.absoluteString
    let name = "\(modelId)/\(fileName)"
    do {
      let (data, response) = try await fetch(request)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let answeredHost = response.url?.host ?? host
      switch status {
      case 200:
        guard (SurfacedMobileFailure.optional("mobile.mobile_hugging_face_source.json_object", { try JSONSerialization.jsonObject(with: data) })) is [String: Any] else {
          return MobileHuggingFaceSourceTestResult(ok: false, host: answeredHost, message: "\(host) answered \(name), but not with the JSON file a Hugging Face mirror serves.")
        }
        return MobileHuggingFaceSourceTestResult(ok: true, host: answeredHost, message: "Downloaded \(name).")
      case 401, 403:
        return MobileHuggingFaceSourceTestResult(ok: false, host: host, message: "\(host) refused \(name) (HTTP \(status)). Check the token saved for this source.")
      case 404:
        return MobileHuggingFaceSourceTestResult(ok: false, host: host, message: "\(host) has no \(name) (HTTP 404). Check that the URL points at a Hugging Face mirror.")
      default:
        return MobileHuggingFaceSourceTestResult(ok: false, host: host, message: "\(host) could not serve \(name) (HTTP \(status)).")
      }
    } catch {
      return MobileHuggingFaceSourceTestResult(ok: false, host: host, message: "Unable to reach \(host): \(error.localizedDescription)")
    }
  }
}
