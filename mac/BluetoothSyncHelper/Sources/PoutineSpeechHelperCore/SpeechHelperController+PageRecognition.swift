import CoreGraphics
import CoreText
import Foundation
import PoutineTextRecognition

// The page image commands (shared/contracts/native/speech-helper.json `recognizePage`,
// `correctDocument`): Apple Vision reads a page's text, Markdown and positioned blocks, and the
// document step finds a photographed page and straightens it. Both use the shared
// `PoutineTextRecognition` code the iOS `PoutineImage` plugin uses. Each runs as a task so the stdin
// loop (PCM, generations) is never blocked, and each request ends with exactly one `done` or one
// fatal `error`.
//
// `prepareRecognition` reads a page the helper draws itself. macOS compiles Vision's text models for
// the Neural Engine once per new helper binary (every build, every app update): the first page read
// by a new binary waited 35-55 s on that compile (aned), later ones about 0.3 s. A blank page compiles
// only the detector, so the prepared page carries a line of text.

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

  func prepareRecognition(_ command: SpeechHelperCommand) {
    let id = command.id
    let writer = writer
    Task {
      do {
        try await Self.prepareTextRecognition()
        writer.emit(SpeechHelperEvent(kind: .done, id: id))
      } catch {
        writer.emit(SpeechHelperEvent(kind: .error, id: id, message: "Text recognition could not be prepared: \(error.localizedDescription)", fatal: true, code: "unknown"))
      }
    }
  }

  /// Reads the preparation page once, so macOS has compiled Vision's text models for this binary.
  /// Also run by the build (`PoutineSpeechHelper --prepare-recognition`, scripts/build-speech-helper.mjs).
  public static func prepareTextRecognition() async throws {
    guard let page = preparationPage() else { throw VisionTextRecognizer.Failure.unreadableImage }
    _ = try await VisionTextRecognizer.recognizePage(in: page)
  }

  /// One line of black text on white, the smallest page that makes Vision load every text model.
  static func preparationPage() -> CGImage? {
    let width = 480, height = 120
    guard let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica" as CFString, 48, nil),
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1),
    ]
    context.textPosition = CGPoint(x: 24, y: 40)
    CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: "Poutine 42", attributes: attributes)), context)
    return context.makeImage()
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
