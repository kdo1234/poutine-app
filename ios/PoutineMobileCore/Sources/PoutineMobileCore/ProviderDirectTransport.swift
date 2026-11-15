import Foundation
import PoutineSyncCore

public struct ProviderHTTPResult: Equatable, Sendable {
  public var status: Int
  public var body: Data

  public init(status: Int, body: Data) {
    self.status = status
    self.body = body
  }
}

public protocol ProviderHTTPSending: Sendable {
  func send(_ request: URLRequest) async throws -> ProviderHTTPResult
}

/// Sends one provider request. The key is added here and only for a URL whose
/// origin is the key's bound destination. Redirects are refused by
/// `RefusingRedirectSession` (a 302 is the response; the Location is not loaded).
/// Retries are not this type's job (R14). The body is buffered, capped, and
/// returned whole; chunked delivery to the web view waits until chat calls this (R24).
public struct ProviderDirectTransport: Sendable {
  public static let maxBodyBytes = SharedLimits.providerResponseMaxBytes

  private static let forwardedHeaders: Set<String> = ["content-type", "accept", "anthropic-version", "anthropic-beta"]

  public let store: ProviderSecretStore
  private let client: any ProviderHTTPSending
  private let maxBodyBytes: Int

  public init(store: ProviderSecretStore, client: any ProviderHTTPSending, maxBodyBytes: Int = ProviderDirectTransport.maxBodyBytes) {
    self.store = store
    self.client = client
    self.maxBodyBytes = maxBodyBytes
  }

  public func send(id: ProviderKeyId, path: String, body: Data?, method: String, extraHeaders: [String: String] = [:]) async throws -> ProviderHTTPResult {
    let verb = method.uppercased()
    guard verb == "GET" || verb == "POST" else { throw ProviderSecretError.methodRefused }
    guard let record = try store.record(id) else { throw ProviderSecretError.unboundDestination }
    let url = try ProviderSecretStore.requestURL(destination: record.destination, path: path)
    var request = URLRequest(url: url)
    request.httpMethod = verb
    if verb != "GET" { request.httpBody = body }
    for (name, value) in extraHeaders {
      let lower = name.lowercased()
      guard Self.forwardedHeaders.contains(lower), !value.isEmpty, value.utf8.count <= 256,
            !value.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) else { continue }
      request.setValue(value, forHTTPHeaderField: lower)
    }
    if verb != "GET", body != nil, request.value(forHTTPHeaderField: "content-type") == nil {
      request.setValue("application/json", forHTTPHeaderField: "content-type")
    }
    for (name, value) in ProviderSecretStore.authHeaders(id: id, secret: record.secret) {
      request.setValue(value, forHTTPHeaderField: name)
    }
    let result = try await client.send(request)
    if result.body.count > maxBodyBytes { throw ProviderSecretError.bodyTooLarge }
    return result
  }
}

/// URLSession that never follows a redirect. One request timeout (120s, the
/// idle-stream budget). URLSession has no separate connect timeout, so the 15s
/// connect budget from the design is not a second timer.
public final class RefusingRedirectSession: ProviderHTTPSending, Sendable {
  private let session: URLSession

  public init(configuration: URLSessionConfiguration = URLSessionConfiguration.ephemeral) {
    // Ephemeral's default request timeout is 60s. A caller that set its own (a test) keeps it.
    if configuration.timeoutIntervalForRequest >= 60 { configuration.timeoutIntervalForRequest = 120 }
    configuration.waitsForConnectivity = false
    session = URLSession(configuration: configuration, delegate: RedirectRefusal(), delegateQueue: nil)
  }

  public func send(_ request: URLRequest) async throws -> ProviderHTTPResult {
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw ProviderSecretError.transportFailed }
    return ProviderHTTPResult(status: http.statusCode, body: data)
  }

  deinit { session.invalidateAndCancel() }
}

/// Returning nil tells URLSession not to load `newRequest`.
final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    nil
  }
}
