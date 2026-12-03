import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import PoutineJSHost

// People directory lookups on iOS (PHASES-1-9-PLAN.md H2). The web view hands
// the vault's directory config to the PoutinePeopleDirectory plugin, which
// runs the GET here with the device token from the Keychain:
// - the URL follows the shared policy (the same cases as the TS rules, pinned
//   by the directory-url-policy.json contract): {email} normalized and
//   percent-encoded outside the origin, https unless loopback / private LAN;
// - the token is bound to the origin it was saved for and is never sent to
//   another one (a synced URL change cannot redirect it);
// - redirects are not followed, the answer is capped at 1 MB, secrets are
//   refused in the synced header list.
// Only the answer text goes back to the web view; the TS side maps it.

public enum PeopleDirectoryRequestPolicy {
  public enum Rejection: String, Error, Sendable {
    case missingPlaceholder = "missing-placeholder"
    case emailInOrigin = "email-in-origin"
    case invalidURL = "invalid-url"
    case unsupportedScheme = "unsupported-scheme"
    case credentialsInURL = "credentials-in-url"
    case insecureHTTP = "insecure-http"
    case invalidEmail = "invalid-email"
  }

  public struct Built: Equatable, Sendable {
    public var url: URL
    public var urlString: String
    public var origin: String
  }

  public static let placeholder = "{email}"

  /// encodeURIComponent's unreserved set.
  private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

  public static func build(template rawTemplate: String, email rawEmail: String, identity: PersonIdentity) -> Result<Built, Rejection> {
    let template = rawTemplate.trimmingCharacters(in: .whitespacesAndNewlines)
    if let rejection = templateRejection(template) { return .failure(rejection) }
    let email = identity.normalizeEmail(rawEmail)
    if email.isEmpty { return .failure(.invalidEmail) }
    guard let encoded = email.addingPercentEncoding(withAllowedCharacters: unreserved) else { return .failure(.invalidEmail) }
    let urlString = template.replacingOccurrences(of: placeholder, with: encoded)
    guard let url = URL(string: urlString), let origin = origin(of: url) else { return .failure(.invalidURL) }
    guard origin == Self.origin(ofTemplate: template) else { return .failure(.emailInOrigin) }
    return .success(Built(url: url, urlString: urlString, origin: origin))
  }

  /// The origin requests for `template` go to (and a token is bound to); nil
  /// when the template is not acceptable.
  public static func origin(ofTemplate rawTemplate: String) -> String? {
    let template = rawTemplate.trimmingCharacters(in: .whitespacesAndNewlines)
    guard templateRejection(template) == nil,
          let url = URL(string: template.replacingOccurrences(of: placeholder, with: "x"))
    else { return nil }
    return origin(of: url)
  }

  static func templateRejection(_ template: String) -> Rejection? {
    guard let placeholderRange = template.range(of: placeholder) else { return .missingPlaceholder }
    let prefix = String(template[..<placeholderRange.lowerBound])
    if prefix.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*$"#, options: .regularExpression) != nil { return .emailInOrigin }
    guard prefix.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*://"#, options: .regularExpression) != nil,
          let url = URL(string: template.replacingOccurrences(of: placeholder, with: "x")),
          let scheme = url.scheme?.lowercased(),
          let host = url.host(percentEncoded: false), !host.isEmpty
    else { return .invalidURL }
    guard scheme == "https" || scheme == "http" else { return .unsupportedScheme }
    if url.user(percentEncoded: false) != nil || url.password(percentEncoded: false) != nil { return .credentialsInURL }
    if scheme == "http", !isLoopback(host), !isPrivateNetwork(host) { return .insecureHTTP }
    return nil
  }

