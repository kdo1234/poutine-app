import Foundation
import UIKit
import Capacitor
import QuickLook
import PoutineMobileCore

private typealias ErrorCode = NativePluginContracts.PoutineShare.ErrorCode

/// Capacitor plugin for sharing content to other apps and previewing a file.
///
/// JS name: "PoutineShare"
///
/// Two modes:
/// 1. share() — present UIActivityViewController to export content
/// 2. previewFile() — present a QuickLook preview of a file (Open Externally on an attachment);
///    canPreviewFile() says whether QuickLook can, and shareFile() shares a file it cannot
///
/// Files come in through Attachments > New and the share extension, never through this plugin.
// isolation: identifier, jsName and pluginMethods are written once and never mutated; the class is not final.
@objc(PoutineSharePlugin)
public class PoutineSharePlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
@objc public let identifier = "PoutineSharePlugin"
@objc public let jsName = "PoutineShare"
@objc public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "previewFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "canPreviewFile", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise),
  ]

  // MARK: share

  @objc func share(_ call: CAPPluginCall) {
    let text = call.getString("text")
    let url = call.getString("url").flatMap { URL(string: $0) }
    let title = call.getString("title")

    let items = ShareActivityItems.items(title: title, text: text, url: url).map(\.activityItem)
    if items.isEmpty { return call.reject("At least one of text, url, or title is required", code: ErrorCode.invalidRequest) }

    presentActivity(items, for: call)
  }

  private func presentActivity(_ items: sending [Any], for call: CAPPluginCall) {
    Task { @MainActor in
      guard let vc = bridge?.viewController else { return call.reject("No view controller", code: ErrorCode.unavailable) }
      let activity = UIActivityViewController(activityItems: items, applicationActivities: nil)
      activity.completionWithItemsHandler = { _, completed, _, error in
        if let error { call.reject(error.localizedDescription, code: ErrorCode.failed) }
        else { call.resolve(["completed": completed]) }
      }
      if let popover = activity.popoverPresentationController {
        popover.sourceView = vc.view
        popover.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
      }
      vc.present(activity, animated: true)
    }
  }

  // MARK: canPreviewFile, shareFile

  /// Whether QuickLook can show the file: Open Externally previews it when so, and shares it otherwise.
  @objc func canPreviewFile(_ call: CAPPluginCall) {
    guard let path = call.getString("path"), !path.isEmpty else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    call.resolve(["previewable": QLPreviewController.canPreview(URL(fileURLWithPath: path) as NSURL)])
  }

  /// The share sheet for the file itself (a file QuickLook cannot show).
  @objc func shareFile(_ call: CAPPluginCall) {
    guard let path = call.getString("path"), !path.isEmpty else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    guard FileManager.default.isReadableFile(atPath: path) else { return call.reject("The file is not readable", code: ErrorCode.unreadable) }
    presentActivity([URL(fileURLWithPath: path)], for: call)
  }

  // MARK: previewFile

  @objc func previewFile(_ call: CAPPluginCall) {
    guard let path = call.getString("path"), !path.isEmpty else { return call.reject("path is required", code: ErrorCode.invalidRequest) }
    guard FileManager.default.isReadableFile(atPath: path) else { return call.reject("The file is not readable", code: ErrorCode.unreadable) }
    let url = URL(fileURLWithPath: path)

    Task { @MainActor in
      guard let vc = bridge?.viewController else { return call.reject("No view controller", code: ErrorCode.unavailable) }
      let preview = QLPreviewController()
      let source = FilePreviewDataSource(url: url)
      preview.dataSource = source
      // The controller holds its data source weakly: tie the source's life to the controller's.
      objc_setAssociatedObject(preview, "dataSource", source, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
      vc.present(preview, animated: true) { call.resolve(["presented": true]) }
    }
  }
}

// MARK: - QuickLook Data Source

final class FilePreviewDataSource: NSObject, QLPreviewControllerDataSource, Sendable {
  private let url: URL

  init(url: URL) {
    self.url = url
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
    url as NSURL
  }
}
