import PoutineMobileCore
import PoutineTextRecognition
import UIKit
import VisionKit

/// `PoutineImage.capturePages` (design "Capture"): the document camera (`VNDocumentCameraViewController`,
/// which loops pages itself) or one camera photo (`UIImagePickerController`). Camera permission is asked
/// through `PermissionRequests`; pages leave through `PageImageEncoder` (D4: JPEG 0.85, longest edge
/// 4096, orientation baked, no metadata).
@MainActor
final class PageCameraCapture: NSObject, @MainActor VNDocumentCameraViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  enum Mode: String {
    case document
    case photo
  }

  enum Failure: LocalizedError, PermissionDenyingError {
    case cameraUnavailable
    case notAllowed
    case failed(String)

    var errorDescription: String? {
      switch self {
      case .cameraUnavailable: "There is no camera to capture with on this device."
      case .notAllowed: "Poutine isn't allowed to use the camera. Allow it in Settings."
      case let .failed(message): "The camera stopped: \(message)."
      }
    }

    var deniedPermission: AppPermission? { if case .notAllowed = self { .camera } else { nil } }
  }

  private var continuation: CheckedContinuation<[UIImage]?, Error>?

  /// Present the camera over `presenter`. The captured pages encoded for storage, or nil when the
  /// person closed the camera without a page.
  func capture(_ mode: Mode, from presenter: UIViewController) async throws -> [PageImageEncoder.EncodedPage]? {
    switch mode {
    case .document: guard VNDocumentCameraViewController.isSupported else { throw Failure.cameraUnavailable }
    case .photo: guard UIImagePickerController.isSourceTypeAvailable(.camera) else { throw Failure.cameraUnavailable }
    }
    guard await PermissionRequests.camera() else { throw Failure.notAllowed }
    let images: [UIImage]? = try await withCheckedThrowingContinuation { continuation in
      self.continuation = continuation
      switch mode {
      case .document:
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = self
        presenter.present(scanner, animated: true)
      case .photo:
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = self
        presenter.present(picker, animated: true)
      }
    }
    guard let images, !images.isEmpty else { return nil }
    return try await Self.encode(images)
  }

  @concurrent
  private static func encode(_ images: [UIImage]) async throws -> [PageImageEncoder.EncodedPage] {
    try images.map { image in
      if image.imageOrientation == .up, let cgImage = image.cgImage { return try PageImageEncoder.encode(image: cgImage) }
      guard let jpeg = image.jpegData(compressionQuality: 1) else { throw PageImageEncoder.Failure.encodingFailed }
      return try PageImageEncoder.encode(imageData: jpeg)
    }
  }

  private func finish(_ result: Result<[UIImage]?, Error>, dismissing controller: UIViewController) {
    controller.dismiss(animated: true)
    continuation?.resume(with: result)
    continuation = nil
  }

  // MARK: VNDocumentCameraViewControllerDelegate

  func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
    finish(.success((0..<scan.pageCount).map { scan.imageOfPage(at: $0) }), dismissing: controller)
  }

  func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
    finish(.success(nil), dismissing: controller)
  }

  func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
    finish(.failure(Failure.failed(error.localizedDescription)), dismissing: controller)
  }

  // MARK: UIImagePickerControllerDelegate

  func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
    finish(.success((info[.originalImage] as? UIImage).map { [$0] }), dismissing: picker)
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    finish(.success(nil), dismissing: picker)
  }
}
