import Foundation
import PoutineFoundationModels
import PoutineSpeechHelperCore

// PoutineSpeechHelper: one long-running process per app run (spawned by
// electron/speechHelperHost.ts), JSON lines over stdio
// (shared/contracts/native/speech-helper.json). Serves speech (SpeechAnalyzer)
// and Apple Foundation Models (`llm*` commands, E3) from the same process.
// Exits when stdin closes (Electron quit or crashed) or on `shutdown`.

// `--prepare-recognition`: read one page with Apple Vision and exit, so macOS compiles Vision's
// text models for this new binary at build time (scripts/build-speech-helper.mjs), not on the first page.
if CommandLine.arguments.dropFirst().first == "--prepare-recognition" {
  do {
    try await SpeechHelperController.prepareTextRecognition()
    exit(0)
  } catch {
    let nsError = error as NSError
    FileHandle.standardError.write(Data("speech helper could not prepare text recognition: \(type(of: error)) \(nsError.domain) \(nsError.code)\n".utf8))
    exit(1)
  }
}

let echo = ProcessInfo.processInfo.environment["POUTINE_SPEECH_HELPER_ENGINE"] == "echo"
let engine: SpeechHelperEngine = echo ? EchoSpeechHelperEngine() : SpeechAnalyzerHelperEngine()
let llm: any FoundationModelsEngine = echo ? EchoFoundationModelsEngine() : FoundationModelsEngineFactory.make()
let controller = SpeechHelperController(engine: engine, llm: llm, writer: .standardOutput())
await controller.announceReady()

do {
  for try await line in FileHandle.standardInput.bytes.lines {
    guard !line.isEmpty else { continue }
    if await !controller.handle(line: Data(line.utf8)) { break }
  }
} catch {
  // Diagnostic stderr line (docs/logging-architecture.md): error type + domain/code only,
  // never localizedDescription, which can carry paths or user content.
  let nsError = error as NSError
  FileHandle.standardError.write(Data("speech helper stdin failed: \(type(of: error)) \(nsError.domain) \(nsError.code)\n".utf8))
}
exit(0)
