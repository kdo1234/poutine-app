import Foundation
import PoutineTextRecognition

// The page image commands (shared/contracts/native/speech-helper.json `recognizePage`,
// `correctDocument`): Apple Vision reads a page's text, Markdown and positioned blocks, and the
// document step finds a photographed page and straightens it. Both use the shared
// `PoutineTextRecognition` code the iOS `PoutineImage` plugin uses. Each runs as a task so the stdin
// loop (PCM, generations) is never blocked, and each request ends with exactly one `done` or one
// fatal `error`.

/// One positioned line on the wire (the `blocks` event field); boxes are 0..1, top-left origin.
public struct SpeechHelperOcrBlock: Codable, Equatable, Sendable {
  public struct Box: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var w: Double
    public var h: Double
  }

  public var text: String
  public var box: Box
  public var confidence: Double
}

extension SpeechHelperController {
  func recognizePage(_ command: SpeechHelperCommand) {
    runImageCommand(command, failure: "Text recognition") { data in
      let page = try await VisionTextRecognizer.recognizePage(imageData: data)
      return SpeechHelperEvent(
        kind: .done, id: command.id, text: page.text, markdown: page.markdown,
        blocks: page.blocks.map {
          SpeechHelperOcrBlock(text: $0.text, box: .init(x: $0.box.x, y: $0.box.y, w: $0.box.w, h: $0.box.h), confidence: $0.confidence)
        })
    }
  }

  func correctDocument(_ command: SpeechHelperCommand) {
    runImageCommand(command, failure: "Document correction") { data in
      let corrected = try await DocumentRectifier.correct(imageData: data)
      return SpeechHelperEvent(kind: .done, id: command.id, data: corrected?.base64EncodedString())
    }
  }

  private func runImageCommand(_ command: SpeechHelperCommand, failure: String, _ run: @escaping @Sendable (Data) async throws -> SpeechHelperEvent) {
    let id = command.id
    let writer = writer
    guard let encoded = command.data, let data = Data(base64Encoded: encoded), !data.isEmpty else {
      writer.emit(SpeechHelperEvent(kind: .error, id: id, message: "\(failure) needs the image's bytes.", fatal: true, code: "unknown"))
      return
    }
    Task {
      do {
        writer.emit(try await run(data))
      } catch {
        writer.emit(SpeechHelperEvent(kind: .error, id: id, message: "\(failure) failed: \(error.localizedDescription)", fatal: true, code: "unknown"))
      }
    }
  }
}
