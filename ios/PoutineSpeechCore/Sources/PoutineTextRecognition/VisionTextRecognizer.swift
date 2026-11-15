import CoreGraphics
import Foundation
import ImageIO
import Vision

/// A box in the page image: 0...1 on both axes, origin at the TOP LEFT (Vision's own boxes have a
/// bottom-left origin; they are converted once, here).
public struct RecognizedBox: Codable, Equatable, Sendable {
  public var x: Double
  public var y: Double
  public var w: Double
  public var h: Double
}

/// One recognized line or paragraph and where it sits on the page.
public struct RecognizedBlock: Codable, Equatable, Sendable {
  public var text: String
  public var box: RecognizedBox
  public var confidence: Double
}

/// What `VisionTextRecognizer.recognizePage` returns: the lines as plain `text`; `markdown` with
/// paragraphs, lists and tables where Vision saw them (the lines joined where it only reads lines);
/// and the positioned `blocks`.
public struct RecognizedPageResult: Codable, Equatable, Sendable {
  public var text: String
  public var markdown: String
  public var blocks: [RecognizedBlock]
}

/// Apple Vision text recognition, one request setup for every caller: the iOS digital
/// page editors (`DigitalPaperTextRecognizer`, behind their recognition gates), the iOS
/// `PoutineImage.recognizePage` plugin method and the Mac speech helper's `recognizePage`
/// command (page images of a source, chat attachments for a model that cannot see images).
public enum VisionTextRecognizer {
  public enum Failure: Error, Equatable, LocalizedError {
    case unreadableImage

    public var errorDescription: String? {
      switch self {
      case .unreadableImage: "The image could not be decoded."
      }
    }
  }

  /// The lines of `cgImage`: accurate recognition, language correction, automatic language
  /// detection; the top candidate of each observation, joined by newlines. `@concurrent`: it
  /// always runs off the caller's actor.
  @concurrent
  public static func recognizeText(in cgImage: CGImage, orientation: CGImagePropertyOrientation = .up) async throws -> String {
    try recognizeLines(in: cgImage, orientation: orientation).map(\.text).joined(separator: "\n")
  }

  /// Text, Markdown and positioned blocks of one page image. Where `RecognizeDocumentsRequest` exists
  /// (iOS 26, macOS 26) paragraphs, lists and tables become Markdown; elsewhere the lines are the Markdown.
  @concurrent
  public static func recognizePage(in cgImage: CGImage, orientation: CGImagePropertyOrientation = .up) async throws -> RecognizedPageResult {
    if #available(iOS 26, macOS 26, *) {
      return try await recognizeDocument(in: cgImage, orientation: orientation)
    }
    return pageFromLines(try recognizeLines(in: cgImage, orientation: orientation))
  }

  /// Decodes `imageData` (any ImageIO format: PNG, JPEG, HEIC, ...), keeps its EXIF
  /// orientation, and reads its page off the caller's actor.
  @concurrent
  public static func recognizePage(imageData: Data) async throws -> RecognizedPageResult {
    guard let source = CGImageSourceCreateWithData(imageData as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { throw Failure.unreadableImage }
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let orientation = (properties?[kCGImagePropertyOrientation] as? UInt32)
      .flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
    return try await recognizePage(in: image, orientation: orientation)
  }

  // MARK: Lines (VNRecognizeTextRequest)

  /// The one `VNRecognizeTextRequest` setup. Boxes are top-left origin.
  static func recognizeLines(in cgImage: CGImage, orientation: CGImagePropertyOrientation) throws -> [RecognizedBlock] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    try VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:]).perform([request])
    return (request.results ?? []).compactMap { observation in
      guard let candidate = observation.topCandidates(1).first else { return nil }
      return RecognizedBlock(
        text: candidate.string,
        box: topLeftBox(x: observation.boundingBox.minX, bottomY: observation.boundingBox.minY, width: observation.boundingBox.width, height: observation.boundingBox.height),
        confidence: Double(candidate.confidence))
    }
  }

  static func pageFromLines(_ blocks: [RecognizedBlock]) -> RecognizedPageResult {
    let text = blocks.map(\.text).joined(separator: "\n")
    return RecognizedPageResult(text: text, markdown: text, blocks: blocks)
  }

  /// Vision's normalized rectangles have a bottom-left origin; pages use a top-left one, clamped to 0...1.
  static func topLeftBox(x: Double, bottomY: Double, width: Double, height: Double) -> RecognizedBox {
    func clamp(_ value: Double) -> Double { min(1, max(0, value)) }
    let left = clamp(x)
    let top = clamp(1 - (bottomY + height))
    return RecognizedBox(x: left, y: top, w: clamp(x + width) - left, h: clamp(1 - bottomY) - top)
  }

  // MARK: Documents (RecognizeDocumentsRequest, iOS 26 / macOS 26)

  @available(iOS 26, macOS 26, *)
  static func recognizeDocument(in cgImage: CGImage, orientation: CGImagePropertyOrientation) async throws -> RecognizedPageResult {
    var request = RecognizeDocumentsRequest()
    request.textRecognitionOptions.automaticallyDetectLanguage = true
    request.textRecognitionOptions.useLanguageCorrection = true
    let observations = try await request.perform(on: cgImage, orientation: orientation)
    var blocks: [RecognizedBlock] = []
    var elements: [DocumentElement] = []
    for observation in observations {
      let document = observation.document
      for line in document.text.lines {
        guard let candidate = line.topCandidates(1).first else { continue }
        blocks.append(RecognizedBlock(
          text: candidate.string,
          box: topLeftBox(x: line.boundingBox.origin.x, bottomY: line.boundingBox.origin.y, width: line.boundingBox.width, height: line.boundingBox.height),
          confidence: Double(candidate.confidence)))
      }
      elements += documentElements(of: document)
    }
    blocks.sort(by: readingOrder)
    return RecognizedPageResult(
      text: blocks.map(\.text).joined(separator: "\n"),
      markdown: DocumentMarkdown.render(elements),
      blocks: blocks)
  }

  /// Paragraphs, lists and tables of one document, each with its top-left box. A paragraph whose
  /// centre lies inside a list or table is that list's or table's own text and is dropped.
  @available(iOS 26, macOS 26, *)
  private static func documentElements(of document: DocumentObservation.Container) -> [DocumentElement] {
    func box(_ region: some BoundingRegionProviding) -> RecognizedBox {
      let rect = region.boundingRegion.boundingQuad.boundingBox
      return topLeftBox(x: rect.origin.x, bottomY: rect.origin.y, width: rect.width, height: rect.height)
    }
    var structured: [DocumentElement] = []
    for table in document.tables {
      let rows = table.rows.map { row in row.map { $0.content.text.transcript.replacingOccurrences(of: "\n", with: " ") } }
      structured.append(DocumentElement(box: box(table), kind: .table(rows)))
    }
    for list in document.lists {
      let items = list.items.map { item in (marker: item.markerString, text: item.itemString.replacingOccurrences(of: "\n", with: " ")) }
      structured.append(DocumentElement(box: box(list), kind: .list(items)))
    }
    var paragraphs: [DocumentElement] = []
    for paragraph in document.paragraphs {
      let element = DocumentElement(box: box(paragraph), kind: .paragraph(paragraph.transcript))
      if !structured.contains(where: { $0.box.contains(centerOf: element.box) }) { paragraphs.append(element) }
    }
    return structured + paragraphs
  }

  private static func readingOrder(_ a: RecognizedBlock, _ b: RecognizedBlock) -> Bool {
    if abs(a.box.y - b.box.y) > 0.005 { return a.box.y < b.box.y }
    return a.box.x < b.box.x
  }
}

