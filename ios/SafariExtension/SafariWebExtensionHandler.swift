import Foundation
import PoutineCapture
import SafariServices

/// Native handler for the Poutine Safari Web Extension.
///
/// The popup sends a clip through the background script
/// (browser.runtime.sendNativeMessage). Q1: the clip is written to the shared
/// capture outbox — durable, readable while locked — as one capture. The page
/// becomes a web source unless the popup sent a task title, which makes one
/// task. The app is pinged to process it.
/// The extension never writes vault files directly.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
  func beginRequest(with context: NSExtensionContext) {
    guard
      let item = context.inputItems.first as? NSExtensionItem,
      let userInfo = item.userInfo,
      let message = userInfo[SFExtensionMessageKey] as? [String: Any]
    else {
      context.completeRequest(returningItems: nil, completionHandler: nil)
      return
    }

    switch message["action"] as? String {
    case "clip":
      complete(context: context, response: Self.clip(message: message))
    default:
      complete(context: context, response: ["error": "unknown action"])
    }
  }

  static func clip(message: [String: Any], outbox: CaptureOutbox = .shared(appGroupId: QuickCaptureRules.appGroupId)) -> [String: Any] {
    do {
      let item = try ShareCaptureMapper.clip(
        url: message["url"] as? String ?? "",
        title: message["title"] as? String,
        selectedText: message["selectedText"] as? String,
        note: message["note"] as? String,
        asTask: message["asTask"] as? Bool ?? false,
        taskTitle: message["task"] as? String,
        id: (message["clipId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString
      )
      try outbox.add(item)
      CaptureSignals.postOutboxChanged()
      return ["ok": true, "id": item.id]
    } catch {
      return ["error": CaptureOutboxError.userMessage(for: error)]
    }
  }

  private func complete(context: NSExtensionContext, response: [String: Any]) {
    let responseItem = NSExtensionItem()
    responseItem.userInfo = [SFExtensionMessageKey: response]
    context.completeRequest(returningItems: [responseItem], completionHandler: nil)
  }
}
