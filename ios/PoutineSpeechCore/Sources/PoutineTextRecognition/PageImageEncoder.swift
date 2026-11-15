import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// D4: the one encoder for a captured page image. JPEG quality 0.85, longest edge at most 4096 px,
/// the EXIF orientation applied to the pixels, and every metadata tag dropped (no GPS, no EXIF, no
/// TIFF dictionary). The iOS capture paths and `DocumentRectifier` both end here.
public enum PageImageEncoder {
  public static let maxLongestEdge = 4096
  public static let jpegQuality = 0.85

  public enum Failure: Error, Equatable, LocalizedError {
    case unreadableImage
    case encodingFailed

    public var errorDescription: String? {
      switch self {
      case .unreadableImage: "The image could not be decoded."
      case .encodingFailed: "The page image could not be encoded."
      }
    }
  }

  /// One encoded page: JPEG bytes and the pixel size of the encoded image.
  public struct EncodedPage: Equatable, Sendable {
    public let data: Data
    public let width: Int
    public let height: Int
  }

  /// Decodes any ImageIO format (PNG, JPEG, HEIC, ...), bakes its orientation into the pixels and
  /// caps the longest edge at `maxLongestEdge`; never scales an image up.
  public static func uprightImage(from imageData: Data) throws -> CGImage {
    guard let source = CGImageSourceCreateWithData(imageData as CFData, nil) else { throw Failure.unreadableImage }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxLongestEdge,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw Failure.unreadableImage
    }
    return image
  }

  /// Orientation baked, longest edge capped, JPEG 0.85, no metadata.
  public static func encode(imageData: Data) throws -> EncodedPage {
    try encode(image: uprightImage(from: imageData))
  }

  /// JPEG 0.85 of an already upright image, longest edge capped, no metadata.
  public static func encode(image: CGImage) throws -> EncodedPage {
    let image = try opaque(capped(image))
    let output = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else {
      throw Failure.encodingFailed
    }
    // Only the quality: no properties dictionary of the source is passed, so no GPS or EXIF is written.
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw Failure.encodingFailed }
    return EncodedPage(data: output as Data, width: image.width, height: image.height)
  }

  private static func capped(_ image: CGImage) throws -> CGImage {
    let longest = max(image.width, image.height)
    guard longest > maxLongestEdge else { return image }
    let scale = Double(maxLongestEdge) / Double(longest)
    return try redraw(image, width: max(1, Int((Double(image.width) * scale).rounded())), height: max(1, Int((Double(image.height) * scale).rounded())))
  }

  /// JPEG has no alpha: flatten onto white.
  private static func opaque(_ image: CGImage) throws -> CGImage {
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast: return image
    default: return try redraw(image, width: image.width, height: image.height)
    }
  }

  private static func redraw(_ image: CGImage, width: Int, height: Int) throws -> CGImage {
    guard let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Failure.encodingFailed }
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    guard let result = context.makeImage() else { throw Failure.encodingFailed }
    return result
  }
}
