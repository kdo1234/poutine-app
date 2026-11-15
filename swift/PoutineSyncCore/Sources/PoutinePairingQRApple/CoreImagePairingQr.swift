import CoreGraphics
import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import PoutineSyncCore

/// CoreImage QR encoder (`CIQRCodeGenerator`, medium error correction). The module matrix goes
/// to the web layer, which draws it as SVG.
public struct CoreImagePairingQr: PairingQrRendering {
  public init() {}

  public func modules(for payload: String) -> [String]? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(payload.utf8)
    filter.correctionLevel = "M"
    guard let image = filter.outputImage else { return nil }
    let width = Int(image.extent.width)
    let height = Int(image.extent.height)
    guard width > 0, height > 0 else { return nil }
    var pixels = [UInt8](repeating: 255, count: width * height * 4)
    let context = CIContext(options: [.useSoftwareRenderer: true])
    context.render(image, toBitmap: &pixels, rowBytes: width * 4, bounds: image.extent, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
    let dark: [[Bool]] = (0 ..< height).map { y in (0 ..< width).map { x in pixels[(y * width + x) * 4] < 128 } }
    // CoreImage adds a quiet-zone border; trim to the symbol (its finder patterns make
    // the dark bounding box exactly the symbol).
    guard let top = dark.firstIndex(where: { $0.contains(true) }),
          let bottom = dark.lastIndex(where: { $0.contains(true) }),
          let left = (0 ..< width).first(where: { x in dark.contains { $0[x] } }),
          let right = (0 ..< width).last(where: { x in dark.contains { $0[x] } }) else { return nil }
    return (top ... bottom).map { y in String((left ... right).map { dark[y][$0] ? "1" : "0" }) }
  }
}
