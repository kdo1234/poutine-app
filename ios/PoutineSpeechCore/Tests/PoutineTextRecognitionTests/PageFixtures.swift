import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

/// Page images rendered in the test, so the text on them is known (TEST-4: the real Vision reads them).
enum PageFixtures {
  static let black = CGColor(red: 0, green: 0, blue: 0, alpha: 1)
  static let white = CGColor(red: 1, green: 1, blue: 1, alpha: 1)

  /// A canvas filled with `background`; `draw` paints in CoreGraphics coordinates (origin bottom left).
  static func image(width: Int, height: Int, background: CGColor = white, _ draw: (CGContext) -> Void = { _ in }) throws -> CGImage {
    let context = try #require(CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    context.setFillColor(background)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    draw(context)
    return try #require(context.makeImage())
  }

  static func drawText(_ text: String, at point: CGPoint, size: CGFloat = 70, in context: CGContext) {
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Helvetica" as CFString, size, nil),
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): black,
    ]
    context.textPosition = point
    CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes)), context)
  }

  /// Lines of text, the first at the top of the canvas, `spacing` apart.
  static func lines(_ texts: [String], width: Int = 1400, spacing: CGFloat = 150, size: CGFloat = 70) throws -> CGImage {
    let height = Int(spacing) * texts.count + 100
    return try image(width: width, height: height) { context in
      for (index, text) in texts.enumerated() {
        drawText(text, at: CGPoint(x: 60, y: CGFloat(height) - 40 - spacing * CGFloat(index + 1)), size: size, in: context)
      }
    }
  }

  /// A ruled grid of cells, one text per cell.
  static func table(_ rows: [[String]]) throws -> CGImage {
    let cellWidth: CGFloat = 400, cellHeight: CGFloat = 130, margin: CGFloat = 40
    let width = Int(cellWidth) * rows[0].count + 80, height = Int(cellHeight) * rows.count + 80
    return try image(width: width, height: height) { context in
      context.setStrokeColor(black)
      context.setLineWidth(4)
      for (r, row) in rows.enumerated() {
        for (c, cell) in row.enumerated() {
          let rect = CGRect(x: margin + cellWidth * CGFloat(c), y: CGFloat(height) - margin - cellHeight * CGFloat(r + 1), width: cellWidth, height: cellHeight)
          context.stroke(rect)
          drawText(cell, at: CGPoint(x: rect.minX + 24, y: rect.minY + 40), size: 54, in: context)
        }
      }
    }
  }

  /// `image` stored the way a camera holds a sensor image shot with EXIF orientation 6 ("right"): the
  /// stored pixels are the picture rotated 90 degrees counter clockwise, and the tag says so.
  static func storedForOrientation6(_ picture: CGImage) throws -> CGImage {
    try image(width: picture.height, height: picture.width) { context in
      context.translateBy(x: CGFloat(picture.height), y: 0)
      context.rotate(by: .pi / 2)
      context.draw(picture, in: CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
    }
  }

  static func encode(_ image: CGImage, as type: UTType = .jpeg, properties: [CFString: Any] = [:]) throws -> Data {
    let output = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    #expect(CGImageDestinationFinalize(destination))
    return output as Data
  }

  static func properties(of data: Data) throws -> [CFString: Any] {
    let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
    return try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
  }

  static func decode(_ data: Data) throws -> CGImage {
    let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
    return try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
  }
}
