import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Synchronization
import Testing
@testable import PoutineSyncCore

private let directoryIdentity = PersonIdentity(runtime: testBundleRuntimeFactory)

// Swift half of the shared People directory URL policy contract
// (directory-url-policy.json beside the other person contracts); the TS rules
// assert the same cases in src/domain/peopleDirectoryConfig.test.ts. Lookups
// here only ever reach the stub URLProtocol below — never a real service.

private let policyContract = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineSyncCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineSyncCore
  .deletingLastPathComponent() // swift
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts")
  .appendingPathComponent("person")
  .appendingPathComponent("directory-url-policy.json")

private struct PolicyContract: Decodable {
  struct Case: Decodable {
    var template: String
    var email: String
    var url: String?
    var origin: String?
    var reason: String?
  }

  var cases: [Case]
}

@Suite("People directory URL policy contract")
struct PeopleDirectoryPolicyContractTests {
  @Test func everySharedCaseMatches() throws {
    let contract = try JSONDecoder().decode(PolicyContract.self, from: Data(contentsOf: policyContract))
    #expect(contract.cases.count > 10)
    for testCase in contract.cases {
      let result = PeopleDirectoryRequestPolicy.build(template: testCase.template, email: testCase.email, identity: directoryIdentity)
      switch result {
      case let .success(built):
        #expect(built.urlString == testCase.url, "\(testCase.template)")
        #expect(built.origin == testCase.origin, "\(testCase.template)")
      case let .failure(rejection):
        #expect(rejection.rawValue == testCase.reason, "\(testCase.template)")
      }
    }
  }

  @Test func templateOrigin() {
    #expect(PeopleDirectoryRequestPolicy.origin(ofTemplate: "https://directory.example.com/people?email={email}") == "https://directory.example.com")
    #expect(PeopleDirectoryRequestPolicy.origin(ofTemplate: "http://directory.example.com/people?email={email}") == nil)
  }
}

@Suite("People directory token binding")
struct PeopleDirectoryTokenBindingTests {
  @Test func roundTripsAndBindsToTheOrigin() throws {
    let stored = PeopleDirectoryStoredToken(origin: "https://directory.example.com", token: "tok-123")
    let decoded = try #require(PeopleDirectoryStoredToken.decode(stored.encoded()))
    #expect(decoded == stored)
    #expect(PeopleDirectoryStoredToken.decode(Data("not json".utf8)) == nil)
  }
}

// MARK: - Stubbed transport

private final class StubState: Sendable {
  private let recorded = Mutex<[URLRequest]>([])
  var requests: [URLRequest] { recorded.withLock { $0 } }
  func record(_ request: URLRequest) { recorded.withLock { $0.append(request) } }
}

// isolation: URLProtocol is not Sendable; the stub state and responder live in `fields`.
private final class DirectoryStubProtocol: URLProtocol, @unchecked Sendable {
  private struct Fields: Sendable {
    var state = StubState()
    var respond: (@Sendable (URLRequest) -> (Int, [String: String], Data, URLError?))?
  }

  private static let fields = Mutex(Fields())

  static var state: StubState {
    get { fields.withLock { $0.state } }
    set { fields.withLock { $0.state = newValue } }
  }

  static var respond: (@Sendable (URLRequest) -> (Int, [String: String], Data, URLError?))? {
    get { fields.withLock { $0.respond } }
    set { fields.withLock { $0.respond = newValue } }
  }

  override class func canInit(with _: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    Self.state.record(request)
    guard let respond = Self.respond, let url = request.url else { return }
    let (status, headers, body, error) = respond(request)
    if let error {
      client?.urlProtocol(self, didFailWithError: error)
      return
    }
    guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else { return }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: body)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

private func stubbedLookup() -> PeopleDirectoryLookup {
  let configuration = URLSessionConfiguration.ephemeral
  configuration.protocolClasses = [DirectoryStubProtocol.self]
  return PeopleDirectoryLookup(runtime: testBundleRuntimeFactory, configuration: configuration)
}

private func request(template: String = "https://directory.example.com/people?email={email}", email: String = "Casey.Morgan@Example.com") -> PeopleDirectoryLookupRequest {
  PeopleDirectoryLookupRequest(
    urlTemplate: template,
    email: email,
    headers: ["X-Client": "poutine-test"],
    authHeader: "Authorization",
    authScheme: "Bearer",
    timeoutMs: 2000
  )
}

@Suite("People directory lookup (stub transport)", .serialized)
struct PeopleDirectoryLookupTests {
  init() {
    DirectoryStubProtocol.state = StubState()
    DirectoryStubProtocol.respond = nil
  }

