import Foundation
import UIKit
import ImageIO
import Capacitor
@preconcurrency import PoutineMobileCore
import PoutineSyncCore
import PoutineTextRecognition
import PoutineCapture

private typealias ErrorCode = NativePluginContracts.PoutineImage.ErrorCode

/// Capacitor plugin for image compression and thumbnail generation.
///
/// JS name: "PoutineImage"
///
/// Used by the vault write path for assets and by PoutinePaperPlugin for page thumbnails.
/// All output files are written atomically inside the vault sandbox.
@objc(PoutineImagePlugin)
// isolation: Capacitor calls the plugin from its own queue; the one mutable member is the claimant id, written once in load(); capturePages hops to the main actor to present the camera.
public class PoutineImagePlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineImagePlugin"
@objc public let jsName = "PoutineImage"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "compress", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "thumbnail", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "getMetadata", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "fetchRemote", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "recognizePage", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "correctDocument", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "capturePages", returnType: CAPPluginReturnPromise),
  ]

  private let store = MobileRuntimeStore.shared
  private let remoteImages = RemoteImageFetch()
  /// This web view's id: only the primary and the vaults it mounted resolve (SEC-1).
  private var claimant = ""

  public override func load() {
    claimant = webViewVaultClaimant()
  }

  /// The vault a call names. An empty root is refused here: `resolveRoot` would treat that as
  /// the primary, and a named root that this web view has not mounted is an error, not a fallback.
  private func vaultRoot(named root: String?) throws -> URL {
    guard let root, !root.isEmpty else { throw VaultCallError.rootRequired }
    return try MobileMountedVaults.resolveRoot(root, primary: store.currentVaultRoot, claimant: claimant)
  }

  // MARK: compress

  @objc func compress(_ call: CAPPluginCall) {
    guard let inputPath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    let namedRoot = call.getString("root")
    let quality = call.getFloat("quality") ?? 0.82
    let maxWidth = call.getFloat("maxWidth").map { CGFloat($0) }
    let maxHeight = call.getFloat("maxHeight").map { CGFloat($0) }
    let root: URL
    do { root = try vaultRoot(named: namedRoot) } catch { return call.reject(error.localizedDescription, code: ErrorCode.failed) }

    Task {
      do {
        let inputURL = try VaultPathContainment.resolve(inputPath, in: root)
        guard let image = UIImage(contentsOfFile: inputURL.path) else {
          return call.reject("Cannot read image at \(inputPath)", code: ErrorCode.unreadable)
        }

        let resized = Self.resize(image: image, maxWidth: maxWidth, maxHeight: maxHeight)
        guard let data = resized.jpegData(compressionQuality: CGFloat(quality)) else {
          return call.reject("Unable to encode JPEG", code: ErrorCode.failed)
        }

        let outputPath = Self.outputPathReplacing(inputPath, suffix: "_compressed", ext: "jpg")
        try await VaultWriteQueue.forVault(root).writeBinary(outputPath, data: data, source: .localNative)
        call.resolve([
          "path": outputPath,
          "byteCount": data.count,
          "width": resized.size.width,
          "height": resized.size.height,
        ])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: thumbnail

  @objc func thumbnail(_ call: CAPPluginCall) {
    guard let inputPath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    let namedRoot = call.getString("root")
    let maxDimension = call.getFloat("maxDimension").map { CGFloat($0) } ?? 400
    let root: URL
    do { root = try vaultRoot(named: namedRoot) } catch { return call.reject(error.localizedDescription, code: ErrorCode.failed) }

    Task {
      do {
        let inputURL = try VaultPathContainment.resolve(inputPath, in: root)
        guard let image = UIImage(contentsOfFile: inputURL.path) else {
          return call.reject("Cannot read image at \(inputPath)", code: ErrorCode.unreadable)
        }

        let thumb = Self.resize(image: image, maxWidth: maxDimension, maxHeight: maxDimension)
        guard let data = thumb.jpegData(compressionQuality: 0.75) else {
          return call.reject("Unable to encode thumbnail", code: ErrorCode.failed)
        }

        let outputPath = Self.outputPathReplacing(inputPath, suffix: "_thumb", ext: "jpg")
        try await VaultWriteQueue.forVault(root).writeBinary(outputPath, data: data, source: .localNative)
        call.resolve([
          "path": outputPath,
          "byteCount": data.count,
          "width": thumb.size.width,
          "height": thumb.size.height,
        ])
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  // MARK: fetchRemote

  /// Downloads a note's remote image when it is inserted (SEC-2): PoutineSyncCore
  /// `RemoteImageFetch` (https only, never this device or its network, every redirect
  /// hop checked, 20 MB cap, raster bytes only). The web view re-encodes and caches it.
  @objc func fetchRemote(_ call: CAPPluginCall) {
    guard let url = call.getString("url"), !url.isEmpty, url.count <= 8192 else {
      return call.reject("url is required", code: ErrorCode.invalidRequest)
    }
    let remoteImages = remoteImages
    Task {
      let result = await remoteImages.fetch(url)
      var payload: [String: Any] = ["ok": result.ok]
      if let data = result.data { payload["data"] = data.base64EncodedString() }
      if let mimeType = result.mimeType { payload["mimeType"] = mimeType }
      if let reason = result.reason { payload["reason"] = reason }
      if let status = result.status { payload["status"] = status }
      call.resolve(payload)
    }
  }

  /// Reads one page image with Apple Vision (`VisionTextRecognizer`, the recognizer the paper
  /// editors and the Mac speech helper use): text, Markdown and positioned blocks. The bytes come
  /// from the web view, which read the vault file.
  @objc func recognizePage(_ call: CAPPluginCall) {
    guard let data = imageBytes(call) else { return call.reject("data is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let page = try await VisionTextRecognizer.recognizePage(imageData: data)
        call.resolve([
          "text": page.text,
          "markdown": page.markdown,
          "blocks": page.blocks.map { ["text": $0.text, "box": ["x": $0.box.x, "y": $0.box.y, "w": $0.box.w, "h": $0.box.h], "confidence": $0.confidence] },
        ])
      } catch VisionTextRecognizer.Failure.unreadableImage {
        call.reject("Cannot read the image", code: ErrorCode.unreadable)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Finds the page rectangle in a photo and straightens it (`DocumentRectifier`): the corrected
  /// JPEG, or no `data` when the photo has no page.
  @objc func correctDocument(_ call: CAPPluginCall) {
    guard let data = imageBytes(call) else { return call.reject("data is required", code: ErrorCode.invalidRequest) }
    Task {
      do {
        let corrected = try await DocumentRectifier.correct(imageData: data)
        call.resolve(corrected.map { ["data": $0.base64EncodedString()] } ?? [:])
      } catch PageImageEncoder.Failure.unreadableImage {
        call.reject("Cannot read the image", code: ErrorCode.unreadable)
      } catch {
        call.reject(error.localizedDescription, code: ErrorCode.failed)
      }
    }
  }

  /// Camera pages (design "Capture"): `document` is the document scanner (every scanned page),
  /// `photo` one camera photo. Pages are D4 JPEGs.
  @objc func capturePages(_ call: CAPPluginCall) {
    guard let mode = call.getString("mode").flatMap(PageCameraCapture.Mode.init(rawValue:)) else {
      return call.reject("mode must be document or photo", code: ErrorCode.invalidRequest)
    }
    Task { @MainActor in
      guard let presenter = UIViewController.topmost(from: bridge?.viewController) else {
        return call.reject("The camera can't be shown right now.", code: ErrorCode.failed)
      }
      let capture = PageCameraCapture()
      do {
        guard let pages = try await capture.capture(mode, from: presenter) else { return call.resolve(["cancelled": true]) }
        call.resolve(["pages": pages.map { ["data": $0.data.base64EncodedString(), "width": $0.width, "height": $0.height] }])
      } catch PageCameraCapture.Failure.cameraUnavailable {
        call.reject("There is no camera to capture with on this device.", code: ErrorCode.cameraUnavailable)
      } catch {
        call.reject((error as? LocalizedError)?.errorDescription ?? error.localizedDescription, code: ErrorCode.deniedPermission(error) ?? ErrorCode.failed)
      }
    }
  }

  private func imageBytes(_ call: CAPPluginCall) -> Data? {
    guard let encoded = call.getString("data"), let data = Data(base64Encoded: encoded), !data.isEmpty else { return nil }
    return data
  }

  // MARK: getMetadata

  @objc func getMetadata(_ call: CAPPluginCall) {
    guard let inputPath = call.getString("path") else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    let root: URL
    do { root = try vaultRoot(named: call.getString("root")) } catch { return call.reject(error.localizedDescription, code: ErrorCode.failed) }
    Task<Void, Never> {
      guard let url = SurfacedMobileFailure.optional("plugin.poutine_image_plugin.call_163", { try VaultPathContainment.resolve(inputPath, in: root) })else {
        return call.reject("Not a vault path: \(inputPath)", code: ErrorCode.invalidRequest)
      }
      guard let image = UIImage(contentsOfFile: url.path) else {
        return call.reject("Cannot read image at \(inputPath)", code: ErrorCode.unreadable)
      }
      call.resolve([
        "width": image.size.width,
        "height": image.size.height,
        "byteCount": (SurfacedMobileFailure.optional("plugin.poutine_image_plugin.read_172", absentIfMissing: true, { try Data(contentsOf: url).count })) ?? 0,
      ])
    }
  }

  // MARK: Helpers

  private static func resize(image: UIImage, maxWidth: CGFloat?, maxHeight: CGFloat?) -> UIImage {
    let originalSize = image.size
    guard let mw = maxWidth ?? maxHeight, let mh = maxHeight ?? maxWidth else { return image }
    guard originalSize.width > mw || originalSize.height > mh else { return image }

    let ratio = min(mw / originalSize.width, mh / originalSize.height)
    let newSize = CGSize(width: (originalSize.width * ratio).rounded(), height: (originalSize.height * ratio).rounded())
    let renderer = UIGraphicsImageRenderer(size: newSize)
    return renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: newSize)) }
  }

  /// The sibling output path, still vault-relative (`a/b.png` → `a/b_thumb.jpg`).
  private static func outputPathReplacing(_ inputPath: String, suffix: String, ext: String) -> String {
    let path = inputPath as NSString
    let base = (path.lastPathComponent as NSString).deletingPathExtension
    return (path.deletingLastPathComponent as NSString).appendingPathComponent("\(base)\(suffix).\(ext)")
  }
}
