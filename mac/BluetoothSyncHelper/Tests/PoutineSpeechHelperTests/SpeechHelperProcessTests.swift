import AVFoundation
import Foundation
import PoutineTestSkip
import XCTest

/// Process-level checks of the REAL `PoutineSpeechHelper` binary over stdio,
/// exactly as Electron drives it: one long-running process that answers
/// several sessions. The echo engine (`POUTINE_SPEECH_HELPER_ENGINE=echo`)
/// makes it deterministic; `POUTINE_SPEECH_ENGINE_TESTS=1` also runs a
/// session through SpeechAnalyzer with synthesized speech (no microphone).
final class SpeechHelperProcessTests: XCTestCase {
  private static var helperBinary: URL? {
    for bundle in Bundle.allBundles where bundle.bundlePath.hasSuffix(".xctest") {
      let url = bundle.bundleURL.deletingLastPathComponent().appendingPathComponent("PoutineSpeechHelper")
      if FileManager.default.isExecutableFile(atPath: url.path) { return url }
    }
    return nil
  }

  private final class Helper {
    let process = Process()
    let input = Pipe()
    let output = Pipe()
    private var buffer = Data()

    init(binary: URL, environment: [String: String]) throws {
      process.executableURL = binary
      var env = ProcessInfo.processInfo.environment
      env.merge(environment) { _, new in new }
      process.environment = env
      process.standardInput = input
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      try process.run()
    }

    func send(_ json: [String: Any]) throws {
      var data = try JSONSerialization.data(withJSONObject: json)
      data.append(0x0A)
      input.fileHandleForWriting.write(data)
    }

    /// Reads event lines until `until` matches (or the timeout passes).
    func read(until predicate: ([String: Any]) -> Bool, timeout: TimeInterval = 20) -> [[String: Any]] {
      var events: [[String: Any]] = []
      let deadline = Date().addingTimeInterval(timeout)
      while Date() < deadline {
        while let newline = buffer.firstIndex(of: 0x0A) {
          let line = buffer[buffer.startIndex..<newline]
          buffer.removeSubrange(buffer.startIndex...newline)
          if let event = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
            events.append(event)
            if predicate(event) { return events }
          }
        }
        let chunk = output.fileHandleForReading.availableData
        if chunk.isEmpty { break }
        buffer.append(chunk)
      }
      return events
    }

