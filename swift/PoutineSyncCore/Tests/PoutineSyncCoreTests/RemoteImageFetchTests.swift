import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Synchronization
import Testing
@testable import PoutineSyncCore

// Swift half of the shared remote image URL policy (url-policy.json in the
// remote-image contracts); the TS rules assert the same cases in
// src/domain/remoteImageFetch.test.ts. Fetches here only reach the stub
// URLProtocol below, never the network.

private let policyContract = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineSyncCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineSyncCore
  .deletingLastPathComponent() // swift
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts")
  .appendingPathComponent("remote-image")
  .appendingPathComponent("url-policy.json")

private struct PolicyContract: Decodable {
  struct Case: Decodable {
    var url: String
    var rejection: String?
  }

  var cases: [Case]
}

@Suite("Remote image URL policy contract")
struct RemoteImageURLPolicyContractTests {
  @Test func everySharedCaseMatches() throws {
    let contract = try JSONDecoder().decode(PolicyContract.self, from: Data(contentsOf: policyContract))
    #expect(contract.cases.count > 20)
    for testCase in contract.cases {
      #expect(RemoteImageURLPolicy.rejection(testCase.url)?.rawValue == testCase.rejection, "\(testCase.url)")
    }
  }
}

@Suite("Remote image byte sniffing")
struct RemoteImageBytesTests {
  @Test func recognizesRasterImages() {
    #expect(RemoteImageBytes.sniffMime(Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0])) == "image/png")
    #expect(RemoteImageBytes.sniffMime(Data([0xFF, 0xD8, 0xFF, 0xE0])) == "image/jpeg")
    #expect(RemoteImageBytes.sniffMime(Data("GIF89a!".utf8)) == "image/gif")
    #expect(RemoteImageBytes.sniffMime(Data("RIFF\0\0\0\0WEBPVP8 ".utf8)) == "image/webp")
    #expect(RemoteImageBytes.sniffMime(Data([0, 0, 0, 0x18] + Array("ftypheic".utf8))) == "image/heic")
  }

  @Test func refusesSVGAndHTML() {
    #expect(RemoteImageBytes.sniffMime(Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8)) == nil)
    #expect(RemoteImageBytes.sniffMime(Data("<!doctype html>".utf8)) == nil)
    #expect(RemoteImageBytes.sniffMime(Data()) == nil)
  }
}

private final class ImageStubState: Sendable {
  private let recorded = Mutex<[String]>([])
  var urls: [String] { recorded.withLock { $0 } }
  func record(_ url: String) { recorded.withLock { $0.append(url) } }
}

// isolation: URLProtocol is not Sendable; the recorded urls and routes live in `fields`.
private final class ImageStubProtocol: URLProtocol, @unchecked Sendable {
  private struct Fields: Sendable {
    var state = ImageStubState()
    var routes: [String: (Int, [String: String], Data)] = [:]
  }

  private static let fields = Mutex(Fields())

  static var state: ImageStubState {
    get { fields.withLock { $0.state } }
    set { fields.withLock { $0.state = newValue } }
  }

  static var routes: [String: (Int, [String: String], Data)] {
    get { fields.withLock { $0.routes } }
    set { fields.withLock { $0.routes = newValue } }
  }

  override class func canInit(with _: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    guard let url = request.url else { return }
    Self.state.record(url.absoluteString)
    let (status, headers, body) = Self.routes[url.absoluteString] ?? (404, [:], Data())
    guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else { return }
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: body)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

private let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])

private func stubbedFetch() -> RemoteImageFetch {
  let configuration = URLSessionConfiguration.ephemeral
  configuration.protocolClasses = [ImageStubProtocol.self]
  return RemoteImageFetch(configuration: configuration, timeout: 5)
}

@Suite("Remote image fetch (stub transport)", .serialized)
struct RemoteImageFetchTests {
  init() {
    ImageStubProtocol.state = ImageStubState()
    ImageStubProtocol.routes = [:]
  }

  @Test func returnsTheBytesAndTheirType() async {
    ImageStubProtocol.routes["https://images.example.com/a.png"] = (200, [:], png)
    let result = await stubbedFetch().fetch("https://images.example.com/a.png")
    #expect(result.ok)
    #expect(result.data == png)
    #expect(result.mimeType == "image/png")
  }

  @Test func neverRequestsARefusedAddress() async {
    let fetch = stubbedFetch()
    #expect(await fetch.fetch("http://images.example.com/a.png").reason == "not-https")
    #expect(await fetch.fetch("https://192.168.1.4/a.png").reason == "private-host")
    #expect(ImageStubProtocol.state.urls.isEmpty)
  }

  @Test func followsARedirectButNeverToTheLocalNetwork() async {
    ImageStubProtocol.routes["https://images.example.com/a.png"] = (302, ["Location": "/b.png"], Data())
    ImageStubProtocol.routes["https://images.example.com/b.png"] = (200, [:], png)
    ImageStubProtocol.routes["https://evil.example.com/x.png"] = (302, ["Location": "https://169.254.169.254/latest/meta-data"], Data())
    let fetch = stubbedFetch()
    #expect(await fetch.fetch("https://images.example.com/a.png").ok)
    #expect(await fetch.fetch("https://evil.example.com/x.png").reason == "private-host")
    #expect(!ImageStubProtocol.state.urls.contains("https://169.254.169.254/latest/meta-data"))
  }

  @Test func stopsAfterThreeRedirects() async {
    for index in 0 ... 4 {
      ImageStubProtocol.routes["https://images.example.com/\(index)"] = (302, ["Location": "/\(index + 1)"], Data())
    }
    #expect(await stubbedFetch().fetch("https://images.example.com/0").reason == "too-many-redirects")
  }

  @Test func refusesABodyThatIsNotARasterImage() async {
    ImageStubProtocol.routes["https://images.example.com/a.png"] = (200, ["Content-Type": "image/png"], Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8))
    ImageStubProtocol.routes["https://images.example.com/missing.png"] = (404, [:], Data())
    let fetch = stubbedFetch()
    #expect(await fetch.fetch("https://images.example.com/a.png").reason == "not-image")
    let missing = await fetch.fetch("https://images.example.com/missing.png")
    #expect(missing.reason == "http-error")
    #expect(missing.status == 404)
  }
}
