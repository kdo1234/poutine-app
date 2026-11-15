import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import PoutineTextRecognition

// D4: JPEG 0.85, longest edge <= 4096, orientation baked, no metadata.

private var gps: [CFString: Any] { [
  kCGImagePropertyGPSLatitude: 48.8584, kCGImagePropertyGPSLatitudeRef: "N",
  kCGImagePropertyGPSLongitude: 2.2945, kCGImagePropertyGPSLongitudeRef: "E",
] }

@Test func encoderDropsGpsAndEveryOtherMetadataDictionary() throws {
  let input = try PageFixtures.encode(
    PageFixtures.image(width: 600, height: 400),
    properties: [kCGImagePropertyGPSDictionary: gps, kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "secret"],
                 kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: "Acme"]])
  #expect(try PageFixtures.properties(of: input)[kCGImagePropertyGPSDictionary] != nil, "the input has GPS")
  let output = try PageImageEncoder.encode(imageData: input)
  let properties = try PageFixtures.properties(of: output.data)
  #expect(properties[kCGImagePropertyGPSDictionary] == nil)
  #expect(properties[kCGImagePropertyTIFFDictionary] == nil)
  #expect(properties[kCGImagePropertyOrientation] == nil)
  let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any]
  #expect(exif?[kCGImagePropertyExifUserComment] == nil)
  #expect(output.data.starts(with: [0xFF, 0xD8]), "a JPEG")
}

@Test func encoderCapsTheLongestEdgeAt4096() throws {
  let output = try PageImageEncoder.encode(imageData: PageFixtures.encode(PageFixtures.image(width: 6000, height: 3000), as: .png))
  #expect(output.width == 4096 && output.height == 2048)
  let decoded = try PageFixtures.decode(output.data)
  #expect(decoded.width == 4096 && decoded.height == 2048)
}

@Test func encoderKeepsASmallImageAtItsSize() throws {
  let output = try PageImageEncoder.encode(imageData: PageFixtures.encode(PageFixtures.image(width: 600, height: 400), as: .png))
  #expect(output.width == 600 && output.height == 400)
}

@Test func encoderBakesTheExifOrientationIntoThePixels() throws {
  let stored = try PageFixtures.image(width: 400, height: 200)
  let input = try PageFixtures.encode(stored, properties: [kCGImagePropertyOrientation: 6])
  let output = try PageImageEncoder.encode(imageData: input)
  #expect(output.width == 200 && output.height == 400, "rotated upright")
  let properties = try PageFixtures.properties(of: output.data)
  #expect(properties[kCGImagePropertyOrientation] == nil || (properties[kCGImagePropertyOrientation] as? Int) == 1)
  #expect(properties[kCGImagePropertyPixelWidth] as? Int == 200)
}

@Test func encoderFlattensAlphaAndRejectsBytesThatAreNotAnImage() throws {
  #expect(throws: PageImageEncoder.Failure.unreadableImage) { _ = try PageImageEncoder.encode(imageData: Data("nope".utf8)) }
  let translucent = try #require(CGContext(
    data: nil, width: 50, height: 50, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage())
  let output = try PageImageEncoder.encode(image: translucent)
  #expect(output.width == 50 && output.data.starts(with: [0xFF, 0xD8]))
}
