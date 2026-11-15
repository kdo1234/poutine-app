import CoreGraphics
import CoreImage
import Foundation
import Vision

/// Document mode on the Mac (design D10, "Capture"): finds the page rectangle in a photo
/// (`VNDetectRectanglesRequest`) and straightens it (`CIPerspectiveCorrection`). The result is a
/// JPEG from `PageImageEncoder`; `nil` when no page rectangle is found, so the caller keeps the photo.
public enum DocumentRectifier {
  /// The Vision thresholds: confident, at least 30% of the image's side, portrait-ish pages.
  static let minimumConfidence: Float = 0.8
  static let minimumSize: Float = 0.3
  static let minimumAspectRatio: Float = 0.3
  static let maximumAspectRatio: Float = 1.0

  /// Off the caller's actor. Throws only for undecodable bytes.
  @concurrent
  public static func correct(imageData: Data) async throws -> Data? {
    let upright = try PageImageEncoder.uprightImage(from: imageData)
    guard let rectangle = try pageRectangle(in: upright) else { return nil }
    let size = CGSize(width: upright.width, height: upright.height)
    func point(_ normalized: CGPoint) -> CIVector { CIVector(x: normalized.x * size.width, y: normalized.y * size.height) }
    guard let filter = CIFilter(name: "CIPerspectiveCorrection") else { return nil }
    filter.setValue(CIImage(cgImage: upright), forKey: kCIInputImageKey)
    filter.setValue(point(rectangle.topLeft), forKey: "inputTopLeft")
    filter.setValue(point(rectangle.topRight), forKey: "inputTopRight")
    filter.setValue(point(rectangle.bottomLeft), forKey: "inputBottomLeft")
    filter.setValue(point(rectangle.bottomRight), forKey: "inputBottomRight")
    guard let output = filter.outputImage,
          output.extent.width >= 1, output.extent.height >= 1,
          let straightened = CIContext().createCGImage(output, from: output.extent)
    else { return nil }
    return try PageImageEncoder.encode(image: straightened).data
  }

  /// The largest rectangle Vision is sure of, corners normalized with a bottom-left origin.
  static func pageRectangle(in image: CGImage) throws -> VNRectangleObservation? {
    let request = VNDetectRectanglesRequest()
    request.minimumConfidence = minimumConfidence
    request.minimumSize = minimumSize
    request.minimumAspectRatio = minimumAspectRatio
    request.maximumAspectRatio = maximumAspectRatio
    request.maximumObservations = 4
    request.quadratureTolerance = 30
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return (request.results ?? []).max { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }
  }
}
