import Foundation
import Testing
@testable import PoutineMobileCore

// Swift half of shared/contracts/native: every generated fixture decodes into
// the generated Codable type and re-encodes to the same JSON. The TS half is
// src/platform/nativePluginContracts.test.ts + scripts/native-contracts.test.mjs.

private let nativeContractsDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineMobileCoreTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // PoutineMobileCore
  .deletingLastPathComponent() // ios
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/native")

private func normalizedJSON(_ value: Any) throws -> Data {
  try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
}

/// Every fixture sample keyed like `NativePluginContracts.fixtureRoundTrips`.
private func fixtureSamples() throws -> [(key: String, sample: Any)] {
  let fixturesDirectory = nativeContractsDirectory.appendingPathComponent("fixtures")
  let pluginsDirectory = nativeContractsDirectory.appendingPathComponent("plugins")
  let plugins = try FileManager.default.contentsOfDirectory(atPath: pluginsDirectory.path)
    .filter { $0.hasSuffix(".json") }
    .sorted()
  var samples: [(key: String, sample: Any)] = []
  for file in plugins {
    let data = try Data(contentsOf: fixturesDirectory.appendingPathComponent(file))
    let fixture = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let plugin = try #require(fixture["plugin"] as? String)
    let methods = try #require(fixture["methods"] as? [String: [String: [Any]]])
    for (method, parts) in methods {
      for (part, values) in parts {
        samples += values.map { (key: "\(plugin)/methods/\(method)/\(part)", sample: $0) }
      }
    }
    let events = try #require(fixture["events"] as? [String: [Any]])
    for (event, values) in events {
      samples += values.map { (key: "\(plugin)/events/\(event)", sample: $0) }
    }
  }
  return samples
}

@Test func everyNativeFixtureRoundTripsThroughTheGeneratedCodableType() throws {
  let samples = try fixtureSamples()
  #expect(!samples.isEmpty)
  #expect(Set(samples.map(\.key)) == Set(NativePluginContracts.fixtureRoundTrips.keys))
  for (key, sample) in samples {
    let roundTrip = try #require(NativePluginContracts.fixtureRoundTrips[key], "no generated type for \(key)")
    let encoded = try roundTrip(normalizedJSON(sample))
    let reencoded = try JSONSerialization.jsonObject(with: encoded, options: [.fragmentsAllowed])
    #expect(try normalizedJSON(reencoded) == normalizedJSON(sample), "\(key)")
  }
}

@Test func paperEditorBridgeUsesTheGeneratedContractNames() {
  #expect(PaperEditorBridgeContract.jsName == NativePluginContracts.PoutinePaperEditor.jsName)
  #expect(PaperEditorBridgeContract.methodNames == NativePluginContracts.PoutinePaperEditor.methods)
  #expect(PaperEditorBridgeContract.eventNames == NativePluginContracts.PoutinePaperEditor.events)
}

@Test func paperEditorBridgeParsesTheGeneratedRequests() throws {
  // The Phase 0 bug: native guarded `paperId` while JS sent `paperId`. The
  // bridge parser must accept the contract's request shape for every method.
  let data = try Data(contentsOf: nativeContractsDirectory.appendingPathComponent("fixtures/PoutinePaperEditor.json"))
  let fixture = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
  let methods = try #require(fixture["methods"] as? [String: [String: [Any]]])
  for method in ["open", "openPage", "openPaper"] {
    let body = try #require(methods[method]?["request"]?.first as? [String: Any])
    #expect(PaperEditorBridgeContract.OpenRequest(body: body)?.paperId == body["paperId"] as? String, "\(method)")
  }
  let created = try #require(methods["markRowCreated"]?["request"]?.first as? [String: Any])
  #expect(PaperEditorBridgeContract.RowCreatedAck(body: created)?.paperId == created["paperId"] as? String)
  let failed = try #require(methods["markRowCreateFailed"]?["request"]?.first as? [String: Any])
  #expect(PaperEditorBridgeContract.RowCreateFailedAck(body: failed)?.paperId == failed["paperId"] as? String)
  let thumbnail = try #require(methods["exportThumbnail"]?["request"]?.first as? [String: Any])
  #expect(PaperEditorBridgeContract.paperId(in: thumbnail) == thumbnail["paperId"] as? String)
}
