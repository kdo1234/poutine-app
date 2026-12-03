import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import PoutineSpeechHelperCore

// `recognizePage` reads a page image with Apple Vision and `correctDocument` straightens a photographed page
// (the shared PoutineTextRecognition code). The TS half is electron/speechHelperHost.test.ts.

/// The fixture: a PNG of black `text` on white, rendered here so its text is known.
private func fixturePNG(_ text: String) throws -> Data {
  let width = 1400, height = 320
  let context = try #require(CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
  ))
  context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  let font = CTFontCreateWithName("Helvetica" as CFString, 110, nil)
  let attributes: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): font,
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1),
  ]
  let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
  context.textPosition = CGPoint(x: 60, y: 110)
  CTLineDraw(line, context)
  let image = try #require(context.makeImage())
  let output = NSMutableData()
  let destination = try #require(CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(destination, image, nil)
  #expect(CGImageDestinationFinalize(destination))
  return output as Data
}

/// Vision loads its models on first use, so the wait is longer than the LLM tests'.
private func terminalEvent(_ lines: CapturedLines, id: String) async -> SpeechHelperEvent? {
  for _ in 0..<3000 {
    if let event = lines.all.first(where: { $0.id == id && ($0.kind == .done || $0.kind == .error) }) { return event }
    try? await Task.sleep(for: .milliseconds(10))
  }
  return nil
}

private func recognize(_ data: String?, id: String, command: SpeechHelperCommandName = .recognizePage) async -> (SpeechHelperEvent?, [SpeechHelperEvent]) {
  let lines = CapturedLines()
  let controller = SpeechHelperController(engine: EchoSpeechHelperEngine(), writer: lines.writer())
  #expect(await controller.handle(SpeechHelperCommand(id: id, command: command, data: data)))
  let event = await terminalEvent(lines, id: id)
  return (event, lines.all)
}

@Test func recognizePageAnswersTheFixtureImagesTextAsOneDoneEvent() async throws {
  let (event, all) = await recognize(try fixturePNG("Invoice 4821 paid").base64EncodedString(), id: "ocr-1")
  let done = try #require(event)
  #expect(done.kind == .done)
  let text = (done.text ?? "").lowercased()
  #expect(text.contains("invoice"))
  #expect(text.contains("4821"))
  #expect(all.filter { $0.id == "ocr-1" }.count == 1)
  #expect((done.markdown ?? "").lowercased().contains("invoice"))
  let block = try #require(done.blocks?.first)
  #expect(block.text.lowercased().contains("invoice"))
  #expect((0...1).contains(block.box.y) && (0...1).contains(block.box.x))
}

@Test func recognizePageAnswersABlankImageWithEmptyText() async throws {
  let (event, _) = await recognize(try fixturePNG("").base64EncodedString(), id: "ocr-blank")
  let done = try #require(event)
  #expect(done.kind == .done)
  #expect(done.text == "")
  #expect(done.blocks?.isEmpty == true)
}

@Test func prepareRecognitionAnswersOneEmptyDoneEvent() async throws {
  let (event, all) = await recognize(nil, id: "prepare-1", command: .prepareRecognition)
  let done = try #require(event)
  #expect(done.kind == .done)
  #expect(done.text == nil && done.blocks == nil)
  #expect(all.filter { $0.id == "prepare-1" }.count == 1)
}

/// A blank page compiles only Vision's text detector; the prepared page must carry text Vision reads.
@Test func thePreparationPageCarriesTextVisionReads() async throws {
  let image = try #require(SpeechHelperController.preparationPage())
  let output = NSMutableData()
  let destination = try #require(CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(destination, image, nil)
  #expect(CGImageDestinationFinalize(destination))
  let (event, _) = await recognize((output as Data).base64EncodedString(), id: "prepare-page")
  let done = try #require(event)
  #expect((done.text ?? "").lowercased().contains("poutine"))
}

@Test(arguments: [SpeechHelperCommandName.recognizePage, .correctDocument], [nil, "", Data("not an image".utf8).base64EncodedString()])
func pageCommandsReportMissingOrUndecodableBytesAsAFatalError(command: SpeechHelperCommandName, data: String?) async throws {
  let (event, _) = await recognize(data, id: "ocr-bad", command: command)
  let error = try #require(event)
  #expect(error.kind == .error)
  #expect(error.fatal == true)
  #expect(error.message?.isEmpty == false)
}

/// A dark desk with a turned, sheared white page of text on it, as a JPEG.
private func pagePhoto() throws -> Data {
  let page = try CGContext(
    data: nil, width: 1000, height: 600, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  let pageContext = try #require(page)
  pageContext.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  pageContext.fill(CGRect(x: 0, y: 0, width: 1000, height: 600))
  let attributes: [NSAttributedString.Key: Any] = [
    NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica" as CFString, 90, nil),
    NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 0, green: 0, blue: 0, alpha: 1),
  ]
  for (index, text) in ["Meeting notes budget", "Approved by the board"].enumerated() {
    pageContext.textPosition = CGPoint(x: 60, y: 420 - 200 * index)
    CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes)), pageContext)
  }
  let pageImage = try #require(pageContext.makeImage())
  let desk = try #require(CGContext(
    data: nil, width: 2400, height: 2400, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
  desk.setFillColor(CGColor(red: 0.1, green: 0.1, blue: 0.12, alpha: 1))
  desk.fill(CGRect(x: 0, y: 0, width: 2400, height: 2400))
  desk.translateBy(x: 700, y: 700)
  desk.rotate(by: 0.2)
  desk.concatenate(CGAffineTransform(a: 1, b: 0, c: -0.12, d: 1, tx: 0, ty: 0))
  desk.draw(pageImage, in: CGRect(x: 0, y: 0, width: 1500, height: 900))
  let output = NSMutableData()
  let destination = try #require(CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil))
  CGImageDestinationAddImage(destination, try #require(desk.makeImage()), nil)
  #expect(CGImageDestinationFinalize(destination))
  return output as Data
}

@Test func correctDocumentAnswersTheStraightenedPageAsOneDoneEventThatReadsBack() async throws {
  let (event, all) = await recognize(try pagePhoto().base64EncodedString(), id: "doc-1", command: .correctDocument)
  let done = try #require(event)
  #expect(done.kind == .done)
  #expect(all.filter { $0.id == "doc-1" }.count == 1)
  let corrected = try #require(done.data.flatMap { Data(base64Encoded: $0) })
  #expect(corrected.starts(with: [0xFF, 0xD8]))
  let (read, _) = await recognize(corrected.base64EncodedString(), id: "doc-2")
  let text = (read?.text ?? "").lowercased()
  #expect(text.contains("meeting") && text.contains("budget"))
}

@Test func correctDocumentAnswersWithoutDataWhenThePhotoHasNoPage() async throws {
  let (event, _) = await recognize(try fixturePNG("").base64EncodedString(), id: "doc-none", command: .correctDocument)
  let done = try #require(event)
  #expect(done.kind == .done)
  #expect(done.data == nil)
}
