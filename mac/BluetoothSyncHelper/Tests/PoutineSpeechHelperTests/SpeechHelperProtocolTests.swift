import Foundation
import Synchronization
import Testing
@testable import PoutineSpeechHelperCore

// Swift half of shared/contracts/native/speech-helper.json (the TS half is
// electron/speechHelperHost.test.ts): every fixture line round-trips, and the
// controller's command loop behaves as the contract documents.

private let contractDirectory = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent() // PoutineSpeechHelperTests
  .deletingLastPathComponent() // Tests
  .deletingLastPathComponent() // BluetoothSyncHelper
  .deletingLastPathComponent() // mac
  .deletingLastPathComponent() // repo root
  .appendingPathComponent("shared/contracts/native")

private func loadJSON(_ relativePath: String) throws -> [String: Any] {
  let data = try Data(contentsOf: contractDirectory.appendingPathComponent(relativePath))
  return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
}

private func sortedJSON(_ value: Any) throws -> Data {
  try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
}

@Test func commandAndEventNamesMatchTheContract() throws {
  let contract = try loadJSON("speech-helper.json")
  let commands = try #require(contract["commands"] as? [String: Any])
  let events = try #require(contract["events"] as? [String: Any])
  #expect(Set(SpeechHelperCommandName.allCases.map(\.rawValue)) == Set(commands.keys))
  #expect(Set(SpeechHelperEventKind.allCases.map(\.rawValue)) == Set(events.keys))
}

@Test func everyFixtureLineRoundTrips() throws {
  let fixture = try loadJSON("fixtures/speech-helper.json")
  let commands = try #require(fixture["commands"] as? [[String: Any]])
  let events = try #require(fixture["events"] as? [[String: Any]])
  for line in commands {
    let command = try JSONDecoder().decode(SpeechHelperCommand.self, from: sortedJSON(line))
    let reencoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(command))
    #expect(try sortedJSON(reencoded) == sortedJSON(line), "\(command.command.rawValue)")
  }
  for line in events {
    let event = try JSONDecoder().decode(SpeechHelperEvent.self, from: sortedJSON(line))
    let reencoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(event))
    #expect(try sortedJSON(reencoded) == sortedJSON(line), "\(event.kind.rawValue)")
  }
}

final class CapturedLines: Sendable {
  private let events = Mutex<[SpeechHelperEvent]>([])

  func writer() -> SpeechHelperEventWriter {
    SpeechHelperEventWriter { [self] data in
      let decoded: SpeechHelperEvent?
      do {
        decoded = try JSONDecoder().decode(SpeechHelperEvent.self, from: data.dropLast())
      } catch {
        decoded = nil
      }
      guard let decoded else { return }
      events.withLock { $0.append(decoded) }
    }
  }

  var all: [SpeechHelperEvent] {
    events.withLock { $0 }
  }
}

private func pcm(samples: Int) -> String {
  Data(repeating: 0, count: samples * 2).base64EncodedString()
}

@Test func sessionStreamsVolatileThenFinalThenEnded() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  await controller.announceReady()
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .start, language: "en-US"))
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .pcm, data: pcm(samples: 1_600)))
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .pcm, data: pcm(samples: 1_600)))
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .stop))
  let kinds = lines.all.map(\.kind)
  #expect(kinds == [.ready, .started, .volatile, .volatile, .final, .ended])
  #expect(lines.all.first?.version == SpeechHelperController.protocolVersion)
  #expect(lines.all[3].text == "heard 3200 samples")
  #expect(lines.all[4].text == "Heard 3200 samples.")
  #expect(lines.all.dropFirst().allSatisfy { $0.id == "s1" })
}

@Test func startFailureIsReportedNeverSilent() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "s1", command: .start, language: "xx-FAIL"))
  #expect(lines.all.map(\.kind) == [.error, .ended])
  #expect(lines.all[0].fatal == true)
  #expect(lines.all[0].code == "unsupported-locale")
  #expect(lines.all[0].message?.contains("xx-FAIL") == true)
}

@Test func pcmForAnotherSessionIsIgnoredAndStopAlwaysAnswers() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "old", command: .pcm, data: pcm(samples: 10)))
  _ = await controller.handle(SpeechHelperCommand(id: "old", command: .stop))
  #expect(lines.all.map(\.kind) == [.ended])
}

@Test func startingASecondSessionCancelsTheFirst() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "a", command: .start))
  _ = await controller.handle(SpeechHelperCommand(id: "b", command: .start))
  #expect(lines.all.map(\.kind) == [.started, .ended, .started])
  #expect(lines.all.map(\.id) == ["a", "a", "b"])
}

@Test func malformedLinesAndAudioReportErrors() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  #expect(await controller.handle(line: Data("not json".utf8)))
  _ = await controller.handle(SpeechHelperCommand(id: "s", command: .start))
  _ = await controller.handle(SpeechHelperCommand(id: "s", command: .pcm, data: "%%%"))
  #expect(lines.all.map(\.kind) == [.error, .started, .error])
}

@Test func prepareNeedsConsentAndReportsProgress() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "p1", command: .prepare, language: "en-US"))
  #expect(lines.all.last?.code == "asset-missing")
  _ = await controller.handle(SpeechHelperCommand(id: "p2", command: .prepare, language: "en-US", consentToSystemDownload: true))
  #expect(lines.all.suffix(3).map(\.kind) == [.progress, .progress, .prepared])
}

@Test func availabilityAnswersTheRequest() async {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  _ = await controller.handle(SpeechHelperCommand(id: "q", command: .availability, language: "fr-FR"))
  let event = lines.all.last
  #expect(event?.kind == .availability)
  #expect(event?.id == "q")
  #expect(event?.state == "ready")
  #expect(event?.languages == ["fr-FR"])
}

@Test func shutdownStopsTheLoop() async {
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: CapturedLines().writer())
  #expect(await controller.handle(SpeechHelperCommand(id: "x", command: .shutdown)) == false)
}
