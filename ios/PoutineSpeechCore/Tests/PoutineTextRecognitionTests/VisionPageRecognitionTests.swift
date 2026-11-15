import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import PoutineTextRecognition

// The real Vision recognizers on images rendered in the test (docs/camera-capture-ocr-design.md, "OCR").
// On iOS 26 / macOS 26 the page is read as a document (Markdown with paragraphs and tables); elsewhere as lines.

private func lower(_ text: String) -> String { text.lowercased() }

@Test func recognizePageReadsOneLine() async throws {
  let page = try await VisionTextRecognizer.recognizePage(imageData: PageFixtures.encode(PageFixtures.lines(["Invoice 4821 paid"]), as: .png))
  #expect(lower(page.text).contains("invoice"))
  #expect(lower(page.text).contains("4821"))
  #expect(lower(page.markdown).contains("invoice"))
  #expect(!page.blocks.isEmpty)
}

@Test func recognizePageSeparatesParagraphsWithABlankLineInMarkdown() async throws {
  let paragraphs = [
    ["The quarterly report is due", "on Friday afternoon."],
    ["Please send the signed forms", "to the front office today."],
    ["Thank you for your patience", "during the audit."],
  ]
  let height = 1100
  let image = try PageFixtures.image(width: 1500, height: height) { context in
    for (block, lines) in paragraphs.enumerated() {
      for (index, line) in lines.enumerated() {
        PageFixtures.drawText(line, at: CGPoint(x: 80, y: CGFloat(height - 100 - block * 330 - index * 90)), size: 64, in: context)
      }
    }
  }
  let page = try await VisionTextRecognizer.recognizePage(imageData: PageFixtures.encode(image, as: .png))
  #expect(lower(page.markdown).contains("quarterly"))
  #expect(lower(page.markdown).contains("audit"))
  if #available(iOS 26, macOS 26, *) {
    #expect(page.markdown.contains("\n\n"), "paragraphs are separated by a blank line: \(page.markdown)")
  }
}

@Test func recognizePageReadsEveryCellOfAThreeByThreeTable() async throws {
  let rows = [["Item", "Qty", "Price"], ["Apple", "12", "3.50"], ["Pear", "7", "4.25"]]
  let page = try await VisionTextRecognizer.recognizePage(imageData: PageFixtures.encode(PageFixtures.table(rows), as: .png))
  for cell in rows.joined() {
    #expect(lower(page.text).contains(lower(cell)), "cell \(cell) in: \(page.text)")
  }
  if #available(iOS 26, macOS 26, *) {
    let pipeRows = page.markdown.split(separator: "\n").filter { $0.hasPrefix("|") }
    #expect(pipeRows.count >= 4, "a header, a separator and two rows: \(page.markdown)")
    #expect(page.markdown.contains("---"))
  }
}

@Test func recognizePageHonoursExifOrientation6() async throws {
  let upright = try PageFixtures.lines(["Rotated invoice 9917"])
  let stored = try PageFixtures.storedForOrientation6(upright)
  let data = try PageFixtures.encode(stored, properties: [kCGImagePropertyOrientation: 6])
  let page = try await VisionTextRecognizer.recognizePage(imageData: data)
  #expect(lower(page.text).contains("rotated"))
  #expect(lower(page.text).contains("9917"))
}

@Test func recognizePageOfABlankImageIsEmpty() async throws {
  let page = try await VisionTextRecognizer.recognizePage(imageData: PageFixtures.encode(PageFixtures.image(width: 800, height: 600), as: .png))
  #expect(page.text == "")
  #expect(page.markdown == "")
  #expect(page.blocks.isEmpty)
}

@Test func recognizePageBoxesAreTopLeftOriginAndInsideThePage() async throws {
  let page = try await VisionTextRecognizer.recognizePage(
    imageData: PageFixtures.encode(PageFixtures.lines(["Top heading here", "Middle line here", "Bottom line here"]), as: .png))
  let top = try #require(page.blocks.first { lower($0.text).contains("top") })
  let bottom = try #require(page.blocks.first { lower($0.text).contains("bottom") })
  #expect(top.box.y < bottom.box.y)
  for block in page.blocks {
    #expect(block.box.x >= 0 && block.box.y >= 0)
    #expect(block.box.x + block.box.w <= 1.0001 && block.box.y + block.box.h <= 1.0001)
    #expect(block.box.w > 0 && block.box.h > 0)
    #expect((0...1).contains(block.confidence))
  }
}

@Test func recognizePageRejectsBytesThatAreNotAnImage() async {
  await #expect(throws: VisionTextRecognizer.Failure.unreadableImage) {
    _ = try await VisionTextRecognizer.recognizePage(imageData: Data("not an image".utf8))
  }
}

@Test func recognizeTextStillReturnsTheLinesJoinedByNewlines() async throws {
  let text = try await VisionTextRecognizer.recognizeText(in: PageFixtures.lines(["First line", "Second line"]))
  #expect(lower(text).contains("first line"))
  #expect(lower(text).contains("second line"))
}

@Test func topLeftBoxFlipsVisionsBottomLeftOrigin() {
  let box = VisionTextRecognizer.topLeftBox(x: 0.1, bottomY: 0.7, width: 0.5, height: 0.2)
  #expect(abs(box.y - 0.1) < 1e-9 && abs(box.h - 0.2) < 1e-9 && abs(box.x - 0.1) < 1e-9 && abs(box.w - 0.5) < 1e-9)
}

@Test func markdownTablesArePipeTablesWithAHeaderSeparator() {
  #expect(DocumentMarkdown.table([["A", "B"], ["1", "x|y"]]) == "| A | B |\n| --- | --- |\n| 1 | x\\|y |")
  #expect(DocumentMarkdown.table([]) == nil)
}

@Test func markdownListsUseDashesAndParagraphsAreBlankLineSeparated() {
  func box(_ y: Double) -> RecognizedBox { RecognizedBox(x: 0, y: y, w: 1, h: 0.1) }
  let markdown = DocumentMarkdown.render([
    DocumentElement(box: box(0.5), kind: .list([(marker: "1.", text: "milk"), (marker: "2.", text: "eggs")])),
    DocumentElement(box: box(0.1), kind: .paragraph("Shopping")),
  ])
  #expect(markdown == "Shopping\n\n- milk\n- eggs")
}
