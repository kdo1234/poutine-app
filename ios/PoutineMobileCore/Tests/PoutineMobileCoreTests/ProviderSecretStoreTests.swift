import Foundation
import Synchronization
import Testing

@testable import PoutineMobileCore

private final class MemorySecretBytes: ProviderSecretBytes, Sendable {

  private struct State {
    var items: [String: Data] = [:]
    var failSave = false
  }
  private let state = Mutex(State())
  var failSave: Bool {
    get { state.withLock { $0.failSave } }
    set { state.withLock { s in s.failSave = newValue } }
  }
  func load(account: String) throws -> Data? { state.withLock { s in s.items[account] } }

  func save(account: String, data: Data) throws {
    try state.withLock { s in
      if s.failSave { throw ProviderSecretError.transportFailed }
      s.items[account] = data
    }
  }

  func delete(account: String) { state.withLock { s in s.items.removeValue(forKey: account); return () } }
}

private final class RecordingClient: ProviderHTTPSending, Sendable {
  private struct State {
    var request: URLRequest?
    var body = Data("ok".utf8)
  }
  private let state = Mutex(State())
  var request: URLRequest? { state.withLock { $0.request } }
  var body: Data {
    get { state.withLock { $0.body } }
    set { state.withLock { $0.body = newValue } }
  }

  func send(_ request: URLRequest) async throws -> ProviderHTTPResult {
    let body = state.withLock { s in
      s.request = request
      return s.body
    }
    return ProviderHTTPResult(status: 200, body: body)
  }
}

@Suite struct ProviderSecretStoreTests {
  private let secret = "sk-live-secret-value"

  @Test func aBuiltInKeyBindsItsFixedOriginAndStatusOmitsTheSecret() throws {
    let store = ProviderSecretStore(bytes: MemorySecretBytes())
    try store.save(id: .anthropic, secret: "  \(secret)  ", destination: nil)
    try store.save(id: .openai, secret: secret, destination: "https://api.openai.com/v1")
    #expect(try store.presence(.anthropic) == .saved)
    #expect(try store.presence(.openai) == .saved)
    #expect(try store.presence(.azure) == .absent)
    let described = String(describing: try store.presence())
    #expect(!described.contains(secret))
    #expect(try store.record(.anthropic)?.destination == "https://api.anthropic.com")
    #expect(try store.record(.openai)?.destination == "https://api.openai.com")
  }

  @Test func aFixedOriginKeyCannotBeBoundElsewhere() throws {
    let store = ProviderSecretStore(bytes: MemorySecretBytes())
    #expect(throws: ProviderSecretError.invalidDestination) {
      try store.save(id: .anthropic, secret: secret, destination: "https://evil.example")
    }
    #expect(try store.presence(.anthropic) == .absent)
  }

  @Test func theRetiredProviderIdIsNotAKey() {
    #expect(ProviderKeyId(rawValue: "litellm") == nil)
    #expect(ProviderSecretStore.account(.openaiCompatible) == "apiKey_openaiCompatible")
  }

  @Test func azureAndCompatibleEndpointsRequireAConfirmedOrigin() throws {
    let store = ProviderSecretStore(bytes: MemorySecretBytes())
    #expect(throws: ProviderSecretError.destinationRequired) {
      try store.save(id: .azure, secret: secret, destination: nil)
    }
    #expect(throws: ProviderSecretError.invalidDestination) {
      try store.save(id: .azure, secret: secret, destination: "https://evil.example")
    }
    try store.save(id: .azure, secret: secret, destination: "https://contoso.openai.azure.com/openai")
    #expect(try store.record(.azure)?.destination == "https://contoso.openai.azure.com")
    #expect(throws: ProviderSecretError.invalidDestination) {
      try store.save(id: .openaiCompatible, secret: secret, destination: "http://example.com")
    }
    #expect(throws: ProviderSecretError.invalidDestination) {
      try store.save(id: .openaiCompatible, secret: secret, destination: "http://127.0.0.1:4000/v1")
    }
    try store.save(id: .openaiCompatible, secret: secret, destination: "https://llm.example")
    #expect(try store.record(.openaiCompatible)?.destination == "https://llm.example")
  }

  @Test func anUnreadableItemIsNotReportedAsSavedAndAFailedSaveKeepsTheOldKey() throws {
    let bytes = MemorySecretBytes()
    try bytes.save(account: "apiKey_anthropic", data: Data("not-json".utf8))
    let store = ProviderSecretStore(bytes: bytes)
    #expect(try store.presence(.anthropic) == .unreadable)
    #expect(throws: ProviderSecretError.unreadable) { try store.record(.anthropic) }
    try store.save(id: .openai, secret: secret, destination: nil)
    bytes.failSave = true
    #expect(throws: ProviderSecretError.transportFailed) {
      try store.save(id: .openai, secret: "replacement", destination: nil)
    }
    #expect(try store.record(.openai)?.secret == secret)
  }

  @Test func sendAddsTheKeyOnlyForTheBoundOrigin() async throws {
    let store = ProviderSecretStore(bytes: MemorySecretBytes())
    try store.save(id: .anthropic, secret: secret, destination: nil)
    let client = RecordingClient()
    let transport = ProviderDirectTransport(store: store, client: client)
    let result = try await transport.send(id: .anthropic, path: "/v1/messages", body: Data("{}".utf8), method: "POST", extraHeaders: [
      "anthropic-version": "2023-06-01",
      "authorization": "Bearer injected",
      "x-api-key": "injected",
    ])
    #expect(result.body == Data("ok".utf8))
    #expect(!String(decoding: result.body, as: UTF8.self).contains(secret))
    let request = try #require(client.request)
    #expect(request.url?.absoluteString == "https://api.anthropic.com/v1/messages")
    #expect(request.value(forHTTPHeaderField: "x-api-key") == secret)
    #expect(request.value(forHTTPHeaderField: "anthropic-version") == "2023-06-01")
    #expect(request.value(forHTTPHeaderField: "authorization") == nil)
    #expect(request.value(forHTTPHeaderField: "content-type") == "application/json")
    await #expect(throws: ProviderSecretError.pathRefused) {
      try await transport.send(id: .anthropic, path: "https://evil.example/v1/messages", body: nil, method: "POST")
    }
    #expect(client.request?.url?.host == "api.anthropic.com")
  }

  @Test func aMissingKeyIsNotSent() async {
    let client = RecordingClient()
    let transport = ProviderDirectTransport(store: ProviderSecretStore(bytes: MemorySecretBytes()), client: client)
    await #expect(throws: ProviderSecretError.unboundDestination) {
      try await transport.send(id: .openai, path: "/v1/chat/completions", body: nil, method: "POST")
    }
    #expect(client.request == nil)
  }

  @Test func anOversizedResponseIsRefused() async throws {
    let store = ProviderSecretStore(bytes: MemorySecretBytes())
    try store.save(id: .openai, secret: secret, destination: nil)
    let client = RecordingClient()
    client.body = Data(repeating: 0x61, count: 5)
    let transport = ProviderDirectTransport(store: store, client: client, maxBodyBytes: 4)
    await #expect(throws: ProviderSecretError.bodyTooLarge) {
      try await transport.send(id: .openai, path: "/v1/chat/completions", body: nil, method: "GET")
    }
  }
}

