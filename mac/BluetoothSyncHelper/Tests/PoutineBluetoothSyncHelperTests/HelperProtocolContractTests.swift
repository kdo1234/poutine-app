import Foundation
import PoutineSyncCore
import Testing
@testable import PoutineBluetoothSyncHelperCore

// Swift half of shared/contracts/native/lan-sync-helper.json: every command
// line Electron can write decodes through the helper's codec and every event
// line re-encodes byte-for-byte (after key sorting). The TS half is
// src/app/syncHelperContract.test.ts.

private let helperContractDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineBluetoothSyncHelperTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // BluetoothSyncHelper
  .deletingLastPathComponent() // mac
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/native")

private func loadJSON(_ relativePath: String) throws -> [String: Any] {
  let data = try Data(contentsOf: helperContractDirectory.appendingPathComponent(relativePath))
  return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

private func sortedJSON(_ value: Any) throws -> Data {
  try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
}

@Test func helperCommandAndEventNamesMatchTheContract() throws {
  let contract = try loadJSON("lan-sync-helper.json")
  let commands = try #require(contract["commands"] as? [String: Any])
  let events = try #require(contract["events"] as? [String: Any])
  #expect(Set(SyncHelperCommandName.allCases.map(\.rawValue)) == Set(commands.keys))
  #expect(Set(SyncHelperEventKind.allCases.map(\.rawValue)) == Set(events.keys))
}

@Test func everyContractCommandLineDecodesAndReencodes() throws {
  let fixture = try loadJSON("fixtures/lan-sync-helper.json")
  let lines = try #require(fixture["commands"] as? [[String: Any]])
  let encoder = JSONEncoder()
  encoder.dateEncodingStrategy = UtcTimestamp.encodingStrategy
  let codec = SyncHelperJSONCodec()
  #expect(lines.count == SyncHelperCommandName.allCases.count)
  for line in lines {
    let command = try codec.decodeCommand(sortedJSON(line))
    #expect(command.command.rawValue == line["command"] as? String)
    let reencoded = try JSONSerialization.jsonObject(with: encoder.encode(command))
    #expect(try sortedJSON(reencoded) == sortedJSON(line), "\(command.command.rawValue)")
  }
}

@Test func everyContractEventLineDecodesAndReencodes() throws {
  let fixture = try loadJSON("fixtures/lan-sync-helper.json")
  let lines = try #require(fixture["events"] as? [[String: Any]])
  let decoder = JSONDecoder()
  decoder.dateDecodingStrategy = UtcTimestamp.decodingStrategy
  let codec = SyncHelperJSONCodec()
  #expect(lines.count == SyncHelperEventKind.allCases.count)
  for line in lines {
    let event = try decoder.decode(SyncHelperEvent.self, from: sortedJSON(line))
    #expect(event.kind.rawValue == line["kind"] as? String)
    let reencoded = try JSONSerialization.jsonObject(with: codec.encodeEvent(event))
    #expect(try sortedJSON(reencoded) == sortedJSON(line), "\(event.kind.rawValue)")
  }
}