  static func origin(of url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), let host = url.host(percentEncoded: false)?.lowercased(), !host.isEmpty else { return nil }
    let bracketed = host.contains(":") ? "[\(host)]" : host
    let defaultPort = scheme == "https" ? 443 : 80
    if let port = url.port, port != defaultPort { return "\(scheme)://\(bracketed):\(port)" }
    return "\(scheme)://\(bracketed)"
  }

  static func isLoopback(_ rawHost: String) -> Bool {
    let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host == "localhost" || host.hasSuffix(".localhost") || host == "::1" { return true }
    return host.range(of: #"^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$"#, options: .regularExpression) != nil
  }

  static func isPrivateNetwork(_ rawHost: String) -> Bool {
    let host = rawHost.lowercased()
    if host.hasSuffix(".local") { return true }
    let parts = host.split(separator: ".").compactMap { Int($0) }
    if parts.count == 4, host.split(separator: ".").count == 4 {
      let (first, second) = (parts[0], parts[1])
      return first == 10
        || (first == 172 && (16 ... 31).contains(second))
        || (first == 192 && second == 168)
        || (first == 169 && second == 254)
        || (first == 100 && (64 ... 127).contains(second))
    }
    let ipv6 = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    guard ipv6.contains(":") else { return false }
    return ipv6.range(of: #"^f[cd][0-9a-f]{0,2}:"#, options: .regularExpression) != nil
      || ipv6.range(of: #"^fe[89ab][0-9a-f]?:"#, options: .regularExpression) != nil
  }
}

/// The device token as stored in the Keychain: bound to the origin it was saved for.
public struct PeopleDirectoryStoredToken: Codable, Equatable, Sendable {
  public var origin: String
  public var token: String

  public init(origin: String, token: String) {
    self.origin = origin
    self.token = token
  }

  public func encoded() throws -> Data { try JSONEncoder().encode(self) }

  public static func decode(_ data: Data) -> PeopleDirectoryStoredToken? {
    guard let value = SurfacedSyncFailure.optional("sync.people_directory_lookup.decode_6054", { try JSONDecoder().decode(PeopleDirectoryStoredToken.self, from: data) }), !value.token.isEmpty else { return nil }
    return value
  }
}

public struct PeopleDirectoryLookupRequest: Sendable {
  public var urlTemplate: String
  public var email: String
  public var headers: [String: String]
  public var authHeader: String
  public var authScheme: String
  public var timeoutMs: Double

  public init(urlTemplate: String, email: String, headers: [String: String], authHeader: String, authScheme: String, timeoutMs: Double) {
    self.urlTemplate = urlTemplate
    self.email = email
    self.headers = headers
    self.authHeader = authHeader
    self.authScheme = authScheme
    self.timeoutMs = timeoutMs
  }
}

/// Mirrors the TS `PeopleDirectoryLookupResponse` before JSON parsing
/// (`bodyText` is parsed by the web view).
public struct PeopleDirectoryLookupResult: Equatable, Sendable {
  public var ok: Bool
  public var reason: String?
  public var status: Int?
  public var origin: String?
  public var bodyText: String?

  public init(ok: Bool, reason: String?, status: Int?, origin: String?, bodyText: String?) {
    self.ok = ok
    self.reason = reason
    self.status = status
    self.origin = origin
    self.bodyText = bodyText
  }

  static func failure(_ reason: String, status: Int? = nil, origin: String? = nil) -> PeopleDirectoryLookupResult {
    PeopleDirectoryLookupResult(ok: false, reason: reason, status: status, origin: origin, bodyText: nil)
  }
}

public final class PeopleDirectoryLookup: Sendable {
  public static let maxResponseBytes = 1024 * 1024
  private static let credentialHeaders: Set<String> = ["authorization", "proxy-authorization", "cookie", "x-api-key"]
  private static let headerName = #"^[!#$%&'*+.^_`|~0-9A-Za-z-]+$"#

  private let session: URLSession
  private let identity: PersonIdentity

  /// `runtime` normalizes the address (RULE-1). This target does not pick a JavaScript engine (SYNC-5).
  public init(runtime: @escaping JSBundleRuntimeFactory, configuration: URLSessionConfiguration = .ephemeral) {
    identity = PersonIdentity(runtime: runtime)
    let configuration = configuration
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.urlCache = nil
    session = URLSession(configuration: configuration, delegate: NoRedirectsSessionDelegate(), delegateQueue: nil)
  }

  public func lookup(_ request: PeopleDirectoryLookupRequest, token: PeopleDirectoryStoredToken?) async -> PeopleDirectoryLookupResult {
    let built: PeopleDirectoryRequestPolicy.Built
    switch PeopleDirectoryRequestPolicy.build(template: request.urlTemplate, email: request.email, identity: identity) {
    case let .success(value): built = value
    case let .failure(rejection): return .failure(rejection == .invalidEmail ? "invalid-email" : "invalid-config")
    }
    if let token, token.origin != built.origin { return .failure("token-origin-mismatch", origin: built.origin) }

    var urlRequest = URLRequest(url: built.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: max(1, min(30, request.timeoutMs / 1000)))
    urlRequest.httpMethod = "GET"
    urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
    let authHeader = request.authHeader.trimmingCharacters(in: .whitespaces)
    for (name, value) in request.headers {
      let lowered = name.lowercased()
      guard !Self.credentialHeaders.contains(lowered), lowered != authHeader.lowercased(),
            name.range(of: Self.headerName, options: .regularExpression) != nil
      else { continue }
      urlRequest.setValue(value.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " "), forHTTPHeaderField: name)
    }
    if let token, authHeader.range(of: Self.headerName, options: .regularExpression) != nil {
      let scheme = request.authScheme.trimmingCharacters(in: .whitespaces)
      urlRequest.setValue(scheme.isEmpty ? token.token : "\(scheme) \(token.token)", forHTTPHeaderField: authHeader)
    }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await session.data(for: urlRequest)
    } catch let error as URLError where error.code == .timedOut {
      return .failure("timeout", origin: built.origin)
    } catch {
      return .failure("network", origin: built.origin)
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    switch status {
    case 300 ..< 400: return .failure("redirect", status: status, origin: built.origin)
    case 404: return .failure("not-found", status: status, origin: built.origin)
    case 401, 403: return .failure("unauthorized", status: status, origin: built.origin)
    case 200 ..< 300: break
    default: return .failure("http-error", status: status, origin: built.origin)
    }
    if data.count > Self.maxResponseBytes { return .failure("too-large", status: status, origin: built.origin) }
    return PeopleDirectoryLookupResult(ok: true, reason: nil, status: status, origin: built.origin, bodyText: String(decoding: data, as: UTF8.self))
  }
}

/// Redirects are answered with the 3xx itself, never followed (so a credential header never
/// travels to another URL). Shared by every Swift client that sends one.
public final class NoRedirectsSessionDelegate: NSObject, URLSessionTaskDelegate, Sendable {
  public func urlSession(
    _: URLSession,
    task _: URLSessionTask,
    willPerformHTTPRedirection _: HTTPURLResponse,
    newRequest _: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
