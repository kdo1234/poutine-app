import UIKit
import VisionKit
import PoutineMobileCore
@preconcurrency import PoutineSyncCore

/// Camera scanner for another device's pairing QR code (`PoutineLanSync.scanPairingCode`).
///
/// VisionKit's `DataScannerViewController` limited to QR codes, presented full screen with
/// a Cancel button. It returns the first payload that looks like a Poutine pairing code
/// (`poutine-pair:`); `PoutineSyncCore` parses and verifies it when pairing. No AVFoundation
/// capture fallback: every device that runs iOS 26 supports the data scanner, and when
/// the camera isn't allowed the user types the code shown under the QR instead.
@MainActor
final class PairingQrScanner: NSObject, DataScannerViewControllerDelegate {
  enum ScanError: LocalizedError, PermissionDenyingError {
    case unsupported
    case notAllowed
    case failed(String)

    var errorDescription: String? {
      switch self {
      case .unsupported: return "This device can't scan QR codes. Type the code shown under the QR code instead."
      case .notAllowed: return "Poutine isn't allowed to use the camera. Allow it in Settings, or type the code shown under the QR code instead."
      case .failed(let message): return "The camera stopped: \(message). Type the code shown under the QR code instead."
      }
    }

    var deniedPermission: AppPermission? { if case .notAllowed = self { .camera } else { nil } }
  }

  private var continuation: CheckedContinuation<String?, Error>?
  private weak var navigation: UINavigationController?
  private weak var scanner: DataScannerViewController?

  /// Present the scanner over `presenter`; nil when the user cancels.
  func scan(from presenter: UIViewController) async throws -> String? {
    guard DataScannerViewController.isSupported else { throw ScanError.unsupported }
    guard await PermissionRequests.camera() else { throw ScanError.notAllowed }
    guard DataScannerViewController.isAvailable else { throw ScanError.notAllowed }

    let scanner = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])],
      qualityLevel: .balanced,
      recognizesMultipleItems: false,
      isHighFrameRateTrackingEnabled: false,
      isHighlightingEnabled: true
    )
    scanner.delegate = self
    scanner.navigationItem.title = "Scan Pairing Code"
    scanner.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in
      self?.finish(.success(nil))
    })
    let navigation = UINavigationController(rootViewController: scanner)
    navigation.modalPresentationStyle = .fullScreen
    navigation.isModalInPresentation = true
    self.scanner = scanner
    self.navigation = navigation

    return try await withCheckedThrowingContinuation { continuation in
      self.continuation = continuation
      presenter.present(navigation, animated: true) { [weak self] in
        do {
          try scanner.startScanning()
        } catch {
          self?.finish(.failure(ScanError.failed(error.localizedDescription)))
        }
      }
    }
  }

  func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
    accept(addedItems)
  }

  func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
    accept([item])
  }

  func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
    finish(.failure(ScanError.failed(error.localizedDescription)))
  }

  private func accept(_ items: [RecognizedItem]) {
    for case .barcode(let barcode) in items {
      guard let payload = barcode.payloadStringValue,
            payload.lowercased().hasPrefix("\(PairingInvitation.scheme):") else { continue }
      finish(.success(payload))
      return
    }
  }

  private func finish(_ result: Result<String?, Error>) {
    guard let continuation else { return }
    self.continuation = nil
    scanner?.stopScanning()
    navigation?.dismiss(animated: true)
    continuation.resume(with: result)
  }
}
