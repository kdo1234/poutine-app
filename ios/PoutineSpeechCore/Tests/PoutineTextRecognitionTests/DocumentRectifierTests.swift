import CoreGraphics
import ImageIO
import Foundation
import Testing
@testable import PoutineTextRecognition

// Document mode: a page found in a photo is straightened and read; a photo with no page is left alone.

/// A white page with text, drawn turned and sheared on a dark desk.
private func pagePhoto() throws -> Data {
  let page = try PageFixtures.lines(["Meeting notes budget", "Approved by the board"], width: 1000, spacing: 300, size: 80)
  let width = 2400, height = 2400
  let photo = try PageFixtures.image(width: width, height: height, background: CGColor(red: 0.1, green: 0.1, blue: 0.12, alpha: 1)) { context in
    context.translateBy(x: 700, y: 500)
    context.rotate(by: 0.2)
    context.concatenate(CGAffineTransform(a: 1, b: 0, c: -0.12, d: 1, tx: 0, ty: 0))
    context.draw(page, in: CGRect(x: 0, y: 0, width: page.width * 3 / 2, height: page.height * 3 / 2))
  }
  return try PageFixtures.encode(photo)
}

@Test func rectifierStraightensASkewedPageSoItsTextReads() async throws {
  let corrected = try #require(await DocumentRectifier.correct(imageData: pagePhoto()))
  #expect(corrected.starts(with: [0xFF, 0xD8]))
  let properties = try PageFixtures.properties(of: corrected)
  #expect(properties[kCGImagePropertyGPSDictionary] == nil && properties[kCGImagePropertyTIFFDictionary] == nil)
  let page = try await VisionTextRecognizer.recognizePage(imageData: corrected)
  let text = page.text.lowercased()
  #expect(text.contains("meeting"), "read: \(page.text)")
  #expect(text.contains("budget"))
  #expect(text.contains("board"))
}

@Test func rectifierReturnsNilForAPhotoWithNoPage() async throws {
  let photo = try PageFixtures.image(width: 1600, height: 1200, background: CGColor(red: 0.3, green: 0.4, blue: 0.2, alpha: 1)) { context in
    let colors = [CGColor(red: 0.2, green: 0.3, blue: 0.1, alpha: 1), CGColor(red: 0.6, green: 0.7, blue: 0.4, alpha: 1)] as CFArray
    guard let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) else { return }
    context.drawRadialGradient(gradient, startCenter: CGPoint(x: 800, y: 600), startRadius: 0, endCenter: CGPoint(x: 800, y: 600), endRadius: 1000, options: .drawsAfterEndLocation)
  }
  #expect(try await DocumentRectifier.correct(imageData: PageFixtures.encode(photo)) == nil)
}

@Test func rectifierRejectsBytesThatAreNotAnImage() async {
  await #expect(throws: PageImageEncoder.Failure.unreadableImage) { _ = try await DocumentRectifier.correct(imageData: Data("nope".utf8)) }
}