/// One Markdown element of a page with its top-left box, in the shape `DocumentMarkdown` renders.
struct DocumentElement: Equatable {
  enum Kind: Equatable {
    case paragraph(String)
    case list([(marker: String, text: String)])
    case table([[String]])

    static func == (a: Kind, b: Kind) -> Bool {
      switch (a, b) {
      case let (.paragraph(x), .paragraph(y)): x == y
      case let (.table(x), .table(y)): x == y
      case let (.list(x), .list(y)): x.map(\.text) == y.map(\.text)
      default: false
      }
    }
  }

  var box: RecognizedBox
  var kind: Kind
}

extension RecognizedBox {
  func contains(centerOf other: RecognizedBox) -> Bool {
    let cx = other.x + other.w / 2
    let cy = other.y + other.h / 2
    return cx >= x && cx <= x + w && cy >= y && cy <= y + h
  }
}

/// Markdown of a page's elements in reading order: paragraphs separated by a blank line, list items
/// as `- `, tables as GFM pipe tables (the first row is the header).
enum DocumentMarkdown {
  static func render(_ elements: [DocumentElement]) -> String {
    elements
      .sorted { abs($0.box.y - $1.box.y) > 0.005 ? $0.box.y < $1.box.y : $0.box.x < $1.box.x }
      .compactMap(render)
      .joined(separator: "\n\n")
  }

  private static func render(_ element: DocumentElement) -> String? {
    switch element.kind {
    case let .paragraph(text):
      let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
      return trimmed.isEmpty ? nil : trimmed
    case let .list(items):
      let lines = items.map { "- \($0.text.trimmingCharacters(in: .whitespacesAndNewlines))" }
      return lines.isEmpty ? nil : lines.joined(separator: "\n")
    case let .table(rows):
      return table(rows)
    }
  }

  static func table(_ rows: [[String]]) -> String? {
    guard let header = rows.first, !header.isEmpty else { return nil }
    func row(_ cells: [String]) -> String {
      let padded = cells + Array(repeating: "", count: max(0, header.count - cells.count))
      return "| " + padded.map { $0.replacingOccurrences(of: "|", with: "\\|") }.joined(separator: " | ") + " |"
    }
    let separator = "| " + Array(repeating: "---", count: header.count).joined(separator: " | ") + " |"
    return ([row(header), separator] + rows.dropFirst().map(row)).joined(separator: "\n")
  }
}