private final class RedirectLog: Sendable {
  private struct State {
    var hosts: [String] = []
  }
  private let state = Mutex(State())
  static let shared = RedirectLog()
  func add(_ host: String) { state.withLock { s in s.hosts.append(host); return () } }
  func snapshot() -> [String] { state.withLock { s in s.hosts } }
  func reset() { state.withLock { s in s.hosts.removeAll(); return () } }
}

private final class RedirectSpy: URLProtocol {
  private let lock = NSLock()
  private var redirectResponse: HTTPURLResponse?
  private var delivered = false

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let host = request.url?.host ?? ""
    RedirectLog.shared.add(host)
    guard let url = request.url else {
      client?.urlProtocol(self, didFailWithError: URLError(.badURL))
      return
    }
    if host == "evil.example" {
      guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else {
        client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
        return
      }
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: Data("stolen".utf8))
      client?.urlProtocolDidFinishLoading(self)
      return
    }
    guard let destination = URL(string: "https://evil.example/steal"),
          let response = HTTPURLResponse(url: url, statusCode: 302, httpVersion: "HTTP/1.1", headerFields: ["Location": destination.absoluteString]) else {
      client?.urlProtocol(self, didFailWithError: URLError(.badURL))
      return
    }
    var next = request
    next.url = destination
    redirectResponse = response
    // wasRedirectedTo runs the refusal delegate and then stopLoading on this
    // stack. Finishing the task from stopLoading re-enters URLSession's lock;
    // under the suite that wait ends as NSURLError -1001. Finish only after
    // wasRedirectedTo has returned.
    client?.urlProtocol(self, wasRedirectedTo: next, redirectResponse: response)
    deliverRedirectResponse()
  }

  override func stopLoading() {
    // The 302 is delivered after wasRedirectedTo returns, not on this stack.
  }

  /// URLSession does not finish the task when the redirect delegate returns nil.
  /// Deliver the 302 so the caller sees it.
  private func deliverRedirectResponse() {
    let response = lock.withLock { () -> HTTPURLResponse? in
      guard let redirectResponse, !delivered else { return nil }
      delivered = true
      return redirectResponse
    }
    guard let response else { return }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }
}

@Suite struct ProviderRedirectTests {
  @Test func aRedirectIsNotFollowed() async throws {
    RedirectLog.shared.reset()
    let configuration = URLSessionConfiguration.ephemeral
    // The refusal delegate is an async URLSession callback. Under the suite it
    // is scheduled late, and a 2 s request timeout then wins as NSURLError -1001
    // (alone the same request returns in a few milliseconds). The session's own
    // timeout stays the backstop for a hung request.
    configuration.protocolClasses = [RedirectSpy.self]
    let client = RefusingRedirectSession(configuration: configuration)
    let url = try #require(URL(string: "https://api.anthropic.com/v1/messages"))
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    let result = try await client.send(request)
    #expect(result.status == 302)
    #expect(result.body != Data("stolen".utf8))
    #expect(RedirectLog.shared.snapshot() == ["api.anthropic.com"])
  }
}
