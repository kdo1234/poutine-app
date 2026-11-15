import Foundation
import Synchronization
import Testing

@testable import PoutineMobileCore

private final class MemorySourceStorage: MobileSourceStorage, Sendable {
  private struct State {
    var endpointValue: String?
    var secretValue: Data?
  }
  private let state = Mutex(State())
  var endpointValue: String? { state.withLock { $0.endpointValue } }
  var secretValue: Data? { state.withLock { $0.secretValue } }
  func endpoint() -> String? { endpointValue }
  func setEndpoint(_ value: String?) { state.withLock { $0.endpointValue = value } }
  func secret() -> Data? { secretValue }
  func setSecret(_ value: Data?) throws { state.withLock { $0.secretValue = value } }
}

@Suite("iOS Hugging Face download source")
struct MobileHuggingFaceSourceTests {
  @Test("validates a mirror URL like the desktop: https only, no credentials, query or fragment")
  func validation() throws {
    #expect(try MobileHuggingFaceSource.validatedEndpoint(" https://acme.jfrog.io/artifactory/api/huggingfaceml/hf/ ").absoluteString == "https://acme.jfrog.io/artifactory/api/huggingfaceml/hf")
    #expect(throws: MobileHuggingFaceSourceError.self) { try MobileHuggingFaceSource.validatedEndpoint("http://127.0.0.1:8080/hf") }
    #expect(throws: MobileHuggingFaceSourceError.self) { try MobileHuggingFaceSource.validatedEndpoint("http://mirror.example/hf") }
    #expect(throws: MobileHuggingFaceSourceError.self) { try MobileHuggingFaceSource.validatedEndpoint("https://user:pw@mirror.example/hf") }
    #expect(throws: MobileHuggingFaceSourceError.self) { try MobileHuggingFaceSource.validatedEndpoint("https://mirror.example/hf?token=x") }
  }

  @Test("sends the token only to the origin it was saved for, never to the default")
  func tokenBinding() throws {
    let storage = MemorySourceStorage()
    let store = MobileHuggingFaceSourceStore(storage: storage)
    #expect(store.load() == MobileHuggingFaceSource())
    #expect(store.load().effectiveEndpoint == MobileHuggingFaceSource.defaultEndpoint)

    let saved = try store.save(url: "https://acme.jfrog.io/artifactory/api/huggingfaceml/hf", token: "tok-1")
    #expect(saved.bearerToken == "tok-1")
    #expect(saved.tokenOrigin == "https://acme.jfrog.io")
    // Same origin, token left as is: kept.
    #expect(try store.save(url: "https://acme.jfrog.io/artifactory/api/huggingfaceml/other", token: nil).bearerToken == "tok-1")
    // Another origin: the token was not entered for it, so it is cleared.
    let moved = try store.save(url: "https://mirror.example/hf", token: nil)
    #expect(moved.bearerToken == nil)
    #expect(storage.secretValue == nil)
    // A token bound elsewhere is never sent.
    #expect(MobileHuggingFaceSource(endpoint: URL(string: "https://mirror.example/hf"), token: "tok-1", tokenOrigin: "https://acme.jfrog.io").bearerToken == nil)
    // Default clears the URL and the token.
    _ = try store.save(url: "https://mirror.example/hf", token: "tok-2")
    let reset = try store.save(url: nil, token: nil)
    #expect(reset == MobileHuggingFaceSource())
    #expect(storage.endpointValue == nil)
  }

  @Test("Test downloads the default model's config.json through the source's resolve path with its token")
  func sourceTest() async throws {
    let mirror = MobileHuggingFaceSource(endpoint: URL(string: "https://acme.jfrog.io/hf"), token: "tok-1", tokenOrigin: "https://acme.jfrog.io")
    let request = MobileHuggingFaceSourceTest.request(source: mirror, modelId: "mlx-community/Tiny")
    #expect(request.url?.absoluteString == "https://acme.jfrog.io/hf/mlx-community/Tiny/resolve/main/config.json")
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok-1")
    #expect(MobileHuggingFaceSourceTest.request(source: MobileHuggingFaceSource()).value(forHTTPHeaderField: "Authorization") == nil)

    func answer(_ status: Int, _ body: String) -> MobileHuggingFaceSourceTest.Fetch {
      { request in
        guard let url = request.url, let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil) else { throw URLError(.badURL) }
        return (Data(body.utf8), response)
      }
    }
    let ok = await MobileHuggingFaceSourceTest.run(source: mirror, modelId: "m/a", fetch: answer(200, #"{"model_type":"qwen"}"#))
    #expect(ok == MobileHuggingFaceSourceTestResult(ok: true, host: "acme.jfrog.io", message: "Downloaded m/a/config.json."))
    let page = await MobileHuggingFaceSourceTest.run(source: mirror, modelId: "m/a", fetch: answer(200, "<html>login</html>"))
    #expect(!page.ok && page.message.contains("not with the JSON file"))
    let refused = await MobileHuggingFaceSourceTest.run(source: mirror, modelId: "m/a", fetch: answer(401, ""))
    #expect(!refused.ok && refused.message.contains("Check the token"))
    let missing = await MobileHuggingFaceSourceTest.run(source: mirror, modelId: "m/a", fetch: answer(404, ""))
    #expect(!missing.ok && missing.message.contains("HTTP 404"))
    let offline = await MobileHuggingFaceSourceTest.run(source: mirror, modelId: "m/a", fetch: { _ in throw URLError(.notConnectedToInternet) })
    #expect(!offline.ok && offline.host == "acme.jfrog.io" && offline.message.hasPrefix("Unable to reach acme.jfrog.io"))
  }

  @Test("an installed model's footprint counts each blob once and names its refs/main commit")
  func footprint() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("footprint-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let store = MobileModelInstallStore(markerDirectory: root.appendingPathComponent("markers"), cacheDirectory: root)
    #expect(store.footprint(modelId: "mlx-community/Tiny") == nil)
    let repo = root.appendingPathComponent("huggingface/hub/models--mlx-community--Tiny", isDirectory: true)
    let commit = String(repeating: "ab12", count: 10)
    let snapshot = repo.appendingPathComponent("snapshots/\(commit)", isDirectory: true)
    try FileManager.default.createDirectory(at: repo.appendingPathComponent("blobs"), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: snapshot, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: repo.appendingPathComponent("refs"), withIntermediateDirectories: true)
    let blob = repo.appendingPathComponent("blobs/weights")
    try Data(count: 1_000).write(to: blob)
    try FileManager.default.createSymbolicLink(at: snapshot.appendingPathComponent("model.safetensors"), withDestinationURL: blob)
    try Data(commit.utf8).write(to: repo.appendingPathComponent("refs/main"))
    let footprint = try #require(store.footprint(modelId: "mlx-community/Tiny"))
    #expect(footprint.sizeOnDiskBytes == 1_040)
    #expect(footprint.version == "ab12ab1")
  }
}