  @Test func returnsTheBodyAndSendsTheOriginBoundToken() async throws {
    DirectoryStubProtocol.respond = { _ in (200, ["Content-Type": "application/json"], Data(#"{"name":"Casey Morgan"}"#.utf8), nil) }
    let token = PeopleDirectoryStoredToken(origin: "https://directory.example.com", token: "tok-123")
    let result = await stubbedLookup().lookup(request(), token: token)
    #expect(result == PeopleDirectoryLookupResult(ok: true, reason: nil, status: 200, origin: "https://directory.example.com", bodyText: #"{"name":"Casey Morgan"}"#))
    let sent = try #require(DirectoryStubProtocol.state.requests.first)
    #expect(sent.url?.absoluteString == "https://directory.example.com/people?email=casey.morgan%40example.com")
    #expect(sent.httpMethod == "GET")
    #expect(sent.value(forHTTPHeaderField: "Authorization") == "Bearer tok-123")
    #expect(sent.value(forHTTPHeaderField: "X-Client") == "poutine-test")
    #expect(sent.value(forHTTPHeaderField: "Accept") == "application/json")
  }

  @Test func neverSendsATokenSavedForAnotherOrigin() async {
    DirectoryStubProtocol.respond = { _ in (200, [:], Data("{}".utf8), nil) }
    let token = PeopleDirectoryStoredToken(origin: "https://old-directory.example.com", token: "tok-123")
    let result = await stubbedLookup().lookup(request(), token: token)
    #expect(result.reason == "token-origin-mismatch")
    #expect(DirectoryStubProtocol.state.requests.isEmpty)
  }

  @Test func refusesABadTemplateOrEmailWithoutARequest() async {
    let insecure = await stubbedLookup().lookup(request(template: "http://directory.example.com/?e={email}"), token: nil)
    #expect(insecure.reason == "invalid-config")
    let badEmail = await stubbedLookup().lookup(request(email: "not an email"), token: nil)
    #expect(badEmail.reason == "invalid-email")
    #expect(DirectoryStubProtocol.state.requests.isEmpty)
  }

  @Test func classifiesStatusCodes() async {
    for (status, reason) in [(404, "not-found"), (401, "unauthorized"), (403, "unauthorized"), (500, "http-error"), (302, "redirect")] {
      DirectoryStubProtocol.respond = { _ in (status, [:], Data(), nil) }
      let result = await stubbedLookup().lookup(request(), token: nil)
      #expect(result.ok == false)
      #expect(result.reason == reason, "\(status)")
      #expect(result.status == status)
    }
  }

  @Test func reportsTimeoutsAndOversizedAnswers() async {
    DirectoryStubProtocol.respond = { _ in (0, [:], Data(), URLError(.timedOut)) }
    #expect(await stubbedLookup().lookup(request(), token: nil).reason == "timeout")
    DirectoryStubProtocol.respond = { _ in (0, [:], Data(), URLError(.cannotConnectToHost)) }
    #expect(await stubbedLookup().lookup(request(), token: nil).reason == "network")
    DirectoryStubProtocol.respond = { _ in (200, [:], Data(count: PeopleDirectoryLookup.maxResponseBytes + 1), nil) }
    #expect(await stubbedLookup().lookup(request(), token: nil).reason == "too-large")
  }

  @Test func refusesAHeaderThatWouldCarryASecret() async {
    DirectoryStubProtocol.respond = { _ in (200, [:], Data("{}".utf8), nil) }
    var withSecret = request()
    withSecret.headers = ["Authorization": "Bearer leaked", "X-Client": "poutine-test"]
    _ = await stubbedLookup().lookup(withSecret, token: nil)
    let sent = DirectoryStubProtocol.state.requests.first
    #expect(sent?.value(forHTTPHeaderField: "Authorization") == nil)
    #expect(sent?.value(forHTTPHeaderField: "X-Client") == "poutine-test")
  }
}