    func shutdown() {
      try? send(["id": "bye", "command": "shutdown"])
      process.waitUntilExit()
    }
  }

  func testOneLongRunningProcessServesSeveralSessions() throws {
    let binary = try XCTUnwrap(Self.helperBinary, "PoutineSpeechHelper was not built next to the test bundle")
    let helper = try Helper(binary: binary, environment: ["POUTINE_SPEECH_HELPER_ENGINE": "echo"])
    let ready = helper.read { $0["kind"] as? String == "ready" }
    XCTAssertEqual(ready.last?["version"] as? Int, 1)

    for session in ["s1", "s2"] {
      try helper.send(["id": session, "command": "start", "language": "en-US"])
      try helper.send(["id": session, "command": "pcm", "data": Data(count: 3_200).base64EncodedString()])
      try helper.send(["id": session, "command": "stop"])
      let events = helper.read { $0["kind"] as? String == "ended" && $0["id"] as? String == session }
      XCTAssertEqual(events.map { $0["kind"] as? String }, ["started", "volatile", "final", "ended"])
      XCTAssertEqual(events.first { $0["kind"] as? String == "final" }?["text"] as? String, "Heard 1600 samples.")
    }

    helper.shutdown()
    XCTAssertEqual(helper.process.terminationStatus, 0)
  }

  func testTheSameProcessServesFoundationModelsBetweenSpeechSessions() throws {
    let binary = try XCTUnwrap(Self.helperBinary)
    let helper = try Helper(binary: binary, environment: ["POUTINE_SPEECH_HELPER_ENGINE": "echo"])
    _ = helper.read { $0["kind"] as? String == "ready" }

    try helper.send(["id": "fm-a", "command": "llmAvailability"])
    let availability = helper.read { $0["id"] as? String == "fm-a" }
    XCTAssertEqual(availability.last?["engine"] as? String, "apple-fm")
    XCTAssertEqual(availability.last?["state"] as? String, "ready")

    try helper.send(["id": "fm-g", "command": "llmGenerate", "prompt": "hello there", "instructions": "Be brief."])
    let generation = helper.read { $0["id"] as? String == "fm-g" && $0["kind"] as? String == "done" }
    let tokens = generation.filter { $0["kind"] as? String == "token" }.compactMap { $0["text"] as? String }
    XCTAssertEqual(tokens.joined(), "Echo: hello there")
    XCTAssertEqual(generation.last?["text"] as? String, "Echo: hello there")

    try helper.send(["id": "s3", "command": "start"])
    try helper.send(["id": "s3", "command": "stop"])
    let speech = helper.read { $0["kind"] as? String == "ended" && $0["id"] as? String == "s3" }
    XCTAssertEqual(speech.map { $0["kind"] as? String }, ["started", "final", "ended"])

    helper.shutdown()
    XCTAssertEqual(helper.process.terminationStatus, 0)
  }

  func testExitsWhenStdinCloses() throws {
    let binary = try XCTUnwrap(Self.helperBinary)
    let helper = try Helper(binary: binary, environment: ["POUTINE_SPEECH_HELPER_ENGINE": "echo"])
    _ = helper.read { $0["kind"] as? String == "ready" }
    helper.input.fileHandleForWriting.closeFile()
    helper.process.waitUntilExit()
    XCTAssertEqual(helper.process.terminationStatus, 0)
  }

  func testSpeechAnalyzerTranscribesStreamedPCM() throws {
    try TestSkip.requireOptIn("POUTINE_SPEECH_ENGINE_TESTS", toRun: "SpeechAnalyzer")
    let binary = try XCTUnwrap(Self.helperBinary)
    let pcm = try Self.synthesizedPCM("Riley will review the vendor notes before noon.")
    let helper = try Helper(binary: binary, environment: [:])
    _ = helper.read { $0["kind"] as? String == "ready" }
    try helper.send(["id": "real", "command": "start", "language": "en-US"])
    let chunk = 3_200
    var offset = 0
    while offset < pcm.count {
      let end = min(offset + chunk, pcm.count)
      try helper.send(["id": "real", "command": "pcm", "data": pcm[offset..<end].base64EncodedString()])
      offset = end
    }
    try helper.send(["id": "real", "command": "stop"])
    let events = helper.read(until: { $0["kind"] as? String == "ended" }, timeout: 60)
    let finals = events.filter { $0["kind"] as? String == "final" }.compactMap { $0["text"] as? String }.joined(separator: " ")
    XCTAssertTrue(finals.lowercased().contains("vendor"), "finals: \(finals) events: \(events)")
    XCTAssertTrue(events.contains { $0["kind"] as? String == "volatile" })
    helper.shutdown()
  }

  /// `say` → 16 kHz mono Int16LE PCM in memory (the renderer's wire format).
  private static func synthesizedPCM(_ text: String) throws -> Data {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("poutine-helper-test-\(UUID().uuidString).aiff")
    defer { try? FileManager.default.removeItem(at: url) }
    let say = Process()
    say.executableURL = URL(fileURLWithPath: "/usr/bin/say")
    say.arguments = ["-o", url.path, text]
    try say.run()
    say.waitUntilExit()
    let file = try AVAudioFile(forReading: url)
    let target = try XCTUnwrap(AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true))
    let converter = try XCTUnwrap(AVAudioConverter(from: file.processingFormat, to: target))
    let input = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
    try file.read(into: input)
    let output = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(Double(file.length) * 16_000 / file.processingFormat.sampleRate) + 1_024))
    var consumed = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      if consumed {
        status.pointee = .endOfStream
        return nil
      }
      consumed = true
      status.pointee = .haveData
      return input
    }
    if let error { throw error }
    let samples = try XCTUnwrap(output.int16ChannelData?[0])
    return Data(bytes: samples, count: Int(output.frameLength) * 2)
  }
}
